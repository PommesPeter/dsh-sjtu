// Adapted from Dela src/sjtu/pan/main/api.ts, GPL-3.0-or-later. See NOTICE.md.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { fail } from '../runtime.mjs';

const origin = 'https://pan.sjtu.edu.cn';
export const panLogin = `${origin}/user/v1/sign-in/sso-login-redirect/xpw8ou8y?auto_redirect=true&from=web&custom_state=4ycSqbzfqM9mPuzOKmvTUQ%25253D%25253D`;
const partSize = 4 * 1024 ** 2;
const id = z.string().min(1);
const spaceSchema = z.object({ libraryId: id, spaceId: id, accessToken: id });
const fileSchema = z.object({
  name: id,
  type: z.enum(['dir', 'file']),
  modificationTime: z.string().nullish(),
  size: z.coerce.number().nullish(),
});
const sessionError =
  '云盘未能使用校园单点登录，请检查云盘权限；如学校会话已过期，请重新进行校园统一登录。';
function segments(path) {
  const parts = path.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || /[\\\x00-\x1f]/.test(s)))
    fail('请使用云盘根目录下的相对路径，不含空段或 ..。');
  return parts.map(encodeURIComponent).join('/');
}

async function connect(io) {
  let url = new URL(panLogin);
  let code;
  for (let hop = 0; hop < 12; hop++) {
    const r = await io.campus(url);
    await r.body?.cancel();
    const next = r.headers.get('location');
    if (!next || r.status < 300 || r.status >= 400) break;
    url = new URL(next, url);
    if (url.origin === origin && (code = url.searchParams.get('code'))) break;
  }
  if (!code) fail(sessionError);
  async function json(url, method = 'GET', body) {
    const r = await io.campus(url, {
      method,
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (r.status === 401 || r.status === 403) fail(sessionError);
    if (r.status === 409) fail('云盘已有同名项目，未覆盖。');
    if (!r.ok) fail(`云盘请求失败（HTTP ${r.status}）。`);
    const text = await r.text();
    const data = text ? JSON.parse(text) : {};
    if (data.status != null && Number(data.status) !== 0) fail('云盘拒绝操作，请核对目录、文件和权限。');
    return data;
  }
  const verify = new URL('/user/v1/sign-in/verify-account-login/xpw8ou8y', origin);
  verify.search = new URLSearchParams({ device_id: 'Chrome 116.0.0.0', type: 'sso', credential: code });
  const { userToken } = z.object({ userToken: id }).parse(await json(verify, 'POST'));
  const personal = new URL('/user/v1/space/1/personal', origin);
  personal.searchParams.set('user_token', userToken);
  const space = spaceSchema.parse(await json(personal, 'POST'));
  const root = [space.libraryId, space.spaceId].map(segments).join('/');
  function target(kind, path, params = {}) {
    const url = new URL(`/api/v1/${kind}/${root}/${path ? segments(path) : ''}`, origin);
    url.search = new URLSearchParams({ ...params, access_token: space.accessToken });
    return url;
  }
  return { target, json };
}

function sameFileIdentity(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.mode === b.mode &&
    a.nlink === b.nlink
  );
}

async function hashOpenFile(file, size, signal) {
  const digest = createHash('sha256');
  const buf = Buffer.alloc(Math.min(64 * 1024, Math.max(1, size)));
  let pos = 0;
  while (pos < size) {
    signal?.throwIfAborted();
    const { bytesRead } = await file.read(buf, 0, Math.min(buf.length, size - pos), pos);
    if (!bytesRead) fail('本机文件已变化，未提交上传。');
    digest.update(buf.subarray(0, bytesRead));
    pos += bytesRead;
  }
  return digest.digest('hex');
}

export async function captureUploadSnapshot(filename, homeDir, signal) {
  signal?.throwIfAborted();
  if (!filename || filename.startsWith('.') || /[\\/:\x00-\x1f]/.test(filename))
    fail('只能上传下载目录中的普通文件。');
  const source = join(homeDir, 'downloads', filename);
  const before = await lstat(source).catch(() => fail('下载目录中没有这个文件。'));
  if (!before.isFile() || before.nlink !== 1 || before.size > 512 * 1024 ** 2)
    fail('只支持不超过 512 MiB 的普通文件。');
  const file = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const startStat = await file.stat();
    if (!sameFileIdentity(startStat, before))
      fail('本机文件已变化，未提交上传。');
    const overall = createHash('sha256');
    const partHashes = [];
    const totalParts = Math.max(1, Math.ceil(startStat.size / partSize));
    const buf = Buffer.alloc(Math.min(64 * 1024, Math.max(1, startStat.size)));
    let pos = 0;
    for (let part = 1; part <= totalParts; part++) {
      const partHash = createHash('sha256');
      const partEnd = Math.min(startStat.size, part * partSize);
      while (pos < partEnd) {
        signal?.throwIfAborted();
        const { bytesRead } = await file.read(buf, 0, Math.min(buf.length, partEnd - pos), pos);
        if (!bytesRead) fail('本机文件已变化，未提交上传。');
        const chunk = buf.subarray(0, bytesRead);
        overall.update(chunk);
        partHash.update(chunk);
        pos += bytesRead;
        if (pos > 512 * 1024 ** 2) fail('只支持不超过 512 MiB 的普通文件。');
      }
      partHashes.push(partHash.digest('hex'));
    }
    const endStat = await file.stat();
    if (!sameFileIdentity(endStat, startStat))
      fail('本机文件已变化，未提交上传。');
    return {
      exists: true,
      filename,
      source,
      dev: endStat.dev,
      ino: endStat.ino,
      size: endStat.size,
      mtimeMs: endStat.mtimeMs,
      ctimeMs: endStat.ctimeMs,
      mode: endStat.mode,
      nlink: endStat.nlink,
      sha256: overall.digest('hex'),
      partHashes,
    };
  } finally {
    await file.close();
  }
}

