import { createRequire } from 'node:module';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, open, unlink, stat } from 'node:fs/promises';
import { CookieJar } from 'tough-cookie';

export class ServiceError extends Error {
  constructor(message, code = 'SJTU_SERVICE') {
    super(message);
    this.code = code;
  }
}
export function fail(message, code) {
  throw new ServiceError(message, code);
}
export const home = join(homedir(), '.dsh-sjtu');
const require = createRequire(import.meta.url);

// Keep only a fixed-size wrapping key in the OS store: a full SSO jar can exceed its entry size.
function keyring() {
  try {
    const { Entry } = require('@napi-rs/keyring');
    return new Entry('dsh-sjtu', 'vault-v1', { linux: { store: 'secret-service' } });
  } catch {
    fail('无法打开系统钥匙串。请解锁系统密钥服务，或改用环境变量。');
  }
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

const LOCK_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));
const LOCK_TIMEOUT_MS = 1500;
const LOCK_STALE_MS = 30_000;
const GEN_KEY = '__generations__';

function sleepSync(ms) {
  Atomics.wait(LOCK_WAIT_BUF, 0, 0, Math.max(1, ms));
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function parseLockMeta(lockFile) {
  try {
    const meta = JSON.parse(readFileSync(lockFile, 'utf8'));
    return Number.isSafeInteger(meta?.pid) && meta.pid > 0 ? meta : null;
  } catch {
    return null;
  }
}

function tryBreakStaleLock(lockFile) {
  let st;
  try {
    st = statSync(lockFile);
  } catch {
    return false;
  }
  const meta = parseLockMeta(lockFile);
  const pid = meta?.pid ?? null;
  // Never steal a lock held by a live process, even if it has lived past LOCK_STALE_MS.
  if (pid !== null && isProcessAlive(pid)) return false;
  const dead = pid !== null && !isProcessAlive(pid);
  const expiredUnparseable = pid === null && Date.now() - st.mtimeMs >= LOCK_STALE_MS;
  if (!dead && !expiredUnparseable) return false;

  const stalePath = `${lockFile}.stale-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    const latest = statSync(lockFile);
    if (latest.ino !== st.ino || latest.mtimeMs !== st.mtimeMs) return false;
    renameSync(lockFile, stalePath);
  } catch {
    return false;
  }
  try {
    const renamedMeta = parseLockMeta(stalePath);
    if (renamedMeta?.pid && isProcessAlive(renamedMeta.pid)) {
      if (!existsSync(lockFile)) {
        try {
          renameSync(stalePath, lockFile);
        } catch {
          rmSync(stalePath, { force: true });
        }
      } else {
        rmSync(stalePath, { force: true });
      }
      return false;
    }
    rmSync(stalePath, { force: true });
    return true;
  } catch {
    rmSync(stalePath, { force: true });
    return false;
  }
}

function withVaultLock(dir, fn) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockFile = join(dir, 'accounts.lock');
  const token = JSON.stringify({ pid: process.pid, nonce: randomBytes(12).toString('hex') });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let waitMs = 2;
  for (;;) {
    let fd;
    try {
      fd = openSync(lockFile, 'wx', 0o600);
    } catch (err) {
      if (err?.code !== 'EEXIST') fail('无法锁定凭据文件，请检查目录权限。');
      if (tryBreakStaleLock(lockFile)) continue;
      const remaining = deadline - Date.now();
      if (remaining <= 0) fail('凭据文件正被其他进程占用，请稍后重试。');
      sleepSync(Math.min(waitMs, remaining));
      waitMs = waitMs < 5 ? 5 : Math.min(15, waitMs + 5);
      continue;
    }
    try {
      writeFileSync(fd, token, 'utf8');
    } catch (err) {
      try {
        closeSync(fd);
      } catch {}
      rmSync(lockFile, { force: true });
      throw err;
    }
    closeSync(fd);
    break;
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(lockFile, 'utf8') === token) rmSync(lockFile, { force: true });
    } catch {
      // Lock file already removed externally.
    }
  }
}

function sanitizeGenerations(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (Object.hasOwn(groups, key) && typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

function stripGenerations(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = { ...raw };
  delete out[GEN_KEY];
  return out;
}

function nextGenerations(currentRaw, fields) {
  const gens = sanitizeGenerations(currentRaw?.[GEN_KEY]);
  for (const [svc, svcFields] of Object.entries(groups)) {
    if (!svcFields.some((f) => Object.hasOwn(fields, f))) continue;
    // Same-identity campus cookie refreshes must not invalidate pending approvals.
    if (
      svc === 'campus' &&
      fields.CAMPUS_JAR &&
      currentRaw?.CAMPUS_BINDING &&
      fields.CAMPUS_BINDING === currentRaw.CAMPUS_BINDING
    ) {
      continue;
    }
    gens[svc] = randomUUID();
  }
  return gens;
}

// Shared async task with independent per-waiter AbortSignal cancellation.
// Only aborts the underlying work when parentSignal aborts or the LAST waiter cancels.
export function startSharedTask(fn, parentSignal) {
  const controller = new AbortController();
  let waiters = 0;
  let settled = false;
  let onParentAbort;
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason);
    else {
      onParentAbort = () => controller.abort(parentSignal.reason);
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  let promise;
  try {
    promise = Promise.resolve().then(() => fn(controller.signal));
  } catch (err) {
    promise = Promise.reject(err);
  }
  const done = () => {
    settled = true;
    if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
  };
  promise.then(done, done);

  return {
    controller,
    abort(reason) {
      if (!settled && !controller.signal.aborted) controller.abort(reason);
    },
    // Non-counting completion hook so internal cleanup never acts as an active waiter.
    onSettled(cb) {
      promise.then(cb, cb);
    },
    join(waiterSignal) {
      if (waiterSignal?.aborted) {
        return Promise.reject(waiterSignal.reason ?? new DOMException('Aborted', 'AbortError'));
      }
      if (controller.signal.aborted) {
        return Promise.reject(controller.signal.reason ?? new DOMException('Aborted', 'AbortError'));
      }
      waiters += 1;
      return new Promise((resolve, reject) => {
        let finished = false;
        const release = () => {
          if (finished) return false;
          finished = true;
          waiters -= 1;
          if (waiterSignal) waiterSignal.removeEventListener('abort', onWaiterAbort);
          controller.signal.removeEventListener('abort', onTaskAbort);
          return true;
        };
        const onWaiterAbort = () => {
          if (!release()) return;
          if (waiters === 0 && !settled && !controller.signal.aborted) {
            controller.abort(waiterSignal.reason);
          }
          reject(waiterSignal.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        const onTaskAbort = () => {
          if (!release()) return;
          reject(controller.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        if (waiterSignal) waiterSignal.addEventListener('abort', onWaiterAbort, { once: true });
        controller.signal.addEventListener('abort', onTaskAbort, { once: true });
        promise.then(
          (value) => {
            if (release()) resolve(value);
          },
          (error) => {
            if (release()) reject(error);
          },
        );
      });
    },
  };
}

export function memoryStore() {
  let values = {};
  let gens = {};
  return {
    read: () => ({ ...values }),
    generations: () => ({ ...gens }),
    update: (fieldsOrFn) => {
      const currentRaw = { ...values, [GEN_KEY]: { ...gens } };
      const fields = typeof fieldsOrFn === 'function' ? fieldsOrFn({ ...values }) : fieldsOrFn;
      if (!fields || typeof fields !== 'object') return false;
      gens = nextGenerations(currentRaw, fields);
      values = { ...values, ...fields };
      if (Object.hasOwn(fields, 'CAMPUS_JAR') && !fields.CAMPUS_JAR) delete values.CAMPUS_BINDING;
      return true;
    },
    clear: () => {
      values = {};
      gens = {};
    },
  };
}

export function resolveStore(
  env = process.env,
  { allowMemory = true, dir = home, entry = keyring, vaultKey } = {},
) {
  const storage = env.SJTU_WEB_STORE || 'keyring';
  if (!['memory', 'server', 'keyring'].includes(storage)) fail('不支持的凭据存储模式。');
  if (storage === 'memory') {
    if (!allowMemory) {
      fail(
        'SJTU_WEB_STORE=memory 仅保存在 Web/Desktop 运行进程内存中，CLI 跨进程不可见；不会读写系统钥匙串。请改用 keyring 或 server 模式。',
      );
    }
    return { storage, store: memoryStore() };
  }
  if (storage === 'server') {
    return { storage, store: serverVault(vaultKey ?? env.SJTU_VAULT_KEY, dir) };
  }
  return { storage, store: vault(dir, entry) };
}

export function vault(dir = home, entry = keyring) {
  const file = join(dir, 'accounts.bin');
  let cachedKey;
  function loadKey(create, { fresh = false } = {}) {
    if (!fresh && cachedKey) return { master: cachedKey, fromCache: true };
    try {
      const store = entry();
      let value = store.getPassword();
      if (!value && create) {
        value = randomBytes(32).toString('base64');
        store.setPassword(value);
      }
      if (!value) fail('找不到钥匙串密钥，请重新登录。');
      const buf = Buffer.from(value, 'base64');
      if (buf.length !== 32) fail('钥匙串密钥格式无效，请重新登录。');
      cachedKey = buf;
      return { master: cachedKey, fromCache: false };
    } catch (err) {
      if (err instanceof ServiceError) throw err;
      fail('系统钥匙串不可用或已锁定，请解锁后重试。');
    }
  }
  function decrypt(data, master) {
    const decipher = createDecipheriv('aes-256-gcm', master, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
  }
  function readFileIfExists() {
    if (!existsSync(file)) return null;
    try {
      return readFileSync(file);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }
  function readUnlocked() {
    const data = readFileIfExists();
    if (!data) {
      cachedKey = undefined;
      return {};
    }
    const first = loadKey(false);
    try {
      return decrypt(data, first.master);
    } catch {
      cachedKey = undefined;
      const latestData = readFileIfExists();
      if (!latestData) return {};
      const refreshed = loadKey(false, { fresh: true });
      const fileChanged = !latestData.equals(data);
      const keyChanged = !refreshed.master.equals(first.master);
      if (first.fromCache || fileChanged || keyChanged) {
        try {
          return decrypt(latestData, refreshed.master);
        } catch {
          cachedKey = undefined;
        }
      }
      fail('凭据文件损坏或密钥不匹配，无法读取。');
    }
  }
  function readRaw() {
    return readUnlocked();
  }
  function read() {
    return stripGenerations(readUnlocked());
  }
  function generations() {
    return sanitizeGenerations(readUnlocked()[GEN_KEY]);
  }
  function update(fieldsOrFn) {
    return withVaultLock(dir, () => {
      const existed = existsSync(file);
      if (!existed) cachedKey = undefined;
      const currentRaw = existed ? readRaw() : {};
      const currentClean = stripGenerations(currentRaw);
      const fields = typeof fieldsOrFn === 'function' ? fieldsOrFn(currentClean) : fieldsOrFn;
      if (!fields || typeof fields !== 'object') return false;
      const gens = nextGenerations(currentRaw, fields);
      const values = { ...currentClean, ...fields };
      if (Object.hasOwn(fields, 'CAMPUS_JAR') && !fields.CAMPUS_JAR) delete values.CAMPUS_BINDING;
      if (Object.keys(gens).length > 0) values[GEN_KEY] = gens;
      const { master } = loadKey(true);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', master, iv);
      const bytes = Buffer.concat([cipher.update(JSON.stringify(values)), cipher.final()]);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${randomBytes(8).toString('hex')}`;
      try {
        writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), bytes]), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, file);
      } finally {
        rmSync(tmp, { force: true });
      }
      return true;
    });
  }
  function clear() {
    cachedKey = undefined;
    if (!existsSync(dir) && !existsSync(file)) return;
    withVaultLock(dir, () => {
      cachedKey = undefined;
      if (!existsSync(file)) return;
      rmSync(file, { force: true });
      entry().deletePassword();
    });
  }
  return { read, generations, update, clear };
}

