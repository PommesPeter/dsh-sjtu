import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import tools from '../services/teaching.mjs';

const semester = '2026-2027-1';
const sync = tools.find((item) => item.name === 'sjtu_sync_schedule');
const query = tools.find((item) => item.name === 'sjtu_query_schedule');
const dates = { startDate: '2026-09-14', endDate: '2026-09-14' };
const student = { kcmc: '物理', xqj: '1', jcs: '1-2', cdmc: '上院', zcd: '1-8周(单)' };
const table = {
  rqazcList: ['第2周 2026/09/21', { rq: '2026-09-14' }, '2026-02-30'],
  kbList: [{ ...student, kcmc: '实验', jcs: '11-13', zcd: '1周、2-6周（双）' }, student],
};

async function fixture(t, ...replies) {
  const home = await mkdtemp(join(tmpdir(), 'sjtu-timetable-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const io = {
    home,
    account(key) {
      assert.equal(key, 'campus');
      return 'account-a';
    },
    fail(message) {
      throw new Error(message);
    },
    async campus(url) {
      assert.ok(replies.length, `Unexpected request to ${new URL(url).hostname}`);
      return Response.json(replies.shift());
    },
  };
  return {
    io,
    sync: (args = {}) => sync.run({ semester, ...args }, io),
    query: (args = dates) => query.run({ semester, ...args }, io),
  };
}

test('cached schedule: inclusive Shanghai days, week parity, period 13 and UTC overlap boundaries', async (t) => {
  const cache = await fixture(t, table);
  const result = await cache.sync();
  assert.equal(result.semesterStart, '2026-09-14');
  assert.equal(result.source, 'undergraduate');
  const first = await cache.query();
  assert.equal(first.timezone, 'Asia/Shanghai');
  assert.deepEqual(first.freshness, { kind: 'cached', syncedAt: result.syncedAt });
  assert.deepEqual(first.coverage, { scope: `cached_lessons:${semester}`, complete: true });
  assert.deepEqual(
    first.items.map((item) => [item.title, item.startAt, item.endAt, item.location]),
    [
      ['物理', '2026-09-14T00:00:00.000Z', '2026-09-14T01:40:00.000Z', '上院'],
      ['实验', '2026-09-14T10:00:00.000Z', '2026-09-14T12:20:00.000Z', '上院'],
    ],
  );
  const more = await cache.query({ startDate: '2026-09-15', endDate: '2026-09-28' });
  assert.deepEqual(
    more.items.map((item) => item.title),
    ['实验', '物理'],
  );
  const gap = await cache.query({ startAt: '2026-09-14T01:40:00Z', endAt: '2026-09-14T10:00:00Z' });
  assert.equal(gap.items.length, 0);
  const overlap = await cache.query({ startAt: '2026-09-14T01:39:59Z', endAt: '2026-09-14T10:00:01Z' });
  assert.equal(overlap.items.length, 2);
});

test('cached schedule: isolate accounts and semesters, reject signed-out reads and preserve a prior sync', async (t) => {
  const cache = await fixture(t, table, { kbList: [] }, { kbList: [student] });
  const missing = await cache.query();
  assert.equal(missing.coverage.complete, false);
  assert.match(missing.coverage.warnings[0], /sjtu_sync_schedule/);
  await cache.sync();
  await assert.rejects(cache.sync({ source: 'undergraduate' }), /课表为空/);
  assert.equal((await cache.query()).items.length, 2);
  const refreshed = await cache.sync();
  assert.equal(refreshed.semesterStart, '2026-09-14');
  assert.equal((await cache.query()).items.length, 1);
  assert.equal((await cache.query({ ...dates, semester: '2026-2027-2' })).coverage.complete, false);
  cache.io.account = () => 'account-b';
  const other = await cache.query();
  assert.equal(other.coverage.complete, false);
  assert.deepEqual(other.items, []);
  cache.io.account = () => null;
  await assert.rejects(cache.query(), /登录/);
  await assert.rejects(cache.sync(), /登录/);
});

test('cached schedule: report missing start dates and omitted periods; manual override normalizes to Monday', async (t) => {
  const data = { kbList: [student, { ...student, kcmc: '无节次', jcs: '' }] };
  const cache = await fixture(t, data, data);
  assert.equal((await cache.sync()).semesterStart, null);
  const incomplete = await cache.query();
  assert.equal(incomplete.coverage.complete, false);
  assert.match(incomplete.coverage.warnings[0], /semesterStart/);
  await cache.sync({ semesterStart: '2026-09-16' });
  const result = await cache.query();
  assert.equal(result.items[0].title, '物理');
  assert.equal(result.coverage.complete, false);
  assert.match(result.coverage.warnings[0], /无节次/);
});

test('cached schedule: empty undergraduate response falls back to the graduate timetable and masks weeks', async (t) => {
  const row = { BJDM: 'class-a', XQ: 2, KCMC: '研究课', KSJCDM: '3', JSJCDM: '4', ZCBH: '0101' };
  const schedule = { code: 0, datas: { xspkjgcx: { rows: [row] } } };
  const courses = { code: '0', datas: { xsjxrwcx: { rows: [{ BJDM: 'class-a', SCSKRQ: '2026-09-22' }] } } };
  const cache = await fixture(t, { kbList: [] }, schedule, courses, schedule, courses);
  const result = await cache.sync();
  assert.equal(result.source, 'graduate');
  assert.equal(result.semesterStart, '2026-09-14');
  const items = (await cache.query({ ...dates, endDate: '2026-10-11' })).items;
  assert.deepEqual(
    items.map((item) => item.startAt),
    ['2026-09-22T02:00:00.000Z', '2026-10-06T02:00:00.000Z'],
  );
  assert.equal((await cache.sync({ source: 'graduate' })).source, 'graduate');
});

test('cached schedule: reject mixed, incomplete, invalid or overlong ranges', async (t) => {
  const cache = await fixture(t);
  for (const args of [
    {},
    { startDate: '2026-09-14' },
    { ...dates, endDate: '2026-09-13' },
    { ...dates, startDate: '2026-02-30' },
    { ...dates, endDate: '2027-09-15' },
    { ...dates, startAt: '2026-09-14T01:00:00Z' },
    { startAt: '2026-09-14T01:00:00Z', endAt: '2026-09-14T01:00:00Z' },
    { startAt: '2026-09-14T01:00:00+08:00', endAt: '2026-09-14T04:00:00Z' },
  ])
    await assert.rejects(cache.query(args));
});
