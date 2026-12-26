import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { apply } from '../index.mjs';
import { createIO, settings } from '../runtime.mjs';
import { campusCommand } from '../commands.mjs';
import todos from '../services/todo.mjs';
import { cachedAssignments } from '../services/canvas.mjs';

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'sjtu-host-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('human command manages local tasks without a model or Canvas binding in zh and en', async (t) => {
  const dir = await temp(t);
  const signal = AbortSignal.timeout(10000);
  let lang = 'zh';
  const command = campusCommand(
    todos,
    () => {
      const io = createIO(signal, settings({ read: () => ({}) }, {}), dir);
      io.cachedAssignments = () => cachedAssignments(io);
      return io;
    },
    () => lang,
  );
  const send = (rawInput) => command.handler({ rawInput, signal });
  assert.equal((await send(' login')).text, '打开交大账号管理');
  const added = await send(' add 完成报告');
  const id = added.text.match(/[a-f0-9-]{36}/)[0];
  assert((await send(' todos')).text.includes('完成报告'));
  lang = 'en';
  assert.equal((await send(' login')).text, 'Open SJTU Accounts');
  assert((await send(' todos')).text.includes('1 total, showing 1'));
  assert((await send(' status')).text.includes('SJTU'));
  assert.equal((await send(' remove ' + id)).kind, 'success');
  assert((await send(' todos')).text.includes('No todos yet'));
});

test('/sjtu todos shows Canvas unsynced, partial failure and syncedAt status in zh and en', async (t) => {
  const dir = await temp(t);
  const signal = AbortSignal.timeout(10000);
  let lang = 'zh';
  let canvasState = { configured: true, syncedAt: null, error: null, items: [] };
  const command = campusCommand(
    todos,
    () => {
      const io = createIO(signal, settings({ read: () => ({}) }, {}), dir);
      io.cachedAssignmentsState = async () => canvasState;
      return io;
    },
    () => lang,
  );
  const send = (rawInput) => command.handler({ rawInput, signal });

  assert.match((await send(' todos')).text, /尚未同步/);
  lang = 'en';
  assert.match((await send(' todos')).text, /not synced yet/i);

  const syncedAt = '2026-12-01T08:00:00.000Z';
  canvasState = { configured: true, syncedAt, error: '课程 2 失败', failedCourses: [2], items: [] };
  lang = 'zh';
  assert.match((await send(' todos')).text, /部分同步失败.*2026-12-01T08:00:00.000Z/);
  lang = 'en';
  const enPartial = (await send(' todos')).text;
  assert.match(enPartial, /partially failed.*2026-12-01T08:00:00.000Z.*courses 2/i);
  assert.doesNotMatch(enPartial, /课程/);

  canvasState = { configured: true, syncedAt, error: null, items: [] };
  lang = 'zh';
  assert.match((await send(' todos')).text, /Canvas 作业同步时间：2026-12-01T08:00:00.000Z/);
  lang = 'en';
  assert.match((await send(' todos')).text, /Canvas assignments synced at: 2026-12-01T08:00:00.000Z/);
});

test('standalone registration protects arbitrary export directories and personal data changes', async (t) => {
  const oldStore = process.env.SJTU_WEB_STORE;
  t.after(() => {
    if (oldStore === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = oldStore;
  });
  process.env.SJTU_WEB_STORE = 'memory';
  const tools = new Map();
  const ctx = { tools: { register: (tool) => tools.set(tool.name, tool) }, get: () => undefined };
  apply(ctx);
  const sjtu = tools.get('sjtu');
  for (const [op, args] of [
    ['save_todo', { title: '报告' }],
    ['remove_todo', { id: 'x' }],
    ['link_shuiyuan_topic', { topicId: 1 }],
    ['link_canvas_source', { sourceId: 'page', directory: '/tmp' }],
    ['download_classroom_transcripts', { courseId: 1, videoIds: '1', directory: '/tmp' }],
  ]) {
    await assert.rejects(sjtu.execute({ op, args }, { signal: new AbortController().signal }), {
      code: 'APPROVAL_UNAVAILABLE',
    });
  }
});

test('skill provider satisfies dsh-skill contract and respects AbortSignal', async (t) => {
  const oldStore = process.env.SJTU_WEB_STORE;
  t.after(() => {
    if (oldStore === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = oldStore;
  });
  process.env.SJTU_WEB_STORE = 'memory';
  const providers = [];
  apply({
    tools: { register() {} },
    get: () => undefined,
    inject(deps, fn) {
      if (deps.includes('skills')) {
        fn({
          skills: {
            registerProvider: (create) =>
              providers.push(create({ signal: new AbortController().signal, invalidate() {} })),
          },
        });
      }
    },
  });
  assert.equal(providers.length, 1);
  const provider = providers[0];
  assert.equal(provider.name, 'dsh-sjtu');
  const list = await provider.list({ signal: new AbortController().signal });
  assert.equal(list.length, 10);
  for (const candidate of list) {
    assert.match(candidate.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.equal(candidate.provider, 'dsh-sjtu');
    assert.equal(candidate.rank, 600);
    assert.equal(candidate.invocation.modelInvocable, true);
    assert.equal(candidate.invocation.userInvocable, true);
    const loaded = await provider.get(candidate, { signal: new AbortController().signal });
    assert.equal(loaded.name, candidate.name);
    assert(loaded.content.includes('sjtu({ op, args })'));
    assert(!loaded.content.includes('dela_doctor'));
  }
  await assert.rejects(provider.list({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  await assert.rejects(provider.get(list[0], { signal: AbortSignal.abort() }), { name: 'AbortError' });
});
