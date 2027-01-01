// Local timetable snapshots and occurrence expansion adapted from Dela's sjtu/timetable.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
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
  const mondays = new Set();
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
    if (date.safeParse(value).success) {
      mondays.add(firstMonday(dateText(Date.parse(value) - (week - 1) * 7 * day)));
    }
  }
  const candidates = [...mondays].sort();
  if (candidates.length === 0) return { semesterStart: null, candidates: [], conflict: false };
  if (candidates.length === 1) return { semesterStart: candidates[0], candidates, conflict: false };
  return { semesterStart: null, candidates, conflict: true };
}

function parseWeeks(value = '') {
  const raw = String(value ?? '').trim();
  if (!raw) return { weeks: [], irregular: [] };
  const weeks = new Set();
  const irregular = [];
  for (const partRaw of raw.split(/[,，、;；]/)) {
    const part = partRaw.trim();
    if (!part) continue;
    const rangeMatch = part.match(
      /^(?:第\s*)?(\d+)\s*周?\s*(?:-|~|—|–|至|到)\s*(?:第\s*)?(\d+)\s*周?(?:\s*[（(]?\s*([单双])\s*[)）]?)?$/,
    );
    const singleMatch = rangeMatch
      ? null
      : part.match(/^(?:第\s*)?(\d+)\s*周?(?:\s*[（(]?\s*([单双])\s*[)）]?)?$/);
    if (!rangeMatch && !singleMatch) {
      irregular.push(part);
      continue;
    }
    const start = Number(rangeMatch ? rangeMatch[1] : singleMatch[1]);
    const end = Number(rangeMatch ? rangeMatch[2] : singleMatch[1]);
    const parity = rangeMatch ? rangeMatch[3] : singleMatch[2];
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > 30) {
      irregular.push(part);
      continue;
    }
    let added = 0;
    for (let n = start; n <= end; n++) {
      if ((parity === '单' && n % 2 === 0) || (parity === '双' && n % 2 === 1)) continue;
      weeks.add(n);
      added++;
    }
    if (added === 0) irregular.push(part);
  }
  return { weeks: [...weeks].sort((a, b) => a - b), irregular };
}

function parsePeriods(value = '') {
  const raw = String(value ?? '').trim();
  if (!raw) return { spans: [], irregular: [] };
  const numbers = new Set();
  const irregular = [];
  for (const partRaw of raw.split(/[,，、;；]/)) {
    const part = partRaw.trim();
    if (!part) continue;
    const rangeMatch = part.match(/^第?\s*(\d+)\s*节?\s*(?:-|~|—|–|至|到)\s*第?\s*(\d+)\s*节?$/);
    const singleMatch = rangeMatch ? null : part.match(/^第?\s*(\d+)\s*节?$/);
    if (!rangeMatch && !singleMatch) {
      irregular.push(part);
      continue;
    }
    const start = Number(rangeMatch ? rangeMatch[1] : singleMatch[1]);
    const end = Number(rangeMatch ? rangeMatch[2] : singleMatch[1]);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      end < start ||
      end > periods.length
    ) {
      irregular.push(part);
      continue;
    }
    for (let n = start; n <= end; n++) numbers.add(n);
  }
  const sorted = [...numbers].sort((a, b) => a - b);
  const spans = [];
  for (const n of sorted) {
    const last = spans.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else spans.push([n, n]);
  }
  return { spans, irregular };
}

function dedupeWarnings(list) {
  return [...new Set(list.filter(Boolean))];
}

