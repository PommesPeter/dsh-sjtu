import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CookieJar } from 'tough-cookie';
import { load } from 'cheerio/slim';
import {
  browserJar,
  createIO,
  fail,
  settings,
  sendCampus,
  groups,
  isCampus,
  startSharedTask,
  ServiceError,
} from './runtime.mjs';
import { currentSemester } from './services/teaching-site.mjs';
import { scheduleRequest } from './services/teaching-schedule.mjs';
import { readGraduateSchedule } from './services/teaching-graduate.mjs';
import { checkLogin } from './services/teaching-classroom.mjs';
import { verifyPan } from './services/pan.mjs';
import { list, origin as canvasOrigin } from './services/canvas-api.mjs';

const entries = {
  teaching: 'https://i.sjtu.edu.cn/jaccountlogin',
  graduate: 'https://yjs.sjtu.edu.cn/gsapp/sys/wdkbapp/*default/index.do?THEME=purple&EMAP_LANG=zh#/xskcb',
  classroom: 'https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/',
};
const siteByHost = new Map(Object.entries(entries).map(([site, url]) => [new URL(url).hostname, site]));
const expired = '校园单点登录已失效或学校要求再次验证，请重新连接校园统一登录。';

export async function verifyCampus(site, io) {
  if (site === 'teaching') {
    const { url, options } = scheduleRequest(currentSemester());
    const r = await io.campus(url, options);
    if (!r.ok || !Array.isArray((await r.json().catch(() => null))?.kbList))
      fail('教务网尚未确认登录，请完成学校认证。');
  } else if (site === 'graduate') await readGraduateSchedule(io, currentSemester());
  else if (site === 'classroom') await checkLogin(io, { force: true });
  else if (site === 'pan') await verifyPan(io);
  else fail('未知的校园服务。');
}

function browserOptions() {
  if (process.env.SJTU_BROWSER) return { channel: process.env.SJTU_BROWSER };
  if (process.platform === 'linux') {
    for (const executablePath of [
      '/usr/bin/google-chrome',
      '/usr/bin/microsoft-edge',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ])
      if (existsSync(executablePath)) return { executablePath };
  }
  if (process.platform === 'win32') {
    for (const name of ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']) {
      for (const root of [
        process.env.ProgramFiles,
        process.env['ProgramFiles(x86)'],
        process.env.LOCALAPPDATA,
      ]) {
        if (root && existsSync(join(root, name))) return { executablePath: join(root, name) };
      }
    }
  }
  if (
    process.platform === 'darwin' &&
    !existsSync('/Applications/Google Chrome.app') &&
    existsSync('/Applications/Microsoft Edge.app')
  )
    return { channel: 'msedge' };
  return { channel: 'chrome' };
}

async function openBrowser(hidden, jar) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium
    .launch({
      headless: hidden,
      ...browserOptions(),
      args: ['--window-size=1000,800'],
    })
    .catch(() =>
      fail('无法打开交大登录页。请在运行 dsh 的电脑上安装 Chrome 或 Edge，并确保有可用的图形桌面。'),
    );
  try {
    const context = await browser.newContext({ viewport: null, acceptDownloads: false });
    const saved = (await jar.store.getAllCookies()).filter(
      (c) => isCampus(c.domain) && c.expiryTime() > Date.now(),
    );
    if (saved.length)
      await context.addCookies(
        saved.map((c) => ({
          name: c.key,
          value: c.value,
          domain: (c.hostOnly ? '' : '.') + c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          ...(c.sameSite ? { sameSite: { strict: 'Strict', lax: 'Lax', none: 'None' }[c.sameSite] } : {}),
          ...(Number.isFinite(c.expiryTime()) ? { expires: Math.floor(c.expiryTime() / 1000) } : {}),
        })),
      );
    return { browser, context };
  } catch (e) {
    await browser.close();
    throw e;
  }
}

function probeIO(jar, signal) {
  return createIO(signal, { jar, ...settings({ read: () => ({}) }, {}) });
}

