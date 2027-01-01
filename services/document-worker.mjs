// Parse untrusted data outside the DSH event loop. No filesystem extraction, external
// references, macros, or cloud parsing. Only requested text or a single image leaves the worker.
import { parentPort, workerData } from 'node:worker_threads';
import { extname } from 'node:path';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { textTypes } from './document-formats.mjs';

const ceiling = 2_000_000;
const data = Buffer.from(workerData.bytes.buffer, workerData.bytes.byteOffset, workerData.bytes.byteLength);
const extension = extname(workerData.filename).toLowerCase();
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

function check(condition, code = 'invalid') {
  if (!condition) throw Object.assign(new Error('Invalid format or size'), { reason: code });
}

function parseXml(xml, visitor) {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => check(false));
  for (const [name, fn] of Object.entries(visitor)) parser.on(name, fn);
  parser.write(xml).close();
}

async function office() {
  const zip = await fromBufferPromise(data, { strictFileNames: true });
  const parts = new Map();
  let remaining = 32 * 1024 ** 2;
  try {
    check(zip.entryCount <= 5000, 'size');
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (
        !/^(?:word\/document\.xml|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/slide\d+\.xml|\[Content_Types\]\.xml)$/.test(
          name,
        )
      )
        continue;
      check(!parts.has(name));
      check(!entry.isEncrypted(), 'encrypted');
      check(entry.uncompressedSize <= remaining, 'size');
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        remaining -= chunk.length;
        check(remaining >= 0, 'size');
        chunks.push(chunk);
      }
      parts.set(name, decode(Buffer.concat(chunks)));
    }
  } finally {
    zip.close();
  }
  const word = extension === '.docx';
  const main = word ? 'word/document.xml' : 'ppt/presentation.xml';
  check(parts.has(main) && parts.has('[Content_Types].xml'));
  let valid = false;
  parseXml(parts.get('[Content_Types].xml'), {
    opentag({ local, attributes }) {
      if (local === 'Override' && attributes.PartName?.value === '/' + main) {
        valid =
          attributes.ContentType?.value ===
          'application/vnd.openxmlformats-officedocument.' +
            (word ? 'wordprocessingml.document' : 'presentationml.presentation') +
            '.main+xml';
      }
    },
  });
  check(valid);
  const order = [];
  if (word) order.push(main);
  else {
    const slides = new Map();
    parseXml(parts.get('ppt/_rels/presentation.xml.rels'), {
      opentag({ local, attributes: a }) {
        if (
          local === 'Relationship' &&
          a.Type?.value.endsWith('/slide') &&
          !a.TargetMode &&
          /^slides\/slide\d+\.xml$/.test(a.Target?.value)
        )
          slides.set(a.Id.value, 'ppt/' + a.Target.value);
      },
    });
    parseXml(parts.get(main), {
      opentag({ local, attributes }) {
        if (local !== 'sldId') return;
        const rel = Object.values(attributes).find(
          (a) => a.local === 'id' && a.uri.endsWith('/relationships'),
        );
        const name = slides.get(rel?.value);
        check(parts.has(name) && order.length < 1000);
        order.push(name);
      },
    });
  }
  let size = 0;
  const wordHeadings = [];
  const pages = order.map((part) => {
    const chunks = [];
    let inText = false;
    let paragraph, level;
    const append = (s) => {
      size += s.length;
      check(size <= ceiling, 'size');
      chunks.push(s);
    };
    parseXml(parts.get(part), {
      opentag({ local, attributes }) {
        if (word && local === 'p') {
          paragraph = { start: size, first: chunks.length };
          level = undefined;
        }
        if (word && local === 'pStyle') {
          const style = Object.values(attributes).find((a) => a.local === 'val')?.value;
          level = Number(style?.match(/^(?:heading|标题)\s*([1-9])$/i)?.[1]) || undefined;
        }
        if (local === 't') inText = true;
        if (local === 'tab') append('\t');
        if (local === 'br') append('\n');
      },
      text(value) {
        if (inText) append(value);
      },
      cdata(value) {
        if (inText) append(value);
      },
      closetag({ local }) {
        if (local === 't') inText = false;
        if (local === 'p') {
          if (word && paragraph && level && wordHeadings.length < 2001) {
            const raw = chunks.slice(paragraph.first).join('');
            const title = raw.trim();
            if (title)
              wordHeadings.push({
                level,
                title: title.slice(0, 280),
                position: paragraph.start + raw.indexOf(title),
              });
          }
          paragraph = level = undefined;
          append('\n');
        }
      },
    });
    const raw = chunks.join('');
    const content = raw.trim();
    if (word && wordHeadings.length) {
      const leading = raw.indexOf(content);
      for (const h of wordHeadings) h.position -= leading;
    }
    return content;
  });
  return word ? { text: pages[0], format: 'docx', headings: wordHeadings } : paged(pages, 'pptx');
}