async function fetchTerm(io, semester, source) {
  if (source !== 'graduate') {
    const data = await readUndergraduateSchedule(io, semester);
    const practice = (data.sjkList ?? []).filter((row) => row?.kcmc?.trim());
    if (data.kbList.length || practice.length || source === 'undergraduate') {
      const items = [];
      const warnings = [];
      if (practice.length > 0) {
        const names = practice.map((row) => row.kcmc.trim()).join('、');
        warnings.push(
          `实践课未包含在按日课表中（共 ${practice.length} 门：${names}），请使用 sjtu_online_schedule 查看。`,
        );
      }
      for (const row of data.kbList) {
        const courseName = row.kcmc.trim();
        const { weeks: weekNumbers, irregular: irregularWeeks } = parseWeeks(row.zcd);
        if (irregularWeeks.length > 0) {
          warnings.push(`${courseName}：存在无法按常规展开的周次（${row.zcd}），离线课表可能不完整。`);
        }
        const rawPeriods = row.jcs || row.jc || '';
        const { spans, irregular: irregularPeriods } = parsePeriods(rawPeriods);
        if (irregularPeriods.length > 0) {
          warnings.push(`${courseName}：存在无法解析的节次（${rawPeriods}），离线课表可能不完整。`);
        }
        const details = {
          courseCode: row.kch?.trim(),
          className: row.jxbmc?.trim(),
          teacher: row.xm?.trim(),
        };
        if (spans.length === 0) {
          items.push({
            ...details,
            courseName,
            classroom: row.cdmc,
            weekday: Number(row.xqj),
            startPeriod: undefined,
            endPeriod: undefined,
            weekNumbers,
          });
        } else {
          for (const [startPeriod, endPeriod] of spans) {
            items.push({
              ...details,
              courseName,
              classroom: row.cdmc,
              weekday: Number(row.xqj),
              startPeriod,
              endPeriod,
              weekNumbers,
            });
          }
        }
      }
      const startInfo = termStart(data.rqazcList);
      return {
        source: 'undergraduate',
        semesterStart: startInfo.semesterStart,
        startCandidates: startInfo.candidates,
        startConflict: startInfo.conflict,
        practiceCount: practice.length,
        items,
        warnings,
      };
    }
  }
  const term = await readGraduateSchedule(io, semester);
  const items = term.items.map(
    ({
      courseName,
      courseCode,
      className,
      teacher,
      classroom,
      weekday,
      startPeriod,
      endPeriod,
      weekNumbers,
    }) => ({
      courseName,
      courseCode,
      className,
      teacher,
      classroom,
      weekday,
      startPeriod,
      endPeriod,
      weekNumbers,
    }),
  );
  const startCandidates = term.semesterStartCandidates ?? [];
  return {
    source: 'graduate',
    semesterStart: term.semesterStart,
    startCandidates,
    startConflict: startCandidates.length > 1,
    practiceCount: 0,
    items,
    warnings: [],
  };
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
    const cols = new Set(
      db
        .prepare('PRAGMA table_info(timetable)')
        .all()
        .map((c) => c.name),
    );
    if (!cols.has('warnings')) {
      db.exec("ALTER TABLE timetable ADD COLUMN warnings TEXT NOT NULL DEFAULT '[]'");
    }
    if (!cols.has('manual_starts')) {
      db.exec("ALTER TABLE timetable ADD COLUMN manual_starts TEXT NOT NULL DEFAULT '{}'");
    }
    return action(db);
  } finally {
    db.close();
  }
}

function conflictWarning(candidates) {
  return `检测到互相矛盾的第一教学周候选日期（${candidates.join('、')}），请使用 sjtu_sync_schedule 的 semesterStart 参数手动指定。`;
}

