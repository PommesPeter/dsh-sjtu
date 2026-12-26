// Parse untrusted data outside the DSH event loop. No filesystem extraction, external
// references, macros, rendering, or cloud parsing. Only text is returned to the host.
import { parentPort, workerData } from 'node:worker_threads';
import { extname } from 'node:path';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';

const ceiling = 2_000_000;
const data = Buffer.from(workerData.bytes);
const extension = extname(workerData.filename).toLowerCase();
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const textTypes = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.log',
  '.tex',
  '.yaml',
  '.yml',
]);

function check(condition) {
  if (!condition) throw new Error('Invalid format or size');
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
    check(zip.entryCount <= 5000);
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (
        !/^(?:word\/document\.xml|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/slide\d+\.xml|\[Content_Types\]\.xml)$/.test(
          name,
        )
      )
        continue;
      check(!parts.has(name) && !entry.isEncrypted() && entry.uncompressedSize <= remaining);
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        remaining -= chunk.length;
        check(remaining >= 0);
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
  const pages = order.map((part) => {
    const chunks = [];
    let inText = false;
    const append = (s) => {
      size += s.length;
      check(size <= ceiling);
      chunks.push(s);
    };
    parseXml(parts.get(part), {
      opentag({ local }) {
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
        if (local === 'p') append('\n');
      },
    });
    return chunks.join('').trim();
  });
  return word ? { text: pages[0], format: 'docx' } : paged(pages, 'pptx');
}

function paged(pages, format) {
  return {
    format,
    pages: pages.length,
    text: pages.some((s) => s.trim()) ? pages.map((s, i) => '[' + (i + 1) + ']\n' + s).join('\n\n') : '',
  };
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
    check(doc.numPages <= 1000);
    const pages = [];
    let length = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('');
      length += text.length;
      check(length <= ceiling);
      pages.push(text.trim());
      page.cleanup();
    }
    return paged(pages, 'pdf');
  } finally {
    await doc.loadingTask.destroy();
  }
}

async function parse() {
  if (extension === '.pdf') return pdf();
  if (['.docx', '.pptx'].includes(extension)) return office();
  check(textTypes.has(extension));
  const text = decode(data);
  check(!text.includes('\0'));
  return { text, format: 'text' };
}
try {
  const result = await parse();
  check(result.text.length <= ceiling);
  parentPort.postMessage(result);
} catch {
  parentPort.postMessage(null);
}
