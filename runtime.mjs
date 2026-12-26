import { createRequire } from 'node:module';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, open, unlink, stat } from 'node:fs/promises';
import { CookieJar } from 'tough-cookie';

export class ServiceError extends Error {}
export function fail(message) {
  throw new ServiceError(message);
}
export const home = join(homedir(), '.dsh-sjtu');
const require = createRequire(import.meta.url);

// Keep only a fixed-size wrapping key in the OS store: a full SSO jar can exceed its entry size.
function keyring(account = 'vault-v1') {
  try {
    const { Entry } = require('@napi-rs/keyring');
    return new Entry('dsh-sjtu', account, { linux: { store: 'secret-service' } });
  } catch {
    fail('无法打开系统钥匙串。请解锁系统密钥服务，或改用环境变量。');
  }
}

export function companionVault() {
  return vault(join(home, 'companion'), () => keyring('companion-v1'));
}

export function serverVault(key, dir = home) {
  if (
    typeof key !== 'string' ||
    !key ||
    Buffer.from(key, 'base64').length !== 32 ||
    Buffer.from(key, 'base64').toString('base64') !== key
  )
    fail('服务器模式需要独立托管的 32 字节 Base64 密钥 SJTU_VAULT_KEY。');
  return vault(join(dir, 'web'), () => ({ getPassword: () => key, deletePassword: () => {} }));
}

export function vault(dir = home, entry = keyring) {
  const file = join(dir, 'accounts.bin');
  function key(create) {
    try {
      const store = entry();
      let value = store.getPassword();
      if (!value && create) {
        value = randomBytes(32).toString('base64');
        store.setPassword(value);
      }
      if (!value) fail('找不到钥匙串密钥，请重新登录。');
      return Buffer.from(value, 'base64');
    } catch {
      fail('系统钥匙串不可用或已锁定，请解锁后重试。');
    }
  }
  function read() {
    if (!existsSync(file)) return {};
    const data = readFileSync(file);
    const master = key(false);
    try {
      const decipher = createDecipheriv('aes-256-gcm', master, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
    } catch {
      fail('凭据文件损坏或密钥不匹配，无法读取。');
    }
  }
  function update(fields) {
    const values = { ...read(), ...fields };
    if (Object.hasOwn(fields, 'CAMPUS_JAR') && !fields.CAMPUS_JAR) delete values.CAMPUS_BINDING;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(true), iv);
    const bytes = Buffer.concat([cipher.update(JSON.stringify(values)), cipher.final()]);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(8).toString('hex')}`;
    try {
      writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), bytes]), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  function clear() {
    if (!existsSync(file)) return;
    rmSync(file);
    entry().deletePassword();
  }
  return { read, update, clear };
}

export const groups = {
  canvas: ['CANVAS_TOKEN'],
  jcourse: ['JCOURSE_KEY'],
  shuiyuan: ['SHUIYUAN_KEY', 'SHUIYUAN_CLIENT_ID'],
  mail: ['MAIL_USER', 'MAIL_PASSWORD'],
  campus: ['CAMPUS_JAR'],
};
export function settings(store = vault(), env = process.env) {
  let saved;
  const get = (name) => env[`SJTU_${name}`] || (saved ??= store.read())[name];
  return {
    get,
    account(service) {
      const value = get(groups[service][0]);
      if (!value) return null;
      if (service === 'campus' && !env[`SJTU_${groups.campus[0]}`] && get('CAMPUS_BINDING'))
        return get('CAMPUS_BINDING');
      // Index caches by the credential binding; changing accounts must not expose a prior user's data.
      return createHash('sha256').update(service).update(JSON.stringify(value)).digest('hex');
    },
    secret(name) {
      const service = Object.keys(groups).find((k) => groups[k].includes(name));
      return (
        get(name) ||
        fail(
          `尚未配置 ${service}。请在 dsh Web 的「设置 → 交大账号」或 /sjtu login 面板中授权。请勿把凭据粘贴到对话中。`,
        )
      );
    },
    status() {
      const configured = Object.fromEntries(
        Object.entries(groups).map(([k, fields]) => [k, fields.every((f) => !!get(f))]),
      );
      const campusSites = [];
      if (configured.campus) {
        const jar = CookieJar.deserializeSync(get('CAMPUS_JAR'));
        for (const [site, host] of Object.entries({
          teaching: 'i',
          graduate: 'yjs',
          classroom: 'v',
          pan: 'pan',
        })) {
          if (jar.serializeSync().cookies.some((c) => c.domain === `${host}.sjtu.edu.cn`))
            campusSites.push(site);
        }
      }
      return {
        configured,
        campusSites,
        public: ['jwc'],
        note: '校园统一登录由四个站点共用，按需建立站点会话。当前状态仅反映本地配置，实际权限以学校为准。',
      };
    },
  };
}

export function isCampus(host) {
  return host === 'sjtu.edu.cn' || host.endsWith('.sjtu.edu.cn');
}

export function browserJar(cookies) {
  const jar = new CookieJar();
  for (const c of cookies) {
    const host = c.domain.replace(/^\./, '');
    if (!isCampus(host)) continue;
    const parts = [`${c.name}=${c.value}`, `Path=${c.path || '/'}`];
    if (c.domain.startsWith('.')) parts.push(`Domain=${host}`);
    if (c.secure) parts.push('Secure');
    if (c.httpOnly) parts.push('HttpOnly');
    if (['Lax', 'Strict', 'None'].includes(c.sameSite)) parts.push(`SameSite=${c.sameSite}`);
    if (c.expires > 0) parts.push(`Expires=${new Date(c.expires * 1000).toUTCString()}`);
    jar.setCookieSync(parts.join('; '), `https://${host}${c.path || '/'}`);
  }
  return jar;
}

