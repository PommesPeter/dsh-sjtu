import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { accountManager } from '../accounts.mjs';
import { verifyCampus } from '../campus.mjs';
import { fail } from '../runtime.mjs';
import { setTimeout as delay } from 'node:timers/promises';
async function settled(post, flow) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await post({ action: 'connect', flow });
    if (!result.waiting) return result;
    await delay(50);
  }
  assert.fail('Login did not settle');
}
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
  for (let i = 0; i < 60 && !w.closed; i++) await delay(50);
  assert(w.closed, 'the host closes the window independently of UI polling');
  const result = await settled(post, started.flow);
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
  await begun.promise;
  await post({ action: 'cancel', flow });
  finish.resolve();
  assert.equal((await post({ action: 'connect', flow })).ok, false);
  assert(w.closed);
  assert(!m.config().status().configured.campus);
});

test('closing the school window cancels the attempt and allows a new login', async (t) => {
  const w = fakeWindow(t);
  const m = accountManager({ DISPLAY: ':1', SJTU_WEB_STORE: 'memory' });
  t.after(() => m.dispose());
  const post = (data) => submit(m.handle, { service: 'campus', ...data });
  const { flow } = await post({ action: 'start' });
  w.closed = true;
  assert.equal((await settled(post, flow)).ok, false);
  assert.equal(m.config().status().configured.campus, false);
  w.closed = false;
  const retry = await post({ action: 'start' });
  assert(retry.ok && retry.flow !== flow);
  await post({ action: 'cancel', flow: retry.flow });
  assert(w.closed);
});
