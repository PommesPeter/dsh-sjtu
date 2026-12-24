// Local timetable snapshots and occurrence expansion adapted from Dela's sjtu/timetable.
import { join } from 'node:path';
import { z } from 'zod';
import { readGraduateSchedule } from './teaching-graduate.mjs';
import { readUndergraduateSchedule } from './teaching-schedule.mjs';
import { currentSemester, teachingSemester, tool } from './teaching-site.mjs';

const day = 86400000;
const shanghaiOffset = 8 * 3600000;
const date = z.iso.date();
const dateText = (time) => new Date(time).toISOString().slice(0, 10);
const localMidnight = (value) => Date.parse(`${value}T00:00:00Z`) - shanghaiOffset;

// SJTU class periods in minutes from local midnight. Period 13 ends at 20:20.
const periods = [
  [480, 525],
  [535, 580],
  [600, 645],
  [655, 700],
  [720, 765],
  [775, 820],
  [840, 885],
  [895, 940],
  [960, 1005],
  [1015, 1060],
  [1080, 1125],
  [1135, 1180],
  [1190, 1220],
];

function firstMonday(value) {
  const time = Date.parse(`${value}T00:00:00Z`);
  return dateText(time - ((new Date(time).getUTCDay() + 6) % 7) * day);
}

function termStart(labels = []) {
  const candidates = [];
  for (const label of labels) {
    const text = typeof label === 'string' ? label : JSON.stringify(label);
    const week = Number(text.match(/第\s*(\d+)\s*周/)?.[1] ?? label?.zc ?? label?.zs ?? 1);
    if (!Number.isInteger(week) || week < 1 || week > 30) continue;
    const match = text.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (!match) continue;
    const value = match
      .slice(1)
      .map((part) => part.padStart(2, '0'))
      .join('-');
    if (date.safeParse(value).success) candidates.push(Date.parse(value) - (week - 1) * 7 * day);
  }
  return candidates.length ? firstMonday(dateText(Math.min(...candidates))) : null;
}

function expandWeeks(value = '') {
  const weeks = new Set();
  for (const part of value.split(/[,，、;；]/)) {
    const [start, end = start] = part.match(/\d+/g)?.map(Number) ?? [];
    for (let n = start; n <= end && n <= 30; n++) {
      if (n < 1 || (part.includes('单') && n % 2 === 0) || (part.includes('双') && n % 2)) continue;
      weeks.add(n);
    }
  }
  return [...weeks].sort((a, b) => a - b);
}

async function fetchTerm(io, semester, source) {
  if (source !== 'graduate') {
    const data = await readUndergraduateSchedule(io, semester);
    if (data.kbList.length || source === 'undergraduate') {
      const items = data.kbList.map((row) => {
        const numbers = (row.jcs || row.jc || '').match(/\d+/g)?.map(Number) ?? [];
        return {
          courseName: row.kcmc.trim(),
          classroom: row.cdmc,
          weekday: Number(row.xqj),
          startPeriod: numbers[0],
          endPeriod: numbers.at(-1),
          weekNumbers: expandWeeks(row.zcd),
        };
      });
      return { source: 'undergraduate', semesterStart: termStart(data.rqazcList), items };
    }
  }
  const term = await readGraduateSchedule(io, semester);
  const items = term.items.map(({ courseName, classroom, weekday, startPeriod, endPeriod, weekNumbers }) => ({
    courseName,
    classroom,
    weekday,
    startPeriod,
    endPeriod,
    weekNumbers,
  }));
  return { source: 'graduate', semesterStart: term.semesterStart, items };
}

function accountId(io) {
  const account = io.account('campus');
  if (!account) io.fail('请先登录校园账号，再同步或查询该账号的本地课表。');
  return account;
}

