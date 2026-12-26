import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { hideCredentials } from './canvas-text.mjs';
import { fileResponse } from './canvas-api.mjs';
import { attachment } from './mail.mjs';
import pan from './pan.mjs';

const panDownload = pan.find((spec) => spec.name === 'sjtu_pan_download');
const fileVersion = (s) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');

export async function downloadSource(file, service, io) {
  const id = basename(file.path);
  const dir = join(io.home, 'downloads');
  if (file.path !== join(dir, id) || !(await lstat(dir)).isDirectory()) return;
  const stat = await lstat(file.path);
  if (!stat.isFile() || stat.nlink !== 1) return;
  return io.refs.issue({
    type: 'download',
    id,
    title: id,
    isFile: true,
    service,
    revision: fileVersion(stat),
  });
}

// IMAP streams must be consumed before the mailbox closes. Reuse the normal
// download paths so their origin checks and UIDVALIDITY validation still apply.
export async function consumeFile(entry, io, consume) {
  let result;
  const save = async (name, response, size) => {
    try {
      io.refs.resolve(entry.ref, true);
      io.checkBinding?.();
      const filename = hideCredentials(basename(name.replaceAll('\\', '/')));
      if (!filename || /[\p{Cc}\p{Cf}:]/u.test(filename)) io.fail('文件名无效。');
      result = await consume(filename, response, size);
      return {};
    } finally {
      if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
    }
  };
  if (entry.type === 'canvas') {
    const { filename, response, size } = await fileResponse(entry.fileId, io);
    await save(filename, response, size);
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

export async function fileBytes(entry, io, maxBytes) {
  return consumeFile(entry, io, async (filename, response, expected) => {
    const tooLarge = () => io.fail('文件超过本次读取的大小限制。');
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
  });
}

export async function parseDocument(entry, io) {
  const { filename, bytes } = await fileBytes(entry, io, 32 * 1024 ** 2);
  io.signal?.throwIfAborted();
  const worker = new Worker(new URL('./document-worker.mjs', import.meta.url), {
    workerData: { filename, bytes },
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192 },
  });
  const stop = () => {
    void worker.terminate();
  };
  const timer = setTimeout(stop, 30000);
  io.signal?.addEventListener('abort', stop, { once: true });
  try {
    const data = await new Promise((resolve) => {
      worker.once('message', resolve);
      worker.once('error', () => resolve(null));
      worker.once('exit', () => resolve(null));
    });
    io.signal?.throwIfAborted();
    if (!data) io.fail('无法解析。请检查格式、加密状态和大小，支持 PDF、DOCX、PPTX 和 UTF-8 文本。');
    if (!data.text.trim()) io.fail('文档中未找到可提取的文字，扫描件需要另行 OCR。');
    return { ...data, title: filename };
  } finally {
    clearTimeout(timer);
    io.signal?.removeEventListener('abort', stop);
    await worker.terminate();
  }
}
