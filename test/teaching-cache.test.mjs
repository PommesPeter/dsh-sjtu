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

test('cached schedule: practice-only sjkList stays undergraduate with warning; irregular weeks and non-contiguous periods', async (t) => {
  // 1) Practice-only undergraduate response must NOT fall back to graduate API
  const practiceOnly = { kbList: [], sjkList: [{ kcmc: '生产实习' }] };
  const pCache = await fixture(t, practiceOnly);
  const pSync = await pCache.sync();
  assert.equal(pSync.source, 'undergraduate');
  assert.match(pSync.warning, /实践课/);
  assert.match(pSync.warning, /生产实习/);
  const pQuery = await pCache.query();
  assert.equal(pQuery.coverage.complete, false);
  assert(pQuery.coverage.warnings.some((w) => w.includes('实践课') && w.includes('生产实习')));

  // 2) Irregular weeks mark coverage incomplete with warning
  const irregularTable = {
    rqazcList: ['第1周 2026-09-14'],
    kbList: [{ ...student, kcmc: '奇怪周次', zcd: '1-2周,待定', jcs: '1-2' }],
  };
  const iCache = await fixture(t, irregularTable);
  const iSync = await iCache.sync();
  assert.match(iSync.warning, /无法按常规展开/);
  const iQuery = await iCache.query();
  assert.equal(iQuery.coverage.complete, false);
  assert(iQuery.coverage.warnings.some((w) => w.includes('奇怪周次')));

  // 3) Non-contiguous periods 1,3 must NOT invent period 2; 1,3-4 emits [1,1] and [3,4]
  const skipTable = {
    rqazcList: ['第1周 2026-09-14'],
    kbList: [
      { ...student, kcmc: '跳节课', jcs: '1,3', zcd: '1周' },
      { ...student, kcmc: '混合课', jcs: '1,3-4', zcd: '1周' },
    ],
  };
  const sCache = await fixture(t, skipTable);
  await sCache.sync();
  const sItems = (await sCache.query()).items;
  const skip = sItems.filter((x) => x.title === '跳节课');
  assert.deepEqual(
    skip.map((x) => [x.startAt, x.endAt]),
    [
      ['2026-09-14T00:00:00.000Z', '2026-09-14T00:45:00.000Z'],
      ['2026-09-14T02:00:00.000Z', '2026-09-14T02:45:00.000Z'],
    ],
  );
  const mixed = sItems.filter((x) => x.title === '混合课');
  assert.deepEqual(
    mixed.map((x) => [x.startAt, x.endAt]),
    [
      ['2026-09-14T00:00:00.000Z', '2026-09-14T00:45:00.000Z'],
      ['2026-09-14T02:00:00.000Z', '2026-09-14T03:40:00.000Z'],
    ],
  );
});

test('cached schedule: contradictory first-week candidates warn; manual semesterStart survives normal sync and migrates old sqlite', async (t) => {
  // 1) Contradictory undergraduate rqazcList candidates
  const conflictTable = {
    rqazcList: ['第1周 2026-09-14', '第1周 2026-09-21'],
    kbList: [{ ...student, zcd: '1周' }],
  };
  const cCache = await fixture(t, conflictTable, conflictTable, conflictTable);
  const cSync = await cCache.sync();
  assert.equal(cSync.semesterStart, null);
  assert.match(cSync.warning, /互相矛盾/);
  const cQuery = await cCache.query();
  assert.equal(cQuery.coverage.complete, false);
  assert(cQuery.coverage.warnings.some((w) => w.includes('互相矛盾')));

  // 2) Manual semesterStart overrides conflict and persists across subsequent normal sync
  const manual = await cCache.sync({ semesterStart: '2026-09-16' });
  assert.equal(manual.semesterStart, '2026-09-14');
  const afterNormal = await cCache.sync();
  assert.equal(afterNormal.semesterStart, '2026-09-14');
  assert.equal((await cCache.query()).coverage.complete, true);

  // 3) Normal sync with auto-inferred date does NOT overwrite manual correction; resetSemesterStart clears it
  const inferredTable = {
    rqazcList: ['第1周 2026-09-21'],
    kbList: [{ ...student, zcd: '1周' }],
  };
  const mCache = await fixture(t, inferredTable, inferredTable, inferredTable, inferredTable);
  await mCache.sync({ semesterStart: '2026-09-14' });
  assert.equal((await mCache.sync()).semesterStart, '2026-09-14');
  assert.equal((await mCache.sync({ resetSemesterStart: true })).semesterStart, '2026-09-21');
  // Another semester is unaffected
  assert.equal((await mCache.sync({ semester: '2026-2027-2' })).semesterStart, '2026-09-21');

  // 4) Graduate conflict warning
  const gRows = {
    code: 0,
    datas: {
      xspkjgcx: {
        rows: [
          { BJDM: 'c1', XQ: 1, KCMC: '研1', KSJCDM: '1', JSJCDM: '2', ZCBH: '1' },
          { BJDM: 'c2', XQ: 1, KCMC: '研2', KSJCDM: '3', JSJCDM: '4', ZCBH: '1' },
        ],
      },
    },
  };
  const gCourses = {
    code: 0,
    datas: {
      xsjxrwcx: {
        rows: [
          { BJDM: 'c1', SCSKRQ: '2026-09-14' },
          { BJDM: 'c2', SCSKRQ: '2026-09-21' },
        ],
      },
    },
  };
  const gCache = await fixture(t, gRows, gCourses);
  const gSync = await gCache.sync({ source: 'graduate' });
  assert.equal(gSync.semesterStart, null);
  assert.match(gSync.warning, /互相矛盾/);

  // 5) Lossless migration from old timetable.sqlite schema (no warnings / manual_starts columns)
  const { DatabaseSync } = await import('node:sqlite');
  const oldCache = await fixture(t, inferredTable);
  const db = new DatabaseSync(join(oldCache.io.home, 'timetable.sqlite'));
  db.exec(`CREATE TABLE timetable (
    account TEXT NOT NULL, semester TEXT NOT NULL, source TEXT NOT NULL,
    synced_at TEXT NOT NULL, semester_start TEXT, lessons TEXT NOT NULL,
    PRIMARY KEY (account, semester)
  ) STRICT`);
  db.prepare('INSERT INTO timetable VALUES (?, ?, ?, ?, ?, ?)').run(
    'account-a',
    semester,
    'undergraduate',
    '2026-09-01T00:00:00.000Z',
    '2026-09-07',
    JSON.stringify([{ courseName: '旧课', weekday: 1, startPeriod: 1, endPeriod: 2, weekNumbers: [1] }]),
  );
  db.close();
  assert.equal((await oldCache.query({ startDate: '2026-09-07', endDate: '2026-09-07' })).items[0].title, '旧课');
  assert.equal((await oldCache.sync()).semesterStart, '2026-09-21');
});
