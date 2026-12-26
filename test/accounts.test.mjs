import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicEncrypt, constants } from 'node:crypto';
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
  const invoke = async (name) => tools.get(name).execute({}, { signal: AbortSignal.timeout(3000) });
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
    assert.equal((await post({ action: 'start', service: 'campus', site: 'graduate' })).status, 400);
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
