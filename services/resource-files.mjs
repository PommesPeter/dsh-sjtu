import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { documentJob } from './document-queue.mjs';
import { supportedDocument } from './document-formats.mjs';
import { Worker } from 'node:worker_threads';
import { hideCredentials } from './canvas-text.mjs';
import { fileResponse } from './canvas-api.mjs';
import { attachment } from './mail.mjs';
import pan from './pan.mjs';

const panDownload = pan.find((spec) => spec.name === 'sjtu_pan_download');
// On macOS, extended attributes can change ctime without changing file contents.
// Verify the actual stream against the digest recorded during the original save.
const fileVersion = (s) => [s.dev, s.ino, s.size, s.mtimeMs].join(':');

export async function downloadSource(file, service, io, details = {}) {
  const id = basename(file.path);
  const dir = join(io.home, 'downloads');
  if (file.path !== join(dir, id) || !(await lstat(dir)).isDirectory()) return;
  const stat = await lstat(file.path);
  if (!stat.isFile() || stat.nlink !== 1) return;
  return io.refs.issue({
    ...details,
    type: 'download',
    id,
    title: id,
    isFile: true,
    service,
    revision: fileVersion(stat),
    digest: io.savedDigest?.(file.path),
  });
}

// IMAP streams must be consumed before the mailbox closes. Reuse the normal
// download paths so their origin checks and UIDVALIDITY validation still apply.
export async function consumeFile(entry, io, consume, preflight) {
  let result;
  const save = async (name, response, size) => {
    try {
      io.refs.resolve(entry.ref, true);
      io.checkBinding?.();
      const filename = hideCredentials(basename(name.replaceAll('\\', '/')));
      if (!filename || /[\p{Cc}\p{Cf}:]/u.test(filename)) io.fail('文件名无效。');
      if (!response.ok || response.status === 206 || !response.body) io.fail('文件下载不完整。');
      const hash = createHash('sha256');
      let bytes = 0;
      const checked = response.body.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            io.signal?.throwIfAborted();
            bytes += chunk.length;
            hash.update(chunk);
            controller.enqueue(chunk);
          },
          flush() {
            if (typeof size === 'number' && size !== bytes) io.fail('文件下载不完整，请重试。');
            io.checkBinding?.();
            io.refs.confirmFile(entry.ref, null, hash.digest('hex'));
          },
        }),
      );
      try {
        result = await consume(filename, new Response(checked, { headers: response.headers }), size);
      } finally {
        if (!checked.locked) await checked.cancel().catch(() => {});
      }
      return {};
    } finally {
      if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
    }
  };
  if (entry.type === 'canvas') {
    const { filename, response, size } = await fileResponse(entry.fileId, io, {
      ref: entry.ref, courseScope: entry.courseScope, preflight,
    });
    await save(filename, response, size ?? entry.stamp?.bytes);
  } else if (entry.type === 'attachment') {
    await attachment(entry.message, { ...io, save });
  } else if (entry.type === 'pan') {
    await panDownload.run({ path: entry.id }, { ...io, save });
  } else if (entry.type === 'download') {
    const dir = join(io.home, 'downloads');
    if (!(await lstat(dir)).isDirectory()) io.fail('下载目录无效。');
    const file = await open(
      join(dir, entry.id),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch(() => io.fail('本地文件已不可用，请重新下载。'));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || fileVersion(stat) !== entry.revision)
        io.fail('本地文件已更改，请重新下载。');
      await save(entry.id, new Response(file.createReadStream({ autoClose: false })), stat.size);
    } finally {
      await file.close();
    }
  } else io.fail('需要文件引用。');
  return result;
}

export async function fileBytes(entry, io, maxBytes, documentsOnly = false) {
  const tooLarge = () => io.fail('文件超过本次读取的大小限制。', 'SJTU_RESOURCE_TOO_LARGE');
  return consumeFile(entry, io, async (filename, response, expected) => {
    if (expected > maxBytes || Number(response.headers.get('content-length')) > maxBytes) tooLarge();
    if (!response.ok || response.status === 206 || !response.body) io.fail('文件下载不完整。');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      io.signal?.throwIfAborted();
      size += chunk.length;
      if (size > maxBytes) tooLarge();
      chunks.push(chunk);
    }
    if (typeof expected === 'number' && size !== expected) io.fail('文件下载不完整。');
    return { filename, bytes: Buffer.concat(chunks) };
  }, (meta) => {
    if (meta.size > maxBytes) tooLarge();
    if (documentsOnly && !supportedDocument(meta.display_name || meta.filename || ''))
      io.fail(failures.unsupported, 'SJTU_DOCUMENT_UNSUPPORTED');
  });
}

const failures = {
  encrypted: '无法解析加密或受密码保护的文档，请使用未加密的副本。',
  unsupported: '无法解析此格式，支持 PDF、DOCX、PPTX 和 UTF-8 文本。',
  preview_format: '图片和 OCR 只支持 PDF。其他格式请用 read_document 提取文字。',
  size: '文档超出解析上限，请拆分后再试（最多 1000 页、200 万字符）。',
  invalid: '无法解析文档，请核对文件是否完整，以及文件内容和扩展名是否一致。',
  timeout: '文档解析超时，请拆分文件后重试。',
  page: '指定页超出文档范围，页码从 1 开始。',
  render: '页面渲染失败，请检查 PDF 是否损坏或加密。',
  worker: '本机文档处理进程未能完成任务，请检查插件依赖和可用内存。',
};

export function parseDocument(entry, io) {
  return documentJob(io, () => runWorker(entry, io));
}

export async function runWorker(entry, io, preview) {
  const { filename, bytes } = await fileBytes(entry, io, 32 * 1024 ** 2, true);
  io.signal?.throwIfAborted();
  // Transfer a dedicated ArrayBuffer, never the pooled backing of a Node Buffer.
  const buffer = Uint8Array.from(bytes);
  const worker = new Worker(new URL('./document-worker.mjs', import.meta.url), {
    workerData: { filename, bytes: buffer, preview },
    transferList: [buffer.buffer],
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192 },
  });
  let timedOut = false;
  const stop = () => {
    void worker.terminate();
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, 30000);
  io.signal?.addEventListener('abort', stop, { once: true });
  try {
    const data = await new Promise((resolve) => {
      worker.once('message', resolve);
      worker.once('error', () => resolve(null));
      worker.once('exit', () => resolve(null));
    });
    io.signal?.throwIfAborted();
    io.refs.resolve(entry.ref, true);
    if (!data || data.failure) {
      const kind = timedOut
        ? 'timeout'
        : !data
          ? 'worker'
          : Object.hasOwn(failures, data.failure)
            ? data.failure
            : 'invalid';
      io.fail(failures[kind], 'SJTU_DOCUMENT_' + kind.toUpperCase());
    }
    if (!preview && !data.text.trim())
      io.fail(
        data.format === 'pdf'
          ? '未找到可提取的文字。扫描版 PDF 可用 ocr_document 识别指定页。'
          : '未找到可提取的文字，请核对文件内容。',
        'SJTU_DOCUMENT_NO_TEXT',
      );
    return { ...data, title: filename };
  } finally {
    clearTimeout(timer);
    io.signal?.removeEventListener('abort', stop);
    await worker.terminate();
  }
}