// Every query reads a whole term. Replacing one row publishes lessons and sync metadata atomically.
async function withCache(io, action) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(io.home, 'timetable.sqlite'), { timeout: 5000 });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS timetable (
      account TEXT NOT NULL, semester TEXT NOT NULL, source TEXT NOT NULL,
      synced_at TEXT NOT NULL, semester_start TEXT, lessons TEXT NOT NULL,
      PRIMARY KEY (account, semester)
    ) STRICT`);
    return action(db);
  } finally {
    db.close();
  }
}

export const syncSchedule = tool(
  'sync_schedule',
  '同步本人一学期的本科或研究生课表到本地，供 sjtu_query_schedule 按日期查询。默认为当前学期。',
  z.strictObject({
    semester: teachingSemester.optional(),
    source: z.enum(['auto', 'undergraduate', 'graduate']).default('auto'),
    semesterStart: date.optional(),
  }),
  async ({ semester = currentSemester(), source, semesterStart }, io) => {
    const account = accountId(io);
    const term = await fetchTerm(io, semester, source);
    if (!term.items.some((lesson) => lesson.courseName)) {
      io.fail('课表为空，请核对学期与来源。原有课表不会被清除。');
    }
    const start = semesterStart ? firstMonday(semesterStart) : term.semesterStart;
    const syncedAt = new Date().toISOString();
    io.signal?.throwIfAborted();
    const row = await withCache(io, (db) =>
      db
        .prepare(
          `INSERT INTO timetable (account, semester, source, synced_at, semester_start, lessons)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(account, semester) DO UPDATE SET
          source = excluded.source, synced_at = excluded.synced_at, lessons = excluded.lessons,
          semester_start = COALESCE(excluded.semester_start,
            CASE WHEN timetable.source = excluded.source THEN timetable.semester_start END)
        RETURNING semester_start`,
        )
        .get(account, semester, term.source, syncedAt, start, JSON.stringify(term.items)),
    );
    return {
      semester,
      source: term.source,
      syncedAt,
      semesterStart: row.semester_start,
      count: term.items.length,
      ...(!row.semester_start && { warning: missingStart }),
    };
  },
);

const missingStart = '缺少第一教学周日期，请用 sjtu_sync_schedule 的 semesterStart 补充后再查。';

function queryRange({ startDate, endDate, startAt, endAt }, io) {
  const dates = startDate && endDate && !startAt && !endAt;
  const timestamps = startAt && endAt && !startDate && !endDate;
  if (!dates && !timestamps) {
    io.fail('请成对指定 startDate/endDate 或 startAt/endAt，两种范围不能混用。');
  }
  const from = dates ? localMidnight(startDate) : Date.parse(startAt);
  const to = dates ? localMidnight(endDate) + day : Date.parse(endAt);
  if (!(to > from && to - from <= 366 * day)) io.fail('请按先后顺序指定不超过 366 天的查询范围。');
  return { from, to };
}

function occurrences(row, range, warnings) {
  const monday = localMidnight(row.semester_start);
  const items = [];
  for (const [index, lesson] of JSON.parse(row.lessons).entries()) {
    const start = periods[lesson.startPeriod - 1]?.[0];
    const end = periods[lesson.endPeriod - 1]?.[1];
    if (!lesson.courseName || !lesson.weekNumbers.length || !(end > start)) {
      warnings.push(`${lesson.courseName || '未命名课程'}：课程名、周次或节次不完整，已略过。`);
      continue;
    }
    for (const week of lesson.weekNumbers) {
      const base = monday + ((week - 1) * 7 + lesson.weekday - 1) * day;
      const begin = base + start * 60000;
      const finish = base + end * 60000;
      if (finish <= range.from || begin >= range.to) continue;
      items.push({
        source: 'course',
        lessonId: index + 1,
        title: lesson.courseName,
        startAt: new Date(begin).toISOString(),
        endAt: new Date(finish).toISOString(),
        location: lesson.classroom ?? null,
      });
    }
  }
  return items.sort((a, b) => a.startAt.localeCompare(b.startAt));
}

export const querySchedule = tool(
  'query_schedule',
  '查询本地已同步的课表。指定上海日期范围（含首尾）或 UTC 时间范围，最长 366 天。默认为当前学期，请检查 coverage。',
  z.strictObject({
    semester: teachingSemester.optional(),
    startDate: date.optional(),
    endDate: date.optional(),
    startAt: z.iso.datetime().optional(),
    endAt: z.iso.datetime().optional(),
  }),
  async ({ semester = currentSemester(), ...input }, io) => {
    const range = queryRange(input, io);
    const account = accountId(io);
    const row = await withCache(io, (db) =>
      db
        .prepare(
          'SELECT synced_at, semester_start, lessons FROM timetable WHERE account = ? AND semester = ?',
        )
        .get(account, semester),
    );
    const warnings = [];
    if (!row) warnings.push('本账号尚未同步该学期课表，请先使用 sjtu_sync_schedule。');
    else if (!row.semester_start) warnings.push(missingStart);
    const items = row?.semester_start ? occurrences(row, range, warnings) : [];
    return {
      semester,
      timezone: 'Asia/Shanghai',
      items,
      freshness: { kind: 'cached', ...(row && { syncedAt: row.synced_at }) },
      coverage: {
        scope: `cached_lessons:${semester}`,
        complete: warnings.length === 0,
        ...(warnings.length > 0 && { warnings }),
      },
    };
  },
);
