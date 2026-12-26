import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { accountManager } from '../accounts.mjs';
import { apply } from '../index.mjs';
import { localQuery } from '../companion.mjs';
import { createDevice } from '../device.mjs';
import { verifyCampus } from '../campus.mjs';
import { fail } from '../runtime.mjs';
const signal = () => AbortSignal.timeout(6000);
function submit(handle, body) {
  return handle(
    new Request('https://example.test/api/sjtu/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
      body: JSON.stringify(body),
    }),
  ).then((r) => r.json());
}

function fakeWindow(t) {
  const s = { closed: false, location: 'https://jaccount.sjtu.edu.cn/jaccount/jalogin' };
  const page = {
    goto: async (url) => {
      s.entry = url;
    },
    url: () => s.location,
    frames: () => [{ url: () => 'https://i.sjtu.edu.cn/iframe' }],
  };
  t.mock.method(chromium, 'launch', async (opts) => {
    assert.equal(opts.headless, false);
    return {
      isConnected: () => !s.closed,
      close: async () => {
        s.closed = true;
      },
      newContext: async () => ({
        newPage: async () => page,
        pages: () => (s.closed ? [] : [page]),
        cookies: async () => [
          {
            name: 'session',
            domain: 'i.sjtu.edu.cn',
            path: '/',
            value: 'local-only-marker',
            secure: true,
            httpOnly: true,
          },
        ],
      }),
    };
  });
  return s;
}

test('official window: no binding until protected endpoint succeeds, empty timetable counts, then close', async (t) => {
  const w = fakeWindow(t);
  const m = accountManager({ DISPLAY: ':1', SJTU_WEB_STORE: 'memory' });
  t.after(() => m.dispose());
  const post = (data) => submit(m.handle, { service: 'campus', ...data });
  const started = await post({ action: 'start' });
  assert.equal(w.entry, 'https://i.sjtu.edu.cn/jaccountlogin');
  const check = { action: 'connect', flow: started.flow };
  assert.equal((await post(check)).waiting, true);
  assert.equal(m.config().status().configured.campus, false);
  w.location = 'https://i.sjtu.edu.cn/portal';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://i.sjtu.edu.cn');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    return Response.json({ kbList: [] });
  });
  const result = await post(check);
  assert.equal(result.services.campus.configured, true);
  assert(!JSON.stringify(result).includes('local-only-marker'));
  assert(w.closed);
  assert.equal((await post(check)).ok, false);
});

test('redirect, HTML and an unrelated JSON response cannot authorize a campus service', async () => {
  for (const response of [
    new Response('<html>login</html>'),
    Response.redirect('https://jaccount.sjtu.edu.cn/'),
    Response.json({ ok: true }),
  ])
    await assert.rejects(verifyCampus('teaching', { campus: async () => response }));
  await assert.rejects(
    verifyCampus('classroom', { campus: async () => Response.json({ code: '0', result: {} }), fail }),
  );
  await assert.rejects(verifyCampus('graduate', { campus: async () => Response.json({ code: '-1' }), fail }));
  await assert.rejects(verifyCampus('pan', { campus: async () => new Response('<html>login</html>'), fail }));
});

test('cancelling an active probe cannot commit a stale login', async (t) => {
  const w = fakeWindow(t);
  const m = accountManager({ DISPLAY: ':1', SJTU_WEB_STORE: 'memory' });
  t.after(() => m.dispose());
  const post = (data) => submit(m.handle, { service: 'campus', ...data });
  const { flow } = await post({ action: 'start' });
  w.location = 'https://i.sjtu.edu.cn/portal';
  const begun = Promise.withResolvers(),
    finish = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async () => {
    begun.resolve();
    await finish.promise;
    return Response.json({ kbList: [] });
  });
  const checking = post({ action: 'connect', flow });
  await begun.promise;
  await post({ action: 'cancel', flow });
  finish.resolve();
  assert.equal((await checking).ok, false);
  assert(w.closed);
  assert(!m.config().status().configured.campus);
});

test('remote session transports only named operations, preserves approval failures and disconnects', async (t) => {
  if (process.platform !== 'linux') return;
  const previous = process.env.DISPLAY;
  delete process.env.DISPLAY;
  t.after(() => {
    if (previous) process.env.DISPLAY = previous;
  });
  const tools = new Map();
  let handler, dispose;
  await apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    effect: (f) => {
      dispose = f();
    },
    inject: ([key], fn) => {
      if (key === 'connection')
        fn({ connection: { fetch: { register: (route) => (handler = route.fetch) } } });
    },
  });
  t.after(dispose);
  const post = (data) => submit(handler, { service: 'campus', ...data });
  const { flow } = await post({ action: 'pair', version: 3, remembered: true });
  assert.ok(flow);
  const ask = () => tools.get('sjtu_online_schedule').execute({ week: 5 }, { signal: signal() });
  const result = ask();
  const { job } = await post({ action: 'poll', flow });
  assert.equal(job.name, 'sjtu_online_schedule');
  assert.deepEqual(job.args, { week: 5 });
  await post({ action: 'reply', flow, id: job.id, result: { items: [] } });
  assert.deepEqual(await result, { items: [] });
  for (const [name, site] of [
    ['sjtu_graduate_schedule', 'graduate'],
    ['sjtu_classroom_courses', 'classroom'],
    ['sjtu_pan_list', 'pan'],
  ]) {
    const task = tools.get(name).execute({}, { signal: signal() });
    const next = await post({ action: 'poll', flow });
    assert.equal(next.job.site, site);
    await post({ action: 'reply', flow, id: next.job.id, result: { site } });
    assert.deepEqual(await task, { site });
  }
  const denied = ask();
  const refusal = assert.rejects(denied, { code: 'SJTU_SERVICE' });
  const second = await post({ action: 'poll', flow });
  await post({ action: 'reply', flow, id: second.job.id, result: null });
  await refusal;
  await post({ action: 'unpair', flow });
  assert.equal((await post({ action: 'poll', flow })).ok, false);
});

test('local helper enforces read-only scope and aborts pending work', async () => {
  assert.equal(localQuery('sjtu_grades', {}).name, 'sjtu_grades');
  assert.equal(localQuery('sjtu_graduate_schedule', {}).name, 'sjtu_graduate_schedule');
  for (const [name, args] of [
    ['sjtu_pan_upload', {}],
    ['sjtu_grades', { url: 'https://example.org' }],
    ['sjtu_pan_mkdir', { path: 'forbidden' }],
    ['sjtu_download_plan', {}],
  ])
    assert.throws(() => localQuery(name, args));
  const device = createDevice();
  device.open();
  const task = device.ask('sjtu_gpa', {}, signal());
  device.disconnect();
  await assert.rejects(task, /断开/);
});
