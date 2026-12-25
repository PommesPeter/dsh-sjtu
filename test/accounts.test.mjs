import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicEncrypt, constants } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { accountManager } from '../accounts.mjs';
import { apply } from '../index.mjs';

function send(handle, data, headers = { 'content-type': 'application/json', 'X-SJTU-Panel': '1' }) {
  return handle(
    new Request('https://dsh.test/api/sjtu/accounts', {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    }),
  );
}
const memory = { SJTU_WEB_STORE: 'memory' };

test('owner endpoint verifies before saving, tools use the binding immediately, disconnect clears it', async (t) => {
  const previous = process.env.SJTU_WEB_STORE;
  process.env.SJTU_WEB_STORE = 'memory';
  t.after(() => {
    if (previous === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = previous;
  });
  const tools = new Map();
  let handler;
  let dispose;
  const ctx = {
    tools: { register: (tool) => tools.set(tool.name, tool) },
    inject: ([key], fn) => {
      if (key === 'connection')
        fn({ connection: { fetch: { register: (route) => (handler = route.fetch) } } });
    },
    effect: (fn) => {
      dispose = fn();
    },
  };
  apply(ctx);
  t.after(dispose);
  const invoke = async (name) =>
    tools.get('sjtu').execute({ op: name }, { signal: AbortSignal.timeout(3000) });
  const received = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    received.push(new Headers(init.headers).get('Authorization'));
    assert.equal(new URL(url).origin, 'https://oc.sjtu.edu.cn');
    assert.equal(init.redirect, 'error');
    if (received.at(-1) === 'Bearer rejected') return new Response('should-never-appear', { status: 401 });
    if (new URL(url).pathname.endsWith('/profile')) return Response.json({ id: 1 });
    return Response.json([{ id: 8, name: 'testing' }]);
  });
  const result = await send(handler, { action: 'connect', service: 'canvas', token: 'local-sentinel' });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert(!JSON.stringify(await result.json()).includes('local-sentinel'));
  assert.equal((await invoke('sjtu_status')).configured.canvas, true);
  const failed = await send(handler, { action: 'connect', service: 'canvas', token: 'rejected' });
  assert.equal(failed.status, 400);
  assert(!(await failed.text()).includes('should-never-appear'));
  assert.equal((await invoke('sjtu_canvas_courses')).items[0].id, 8);
  assert.equal(received.at(-1), 'Bearer local-sentinel');
  await send(handler, { action: 'disconnect', service: 'canvas' });
  assert.equal((await invoke('sjtu_status')).configured.canvas, false);
});

test('panel rejects non-panel writes, unknown fields, environment overrides and unsupported browser login', async () => {
  const manager = accountManager({ ...memory, SJTU_JCOURSE_KEY: 'managed-example' });
  const post = (data) => send(manager.handle, data);
  const response = await post({ action: 'status' });
  const view = await response.json();
  assert.equal(view.services.jcourse.managed, true);
  assert(!JSON.stringify(view).includes('managed-example'));
  assert.equal(
    (await send(manager.handle, { action: 'status' }, { 'content-type': 'application/json' })).status,
    403,
  );
  assert.equal((await post({ action: 'disconnect', service: 'jcourse' })).status, 400);
  assert.equal(
    (await post({ action: 'connect', service: 'canvas', token: 'a', url: 'https://untrusted.example' }))
      .status,
    400,
  );
  if (process.platform === 'linux')
    assert.equal((await post({ action: 'start', service: 'campus' })).status, 400);
  await manager.dispose();
});

test('Shuiyuan grant requires the matching live flow, is one-use and never returns the issued key', async (t) => {
  const m = accountManager(memory);
  t.after(() => m.dispose());
  const post = async (data) => (await send(m.handle, data)).json();
  const grant = await post({ action: 'start', service: 'shuiyuan' });
  const url = new URL(grant.url);
  assert.equal(url.origin, 'https://shuiyuan.sjtu.edu.cn');
  assert.equal(url.searchParams.get('scopes'), 'read');
  const payload = publicEncrypt(
    { key: url.searchParams.get('public_key'), padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(JSON.stringify({ nonce: url.searchParams.get('nonce'), key: 'issued-example' })),
  ).toString('base64');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'https://shuiyuan.sjtu.edu.cn');
    assert.equal(new Headers(options.headers).get('User-Api-Key'), 'issued-example');
    return Response.json({ current_user: { username: 'example' } });
  });
  const data = { action: 'connect', service: 'shuiyuan', flow: grant.flow, payload };
  const connected = await post(data);
  assert.equal(connected.services.shuiyuan.configured, true);
  assert(!JSON.stringify(connected).includes('issued-example'));
  assert.equal((await post(data)).ok, false);
  assert.equal((await post({ action: 'verify', service: 'shuiyuan' })).ok, true);
  await m.dispose();
  assert.equal(m.config().status().configured.shuiyuan, false);
});

