import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { doctor } from '../services/dela.mjs';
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

test('missing Dela installation is diagnosed without loading any scripts or requiring a login', async (t) => {
  const root = await temp(t);
  const d = await doctor({ probe: true }, new AbortController().signal, { DELA_ROOT: root });
  assert.equal(d.checks.dependencies, false);
  assert.equal(d.started, 0);
  assert.equal(d.available, 0);
  assert(d.skills.every((x) => !x.exists));
  assert.equal(
    d.skills.reduce((n, x) => n + x.expected, 0),
    62,
  );
});

test('human command manages local tasks without a model or Canvas binding', async (t) => {
  const dir = await temp(t);
  const signal = AbortSignal.timeout(10000);
  const command = campusCommand(todos, () => {
    const io = createIO(signal, settings({ read: () => ({}) }, {}), dir);
    io.cachedAssignments = () => cachedAssignments(io);
    return io;
  });
  const send = (rawInput) => command.handler({ rawInput, signal });
  const added = await send(' add 完成报告');
  const id = added.text.match(/[a-f0-9-]{36}/)[0];
  assert((await send(' todos')).text.includes('完成报告'));
  assert.equal((await send(' remove ' + id)).kind, 'success');
  assert(!(await send(' todos')).text.includes('完成报告'));
});

test('standalone registration protects arbitrary export directories and personal data changes', async () => {
  const tools = new Map();
  const ctx = { tools: { register: (t) => tools.set(t.name, t) }, get: () => undefined };
  await apply(ctx);
  for (const [name, args] of [
    ['save_todo', { title: '报告' }],
    ['remove_todo', { id: 'x' }],
    ['link_shuiyuan_topic', { topicId: 1 }],
    ['link_canvas_source', { sourceId: 'page', directory: '/tmp' }],
    ['download_classroom_transcripts', { courseId: 1, videoIds: '1', directory: '/tmp' }],
  ]) {
    await assert.rejects(tools.get('sjtu_' + name).execute(args, { signal: new AbortController().signal }), {
      code: 'APPROVAL_UNAVAILABLE',
    });
  }
});

if (process.env.SJTU_TEST_DELA_ROOT)
  test('Dela 3.5: eight real help scripts expose 62 operations with approval before dispatch', async (t) => {
    const userData = await temp(t);
    const prior = { ...process.env };
    t.after(() => {
      for (const key of ['DELA_ROOT', 'DELA_USER_DATA', 'DELA_STORAGE', 'SJTU_DELA_MODE']) {
        if (prior[key] === undefined) delete process.env[key];
        else process.env[key] = prior[key];
      }
    });
    Object.assign(process.env, {
      DELA_ROOT: process.env.SJTU_TEST_DELA_ROOT,
      DELA_USER_DATA: userData,
      DELA_STORAGE: userData,
      SJTU_DELA_MODE: 'bridge',
    });
    const tools = new Map();
    await apply({ tools: { register: (t) => tools.set(t.name, t) }, get: () => undefined });
    const exec = { signal: AbortSignal.timeout(60000) };
    const d = await tools.get('sjtu_dela_doctor').execute({ probe: true }, exec);
    assert.equal(d.started, 8);
    assert.equal(d.available, 62);
    assert.equal(tools.size, 63);
    const v = await tools.get('sjtu_dela_shuiyuan_shuiyuan_status').execute({}, exec);
    assert.equal(v.result.connected, false);
    await assert.rejects(tools.get('sjtu_dela_jcourse_vote').execute({ review_id: 1, vote_type: 1 }, exec), {
      code: 'APPROVAL_UNAVAILABLE',
    });
  });
