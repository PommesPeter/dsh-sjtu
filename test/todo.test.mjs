import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { validateArgs } from '@deepseek-ai/dsh-tools';
import todos from '../services/todo.mjs';
import { fail } from '../runtime.mjs';

const { sjtu_query_todos: query, sjtu_save_todo: save, sjtu_remove_todo: remove } = Object.fromEntries(
  todos.map(({ name, run }) => [name, run]),
);
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-todo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { home: join(dir, 'private'), fail, cachedAssignments: async () => [] };
}

const due = { kind: 'due', at: '2026-11-23T00:00:00+08:00' };
const span = { kind: 'span', start: '2026-11-22T15:30:00Z', end: '2026-11-22T16:00:00Z' };
const allDay = { kind: 'allDay', startDate: '2026-11-22', endDate: '2026-11-23' };

test('dsh accepts each schedule and explicit null, rejects mixed or incomplete schedules', () => {
  const { parameters } = todos.find((tool) => tool.name === 'sjtu_save_todo');
  const errors = (time) => validateArgs(parameters, { title: '开会', time });
  for (const time of [due, span, allDay, null]) assert.deepEqual(errors(time), []);
  assert(errors({ ...due, start: span.start }).length);
  assert(errors({ kind: 'span', start: span.start }).length);
});

test('personal todos persist privately and update only the supplied fields', async (t) => {
  const io = await fixture(t);
  const { item } = await save({ title: ' 读书 ', notes: 'Chapter 1', time: due, color: 'teal' }, io);
  assert.equal(item.title, '读书');
  assert.equal(item.status, 'open');
  if (process.platform !== 'win32') {
    assert.equal((await stat(io.home)).mode & 0o077, 0);
    assert.equal((await stat(join(io.home, 'todos.sqlite'))).mode & 0o077, 0);
  }
  const reopened = { ...io };
  assert.deepEqual((await query({ query: 'chapter' }, reopened)).items, [item]);
  assert.equal((await query({}, await fixture(t))).total, 0);
  const { id } = item;
  const { item: done } = await save({ id, title: '读书笔记', completed: true }, reopened);
  assert(done.completedAt);
  assert.deepEqual(done, { ...item, title: '读书笔记', status: 'done', completedAt: done.completedAt });
  const { item: edited } = await save({ id, title: '笔记', time: null, notes: '' }, io);
  assert.deepEqual(edited, { ...done, title: '笔记', time: null, notes: '' });
  const { item: open } = await save({ id, title: '笔记', completed: false }, io);
  assert.equal(open.completedAt, null);
  assert.equal(open.status, 'open');
  assert.deepEqual(await remove({ id }, reopened), { removedId: id });
  await assert.rejects(remove({ id }, io), /不存在/);
  await assert.rejects(save({ id, title: '重复' }, io), /不存在/);
  assert.equal((await query({}, reopened)).total, 0);
});

test('Shanghai date ranges are inclusive by day; midnight deadlines belong to the next day', async (t) => {
  const io = await fixture(t);
  await save({ title: '未排期' }, io);
  await save({ title: '跨日', time: allDay }, io);
  await save({ title: '截止', time: due }, io);
  await save({ title: '晚会', time: span }, io);
  const titles = async (args) => (await query(args, io)).items.map((item) => item.title);
  assert.deepEqual(await titles({}), ['跨日', '晚会', '截止', '未排期']);
  assert.deepEqual(await titles({ endAt: '2026-11-21T16:00:00Z' }), []);
  assert.deepEqual(await titles({ startAt: '2026-11-22T15:45:00Z', endAt: due.at }), ['跨日', '晚会']);
  assert.deepEqual(await titles({ startAt: due.at }), ['跨日', '截止']);
  assert.deepEqual(await titles({ startAt: '2026-11-23T15:59:59Z' }), ['跨日']);
  assert.deepEqual(await titles({ startAt: '2026-11-23T16:00:00Z' }), []);
});

test('rejects crossing Shanghai midnight, invalid dates, reversed ranges and invalid pagination', async (t) => {
  const io = await fixture(t);
  for (const time of [
    { ...span, end: '2026-11-22T16:00:01Z' },
    { ...span, end: span.start },
    { ...allDay, endDate: '2026-11-21' },
    { ...allDay, startDate: '2026-02-29' },
    { ...due, at: '2026-11-22T00:00:00' },
  ]) await assert.rejects(save({ title: '无效安排', time }, io));
  await assert.rejects(save({ title: '  ' }, io));
  for (const args of [{ startAt: due.at, endAt: span.end }, { limit: 101 }, { offset: -1 }, { limit: 1.5 }])
    await assert.rejects(query(args, io));
  assert.equal((await query({}, io)).total, 0);
});