test('disconnect cancels an unfinished verification so its credentials cannot appear later', async (t) => {
  const m = accountManager(memory);
  t.after(() => m.dispose());
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async () => {
    started.resolve();
    await finish.promise;
    return Response.json({ id: 10 });
  });
  const binding = send(m.handle, { action: 'connect', service: 'jcourse', token: 'late-example' });
  await started.promise;
  await send(m.handle, { action: 'disconnect', service: 'jcourse' });
  finish.resolve();
  assert.equal((await binding).ok, false);
  assert.equal(m.config().status().configured.jcourse, false);
});

test('accounts.html inline script boots cleanly, fetches status, and switches lang live', async () => {
  const html = readFileSync(new URL('../accounts.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const makeEl = (tag = 'div') => {
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      textContent: '',
      title: '',
      hidden: false,
      disabled: false,
      children: [],
      dataset: {},
      style: { setProperty() {} },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k),
      hasAttribute: (k) => attrs.has(k),
      append(...nodes) {
        this.children.push(...nodes);
      },
      after() {},
      replaceChildren(...nodes) {
        this.children = [...nodes];
      },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      scrollIntoView() {},
      focus() {},
      getBoundingClientRect: () => ({ height: 120 }),
    };
    return el;
  };

  const elements = new Map();
  for (const id of [
    'heading',
    'back-label',
    'refresh',
    'subtitle-text',
    'services',
    'editor',
    'detail',
    'notice',
    'error',
    'load',
    'count',
    'storage',
    'storage-title',
    'storage-info',
    'privacy-note',
  ]) {
    elements.set(id, makeEl());
  }

  const hostRoot = { lang: 'zh-CN' };
  const observers = [];
  let fetchCount = 0;
  const statusPayload = {
    ok: true,
    storage: 'keyring',
    desktop: true,
    services: {
      canvas: { configured: true, managed: false },
      jcourse: { configured: false, managed: false },
      shuiyuan: { configured: false, managed: false },
      mail: { configured: false, managed: false },
      campus: { configured: true, managed: false },
    },
  };

  const sandbox = {
    document: {
      documentElement: { lang: 'zh-CN', style: { setProperty() {} }, classList: makeEl().classList },
      body: makeEl('body'),
      title: '',
      getElementById: (id) => elements.get(id),
      createElement: (tag) => makeEl(tag),
      createElementNS: (_ns, tag) => makeEl(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    window: {
      frameElement: {
        ownerDocument: { body: makeEl('body'), documentElement: hostRoot },
        hasAttribute: () => false,
        style: {},
      },
      addEventListener() {},
      focus() {},
    },
    navigator: { language: 'zh-CN' },
    parent: {
      getComputedStyle: () => ({ getPropertyValue: () => '', fontFamily: 'sans-serif' }),
      document: { dispatchEvent() {} },
      KeyboardEvent: class {},
    },
    MutationObserver: class {
      constructor(cb) {
        this.cb = cb;
        observers.push(this);
      }
      observe(target, opts) {
        this.target = target;
        this.opts = opts;
      }
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    URL,
    fetch: async () => {
      fetchCount++;
      return { ok: true, json: async () => statusPayload };
    },
  };
  sandbox.addEventListener = sandbox.window.addEventListener;

  vm.runInNewContext(script, sandbox, { filename: 'accounts.html' });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  assert.equal(fetchCount, 1);
  assert.equal(elements.get('load').hidden, true);
  assert.equal(elements.get('services').children.length, 5);
  assert.equal(elements.get('count').textContent, '已连接 2 / 5');
  assert.equal(elements.get('heading').textContent, '交大账号');

  // Simulate live DSH language switch from zh -> en.
  hostRoot.lang = 'en';
  for (const obs of observers) {
    if (obs.target === hostRoot) obs.cb();
  }
  assert.equal(elements.get('heading').textContent, 'SJTU Accounts');
  assert.equal(elements.get('count').textContent, '2 / 5 connected');
  assert.equal(elements.get('services').children.length, 5);
});

test('accounts.html posts to its own subpath endpoint when mounted under /profile/sub/api/sjtu/accounts and recognizes zh_CN.UTF-8', async () => {
  const html = readFileSync(new URL('../accounts.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const makeEl = (tag = 'div') => {
    const attrs = new Map();
    const classes = new Set();
    return {
      tagName: tag.toUpperCase(),
      textContent: '',
      title: '',
      hidden: false,
      disabled: false,
      children: [],
      dataset: {},
      style: { setProperty() {} },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k),
      hasAttribute: (k) => attrs.has(k),
      append(...nodes) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = [...nodes];
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      focus() {},
      scrollIntoView() {},
    };
  };
  const elements = new Map();
  for (const id of ['heading', 'back', 'refresh', 'subtitle', 'services', 'load', 'count', 'notice', 'error', 'detail', 'editor', 'privacy']) {
    elements.set(id, makeEl());
  }
  const hostRoot = { lang: 'zh_CN.UTF-8', dataset: {} };
  const requestedUrls = [];
  const sandbox = {
    document: {
      documentElement: Object.assign(makeEl('html'), { lang: 'zh_CN.UTF-8' }),
      body: makeEl('body'),
      title: '',
      getElementById: (id) => elements.get(id) ?? makeEl(),
      createElement: (tag) => makeEl(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    window: {
      location: { href: 'https://dsh.test/profile/sub/api/sjtu/accounts?tab=1#top' },
      frameElement: {
        ownerDocument: { body: makeEl('body'), documentElement: hostRoot },
        hasAttribute: () => false,
        style: {},
      },
      addEventListener() {},
      focus() {},
    },
    navigator: { language: 'en-US' },
    parent: {
      getComputedStyle: () => ({ getPropertyValue: () => '', fontFamily: 'sans-serif' }),
      document: { dispatchEvent() {} },
      KeyboardEvent: class {},
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    URL,
    fetch: async (url) => {
      requestedUrls.push(String(url));
      return {
        ok: true,
        json: async () => ({
          ok: true,
          storage: 'memory',
          desktop: true,
          services: {
            campus: { configured: false, managed: false },
            canvas: { configured: false, managed: false },
            jcourse: { configured: false, managed: false },
            shuiyuan: { configured: false, managed: false },
            mail: { configured: false, managed: false },
          },
        }),
      };
    },
  };
  sandbox.addEventListener = sandbox.window.addEventListener;

  vm.runInNewContext(script, sandbox, { filename: 'accounts.html' });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  assert.deepEqual(requestedUrls, ['https://dsh.test/profile/sub/api/sjtu/accounts']);
  assert.equal(elements.get('heading').textContent, '交大账号');
});

test('accountManager treats partial paired env vars as incomplete managed service without vault mixing', async (t) => {
  const { randomBytes } = await import('node:crypto');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { serverVault } = await import('../runtime.mjs');

  const dir = await mkdtemp(join(tmpdir(), 'sjtu-acc-partial-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prevHome = process.env.HOME;
  process.env.HOME = dir;
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  });

  const key = randomBytes(32).toString('base64');
  // Seed vault with complete old credentials
  const envBase = { SJTU_WEB_STORE: 'server', SJTU_VAULT_KEY: key };
  const seeded = serverVault(key, join(dir, '.dsh-sjtu'));
  seeded.update({
    MAIL_USER: 'vault@sjtu.edu.cn',
    MAIL_PASSWORD: 'vault-password',
    SHUIYUAN_KEY: 'vault-sy-key',
    SHUIYUAN_CLIENT_ID: 'vault-sy-client',
  });

  const mgr = accountManager({
    ...envBase,
    SJTU_MAIL_USER: 'env@sjtu.edu.cn',
    SJTU_SHUIYUAN_CLIENT_ID: 'env-sy-client',
  });
  t.after(() => mgr.dispose());

  const statusRes = await (await send(mgr.handle, { action: 'status' })).json();
  assert.equal(statusRes.services.mail.configured, false);
  assert.equal(statusRes.services.mail.managed, true);
  assert.equal(statusRes.services.mail.incomplete, true);
  assert.deepEqual(statusRes.services.mail.missing, ['SJTU_MAIL_PASSWORD']);
  assert.equal(statusRes.services.shuiyuan.configured, false);
  assert.equal(statusRes.services.shuiyuan.managed, true);
  assert.equal(statusRes.services.shuiyuan.incomplete, true);
  assert.deepEqual(statusRes.services.shuiyuan.missing, ['SJTU_SHUIYUAN_KEY']);

  const verifyMail = await (await send(mgr.handle, { action: 'verify', service: 'mail' })).json();
  assert.equal(verifyMail.ok, false);
  assert.match(verifyMail.message, /SJTU_MAIL_PASSWORD/);

  const syncMail = await (await send(mgr.handle, { action: 'sync', service: 'mail' })).json();
  assert.equal(syncMail.ok, false);
  assert.match(syncMail.message, /SJTU_MAIL_PASSWORD/);

  const snap = mgr.captureApproval(['mail']);
  assert.equal(snap.services[0].configured, false);
  assert.equal(mgr.verifyApproval(snap), true);
  assert.equal(snap.config.account('mail'), null);
});
