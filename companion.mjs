import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { browserOptions, campusAccess, startCampus, verifyCampus } from './campus.mjs';
import { siteForTool } from './device.mjs';
import teaching from './services/teaching.mjs';
import pan from './services/pan.mjs';
import { ServiceError, fail, settings, createIO, companionVault } from './runtime.mjs';

const tools = new Map([...teaching, ...pan].filter((t) => siteForTool.has(t.name)).map((t) => [t.name, t]));
export function localQuery(name, args) {
  const tool = tools.get(name);
  if (
    !tool ||
    !args ||
    Array.isArray(args) ||
    typeof args !== 'object' ||
    Object.keys(args).some((k) => !Object.hasOwn(tool.parameters, k))
  )
    fail('仅支持校园统一登录范围内的只读查询。');
  return tool;
}

// The remote application only sees the result of an approved query, never the jar or storage key.
export async function localCampus(current, remember, disk = companionVault()) {
  const { signal } = current.signal;
  let data = {};
  if (remember) {
    try {
      data = disk.read();
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
    }
  }
  let remembered = false;
  const store = {
    read: () => data,
    update: (fields) => {
      data = { ...data, ...fields };
      if (remembered) disk.update(fields);
    },
  };
  const session = campusAccess(store);
  current.access = session;
  current.io = (requestSignal) => {
    const config = settings(store, {});
    return createIO(requestSignal, { ...config, campus: session.bind(config) });
  };
  if (data.CAMPUS_JAR) {
    try {
      await verifyCampus('teaching', current.io(AbortSignal.any([signal, AbortSignal.timeout(26000)])));
      signal.throwIfAborted();
      remembered = true;
    } catch {
      signal.throwIfAborted();
      session.invalidate();
      data = {};
    }
  }
  if (!remembered) {
    const grant = await startCampus();
    current.grant = grant;
    try {
      signal.throwIfAborted();
      data = await grant.wait(signal);
    } finally {
      await grant.close();
      current.grant = undefined;
    }
  }
  signal.throwIfAborted();
  if (remember) {
    try {
      disk.update(data);
      remembered = true;
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      remembered = false;
    }
  }
  return remembered;
}

// The companion is bound to one explicitly trusted Web origin and one active browser tab.
export function trustedOrigin(value) {
  const parsed = URL.parse(value);
  if (
    !parsed ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    (parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)))
  )
    fail('请将 SJTU_DSH_ORIGIN 设为本人的 dsh Web 来源（协议和域名，不包含路径、令牌或参数）。');
  return parsed.origin;
}

function configuredOrigin() {
  let value = process.env.SJTU_DSH_ORIGIN;
  if (!value) {
    try {
      value = readFileSync(new URL('./companion-origin.txt', import.meta.url), 'utf8').trim();
    } catch {
      fail('启动前请配置 SJTU_DSH_ORIGIN 为你的 dsh Web 来源。');
    }
  }
  return trustedOrigin(value);
}

// A query's consent is always collected locally, outside the remote page and the school sign-in session.
async function approveQuery(origin, tool, args, signal) {
  signal.throwIfAborted();
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    headless: false,
    ...browserOptions(),
    args: ['--window-size=680,550'],
  });
  const close = () => {
    void browser.close().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const page = await browser.newPage({ viewport: null });
    await page.setContent(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>确认校园查询</title><style>body{max-width:590px;margin:36px auto;padding:0 20px;font:14px/1.65 system-ui;color-scheme:light dark;color:CanvasText;background:Canvas}h1{font-size:21px}pre{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #8885;border-radius:14px;padding:14px}button{margin-right:10px;padding:9px 18px;font:inherit;border:1px solid #8886;border-radius:12px;cursor:pointer}button:last-child{background:CanvasText;color:Canvas}</style><h1>允许本次只读查询？</h1><p></p><pre></pre><button>拒绝</button><button>仅允许这一次</button></html>`,
    );
    await page.evaluate(
      ({ origin, name, description, args }) => {
        document.querySelector('p').textContent = '结果将发给 ' + origin + ' 的当前 dsh 会话。';
        document.querySelector('pre').textContent =
          description + '\n' + name + '\n' + JSON.stringify(args, null, 2);
        document.querySelectorAll('button').forEach(
          (el, i) =>
            (el.onclick = (e) => {
              if (e.isTrusted) document.body.dataset.approval = i ? 'yes' : 'no';
            }),
        );
      },
      { origin, name: tool.name, description: tool.description, args },
    );
    await page.bringToFront();
    await page.waitForFunction(() => document.body.dataset.approval, null, { timeout: 90000 });
    return await page.evaluate(() => document.body.dataset.approval === 'yes');
  } catch {
    return false;
  } finally {
    signal.removeEventListener('abort', close);
    await browser.close().catch(() => {});
  }
}

