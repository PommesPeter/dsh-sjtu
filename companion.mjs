import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { campusSites, sessionIO, startCampus } from './campus.mjs';
import { siteForTool } from './device.mjs';
import teaching from './services/teaching.mjs';
import pan from './services/pan.mjs';
import { ServiceError, fail } from './runtime.mjs';

const tools = new Map([...teaching, ...pan].filter((t) => siteForTool.has(t.name)).map((t) => [t.name, t]));
export function localQuery(site, name, args) {
  const tool = tools.get(name);
  if (
    !tool ||
    siteForTool.get(name) !== site ||
    !args ||
    Array.isArray(args) ||
    typeof args !== 'object' ||
    Object.keys(args).some((k) => !Object.hasOwn(tool.parameters, k))
  )
    fail('该操作不属于此站点的只读查询。');
  return tool;
}

// The helper accepts same-origin requests from its own loopback page only. The campus session stays here.
export async function companion() {
  const address = '127.0.0.1:47831';
  let session;
  const pages = new Map();
  function clear() {
    const old = session;
    session = undefined;
    if (old) {
      clearTimeout(old.timer);
      old.signal.abort();
      void old.grant?.close().catch(() => {});
    }
  }
  const server = createServer(async (req, res) => {
    const send = (code, data) => {
      if (!res.writableEnded) {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(data));
      }
    };
    if (req.headers.host !== address || req.url !== '/') return send(403, {});
    if (req.method === 'GET') {
      const nonce = randomUUID();
      for (const [id, time] of pages) if (Date.now() - time > 300000) pages.delete(id);
      pages.set(nonce, Date.now());
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none';form-action 'none'`,
      });
      res.end(
        readFileSync(new URL('companion.html', import.meta.url), 'utf8').replace(
          '<script>',
          `<script nonce="${nonce}">`,
        ),
      );
      return;
    }
    const id = req.headers['x-sjtu-local'];
    if (
      req.method !== 'POST' ||
      req.headers.origin !== `http://${address}` ||
      !id ||
      (!pages.has(id) && session?.id !== id)
    )
      return send(403, {});
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16384) return send(413, {});
      }
      const { action, site, name, args } = JSON.parse(raw);
      if (action === 'start') {
        if (!pages.delete(id) || !Object.hasOwn(campusSites, site)) return send(400, {});
        if (session) fail('另一个窗口已经连接，请先在原窗口断开。');
        const current = { id, site, signal: new AbortController(), timer: setTimeout(clear, 300000) };
        session = current;
        try {
          const grant = await startCampus(site);
          if (current !== session) {
            await grant.close();
            return send(410, {});
          }
          current.grant = grant;
          const fields = await grant.wait(current.signal.signal);
          if (session !== current) return send(410, {});
          current.jar = fields.CAMPUS_JAR;
          await grant.close();
          current.grant = undefined;
          clearTimeout(current.timer);
          current.timer = setTimeout(clear, 90000);
          return send(200, { ok: true });
        } catch (e) {
          if (current === session) clear();
          throw e;
        }
      }
      if (session?.id !== id) return send(410, {});
      if (action === 'close') {
        clear();
        return send(200, { ok: true });
      }
      if (!session.jar) return send(409, {});
      session.timer.refresh();
      if (action === 'ping') return send(200, { ok: true });
      if (action !== 'query') return send(400, {});
      const spec = localQuery(session.site, name, args);
      const signal = AbortSignal.any([session.signal.signal, AbortSignal.timeout(75000)]);
      const result = await spec.run(args, sessionIO(session.jar, signal));
      signal.throwIfAborted();
      send(200, { ok: true, result });
    } catch (error) {
      send(400, {
        message: error instanceof ServiceError ? error.message : '登录或查询失败，请检查浏览器与学校网络。',
      });
    }
  });
  server.requestTimeout = 30000;
  server.listen(47831, '127.0.0.1');
  await once(server, 'listening');
  console.log(
    '交大登录助手已就绪。请回到 dsh Web → 交大账号 → 校园统一登录，选择站点后打开本机助手。按 Ctrl+C 断开。',
  );
  const stop = () => {
    clear();
    server.close();
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