export async function verifyUploadMetadata(snapshot, signal) {
  if (!snapshot?.exists) return false;
  signal?.throwIfAborted();
  const current = await lstat(snapshot.source).catch(() => null);
  if (!current || !current.isFile() || current.nlink !== 1 || current.size > 512 * 1024 ** 2) {
    return false;
  }
  if (!sameFileIdentity(current, snapshot)) {
    return false;
  }
  if (current.ctimeMs === snapshot.ctimeMs) {
    return true;
  }
  // macOS may bump ctimeMs (e.g. extended attributes) without modifying file content.
  // Re-verify using the approved streaming SHA-256 hash when only ctimeMs changed.
  const file = await open(snapshot.source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    () => null,
  );
  if (!file) return false;
  try {
    const startStat = await file.stat();
    if (!sameFileIdentity(startStat, snapshot)) return false;
    const actualSha256 = await hashOpenFile(file, startStat.size, signal);
    const endStat = await file.stat();
    if (!sameFileIdentity(endStat, snapshot)) return false;
    return actualSha256 === snapshot.sha256;
  } catch (err) {
    if (signal?.aborted) throw err;
    return false;
  } finally {
    await file.close();
  }
}

function isLoginHtml(filename, text) {
  const lower = text.toLowerCase();
  if (
    lower.includes('jaccount.sjtu.edu.cn/jaccount') ||
    lower.includes('jaccount.sjtu.edu.cn/oauth2') ||
    lower.includes('pan.sjtu.edu.cn/user/v1/sign-in') ||
    /<title>[^<]*(?:上海交通大学统一身份认证|jaccount|统一身份认证)/i.test(text) ||
    /action=["'][^"']*(?:jaccount|jalogin|sso-login)/i.test(text)
  ) {
    return true;
  }
  if (!/\.(?:html?|xhtml)$/i.test(filename)) {
    if (/<form\b/i.test(text) && /type=["']?password\b/i.test(text)) return true;
  }
  return false;
}

async function validateDownloadResponse(r, filename) {
  if (r.status !== 200) {
    await r.body?.cancel();
    fail(`云盘下载失败（HTTP ${r.status}）。`);
  }
  let expected;
  if (!r.headers.has('content-encoding') && r.headers.has('content-length')) {
    const rawLen = r.headers.get('content-length').trim();
    if (!/^\d+$/.test(rawLen)) {
      await r.body?.cancel();
      fail('云盘返回了无效的文件长度。');
    }
    expected = Number(rawLen);
  }
  const contentType = r.headers.get('content-type') || '';
  if (!r.body) {
    if (expected !== undefined && expected !== 0) fail('下载不完整，请重试。');
    return { response: new Response(new Uint8Array(0), { status: 200, headers: r.headers }), expected: 0 };
  }
  if (!/(?:text\/html|application\/xhtml\+xml)/i.test(contentType)) {
    return { response: r, expected };
  }
  const reader = r.body.getReader();
  const prefix = [];
  let totalPrefix = 0;
  let done = false;
  while (totalPrefix < 16384 && !done) {
    const chunk = await reader.read();
    if (chunk.done) {
      done = true;
      break;
    }
    if (chunk.value?.byteLength) {
      prefix.push(chunk.value);
      totalPrefix += chunk.value.byteLength;
    }
  }
  const combined = Buffer.concat(prefix);
  if (isLoginHtml(filename, combined.toString('utf8'))) {
    await reader.cancel().catch(() => {});
    fail(sessionError);
  }
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of prefix) controller.enqueue(chunk);
      if (done) controller.close();
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { response: new Response(stream, { status: 200, headers: r.headers }), expected };
}

export async function verifyPan(io) {
  await connect(io);
}

const requiredPath = {
  type: 'string',
  required: true,
  description: '交大个人云盘内的相对路径，如 Dela/projects/report.pdf',
};
export default [
  {
    name: 'sjtu_pan_list',
    description: '分页列出交大个人云盘目录，省略 path 查看根目录；Dela 项目位于 Dela/projects。',
    parameters: {
      path: { type: 'string', description: '相对目录路径，如 Dela/projects，省略时列出根目录' },
      page: { type: 'number', description: '从 1 开始' },
    },
    async run({ path = '', page = 1 }, io) {
      if (!Number.isSafeInteger(page) || page < 1) fail('页码应为正整数。');
      if (path) segments(path);
      const { target, json } = await connect(io);
      const data = await json(
        target('directory', path, {
          page: String(page),
          page_size: '100',
          order_by: 'name',
          order_by_type: 'asc',
        }),
      );
      const files = z.array(fileSchema).parse(data.contents);
      return {
        path,
        files,
        nextPage: files.length === 100 && !(page * 100 >= Number(data.totalNum)) ? page + 1 : null,
      };
    },
  },
  {
    name: 'sjtu_pan_download',
    description: '按路径下载个人交大云盘单个文件到本机插件下载目录，不覆盖已有文件。',
    parameters: { path: requiredPath },
    async run({ path }, io) {
      segments(path);
      const { target } = await connect(io);
      let r = await io.campus(target('file', path));
      if (r.status >= 300 && r.status < 400 && r.headers.has('location')) {
        await r.body?.cancel();
        const url = new URL(r.headers.get('location'), origin);
        if (
          url.hostname === 'jaccount.sjtu.edu.cn' ||
          url.pathname.includes('/jaccount/') ||
          url.pathname.includes('/user/v1/sign-in/')
        )
          fail(sessionError);
        r = await io.fetch(url);
      }
      const filename = path.split('/').at(-1);
      const checked = await validateDownloadResponse(r, filename);
      return io.save(filename, checked.response, checked.expected);
    },
  },
];

export const changes = [
  {
    name: 'sjtu_pan_mkdir',
    description: '在交大个人云盘创建目录。',
    parameters: { path: requiredPath },
    async run({ path }, io) {
      segments(path);
      const { target, json } = await connect(io);
      await json(target('directory', path, { conflict_resolution_strategy: 'ask' }), 'PUT');
      return { created: path };
    },
  },
  {
    name: 'sjtu_pan_upload',
    description: '上传本机 ~/.dsh-sjtu/downloads 中一个文件到交大个人云盘；目标路径含文件名，不覆盖。',
    parameters: {
      filename: { type: 'string', required: true, description: '仅文件名，不含目录' },
      path: requiredPath,
    },
    async run({ filename, path }, io) {
      segments(path);
      if (!filename || filename.startsWith('.') || /[\\/:\x00-\x1f]/.test(filename))
        fail('只能上传下载目录中的普通文件。');
      const source = join(io.home, 'downloads', filename);
      const before = await lstat(source).catch(() => fail('下载目录中没有这个文件。'));
      if (!before.isFile() || before.nlink !== 1 || before.size > 512 * 1024 ** 2)
        fail('只支持不超过 512 MiB 的普通文件。');
      const snap = io.uploadSnapshot;
      const expectedSha256 = snap?.exists ? snap.sha256 : null;
      const file = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const unchanged = async () => {
          const now = await file.stat();
          if (
            !sameFileIdentity(now, before) ||
            (snap?.exists && !sameFileIdentity(now, snap))
          )
            fail('本机文件已变化，未提交上传。');
        };
        await unchanged();
        const total = Math.max(1, Math.ceil(before.size / partSize));
        const readVerifiedPart = async (part) => {
          io.signal?.throwIfAborted();
          const offset = (part - 1) * partSize;
          const length = Math.min(partSize, before.size - offset);
          if (offset + length > 512 * 1024 ** 2) fail('只支持不超过 512 MiB 的普通文件。');
          const body = Buffer.alloc(length);
          let read = 0;
          while (read < body.length) {
            io.signal?.throwIfAborted();
            const { bytesRead } = await file.read(body, read, body.length - read, offset + read);
            if (!bytesRead) fail('本机文件已变化，未提交上传。');
            read += bytesRead;
          }
          await unchanged();
          const expectedPartHash = snap?.partHashes?.[part - 1];
          if (expectedPartHash && createHash('sha256').update(body).digest('hex') !== expectedPartHash) {
            fail('本机文件已变化，未提交上传。');
          }
          return body;
        };
        // Read & verify part 1 BEFORE opening network session so tampered files trigger 0 requests.
        const firstPartBody = await readVerifiedPart(1);
        const { target, json } = await connect(io);
        const batch = (start) => ({
          partNumberRange: Array.from({ length: Math.min(50, total - start + 1) }, (_, i) => i + start),
        });
        const strategy = { conflict_resolution_strategy: 'ask' };
        const upload = z
          .object({
            confirmKey: id,
            domain: id,
            path: id,
            uploadId: id,
            parts: z.record(id, z.object({ headers: z.record(id, z.string()) })),
          })
          .parse(await json(target('file', path, { multipart: '', ...strategy }), 'POST', batch(1)));
        const destination = new URL(`https://${upload.domain}${upload.path}`);
        if (destination.host !== upload.domain || !upload.path.startsWith('/')) fail('云盘分块地址无效。');
        const transmittedHash = createHash('sha256');
        for (let part = 1; part <= total; part++) {
          io.signal?.throwIfAborted();
          if (part > 1 && (part - 1) % 50 === 0)
            upload.parts = (
              await json(target('file', upload.confirmKey, { renew: '' }), 'POST', batch(part))
            ).parts;
          const headers = new Headers(upload.parts[part].headers);
          for (const field of ['cookie', 'cookie2', 'host', 'proxy-authorization', 'content-length'])
            headers.delete(field);
          const body = part === 1 ? firstPartBody : await readVerifiedPart(part);
          transmittedHash.update(body);
          destination.search = new URLSearchParams({ uploadId: upload.uploadId, partNumber: String(part) });
          const r = await io.fetch(destination, { method: 'PUT', body, headers });
          await r.body?.cancel();
          if (!r.ok) fail('云盘分块传输失败，未提交上传。');
        }
        io.signal?.throwIfAborted();
        await unchanged();
        if (expectedSha256 && transmittedHash.digest('hex') !== expectedSha256) {
          fail('本机文件已变化，未提交上传。');
        }
        await json(target('file', upload.confirmKey, { confirm: '', ...strategy }), 'POST', {
          localModificationTime: before.mtime.toISOString(),
        });
        return { uploaded: path, bytes: before.size };
      } finally {
        await file.close();
      }
    },
  },
];