test('Canvas cache merges before filtering and paging, remains read-only and is never persisted', async (t) => {
  const io = await fixture(t);
  await save({ title: '个人', time: span }, io);
  const course = { courseId: 3, courseName: '操作系统' };
  const cached = [
    { ...course, id: '3:1', title: '作业一', status: 'done', dueAt: due.at },
    { ...course, id: '3:2', title: '线下', status: 'unknown', dueAt: null },
  ];
  const withCache = { ...io, cachedAssignments: async () => cached };
  const first = await query({ limit: 1 }, withCache);
  assert.equal(first.total, 3);
  assert.equal(first.items[0].source, 'personal');
  assert.equal(first.nextOffset, 1);
  const rest = await query({ offset: first.nextOffset, limit: 2 }, withCache);
  assert.equal(rest.nextOffset, null);
  assert.deepEqual(rest.items.map((item) => item.id), ['canvas:3:1', 'canvas:3:2']);
  assert.deepEqual((await query({ query: '操作系统' }, withCache)).items, rest.items);
  assert.deepEqual((await query({ completed: false }, withCache)).items, first.items);
  assert.deepEqual((await query({ completed: true, startAt: due.at }, withCache)).items, [rest.items[0]]);
  const { id } = rest.items[0];
  await assert.rejects(save({ id, title: '替换' }, withCache), /只读/);
  await assert.rejects(remove({ id }, withCache), /只读/);
  assert.equal((await query({}, io)).total, 1);
});

test('query_todos propagates Canvas unsynced, partial-failure and healthy syncedAt metadata', async (t) => {
  const io = await fixture(t);
  await save({ title: '本地事项' }, io);

  // Array-only legacy fallback stays compatible
  const legacy = await query({}, { ...io, cachedAssignments: async () => [] });
  assert.equal(legacy.total, 1);
  assert.equal(legacy.canvas.configured, false);
  assert.equal(legacy.coverage.complete, true);

  // Canvas configured but unsynced
  const unsynced = await query({}, {
    ...io,
    cachedAssignmentsState: async () => ({ configured: true, syncedAt: null, error: null, items: [] }),
  });
  assert.equal(unsynced.canvas.configured, true);
  assert.equal(unsynced.canvas.syncedAt, null);
  assert.equal(unsynced.canvas.complete, false);
  assert.equal(unsynced.coverage.complete, false);
  assert.match(unsynced.coverage.warnings[0], /尚未同步/);

  // Canvas partial failure with syncedAt
  const syncedAt = '2026-12-01T08:00:00.000Z';
  const partial = await query({}, {
    ...io,
    cachedAssignmentsState: async () => ({
      configured: true,
      syncedAt,
      error: '课程 4 作业获取失败，保留已有缓存。',
      items: [],
    }),
  });
  assert.equal(partial.canvas.syncedAt, syncedAt);
  assert.equal(partial.canvas.complete, false);
  assert.match(partial.canvas.error, /4/);
  assert.equal(partial.coverage.complete, false);

  // Canvas healthy
  const healthy = await query({}, {
    ...io,
    cachedAssignmentsState: async () => ({ configured: true, syncedAt, error: null, items: [] }),
  });
  assert.equal(healthy.canvas.syncedAt, syncedAt);
  assert.equal(healthy.canvas.complete, true);
  assert.equal(healthy.coverage.complete, true);

  // Legacy io.cachedAssignments with non-enumerable CANVAS_CACHE_META preserves failure info
  const { CANVAS_CACHE_META } = await import('../services/canvas-cache.mjs');
  const legacyItems = [];
  Object.defineProperty(legacyItems, CANVAS_CACHE_META, {
    value: {
      configured: true,
      syncedAt,
      error: '课程 4、7 作业获取失败，保留已有缓存。',
      failedCourses: [4, 7],
    },
    enumerable: false,
  });
  const legacyMeta = await query({}, { ...io, cachedAssignments: async () => legacyItems });
  assert.equal(legacyMeta.canvas.configured, true);
  assert.equal(legacyMeta.canvas.syncedAt, syncedAt);
  assert.deepEqual(legacyMeta.canvas.failedCourses, [4, 7]);
  assert.equal(legacyMeta.canvas.complete, false);
  assert.equal(legacyMeta.coverage.complete, false);
});
