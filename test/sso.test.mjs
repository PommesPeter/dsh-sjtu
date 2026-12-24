import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { browserJar, serverVault, createIO, settings } from '../runtime.mjs';
import { campusAccess, startCampus, verifyCampus } from '../campus.mjs';

const cookie = (domain, value) => ({
  domain,
  name: 'session',
  value,
  path: '/',
  secure: true,
  httpOnly: true,
  expires: -1,
});
const seed = [cookie('i.sjtu.edu.cn', 'initial'), cookie('jaccount.sjtu.edu.cn', 'sso-session')];
const snapshot = () => browserJar(seed).serializeSync();
const signal = () => AbortSignal.timeout(15000);
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function fakeSchool(t) {
  const opens = [],
    routes = [];
  t.mock.method(chromium, 'launch', async ({ headless }) => {
    opens.push(headless ? 'silent' : 'visible');
    let opened = true;
    let cookies = [];
    let url;
    const page = {
      goto: async (target) => {
        url = new URL(target);
        routes.push(url.hostname);
        if (!headless) {
          url = new URL('https://i.sjtu.edu.cn/home');
          cookies = seed;
          return;
        }
        assert(cookies.some((c) => c.domain === 'jaccount.sjtu.edu.cn' && c.value === 'sso-session'));
        cookies = cookies.filter((c) => c.domain !== url.hostname).concat(cookie(url.hostname, 'granted'));
      },
      url: () => url.href,
      frames: () => [page],
    };
    const context = {
      pages: () => [page],
      newPage: async () => page,
      addCookies: async (items) => {
        cookies = items;
      },
      cookies: async () => cookies,
    };
    return {
      newContext: async () => context,
      close: async () => {
        opened = false;
      },
      isConnected: () => opened,
    };
  });
  const visits = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = new URL(url);
    const domain = u.hostname;
    const auth = opts.headers.get('Cookie');
    visits.push([domain, auth]);
    assert.equal(opts.redirect, 'manual');
    if (domain !== 'jaccount.sjtu.edu.cn') assert(!auth.includes('sso-session'));
    if (domain === 'i.sjtu.edu.cn')
      return Response.json(
        { kbList: [] },
        { headers: { 'set-cookie': 'session=renewed; Secure; HttpOnly; Path=/' } },
      );
    if (domain === 'yjs.sjtu.edu.cn') {
      if (auth !== 'session=granted')
        return Response.redirect('https://jaccount.sjtu.edu.cn/jaccount/jalogin');
      return Response.json({ code: 0, datas: { xspkjgcx: { rows: [] }, xsjxrwcx: { rows: [] } } });
    }
    if (domain === 'v.sjtu.edu.cn')
      return auth === 'session=granted'
        ? Response.json({ code: 0, result: { user: {} } })
        : Response.json({ code: -1 }, { status: 500 });
    if (domain === 'pan.sjtu.edu.cn') {
      if (u.pathname.includes('sso-login-redirect'))
        return Response.redirect('https://jaccount.sjtu.edu.cn/test');
      if (u.pathname.includes('verify-account-login')) return Response.json({ userToken: 'mock-user' });
      if (u.pathname.includes('/personal'))
        return Response.json({ accessToken: 'mock-access', libraryId: 'l', spaceId: 's' });
    }
    if (domain === 'jaccount.sjtu.edu.cn' && auth === 'session=sso-session')
      return Response.redirect('https://pan.sjtu.edu.cn/?code=mock');
    throw new Error('unexpected site');
  });
  return { opens, routes, visits };
}

