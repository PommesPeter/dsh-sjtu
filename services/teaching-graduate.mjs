// Graduate timetable API, week masks and start-date inference adapted from Dela's sjtu/timetable.
import { z } from 'zod';
import { currentSemester, teachingPost, teachingSemester, tool } from './teaching-site.mjs';

const app = 'https://yjs.sjtu.edu.cn/gsapp/sys/wdkbapp';
const referer = `${app}/*default/index.do?THEME=purple&EMAP_LANG=zh#/xskcb`;
const text = z.string().nullish();
const period = z.coerce.number().int().min(1).max(20);
const lesson = z
  .object({
    BJDM: z.string().min(1),
    KCMC: z.string().min(1),
    KCDM: text,
    BJMC: text,
    JASMC: text,
    JSXM: text,
    KBBZ: text,
    ZCMC: text,
    KSJCDM: period,
    JSJCDM: period,
    XQ: z.coerce.number().int().min(1).max(7),
    ZCBH: z.string().regex(/^[01]+$/),
  })
  .refine((row) => row.KSJCDM <= row.JSJCDM);
const course = z.object({
  BJDM: z.string().min(1),
  KCDM: text,
  KCMC: text,
  BJMC: text,
  RKJS: text,
  XQDM_DISPLAY: text,
  XKBZ: text,
  SCSKRQ: text,
});

async function graduateRows(io, key, code, schema) {
  const params = { XNXQDM: code, XH: '' };
  if (key === 'xsjxrwcx') Object.assign(params, { pageNumber: '1', pageSize: '999' });
  const response = await io.campus(`${app}/modules/xskcb/${key}.do`, teachingPost(params, referer));
  if (!response.ok) {
    await response.body?.cancel();
    io.fail('研究生课表请求失败，请检查校园统一登录和研究生系统权限。');
  }
  const payload = await response
    .json()
    .catch(() => io.fail('研究生课表未返回预期数据，请检查校园统一登录和研究生系统权限。'));
  const rows = payload?.datas?.[key]?.rows;
  if (String(payload?.code) !== '0' || !Array.isArray(rows))
    io.fail('无法读取研究生课表，请检查登录状态及课表权限。');
  // 实践、论文等可能没有排课时间；其余记录仍可查询。
  const valid = rows
    .map((row) => schema.safeParse(row))
    .filter((r) => r.success)
    .map((r) => r.data);
  if (rows.length && !valid.length) io.fail('研究生课表没有可识别的记录，请在研究生教学信息平台核对。');
  return valid;
}

const dayMs = 86400000;
const dateText = (time) => new Date(time).toISOString().slice(0, 10);
const weekNumbers = (mask) => [...mask].flatMap((bit, i) => (bit === '1' ? [i + 1] : []));

// Only report a calendar date when all usable first-class dates agree on the first Monday.
function semesterStartInfo(rows, courses) {
  const firstDay = new Map();
  for (const row of rows) {
    const firstWeek = row.ZCBH.indexOf('1');
    if (firstWeek < 0) continue;
    const offset = firstWeek * 7 + row.XQ - 1;
    firstDay.set(row.BJDM, Math.min(offset, firstDay.get(row.BJDM) ?? Infinity));
  }
  const starts = new Set();
  for (const { BJDM, SCSKRQ } of courses) {
    if (!SCSKRQ || !firstDay.has(BJDM)) continue;
    const date = SCSKRQ.slice(0, 10);
    const time = Date.parse(`${date}T00:00:00Z`);
    if (Number.isFinite(time) && dateText(time) === date) starts.add(time - firstDay.get(BJDM) * dayMs);
  }
  if (starts.size === 0) return { monday: null, candidates: [] };
  if (starts.size > 1) {
    return {
      monday: null,
      candidates: [...starts].map((t) => dateText(t)).sort(),
    };
  }
  const [monday] = starts;
  return {
    monday: new Date(monday).getUTCDay() === 1 ? monday : null,
    candidates: [dateText(monday)],
  };
}

function lessons(rows, courses, week, monday) {
  const byId = new Map(courses.map((row) => [row.BJDM, row]));
  const groups = Map.groupBy(rows, (row) =>
    JSON.stringify([row.BJDM, row.XQ, row.ZCBH, row.JASMC, row.JSXM]),
  );
  const items = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.KSJCDM - b.KSJCDM);
    const first = group[0];
    const weeks = weekNumbers(first.ZCBH);
    if (week && !weeks.includes(week)) continue;
    const info = byId.get(first.BJDM);
    let last;
    for (const row of group) {
      if (last && row.KSJCDM === last.endPeriod + 1) {
        last.endPeriod = row.JSJCDM;
        continue;
      }
      last = {
        courseCode: info?.KCDM?.trim() || row.KCDM?.trim(),
        courseName: info?.KCMC?.trim() || row.KCMC.trim(),
        className: info?.BJMC?.trim() || row.BJMC?.trim(),
        teacher: info?.RKJS?.trim() || row.JSXM?.trim(),
        campus: info?.XQDM_DISPLAY?.trim(),
        classroom: row.JASMC?.trim(),
        weekday: row.XQ,
        startPeriod: row.KSJCDM,
        endPeriod: row.JSJCDM,
        weeks: row.ZCMC?.trim(),
        weekNumbers: weeks,
        note: info?.XKBZ?.trim() || row.KBBZ?.trim(),
        date: week && monday !== null ? dateText(monday + ((week - 1) * 7 + row.XQ - 1) * dayMs) : undefined,
      };
      items.push(last);
    }
  }
  return items.sort((a, b) => a.weekday - b.weekday || a.startPeriod - b.startPeriod);
}

export async function readGraduateSchedule(io, semester, week) {
  const [start, end, term] = semester.split('-');
  const code = { 1: `${start}09`, 2: `${end}02`, 3: `${end}06` }[term];
  const [rows, courses] = await Promise.all([
    graduateRows(io, 'xspkjgcx', code, lesson),
    graduateRows(io, 'xsjxrwcx', code, course),
  ]);
  const { monday, candidates } = semesterStartInfo(rows, courses);
  return {
    semester,
    week,
    semesterStart: monday === null ? null : dateText(monday),
    ...(candidates.length > 1 ? { semesterStartCandidates: candidates } : {}),
    items: lessons(rows, courses, week, monday),
  };
}

export const graduateSchedule = tool(
  'graduate_schedule',
  '查询研究生本人学期或教学周课表，默认当前学期。日期根据首课日期推算。',
  z.strictObject({ semester: teachingSemester.optional(), week: z.int().min(1).max(30).optional() }),
  ({ semester = currentSemester(), week }, io) => readGraduateSchedule(io, semester, week),
);