export function localServer(trusted) {
  const origin = trustedOrigin(trusted);
  let session;
  function clear() {
    const old = session;
    session = undefined;
    if (!old) return;
    clearTimeout(old.timer);
    old.signal.abort();
    old.access?.invalidate();
    void old.grant?.close().catch(() => {});
  }
  async function login(current, remember) {
    try {
      const remembered = await localCampus(current, remember && process.env.SJTU_REMEMBER !== '0');
      if (session !== current) return;
      current.remembered = remembered;
      current.ready = true;
      clearTimeout(current.timer);
      current.timer = setTimeout(clear, 90000);
    } catch (err) {
      if (session !== current) return;
      current.error = err instanceof ServiceError ? err.message : '登录已取消，或未能打开学校页面。';
      clearTimeout(current.timer);
      current.timer = setTimeout(clear, 15000);
    }
  }
  const server = createServer(async (req, res) => {
    const send = (status, data) => {
      if (!res.writableEnded) {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(data));
      }
    };
    const address = '127.0.0.1:' + server.address().port;
    if (req.headers.host !== address) return send(403, {});
    if (req.method === 'GET' && req.url === '/') {
      const nonce = randomUUID();
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      });
      res.end(
        readFileSync(new URL('local-check.html', import.meta.url), 'utf8')
          .replace('<script>', `<script nonce="${nonce}">`)
          .replace('TRUSTED_ORIGIN', JSON.stringify(origin)),
      );
      return;
    }
    const same = req.headers.origin === `http://${address}`;
    if (req.url !== '/session' || (!same && req.headers.origin !== origin)) return send(403, {});
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type, X-SJTU-Local',
        'Access-Control-Allow-Private-Network': 'true',
      });
      res.end();
      return;
    }
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json' ||
      req.headers['x-sjtu-local'] !== '3'
    )
      return send(403, {});
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16384) return send(413, {});
      }
      const { action, id, remember, name, args } = JSON.parse(raw);
      if (action === 'health') return send(200, { ok: true, version: 3 });
      if (action === 'start') {
        if (typeof remember !== 'boolean') return send(400, {});
        if (session?.error) clear();
        if (session) fail('已有一个校园连接，请先在原 dsh 页面断开，或重启本机助手。');
        const current = { id: randomUUID(), signal: new AbortController(), timer: setTimeout(clear, 300000) };
        session = current;
        void login(current, remember);
        return send(200, { ok: true, id: current.id });
      }
      if (!session || session.id !== id) return send(410, { message: '本机连接已结束。' });
      const current = session;
      if (action === 'close') {
        clear();
        return send(200, { ok: true });
      }
      if (action === 'status') {
        if (current.error) {
          clear();
          return send(400, { message: current.error });
        }
        if (current.ready) current.timer.refresh();
        return send(200, { ok: true, ready: !!current.ready, remembered: !!current.remembered });
      }
      if (!current.ready) return send(409, {});
      if (action === 'forget') {
        clear();
        companionVault().clear();
        return send(200, { ok: true });
      }
      if (action !== 'query' || current.busy) return send(409, {});
      const spec = localQuery(name, args);
      current.busy = true;
      const signal = AbortSignal.any([current.signal.signal, AbortSignal.timeout(115000)]);
      try {
        if (!(await approveQuery(origin, spec, args, signal))) return send(200, { ok: true, result: null });
        signal.throwIfAborted();
        const result = await spec.run(args, current.io(signal));
        signal.throwIfAborted();
        send(200, { ok: true, result });
      } finally {
        current.busy = false;
      }
    } catch (err) {
      send(400, { message: err instanceof ServiceError ? err.message : '本机请求未完成。' });
    }
  });
  server.on('close', clear);
  server.requestTimeout = 15000;
  return server;
}

export async function companion() {
  const origin = configuredOrigin();
  const server = localServer(origin);
  server.listen(47831, '127.0.0.1');
  try {
    await once(server, 'listening');
  } catch (error) {
    if (error.code === 'EADDRINUSE')
      fail('本机 47831 端口已被占用。请先退出旧助手，或打开 http://127.0.0.1:47831/ 查看运行状态。');
    throw error;
  }
  console.log('本机登录组件已就绪。可打开 http://127.0.0.1:47831/ 检查连接。');
  console.log(
    `已允许 ${origin} 启动校园登录。请在该网页点击「校园统一登录」，学校窗口将自动弹出。关闭终端即可停止。`,
  );
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