export const groups = {
  canvas: ['CANVAS_TOKEN'],
  jcourse: ['JCOURSE_KEY'],
  shuiyuan: ['SHUIYUAN_KEY', 'SHUIYUAN_CLIENT_ID'],
  mail: ['MAIL_USER', 'MAIL_PASSWORD'],
  campus: ['CAMPUS_JAR'],
};
function fieldToService(name) {
  return Object.keys(groups).find((k) => groups[k].includes(name));
}
export function serviceEnvState(service, env = process.env) {
  const fields = groups[service] ?? [];
  const present = fields.filter((f) => !!env[`SJTU_${f}`]);
  const missing = fields.filter((f) => !env[`SJTU_${f}`]);
  return {
    managed: present.length > 0,
    complete: fields.length > 0 && missing.length === 0,
    partial: present.length > 0 && missing.length > 0,
    present,
    missing,
  };
}
export function settings(store = vault(), env = process.env) {
  let saved;
  const get = (name) => {
    if (name === 'CAMPUS_BINDING') {
      return serviceEnvState('campus', env).managed ? undefined : (saved ??= store.read())[name];
    }
    const svc = fieldToService(name);
    if (svc && serviceEnvState(svc, env).managed) {
      return env[`SJTU_${name}`];
    }
    return env[`SJTU_${name}`] || (saved ??= store.read())[name];
  };
  return {
    get,
    account(service) {
      const fields = groups[service] ?? [];
      if (!fields.length || !fields.every((f) => !!get(f))) return null;
      const value = get(fields[0]);
      if (service === 'campus' && !serviceEnvState('campus', env).managed && get('CAMPUS_BINDING'))
        return get('CAMPUS_BINDING');
      // Index caches by the credential binding; changing accounts must not expose a prior user's data.
      return createHash('sha256').update(service).update(JSON.stringify(value)).digest('hex');
    },
    secret(name) {
      const service = fieldToService(name);
      if (service) {
        const envState = serviceEnvState(service, env);
        if (envState.partial) {
          const missingVars = envState.missing.map((f) => `SJTU_${f}`).join('、');
          fail(
            `服务 ${service} 的环境变量配置不完整，缺少 ${missingVars}；环境变量托管的服务不会与本地凭据库混用，请补齐环境变量或移除部分设置。`,
          );
        }
      }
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
      const incomplete = {};
      for (const k of Object.keys(groups)) {
        const envState = serviceEnvState(k, env);
        if (envState.partial) incomplete[k] = envState.missing.map((f) => `SJTU_${f}`);
      }
      const hasIncomplete = Object.keys(incomplete).length > 0;
      return {
        configured,
        public: ['jwc'],
        ...(hasIncomplete ? { incomplete } : {}),
        note: hasIncomplete
          ? '部分服务仅设置了部分环境变量，已阻止与本地凭据库混用；请补齐或移除对应环境变量。校园统一登录由四个站点共用，按需建立站点会话。'
          : '校园统一登录由四个站点共用，按需建立站点会话。当前状态仅反映本地配置，实际权限以学校为准。',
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

export async function saveDownload(dir, filename, response, signal, expectedBytes, video = false, digests) {
  const downloads = join(dir, 'downloads');
  await mkdir(downloads, { recursive: true, mode: 0o700 });
  return saveFile(downloads, filename, response, signal, expectedBytes, video, digests);
}

async function saveFile(directory, filename, response, signal, expectedBytes, video = false, digests) {
  if (!response.ok || (!response.body && response.status !== 200)) fail('下载接口未返回文件。');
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
  const hash = digests && !video ? createHash('sha256') : null;
  try {
    if (response.body) {
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        bytes += chunk.length;
        if (bytes > (video ? 4096 : 512) * 1024 ** 2)
          fail(`单文件超过 ${video ? '4 GiB' : '512 MiB'}，请在官网直接下载。`);
        hash?.update(chunk);
        await handle.writeFile(chunk);
      }
    }
    signal.throwIfAborted();
    if (typeof expectedBytes === 'number' && bytes !== expectedBytes) fail('下载不完整，请重试。');
    await handle.close();
    if (hash) digests.set(path, hash.digest('hex'));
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

const SHARED_IO_KEYS = [
  'classroomCache',
  'canvasActivityCache',
  'mailCache',
  'cachedAssignments',
  'cachedAssignmentsState',
  'uploadSnapshot',
  'mailPreviewBudgetMs',
];

export function createIO(signal, config = settings(), dir = home, transport = globalThis.fetch) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const digests = new Map();
  async function sendRequest(baseSignal, input, init = {}) {
    const url = new URL(input);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (init.redirect && !['manual', 'error'].includes(init.redirect))
    )
      fail('拒绝不安全的请求或自动重定向。');
    const timeout = url.origin === 'https://live.sjtu.edu.cn' ? 30 * 60_000 : 120_000;
    const signals = [
      AbortSignal.timeout(timeout),
      ...(baseSignal ? [baseSignal] : []),
      ...(init.signal ? [init.signal] : []),
    ];
    const combined = AbortSignal.any(signals);
    combined.throwIfAborted();
    return transport(url, { ...init, redirect: init.redirect ?? 'error', signal: combined });
  }
  const rawRequest = (input, init = {}) => sendRequest(null, input, init);
  let jar;
  function makeView(activeSignal, sourceObj) {
    const request = (input, init = {}) => sendRequest(activeSignal, input, init);
    async function campus(input, init = {}) {
      const url = new URL(input);
      if (!isCampus(url.hostname) || url.port) fail('校园登录跳转超出交大域名。');
      if (config.campus) return config.campus(url, init, request, activeSignal, rawRequest);
      jar ??= config.jar ?? CookieJar.deserializeSync(config.secret('CAMPUS_JAR'));
      return sendCampus(jar, request, url, init);
    }
    const view = {
      home: dir,
      signal: activeSignal,
      fail,
      fetch: request,
      campus,
      secret: config.secret,
      status: config.status,
      account: config.account,
      withSignal(nextSignal) {
        const next = makeView(nextSignal, view);
        // Keep injected service adapters when transferring work to a shared task.
        if (view.campus !== campus) next.campus = view.campus;
        if (view.fetch !== request) next.fetch = view.fetch;
        return next;
      },
      async exportFile(directory, filename, response, expectedBytes) {
        if (!isAbsolute(directory) || !(await stat(directory).catch(() => null))?.isDirectory())
          fail('请选择已有的绝对目录。');
        return saveFile(directory, filename, response, activeSignal, expectedBytes);
      },
      savedDigest: (path) => digests.get(path),
      save: (filename, response, expectedBytes) =>
        saveDownload(
          dir,
          filename,
          response,
          activeSignal,
          expectedBytes,
          response.url.startsWith('https://live.sjtu.edu.cn/'),
          digests,
        ),
    };
    if (sourceObj) {
      for (const key of SHARED_IO_KEYS) {
        if (sourceObj[key] !== undefined) view[key] = sourceObj[key];
      }
    }
    return view;
  }
  return makeView(signal, null);
}