export async function saveDownload(dir, filename, response, signal, expectedBytes, video = false) {
  const downloads = join(dir, 'downloads');
  await mkdir(downloads, { recursive: true, mode: 0o700 });
  return saveFile(downloads, filename, response, signal, expectedBytes, video);
}

async function saveFile(directory, filename, response, signal, expectedBytes, video = false) {
  if (!response.ok || !response.body) fail('下载接口未返回文件。');
  const name = String(filename)
    .split(/[\\/]/)
    .pop()
    .replace(/[\x00-\x1f<>:"|?*\u202a-\u202e]/g, '_')
    .replace(/[. ]+$/, '');
  if (!name || name.startsWith('.') || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))
    fail('文件名无效。');
  const path = join(directory, name);
  const handle = await open(path, 'wx', 0o600).catch((err) =>
    fail(err.code === 'EEXIST' ? '同名文件已存在，请先移走原文件。' : '无法创建下载文件。'),
  );
  let bytes = 0;
  try {
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      bytes += chunk.length;
      if (bytes > (video ? 4096 : 512) * 1024 ** 2)
        fail(`单文件超过 ${video ? '4 GiB' : '512 MiB'}，请在官网直接下载。`);
      await handle.writeFile(chunk);
    }
    signal.throwIfAborted();
    if (typeof expectedBytes === 'number' && bytes !== expectedBytes) fail('下载不完整，请重试。');
    await handle.close();
    return { path, bytes };
  } catch (err) {
    await handle.close();
    await unlink(path);
    throw err;
  }
}

export async function sendCampus(jar, request, url, init, save) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', jar.getCookieStringSync(url.href));
  const response = await request(url, { ...init, headers, redirect: 'manual' });
  const changes = response.headers.getSetCookie();
  for (const item of changes) jar.setCookieSync(item, url.href, { ignoreError: true });
  if (changes.length) save?.();
  return response;
}

export function createIO(signal, config = settings(), dir = home, transport = globalThis.fetch) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  async function request(input, init = {}) {
    const url = new URL(input);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (init.redirect && !['manual', 'error'].includes(init.redirect))
    )
      fail('拒绝不安全的请求或自动重定向。');
    const timeout = url.origin === 'https://live.sjtu.edu.cn' ? 30 * 60_000 : 120_000;
    const combined = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeout),
      ...(init.signal ? [init.signal] : []),
    ]);
    combined.throwIfAborted();
    return transport(url, { ...init, redirect: init.redirect ?? 'error', signal: combined });
  }
  let jar;
  async function campus(input, init = {}) {
    const url = new URL(input);
    if (!isCampus(url.hostname) || url.port) fail('校园登录跳转超出交大域名。');
    if (config.campus) return config.campus(url, init, request, signal);
    jar ??= config.jar ?? CookieJar.deserializeSync(config.secret('CAMPUS_JAR'));
    return sendCampus(jar, request, url, init);
  }
  return {
    home: dir,
    signal,
    fail,
    fetch: request,
    campus,
    secret: config.secret,
    status: config.status,
    account: config.account,
    async exportFile(directory, filename, response, expectedBytes) {
      if (!isAbsolute(directory) || !(await stat(directory).catch(() => null))?.isDirectory())
        fail('请选择已有的绝对目录。');
      return saveFile(directory, filename, response, signal, expectedBytes);
    },
    save: (filename, response, expectedBytes) =>
      saveDownload(
        dir,
        filename,
        response,
        signal,
        expectedBytes,
        response.url.startsWith('https://live.sjtu.edu.cn/'),
      ),
  };
}
