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

test('campusAccess shared SSO cancels independently per waiter, writes zero cookies when all cancel, retries immediately, and invalidateCanvas persists cookie removal', async (t) => {
  const dir = await temp(t);
  const key = randomBytes(32).toString('base64');
  const disk = serverVault(key, dir);
  disk.update({ CAMPUS_JAR: snapshot(), CANVAS_TOKEN: 'canvas-shared-token' });
  t.mock.method(chromium, 'launch', async () => {
    throw new Error('Chromium should not be launched');
  });

  let ltiCount = 0;
  let lastLtiSignal;
  let releaseLti;
  let waitLtiStarted = Promise.withResolvers();
  let classroomAuthorized = false;

  const mockTransport = async (url, opts) => {
    const u = new URL(url);
    if (u.origin === 'https://oc.sjtu.edu.cn') {
      if (u.pathname === '/api/v1/courses') {
        ltiCount++;
        lastLtiSignal = opts?.signal;
        waitLtiStarted.resolve();
        if (releaseLti) await releaseLti.promise;
        opts?.signal?.throwIfAborted?.();
        return Response.json([{ id: 7 }]);
      }
      if (u.pathname === '/api/v1/courses/7/tabs') {
        return Response.json([{ label: '课堂视频', html_url: 'https://oc.sjtu.edu.cn/courses/7/external_tools/1' }]);
      }
      if (u.pathname === '/login/session_token') {
        return Response.json({ session_url: 'https://oc.sjtu.edu.cn/lti/go' });
      }
      if (u.pathname === '/lti/go') {
        return new Response(
          '<form id="tool_form" method="post" action="https://v.sjtu.edu.cn/lti/cb"><input name="t" value="1"></form>',
          { headers: { 'content-type': 'text/html' } },
        );
      }
    }
    if (u.origin === 'https://v.sjtu.edu.cn') {
      if (u.pathname === '/lti/cb') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/#/?jwt_token=j1' },
        });
      }
      if (u.pathname === '/jy-application-resourcemanage/authority/me') {
        const hdrs = new Headers(opts?.headers);
        if (hdrs.get('jwt-token') === 'j1') {
          classroomAuthorized = true;
          return Response.json(
            { code: '0', result: { user: { userName: 'student' } } },
            { headers: { 'set-cookie': 'v_sess=live; Secure; HttpOnly; Path=/' } },
          );
        }
        if (classroomAuthorized || hdrs.get('Cookie')?.includes('v_sess=live')) {
          return Response.json({ code: '0', result: { user: { userName: 'student' } } });
        }
        return Response.json({ code: -1 }, { status: 500 });
      }
    }
    throw new Error(`Unexpected: ${u.href}`);
  };

  const access = campusAccess(disk);
  const config = settings(disk, {});
  const bind = access.bind(config);
  const makeIO = (sig) => createIO(sig, { ...config, campus: bind }, dir, mockTransport);

  // 1) Waiter 1 aborts -> Waiter 2 succeeds without aborting underlying transport
  releaseLti = Promise.withResolvers();
  waitLtiStarted = Promise.withResolvers();
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = verifyCampus('classroom', makeIO(c1.signal));
  const p2 = verifyCampus('classroom', makeIO(c2.signal));
  await waitLtiStarted.promise;
  c1.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(lastLtiSignal.aborted, false);
  releaseLti.resolve();
  await p2;
  assert.equal(ltiCount, 1);

  // 2) Canvas disconnect removes v.sjtu.edu.cn cookies from persisted vault across reopen
  access.invalidateCanvas();
  disk.update({ CANVAS_TOKEN: undefined });
  const reopened = serverVault(key, dir);
  assert(!JSON.stringify(reopened.read()).includes('v_sess'));
  // And does not clobber a switched campus account
  const otherJar = snapshot('other-campus');
  reopened.update({ CAMPUS_JAR: otherJar, CAMPUS_BINDING: 'other-binding' });
  access.invalidateCanvas();
  assert.equal(reopened.read().CAMPUS_BINDING, 'other-binding');

  // 3) All waiters abort -> underlying signal aborts, 0 cookies persisted, immediate retry succeeds
  classroomAuthorized = false;
  disk.update({ CAMPUS_JAR: snapshot(), CAMPUS_BINDING: 'b-retry', CANVAS_TOKEN: 'canvas-shared-token' });
  access.invalidate();
  const cfg2 = settings(disk, {});
  const bind2 = access.bind(cfg2);
  const mk2 = (sig) => createIO(sig, { ...cfg2, campus: bind2 }, dir, mockTransport);
  releaseLti = Promise.withResolvers();
  waitLtiStarted = Promise.withResolvers();
  const a1 = new AbortController();
  const a2 = new AbortController();
  const r1 = verifyCampus('classroom', mk2(a1.signal));
  const r2 = verifyCampus('classroom', mk2(a2.signal));
  await waitLtiStarted.promise;
  a1.abort();
  await assert.rejects(r1, { name: 'AbortError' });
  assert.equal(lastLtiSignal.aborted, false);
  a2.abort();
  await assert.rejects(r2, { name: 'AbortError' });
  assert.equal(lastLtiSignal.aborted, true);
  assert(!JSON.stringify(disk.read()).includes('v_sess'));

  // Immediate retry after last waiter cancels starts a fresh task and succeeds
  releaseLti = null;
  waitLtiStarted = Promise.withResolvers();
  await verifyCampus('classroom', mk2(signal()));
  assert(JSON.stringify(disk.read()).includes('v_sess'));
});