test('one visible jAccount login, graduate SSO, video, Pan, then reopen from encrypted disk', async (t) => {
  const { opens, routes, visits } = fakeSchool(t);
  const key = randomBytes(32).toString('base64');
  const dir = await temp(t);
  const login = await startCampus();
  const disk = serverVault(key, dir);
  try {
    disk.update(await login.wait(signal()));
  } finally {
    await login.close();
  }
  function openProfile() {
    const store = serverVault(key, dir);
    const access = campusAccess(store);
    return {
      access,
      io: (abort) => {
        const config = settings(store, {});
        return createIO(abort, { ...config, campus: access.bind(config) }, dir);
      },
    };
  }
  const first = openProfile();
  const id = first.io(signal()).account('campus');
  for (const site of ['graduate', 'classroom', 'pan', 'teaching'])
    await verifyCampus(site, first.io(signal()));
  assert.deepEqual(opens, ['visible', 'silent', 'silent']);
  assert.deepEqual(routes, ['i.sjtu.edu.cn', 'yjs.sjtu.edu.cn', 'v.sjtu.edu.cn']);
  assert(visits.some(([host, auth]) => host === 'i.sjtu.edu.cn' && auth === 'session=renewed'));
  first.access.invalidate();
  const second = openProfile();
  await verifyCampus('teaching', second.io(signal()));
  for (const site of ['graduate', 'classroom', 'pan']) await verifyCampus(site, second.io(signal()));
  assert.equal(second.io(signal()).account('campus'), id);
  assert.deepEqual(opens, ['visible', 'silent', 'silent']);
  assert.equal((await readFile(join(dir, 'web/accounts.bin'))).includes('sso-session'), false);
});

test('desktop post-login binding persists school refresh cookies, rejects incompatible keys and stays isolated on logout', async (t) => {
  const dir = await temp(t);
  const key = randomBytes(32).toString('base64');
  const disk = serverVault(key, dir);
  disk.update({ CAMPUS_JAR: snapshot(), CANVAS_TOKEN: 'canvas-fixture' });
  const account = settings(disk, {}).account('campus');
  const access = campusAccess(disk);
  const config = settings(disk, {});
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  const io = createIO(signal(), { ...config, campus: access.bind(config) }, dir, async (url) => {
    if (url.pathname === '/delayed') {
      started.resolve();
      await late.promise;
    }
    return Response.json({ ok: true }, { headers: { 'set-cookie': 'session=rotation; Path=/; Secure' } });
  });
  await io.campus('https://i.sjtu.edu.cn/rotate');
  const reopened = serverVault(key, dir);
  assert.equal(settings(reopened, {}).account('campus'), account);
  assert(JSON.stringify(reopened.read()).includes('rotation'));
  assert.throws(() => serverVault(randomBytes(32).toString('base64'), dir).read(), /无法读取/);
  const delayed = io.campus('https://i.sjtu.edu.cn/delayed');
  await started.promise;
  access.invalidate();
  disk.update({ CAMPUS_JAR: undefined });
  late.resolve();
  await delayed.catch(() => {});
  assert.deepEqual(reopened.read(), { CANVAS_TOKEN: 'canvas-fixture' });
  assert.throws(() => serverVault(undefined, dir));
});

