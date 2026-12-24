import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.mjs';
import { changes as community } from '../services/community.mjs';
import { changes as pan } from '../services/pan.mjs';

function registry(approval) {
  const all = new Map();
  apply({
    tools: {
      register(tool) {
        assert(!all.has(tool.name));
        all.set(tool.name, tool);
      },
    },
    get: (key) => (key === 'approval' ? approval : undefined),
  });
  return all;
}
const exec = { agent: {}, callId: 'plugin-check', signal: new AbortController().signal };

test('dsh SDK registers distinct tools, validates arguments and propagates abort', async () => {
  const tools = registry();
  const download = tools.get('sjtu_canvas_download');
  await assert.rejects(download.execute({ fileId: '1' }, exec), { code: 'INVALID_ARGS' });
  await assert.rejects(download.execute({ fileId: 1, credential: 'forbidden' }, exec), {
    code: 'INVALID_ARGS',
  });
  await assert.rejects(download.execute({ fileId: 1 }, { ...exec, signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  assert(!tools.has('sjtu_mail_send'));
});

test('each write requires a fresh grant, and a missing approver fails closed', async () => {
  const deny = registry({
    async request() {
      return 'rejected';
    },
  });
  const missing = registry();
  for (const item of [...community, ...pan]) {
    const args = Object.fromEntries(
      Object.entries(item.parameters)
        .filter(([, p]) => p.required)
        .map(([k, p]) => [k, p.type === 'number' ? 2 : 'review']),
    );
    await assert.rejects(deny.get(item.name).execute(args, exec), { code: 'APPROVAL_REJECTED' });
    await assert.rejects(missing.get(item.name).execute(args, exec), { code: 'APPROVAL_UNAVAILABLE' });
  }
});

test('approved operation runs once, request details match preview; rejection cannot reuse prior approval', async (t) => {
  const old = process.env.SJTU_JCOURSE_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.SJTU_JCOURSE_KEY;
    else process.env.SJTU_JCOURSE_KEY = old;
  });
  process.env.SJTU_JCOURSE_KEY = 'test-only';
  const prompts = [];
  const tools = registry({
    request: async (p) => {
      prompts.push(p);
      return prompts.length === 1 ? 'allowed-once' : 'rejected';
    },
  });
  const http = t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 9 }));
  const vote = tools.get('sjtu_jcourse_vote');
  const args = { review_id: 123, vote_type: 1 };
  assert.deepEqual(await vote.execute(args, exec), { ok: true, id: 9 });
  await assert.rejects(vote.execute(args, exec), { code: 'APPROVAL_REJECTED' });
  assert.equal(prompts.length, 2);
  assert(prompts[0].reason.includes(JSON.stringify(args, null, 2)));
  assert.equal(http.mock.callCount(), 1);
  const [url, init] = http.mock.calls[0].arguments;
  assert.equal(url.pathname, '/api/review/123/vote');
  assert.deepEqual(JSON.parse(init.body), { vote_type: 1 });
});
