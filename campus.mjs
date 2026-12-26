import { setTimeout as delay } from 'node:timers/promises';
import { CookieJar } from 'tough-cookie';
import { browserJar, createIO, fail, settings } from './runtime.mjs';
import { currentSemester } from './services/teaching-site.mjs';
import { scheduleRequest } from './services/teaching-schedule.mjs';
import { readGraduateSchedule } from './services/teaching-graduate.mjs';
import { checkLogin } from './services/teaching-classroom.mjs';
import { panLogin, verifyPan } from './services/pan.mjs';

export const campusSites = {
  teaching: {
    name: '教学信息服务网',
    origin: 'https://i.sjtu.edu.cn',
    entry: 'https://i.sjtu.edu.cn/jaccountlogin',
  },
  graduate: {
    name: '研究生系统',
    origin: 'https://yjs.sjtu.edu.cn',
    entry: 'https://yjs.sjtu.edu.cn/gsapp/sys/wdkbapp/*default/index.do?THEME=purple&EMAP_LANG=zh#/xskcb',
  },
  classroom: {
    name: '课堂视频',
    origin: 'https://v.sjtu.edu.cn',
    entry: 'https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/',
  },
  pan: { name: '交大云盘', origin: 'https://pan.sjtu.edu.cn', entry: panLogin },
};
export async function verifyCampus(site, io) {
  if (site === 'teaching') {
    const { url, options } = scheduleRequest(currentSemester());
    const response = await io.campus(url, options);
    if (!response.ok || !Array.isArray((await response.json().catch(() => null))?.kbList))
      fail('教务网尚未确认登录，请完成学校认证。');
  } else if (site === 'graduate') await readGraduateSchedule(io, currentSemester());
  else if (site === 'classroom') await checkLogin(io);
  else if (site === 'pan') await verifyPan(io);
  else fail('请选择可用的校园站点。');
}

export function sessionIO(jar, signal) {
  return createIO(signal, settings({ read: () => ({ CAMPUS_JAR: jar }) }, {}));
}

export async function startCampus(site, saved) {
  if (!Object.hasOwn(campusSites, site)) fail('请选择教务网、研究生系统、课堂视频或云盘。');
  const { entry, origin } = campusSites[site];
  const { chromium } = await import('playwright-core');
  const browser = await chromium
    .launch({
      headless: false,
      channel: process.env.SJTU_BROWSER || 'chrome',
      args: ['--window-size=1000,800'],
    })
    .catch(() => fail('无法打开独立窗口，请检查本机 Chrome 或将 SJTU_BROWSER 设置为 msedge。'));
  try {
    const context = await browser.newContext({ viewport: null, acceptDownloads: false });
    if (saved) {
      const jar = CookieJar.deserializeSync(saved);
      const cookies = (await jar.store.getAllCookies()).filter((c) => c.expiryTime() > Date.now());
      await context.addCookies(
        cookies.map((c) => ({
          name: c.key,
          value: c.value,
          domain: (c.hostOnly ? '' : '.') + c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          ...(Number.isFinite(c.expiryTime()) ? { expires: Math.floor(c.expiryTime() / 1000) } : {}),
        })),
      );
    }
    const page = await context.newPage();
    await page.goto(entry, { waitUntil: 'commit', timeout: 45000 });
    let retryAt = 0;
    async function check(signal) {
      signal.throwIfAborted();
      if (!browser.isConnected() || !context.pages().length) fail('登录窗口已关闭。');
      const reached = context.pages().some((p) =>
        p.frames().some((f) => {
          const u = URL.parse(f.url());
          return u?.origin === origin && u.pathname !== '/jaccountlogin';
        }),
      );
      if (!reached || Date.now() < retryAt) return null;
      const snapshot = browserJar(await context.cookies()).serializeSync();
      if (!snapshot.cookies.length) return null;
      const io = sessionIO(snapshot, AbortSignal.any([signal, AbortSignal.timeout(14000)]));
      try {
        await verifyCampus(site, io);
      } catch {
        signal.throwIfAborted();
        retryAt = Date.now() + 4000;
        return null;
      }
      signal.throwIfAborted();
      if (!browser.isConnected() || !context.pages().length) fail('登录窗口已关闭。');
      return { CAMPUS_JAR: snapshot };
    }
    return {
      check,
      close: () => browser.close(),
      async wait(signal) {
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
