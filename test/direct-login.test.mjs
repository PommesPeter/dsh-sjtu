import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { localServer, trustedOrigin } from '../companion.mjs';
import { accountManager } from '../accounts.mjs';

const trusted = 'https://personal.example.org';
async function fixture(t) {
  const server = localServer(trusted);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = `http://127.0.0.1:${server.address().port}/session`;
  const send = (data, origin = trusted, method = 'POST') =>
    fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: origin, 'X-SJTU-Local': '3' },
      ...(method === 'POST' ? { body: JSON.stringify(data) } : {}),
    });
  return send;
}

test('local launch permits only the configured HTTPS origin and no URL or session secrets in the response', async (t) => {
  for (const origin of [
    'https://personal.example.org/?open=private',
    'http://untrusted.invalid',
    'https://other:pass@untrusted.invalid/',
    '*',
    'null',
  ])
    assert.throws(() => trustedOrigin(origin));
  const send = await fixture(t);
  let opens = 0,
    closed = false;
  const page = {
    url: () => 'https://jaccount.sjtu.edu.cn/jaccount/jalogin',
    goto: async (url) => {
      assert.equal(url, 'https://i.sjtu.edu.cn/jaccountlogin');
    },
  };
  t.mock.method(chromium, 'launch', async (options) => {
    opens++;
    assert.equal(options.headless, false);
    return {
      newContext: async () => ({ newPage: async () => page, pages: () => [page] }),
      isConnected: () => !closed,
      close: async () => {
        closed = true;
      },
    };
  });
  const start = { action: 'start', remember: false };
  for (const origin of ['null', 'https://personal.example.org.attacker.invalid', 'https://example.net'])
    assert.equal((await send(start, origin)).status, 403);
  assert.equal(opens, 0);
  const preflight = await send(null, trusted, 'OPTIONS');
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), trusted);
  assert.equal(preflight.status, 204);
  const { id } = await (await send(start)).json();
  assert(id);
  assert.equal((await send({ action: 'status', id: 'not-the-owner' })).status, 410);
  assert.deepEqual(await (await send({ action: 'status', id })).json(), {
    ok: true,
    ready: false,
    remembered: false,
  });
  assert.equal((await send(start)).status, 400);
  assert.equal(opens, 1);
  assert.equal((await send({ action: 'close', id })).status, 200);
  assert(closed);
  assert.equal((await send({ action: 'status', id })).status, 410);
});

test('local self-check and user-opened compatibility window pin their origin and never start login on GET', async (t) => {
  const server = localServer(trusted);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert(html.includes(JSON.stringify(trusted)));
  assert(!html.includes('TRUSTED_ORIGIN'));
  const query = (origin) =>
    fetch(base + '/session', {
      method: 'POST',
      headers: { Origin: origin, 'X-SJTU-Local': '3', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'health' }),
    });
  assert.equal((await query('http://127.0.0.1:9')).status, 403);
  assert.equal((await query(base)).status, 200);
  assert.equal((await query(trusted)).status, 200);
});

test('the settings form keeps its normal same-origin policy; only its separate local transport may contact loopback', async (t) => {
  const manager = accountManager({ SJTU_WEB_STORE: 'memory' });
  t.after(() => manager.dispose());
  const view = async (query) => manager.handle(new Request(trusted + '/api/sjtu/accounts' + query));
  for (const [query, local] of [
    ['', false],
    ['?view=campus-link', true],
  ]) {
    const r = await view(query);
    const policy = r.headers.get('content-security-policy');
    assert.equal(policy.includes('http://127.0.0.1:47831'), local);
    assert(policy.includes("frame-ancestors 'self'"));
    const html = await r.text();
    const nonce = policy.match(/'nonce-([^']+)'/)[1];
    assert(html.includes(`<script nonce="${nonce}">`));
    const source = html.split(`<script nonce="${nonce}">`)[1].split('</script>')[0];
    new Function(source);
  }
});