export const syncSchedule = tool(
  'sync_schedule',
  '同步本人一学期的本科或研究生课表到本地，供 sjtu_query_schedule 按日期查询。默认为当前学期。',
  z.strictObject({
    semester: teachingSemester.optional(),
    source: z.enum(['auto', 'undergraduate', 'graduate']).default('auto'),
    semesterStart: date.optional(),
    resetSemesterStart: z.boolean().default(false),
  }),
  async ({ semester = currentSemester(), source, semesterStart, resetSemesterStart }, io) => {
    if (semesterStart && resetSemesterStart) {
      io.fail('semesterStart 与 resetSemesterStart 不能同时指定。');
    }
    const account = accountId(io);
    const term = await fetchTerm(io, semester, source);
    if (!term.items.some((lesson) => lesson.courseName) && !term.practiceCount) {
      io.fail('课表为空，请核对学期与来源。原有课表不会被清除。');
    }
    const syncedAt = new Date().toISOString();
    io.signal?.throwIfAborted();
    const result = await withCache(io, (db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = db
          .prepare(
            'SELECT source, semester_start, manual_starts FROM timetable WHERE account = ? AND semester = ?',
          )
          .get(account, semester);
        let manualStarts = {};
        try {
          const parsed = JSON.parse(existing?.manual_starts || '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) manualStarts = parsed;
        } catch {
          manualStarts = {};
        }
        let finalStart;
        let isManual = false;
        if (semesterStart) {
          finalStart = firstMonday(semesterStart);
          manualStarts[term.source] = finalStart;
          isManual = true;
        } else if (resetSemesterStart) {
          delete manualStarts[term.source];
          finalStart = term.semesterStart;
        } else if (manualStarts[term.source]) {
          finalStart = manualStarts[term.source];
          isManual = true;
        } else {
          finalStart =
            term.semesterStart ??
            (!term.startConflict && existing?.source === term.source ? existing.semester_start : null);
        }
        const syncWarnings = dedupeWarnings([
          ...term.warnings,
          ...(!isManual && term.startConflict ? [conflictWarning(term.startCandidates)] : []),
        ]);
        db.prepare(
          `INSERT INTO timetable (account, semester, source, synced_at, semester_start, lessons, warnings, manual_starts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(account, semester) DO UPDATE SET
            source = excluded.source, synced_at = excluded.synced_at, lessons = excluded.lessons,
            semester_start = excluded.semester_start,
            warnings = excluded.warnings,
            manual_starts = excluded.manual_starts`,
        ).run(
          account,
          semester,
          term.source,
          syncedAt,
          finalStart,
          JSON.stringify(term.items),
          JSON.stringify(syncWarnings),
          JSON.stringify(manualStarts),
        );
        db.exec('COMMIT');
        return { semesterStart: finalStart, syncWarnings };
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    });
    const warning = result.syncWarnings[0] ?? (!result.semesterStart ? missingStart : undefined);
    return {
      semester,
      source: term.source,
      syncedAt,
      semesterStart: result.semesterStart,
      count: term.items.length,
      ...(warning ? { warning } : {}),
      ...(result.syncWarnings.length ? { warnings: result.syncWarnings } : {}),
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
        ...(lesson.courseCode && { courseCode: lesson.courseCode }),
        ...(lesson.className && { className: lesson.className }),
        ...(lesson.teacher && { teacher: lesson.teacher }),
        week,
        startAt: new Date(begin).toISOString(),
        endAt: new Date(finish).toISOString(),
        location: lesson.classroom ?? null,
      });
    }
  }
  return items.sort((a, b) => a.startAt.localeCompare(b.startAt));
}

export async function cachedTerm(io, semester) {
  const account = accountId(io);
  const path = join(io.home, 'timetable.sqlite');
  if (!existsSync(path)) return;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    // Older snapshots lack the optional warnings and manual_starts columns.
    return db.prepare('SELECT * FROM timetable WHERE account = ? AND semester = ?').get(account, semester);
  } finally {
    db.close();
  }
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
    const row = await cachedTerm(io, semester);
    return expandTimetable(row, semester, range);
  },
);

export function expandTimetable(row, semester, range) {
  const warnings = [];
  if (!row) {
    warnings.push('本账号尚未同步该学期课表，请先使用 sjtu_sync_schedule。');
  } else {
    try {
      const stored = JSON.parse(row.warnings || '[]');
      if (Array.isArray(stored)) warnings.push(...stored);
    } catch {}
    if (!row.semester_start && !warnings.some((w) => w.includes('互相矛盾'))) {
      warnings.push(missingStart);
    }
  }
  const items = row?.semester_start ? occurrences(row, range, warnings) : [];
  const finalWarnings = dedupeWarnings(warnings);
  return {
    semester,
    timezone: 'Asia/Shanghai',
    semesterStart: row?.semester_start ?? null,
    items,
    freshness: { kind: 'cached', ...(row && { syncedAt: row.synced_at }) },
    coverage: {
      scope: `cached_lessons:${semester}`,
      complete: finalWarnings.length === 0,
      ...(finalWarnings.length > 0 && { warnings: finalWarnings }),
    },
  };
}