test('classroom session renews via pure HTTP Canvas LTI without launching Chromium', async (t) => {
  const dir = await temp(t);
  const key = randomBytes(32).toString('base64');
  const disk = serverVault(key, dir);
  disk.update({ CAMPUS_JAR: snapshot(), CANVAS_TOKEN: 'canvas-lti-token' });
  const launchMock = t.mock.method(chromium, 'launch', async () => {
    throw new Error('Chromium should not launch when Canvas HTTP LTI succeeds');
  });
  let jwtSeen;
  let sessionCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = new URL(url);
    if (u.origin === 'https://oc.sjtu.edu.cn') {
      if (u.pathname === '/api/v1/courses') {
        assert.equal(new Headers(opts.headers).get('Authorization'), 'Bearer canvas-lti-token');
        return Response.json([{ id: 42 }]);
      }
      if (u.pathname === '/api/v1/courses/42/tabs') {
        return Response.json([{ label: '课堂视频', html_url: 'https://oc.sjtu.edu.cn/courses/42/external_tools/9' }]);
      }
      if (u.pathname === '/login/session_token') {
        sessionCalls++;
        return Response.json({ session_url: 'https://oc.sjtu.edu.cn/lti/start' });
      }
      if (u.pathname === '/lti/start') {
        return new Response(
          '<form id="tool_form" method="post" action="https://v.sjtu.edu.cn/lti/callback"><input name="ticket" value="ok"></form>',
          { headers: { 'content-type': 'text/html' } },
        );
      }
    }
    if (u.origin === 'https://v.sjtu.edu.cn') {
      if (u.pathname === '/lti/callback') {
        assert.equal(opts.method, 'POST');
        assert.equal(opts.body, 'ticket=ok');
        return new Response(null, {
          status: 302,
          headers: { location: 'https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/#/?jwt_token=mock-jwt' },
        });
      }
      if (u.pathname === '/jy-application-resourcemanage/authority/me') {
        const hdrs = new Headers(opts.headers);
        if (hdrs.get('jwt-token') === 'mock-jwt') {
          jwtSeen = 'mock-jwt';
          return Response.json(
            { code: '0', result: { user: { userName: 'student' } } },
            { headers: { 'set-cookie': 'v_sess=active; Secure; HttpOnly; Path=/' } },
          );
        }
        if (hdrs.get('Cookie')?.includes('v_sess=active')) {
          return Response.json({ code: '0', result: { user: { userName: 'student' } } });
        }
        return Response.json({ code: -1 }, { status: 500 });
      }
    }
    throw new Error(`Unexpected fetch: ${u.href}`);
  });
  const access = campusAccess(disk);
  const config = settings(disk, {});
  const io = createIO(signal(), { ...config, campus: access.bind(config) }, dir);
  await verifyCampus('classroom', io);
  assert.equal(jwtSeen, 'mock-jwt');
  assert.equal(launchMock.mock.callCount(), 0);
  assert.equal(sessionCalls, 1);
  // Second verification reuses the persisted v_sess cookie with zero extra LTI hops.
  await verifyCampus('classroom', io);
  assert.equal(sessionCalls, 1);
  assert(JSON.stringify(disk.read()).includes('"key":"v_sess","value":"active"'));
});

test('classroom session falls back to headless Chromium if Canvas HTTP LTI fails', async (t) => {
  const dir = await temp(t);
  const key = randomBytes(32).toString('base64');
  const disk = serverVault(key, dir);
  disk.update({ CAMPUS_JAR: snapshot(), CANVAS_TOKEN: 'canvas-failing-token' });
  const launchMock = t.mock.method(chromium, 'launch', async ({ headless }) => {
    assert.equal(headless, true);
    let cookies = [];
    const page = {
      goto: async (target) => {
        cookies = [cookie(new URL(target).hostname, 'fallback-granted')];
      },
      url: () => 'https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/',
      frames: () => [page],
    };
    const context = {
      pages: () => [page],
      newPage: async () => page,
      addCookies: async (items) => {
        cookies = items;
      },
      cookies: async () => cookies,
    };
    return { newContext: async () => context, close: async () => {}, isConnected: () => true };
  });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = new URL(url);
    if (u.origin === 'https://oc.sjtu.edu.cn') return new Response('fail', { status: 500 });
    if (u.origin === 'https://v.sjtu.edu.cn') {
      const auth = new Headers(opts.headers).get('Cookie') ?? '';
      return auth.includes('fallback-granted')
        ? Response.json({ code: '0', result: { user: { userName: 'student' } } })
        : Response.json({ code: -1 }, { status: 500 });
    }
    throw new Error(`Unexpected fetch: ${u.href}`);
  });
  const access = campusAccess(disk);
  const config = settings(disk, {});
  const io = createIO(signal(), { ...config, campus: access.bind(config) }, dir);
  await verifyCampus('classroom', io);
  assert.equal(launchMock.mock.callCount(), 1);
});