// Dela uses the teaching portal as the one interactive jAccount entry. Empty schedules are valid.
export async function startCampus(saved) {
  const jar = saved ? CookieJar.deserializeSync(saved) : new CookieJar();
  const { browser, context } = await openBrowser(false, jar);
  try {
    const page = await context.newPage();
    const navigation = page.goto(entries.teaching, { waitUntil: 'commit', timeout: 45000 }).then(
      () => true,
      () => false,
    );
    let retryAt = 0;
    async function check(signal) {
      signal.throwIfAborted();
      if (!browser.isConnected() || !context.pages().includes(page)) fail('登录窗口已关闭。');
      // As in Dela, the login window itself must have returned to the teaching portal.
      const target = URL.parse(page.url());
      if (
        target?.origin !== 'https://i.sjtu.edu.cn' ||
        target.pathname.startsWith('/jaccountlogin') ||
        Date.now() < retryAt
      )
        return null;
      const current = browserJar(await context.cookies());
      if (!current.serializeSync().cookies.length) return null;
      try {
        await verifyCampus(
          'teaching',
          probeIO(current, AbortSignal.any([signal, AbortSignal.timeout(14000)])),
        );
      } catch {
        signal.throwIfAborted();
        retryAt = Date.now() + 4000;
        return null;
      }
      signal.throwIfAborted();
      if (!browser.isConnected() || !context.pages().includes(page)) fail('登录窗口已关闭。');
      return { CAMPUS_JAR: current.serializeSync(), CAMPUS_BINDING: randomUUID() };
    }
    return {
      close: () => browser.close(),
      async wait(signal) {
        if (!(await navigation)) fail('学校页面已关闭或暂时无法访问，请重试。');
        for (;;) {
          const fields = await check(signal);
          if (fields) return fields;
          await delay(1500, undefined, { signal });
        }
      },
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

// Keep the Canvas access token on its own origin. Canvas returns a one-time LTI launch URL.
async function requestSessionToken(io, toolHref) {
  const u = new URL('/login/session_token', canvasOrigin);
  u.searchParams.set('return_to', toolHref);
  const r = await io.fetch(u, {
    headers: { Authorization: `Bearer ${io.secret('CANVAS_TOKEN')}` },
    redirect: 'error',
  });
  if (!r.ok) {
    await r.body?.cancel();
    return null;
  }
  const launch = URL.parse((await r.json()).session_url);
  if (launch?.origin === canvasOrigin && !launch.username && !launch.password) return launch.href;
  return null;
}

async function canvasLaunch(io, state) {
  const canvasAccount = io.account?.('canvas') ?? null;
  if (state?.ltiToolUrl && state.ltiCanvasAccount === canvasAccount) {
    const launch = await requestSessionToken(io, state.ltiToolUrl).catch(() => null);
    if (launch) return launch;
    state.ltiToolUrl = undefined;
    state.ltiCanvasAccount = undefined;
  }
  const courseList = (await list(io, 'courses?enrollment_state=active')).filter((course) =>
    Number.isSafeInteger(course.id),
  );
  const batchSize = 5;
  for (let i = 0; i < courseList.length; i += batchSize) {
    const batch = courseList.slice(i, i + batchSize);
    const tabLists = await Promise.all(
      batch.map((course) => list(io, `courses/${course.id}/tabs`).catch(() => [])),
    );
    for (const tabs of tabLists) {
      const tab = tabs.find((t) => t.label?.includes('课堂视频') && !t.label.includes('旧版'));
      if (!tab?.html_url) continue;
      const tool = URL.parse(tab.html_url, canvasOrigin);
      if (tool?.origin !== canvasOrigin || tool.username || tool.password) continue;
      const launch = await requestSessionToken(io, tool.href);
      if (!launch) return null;
      if (state) {
        state.ltiToolUrl = tool.href;
        state.ltiCanvasAccount = canvasAccount;
      }
      return launch;
    }
  }
  return null;
}

// Fast path: renew v.sjtu.edu.cn via Canvas LTI purely over HTTP without launching Chromium.
async function canvasHttpLogin(state, config, request, signal) {
  const launchUrl = await canvasLaunch(createIO(signal, config, undefined, request), state).catch((e) => {
    if (signal.aborted) throw e;
    return null;
  });
  if (!launchUrl) return false;
  const classroomOrigin = new URL(entries.classroom).origin;
  const classroomPath = new URL(entries.classroom).pathname;
  const before = state.jar.cloneSync();
  const vJar = state.jar.cloneSync();
  const ocJar = new CookieJar();
  let url = new URL(launchUrl);
  let method = 'GET';
  let body;
  try {
    for (let hop = 0; hop < 15; hop++) {
      signal.throwIfAborted();
      if (url.origin !== canvasOrigin && url.origin !== classroomOrigin) return false;
      if (url.origin === classroomOrigin && url.pathname === classroomPath) {
        const hashQuery = url.hash.includes('?') ? url.hash.slice(url.hash.indexOf('?') + 1) : '';
        const jwt = url.searchParams.get('jwt_token') ?? new URLSearchParams(hashQuery).get('jwt_token');
        if (jwt) {
          const authUrl = new URL('https://v.sjtu.edu.cn/jy-application-resourcemanage/authority/me');
          const res = await sendCampus(vJar, request, authUrl, {
            method: 'GET',
            headers: { Accept: 'application/json', Referer: entries.classroom, 'jwt-token': jwt },
            signal,
          });
          if (!res.ok) {
            await res.body?.cancel();
            return false;
          }
          const payload = await res.json().catch(() => null);
          if (String(payload?.code) !== '0' || !payload?.result?.user) return false;
        } else {
          try {
            await verifyCampus('classroom', probeIO(vJar, signal));
          } catch {
            signal.throwIfAborted();
            return false;
          }
        }
        if (signal.aborted || state.lifetime.signal.aborted) return false;
        state.jar = mergeSession(state.jar, before, vJar);
        state.save();
        return true;
      }
      const jar = url.origin === classroomOrigin ? vJar : ocJar;
      const res = await sendCampus(jar, request, url, {
        method,
        body,
        headers: body !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
        signal,
      });
      const location = res.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(res.status) && location) {
        await res.body?.cancel();
        url = new URL(location, url);
        if (res.status !== 307 && res.status !== 308) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        return false;
      }
      const $ = load(await res.text());
      const form = $('#tool_form, #authorization_redirect_form').first();
      const action = form.attr('action');
      if (!form.length || form.attr('method')?.toLowerCase() !== 'post' || !action) return false;
      const params = new URLSearchParams();
      form.find('input[name]').each((_, el) => {
        params.append($(el).attr('name'), $(el).attr('value') ?? '');
      });
      url = new URL(action, url);
      method = 'POST';
      body = params.toString();
    }
    return false;
  } catch (e) {
    if (signal.aborted) throw e;
    return false;
  }
}

// Only merge the browser's changes: another request may have renewed a different domain while it ran.
function mergeSession(target, before, after) {
  const key = (c) => JSON.stringify([c.domain, c.path, c.key]);
  const original = new Map(before.serializeSync().cookies.map((c) => [key(c), c]));
  const incoming = new Map(after.serializeSync().cookies.map((c) => [key(c), c]));
  const latest = target.serializeSync();
  const values = new Map(latest.cookies.map((c) => [key(c), c]));
  for (const [id, c] of original)
    if (!incoming.has(id) && values.get(id)?.value === c.value) values.delete(id);
  for (const [id, c] of incoming) {
    const prior = original.get(id);
    if (prior && prior.value === c.value && prior.expires === c.expires && prior.maxAge === c.maxAge)
      continue;
    if (values.get(id)?.value === prior?.value) values.set(id, c);
  }
  return CookieJar.deserializeSync({ ...latest, cookies: [...values.values()] });
}

async function silentLogin(site, state, config, signal) {
  const before = state.jar.cloneSync();
  const { browser, context } = await openBrowser(true, before);
  const close = () => {
    void browser.close().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const page = await context.newPage();
    const candidates = [entries[site]];
    if (site === 'classroom' && config.get('CANVAS_TOKEN')) {
      const url = await canvasLaunch(createIO(signal, config), state).catch(() => null);
      if (url) candidates.unshift(url);
    }
    for (const url of candidates) {
      signal.throwIfAborted();
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 16000 });
      } catch {
        continue;
      }
      for (let check = 0; check < 8; check++) {
        signal.throwIfAborted();
        const here = URL.parse(page.url());
        if (here?.hostname === 'jaccount.sjtu.edu.cn' && check >= 2) break;
        const target = new URL(entries[site]).origin;
        if (
          here?.origin === target ||
          page.frames().some((frame) => URL.parse(frame.url())?.origin === target)
        ) {
          const jar = browserJar(await context.cookies());
          try {
            await verifyCampus(site, probeIO(jar, signal));
          } catch {
            await delay(350, undefined, { signal });
            continue;
          }
          if (signal.aborted || state.lifetime.signal.aborted) return;
          state.jar = mergeSession(state.jar, before, jar);
          state.save();
          return;
        }
        await delay(300, undefined, { signal });
      }
    }
    if (URL.parse(page.url())?.hostname === 'jaccount.sjtu.edu.cn') fail(expired);
    fail(
      site === 'graduate'
        ? '研究生系统未完成单点登录，请检查该账号的研究生权限。'
        : site === 'classroom'
          ? '课堂视频未能自动授权，请检查课程权限或 Canvas 课堂视频入口。'
          : expired,
    );
  } finally {
    signal.removeEventListener('abort', close);
    await browser.close().catch(() => {});
  }
}