function paged(pages, format) {
  const pageStarts = [];
  let cursor = 0;
  const text = pages
    .map((page, i) => {
      pageStarts.push(cursor);
      const chunk = '[' + (i + 1) + ']\n' + page;
      cursor += chunk.length + 2;
      return chunk;
    })
    .join('\n\n');
  const emptyPages = pages.flatMap((s, i) => (s.trim() ? [] : [i + 1]));
  return {
    format,
    pages: pages.length,
    pageStarts,
    emptyPages,
    text: emptyPages.length < pages.length ? text : '',
  };
}

async function pdfOutline(doc) {
  const queue = [...((await doc.getOutline()) ?? [])].reverse();
  const headings = [];
  for (let seen = 0; queue.length && seen < 1000; seen++) {
    const item = queue.pop();
    if (item.items?.length) queue.push(...item.items.slice(0, 1000).reverse());
    if (!item.title || !item.dest) continue;
    try {
      const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
      const i = Number.isInteger(dest?.[0]) ? dest[0] : await doc.getPageIndex(dest[0]);
      if (i >= 0 && i < doc.numPages)
        headings.push({ page: i + 1, title: Array.from(item.title.slice(0, 280)).slice(0, 140).join('') });
    } catch {
      // Broken bookmarks must not make the entire PDF unreadable.
    }
  }
  return headings;
}

async function pdf() {
  check(data.subarray(0, 5).toString() === '%PDF-');
  const { getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(data), {
    isEvalSupported: false,
    useWorkerFetch: false,
    useWasm: false,
    verbosity: 0,
  });
  try {
    check(doc.numPages <= 1000, 'size');
    const pages = [];
    let length = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('');
      length += text.length;
      check(length <= ceiling, 'size');
      pages.push(text.trim());
      page.cleanup();
    }
    return { ...paged(pages, 'pdf'), headings: await pdfOutline(doc).catch(() => []) };
  } finally {
    await doc.loadingTask.destroy();
  }
}

async function render({ page, region }) {
  check(extension === '.pdf', 'preview_format');
  check(data.subarray(0, 5).toString() === '%PDF-');
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  const { PNG } = await import('pngjs');
  const library = await PDFiumLibrary.init();
  let doc;
  try {
    doc = await library.loadDocument(data);
    const pages = doc.getPageCount();
    check(pages <= 1000, 'size');
    check(page >= 1 && page <= pages, 'page');
    const selected = doc.getPage(page - 1);
    const { originalWidth: w, originalHeight: h } = selected.getOriginalSize();
    check(w > 0 && h > 0 && Number.isFinite(w + h), 'render');
    const scale = Math.min(6, 2200 / Math.max(w, h));
    check(Math.min(w, h) * scale >= 1, 'render');
    const bitmap = await selected.render({ scale, render: 'bitmap', colorSpace: 'RGBA' });
    const { x, y, width: dx, height: dy } = region ?? { x: 0, y: 0, width: 100, height: 100 };
    const left = Math.floor((bitmap.width * x) / 100);
    const top = Math.floor((bitmap.height * y) / 100);
    const width = Math.ceil((bitmap.width * (x + dx)) / 100) - left;
    const height = Math.ceil((bitmap.height * (y + dy)) / 100) - top;
    check(width > 0 && height > 0 && width * height <= 5_000_000, 'render');
    const pixels = Buffer.alloc(width * height * 4);
    for (let i = 0; i < height; i++) {
      const begin = ((top + i) * bitmap.width + left) * 4;
      pixels.set(bitmap.data.subarray(begin, begin + width * 4), i * width * 4);
    }
    const png = PNG.sync.write({ width, height, data: pixels });
    return { pages, width, height, png };
  } finally {
    doc?.destroy();
    library.destroy();
  }
}

async function parse() {
  if (extension === '.pdf') return pdf();
  if (['.docx', '.pptx'].includes(extension)) {
    check(data.subarray(0, 4).toString('hex') !== 'd0cf11e0', 'encrypted');
    return office();
  }
  check(textTypes.has(extension), 'unsupported');
  const text = decode(data);
  check(!text.includes('\0'));
  return { text, format: 'text' };
}
try {
  const result = workerData.preview ? await render(workerData.preview) : await parse();
  if (!workerData.preview) check(result.text.length <= ceiling, 'size');
  parentPort.postMessage(result);
} catch (error) {
  const encrypted = error.name === 'PasswordException' || /password required/i.test(error.message);
  parentPort.postMessage({
    failure: encrypted ? 'encrypted' : (error.reason ?? (workerData.preview ? 'render' : 'invalid')),
  });
}
