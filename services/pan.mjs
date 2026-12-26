// Adapted from Dela src/sjtu/pan/main/api.ts, GPL-3.0-or-later. See NOTICE.md.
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
  '交大云盘登录失效，请在具有图形桌面的 dsh 实例中使用「交大账号 → 校园登录」重新连接云盘。';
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
        if (url.hostname === 'jaccount.sjtu.edu.cn') fail(sessionError);
        r = await io.fetch(url);
      }
      if (!r.ok) fail(`云盘下载失败（HTTP ${r.status}）。`);
      return io.save(path.split('/').at(-1), r);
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
      const file = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const unchanged = async () => {
          const now = await file.stat();
          if (
            now.ino !== before.ino ||
            now.dev !== before.dev ||
            now.size !== before.size ||
            now.ctimeMs !== before.ctimeMs
          )
            fail('本机文件已变化，未提交上传。');
        };
        await unchanged();
        const { target, json } = await connect(io);
        const total = Math.max(1, Math.ceil(before.size / partSize));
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
        for (let part = 1; part <= total; part++) {
          if (part > 1 && (part - 1) % 50 === 0)
            upload.parts = (
              await json(target('file', upload.confirmKey, { renew: '' }), 'POST', batch(part))
            ).parts;
          const headers = new Headers(upload.parts[part].headers);
          for (const field of ['cookie', 'cookie2', 'host', 'proxy-authorization', 'content-length'])
            headers.delete(field);
          const offset = (part - 1) * partSize;
          const body = Buffer.alloc(Math.min(partSize, before.size - offset));
          let read = 0;
          while (read < body.length) {
            const { bytesRead } = await file.read(body, read, body.length - read, offset + read);
            if (!bytesRead) fail('本机文件已变化，未提交上传。');
            read += bytesRead;
          }
          destination.search = new URLSearchParams({ uploadId: upload.uploadId, partNumber: String(part) });
          const r = await io.fetch(destination, { method: 'PUT', body, headers });
          await r.body?.cancel();
          if (!r.ok) fail('云盘分块传输失败，未提交上传。');
        }
        await unchanged();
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