async function loginRequired(site, url, response) {
  if ([401, 403].includes(response.status)) return true;
  if (response.status >= 300 && response.status < 400) {
    if (site === 'graduate') return true;
    const location = response.headers.get('location');
    const dest = location && URL.parse(location, url);
    return !!dest && (dest.hostname === 'jaccount.sjtu.edu.cn' || /login|sso/i.test(dest.pathname));
  }
  if (site === 'classroom' && response.status === 500 && url.pathname.endsWith('/authority/me')) return true;
  if (!response.ok) return false;
  const contentType = response.headers.get('content-type') ?? '';
  if (site === 'graduate') {
    const body = await response.clone().text();
    if (/^\s*</.test(body)) return true;
    try {
      const data = JSON.parse(body);
      return (
        ['401', '403'].includes(String(data?.code)) ||
        /未登录|登录超时|请重新登录|会话失效/.test(String(data?.msg))
      );
    } catch {
      return false;
    }
  }
  if (site === 'classroom' && (url.pathname.endsWith('/authority/me') || /json/i.test(contentType))) {
    const payload = await response
      .clone()
      .json()
      .catch(() => null);
    return (
      payload?.code === '-1' ||
      payload?.code === -1 ||
      [401, 403].includes(payload?.status) ||
      (!payload && /html/.test(contentType))
    );
  }
  if (site === 'teaching' && /text\/html/i.test(contentType)) {
    const text = await response.clone().text();
    return /jaccount\.sjtu\.edu\.cn\/jaccount\/jalogin|<title>[^<]*统一身份认证|<form[^>]+(?:action|id)=["'][^"']*login/i.test(
      text,
    );
  }
  return false;
}

export function stripClassroomCookies(rawJar) {
  const serialized =
    rawJar && typeof rawJar === 'object' ? rawJar : CookieJar.deserializeSync(rawJar).serializeSync();
  const cookies = Array.isArray(serialized.cookies) ? serialized.cookies : [];
  const filtered = cookies.filter(
    (c) => c.domain !== 'v.sjtu.edu.cn' && !c.domain?.endsWith('.v.sjtu.edu.cn'),
  );
  if (filtered.length === cookies.length) return null;
  return { ...serialized, cookies: filtered };
}

export function stripClassroomCookiesFromStore(store, expectedCampusBinding) {
  try {
    return store.update((saved) => {
      if (!saved?.CAMPUS_JAR) return null;
      if (expectedCampusBinding && saved.CAMPUS_BINDING && saved.CAMPUS_BINDING !== expectedCampusBinding)
        return null;
      const cleaned = stripClassroomCookies(saved.CAMPUS_JAR);
      if (!cleaned) return null;
      return {
        CAMPUS_JAR: cleaned,
        ...(saved.CAMPUS_BINDING ? { CAMPUS_BINDING: saved.CAMPUS_BINDING } : {}),
      };
    });
  } catch {
    return false;
  }
}

// One signed-in dsh profile shares a cookie jar across all four campus services.
export function campusAccess(store, env = {}) {
  let current;
  function invalidate() {
    current?.lifetime.abort();
    current = undefined;
  }
  function invalidateCanvas() {
    const expectedId = current?.id;
    if (current) {
      current.ltiToolUrl = undefined;
      current.ltiCanvasAccount = undefined;
      const pendingClassroom = current.pending.get('classroom');
      if (pendingClassroom) {
        pendingClassroom.abort();
        current.pending.delete('classroom');
      }
      try {
        const cleaned = stripClassroomCookies(current.jar.serializeSync());
        if (cleaned) {
          current.jar = CookieJar.deserializeSync(cleaned);
          current.lastSerialized = JSON.stringify(current.jar.serializeSync());
        }
      } catch {
        // Ignore jar serialization errors during invalidation.
      }
    }
    if (!env['SJTU_' + groups.campus[0]]) {
      stripClassroomCookiesFromStore(store, expectedId);
    }
  }
  function bind(config) {
    return async (url, init, request, signal, rawRequest = request) => {
      const id = config.account('campus');
      if (!id) fail('请先在交大账号中使用校园统一登录。');
      if (!current || current.id !== id) {
        if (settings(store, env).account('campus') !== id) fail('校园账号已切换，请重新查询。');
        invalidate();
        const initialJar = CookieJar.deserializeSync(config.secret('CAMPUS_JAR'));
        const state = {
          id,
          jar: initialJar,
          lastSerialized: JSON.stringify(initialJar.serializeSync()),
          pending: new Map(),
          lifetime: new AbortController(),
          save() {
            if (state !== current || state.lifetime.signal.aborted || env['SJTU_' + groups.campus[0]]) return;
            if (settings(store, env).account('campus') !== id) {
              invalidate();
              return;
            }
            const serialized = state.jar.serializeSync();
            const digest = JSON.stringify(serialized);
            if (digest === state.lastSerialized) return;
            const wrote = store.update((saved) => {
              if (!saved?.CAMPUS_JAR || (saved.CAMPUS_BINDING && saved.CAMPUS_BINDING !== id)) return null;
              return { CAMPUS_JAR: serialized, CAMPUS_BINDING: id };
            });
            if (wrote === false) {
              invalidate();
              return;
            }
            state.lastSerialized = digest;
          },
        };
        current = state;
      }
      const state = current;
      const combined = AbortSignal.any([
        signal,
        state.lifetime.signal,
        ...(init.signal ? [init.signal] : []),
      ]);
      const send = () => sendCampus(state.jar, request, url, { ...init, signal: combined }, state.save);
      const priorJar = state.jar;
      const site = siteByHost.get(url.hostname);
      // Pan already follows its own HTTPS SSO redirects and exchanges the code on each operation. Never replay writes.
      const res = await send();
      combined.throwIfAborted();
      if (!site || !(await loginRequired(site, url, res))) return res;
      await res.body?.cancel();
      combined.throwIfAborted();
      if (
        priorJar !== state.jar &&
        priorJar.getCookieStringSync(url.href) !== state.jar.getCookieStringSync(url.href)
      )
        return send();
      let pending = state.pending.get(site);
      if (!pending || pending.controller.signal.aborted) {
        const taskParent = AbortSignal.any([state.lifetime.signal, AbortSignal.timeout(40000)]);
        pending = startSharedTask(async (taskSignal) => {
          if (site === 'classroom' && config.get('CANVAS_TOKEN')) {
            if (await canvasHttpLogin(state, config, rawRequest, taskSignal)) return;
          }
          await silentLogin(site, state, config, taskSignal);
        }, taskParent);
        state.pending.set(site, pending);
        const clear = () => {
          if (state.pending.get(site) === pending) state.pending.delete(site);
        };
        pending.onSettled(clear);
      }
      try {
        await pending.join(combined);
      } catch (e) {
        combined.throwIfAborted();
        if (e instanceof ServiceError) throw e;
        fail('校园单点登录暂时无法续接，请检查网络与学校权限。');
      }
      combined.throwIfAborted();
      return send();
    };
  }
  return { bind, invalidate, invalidateCanvas };
}
