import { z } from 'zod';
import { currentSemester, teachingSemester } from './teaching-site.mjs';
import { cachedTerm, expandTimetable } from './teaching-cache.mjs';
import { cachedAssignmentsState, search, status } from './canvas-cache.mjs';
import { exposeResources } from './resources.mjs';
import { campusDate, digestList, mailHeadings, upcomingExams, campusBrief } from './campus-brief.mjs';

const id = z.int().positive();
const schema = z
  .strictObject({
    query: z.string().trim().min(1).max(200).optional(),
    courseId: id.optional(),
    lessonId: id.optional(),
    semester: teachingSemester.optional(),
    week: z.int().min(1).max(30).optional(),
    includeMail: z.boolean().default(false),
    includeExams: z.boolean().default(false),
  })
  .refine((a) => a.query || a.courseId || a.lessonId);

const norm = (s) => (s ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const day = 86_400_000;
function exact(a, b) {
  return Boolean(norm(a)) && norm(a) === norm(b);
}

// Don't combine groups on a loose substring. A unique code wins; a name can
// substitute for missing codes, but cannot override two different known codes.
function teachingMatches(row, course) {
  if (norm(row.courseCode) && norm(course.code)) return exact(row.courseCode, course.code);
  return exact(row.courseName, course.name);
}

function termCode(label) {
  const text = norm(label);
  const numeric = text.match(/(?:^|\D)(20\d\d)-(20\d\d)-([123])(?:\D|$)/);
  if (numeric) return numeric.slice(1).join('-');
  const school = text.match(/(20\d\d)\s*[-–—/]\s*(20\d\d)/);
  const number = text.match(/第\s*([一二三123])\s*学期/);
  const season = text.match(/秋|春|夏|\b(?:fall|autumn|spring|summer)\b/)?.[0];
  const term = number
    ? ({ 一: 1, 二: 2, 三: 3 }[number[1]] ?? Number(number[1]))
    : { 秋: 1, 春: 2, 夏: 3, fall: 1, autumn: 1, spring: 2, summer: 3 }[season];
  if (!term) return null;
  if (school) return [school[1], school[2], term].join('-');
  const years = text.match(/20\d\d/g);
  if (years?.length !== 1 || !season) return null;
  const start = Number(years[0]) - (term === 1 ? 0 : 1);
  return [start, start + 1, term].join('-');
}

function preferredSections(groups, course) {
  const candidates = groups.filter((row) => teachingMatches(row, course));
  const coded = candidates.filter((row) => exact(row.courseCode, course.code));
  const matches = coded.length ? coded : candidates;
  // A class label must appear by itself, e.g. "机器学习 (一班)". Never guess on a partial label.
  const labels = norm(course.name).split(/[()[\]【】,，\s]+/u);
  const labeled = matches.filter((row) => norm(row.className) && labels.includes(norm(row.className)));
  return labeled.length ? labeled : matches;
}

function sectionsFor(term) {
  const map = new Map();
  const rows = term ? JSON.parse(term.lessons) : [];
  for (const [index, row] of rows.entries()) {
    const { courseCode, courseName, className, teacher } = row;
    const key = JSON.stringify([courseCode, courseName, className, teacher].map(norm));
    if (!map.has(key)) map.set(key, { courseCode, courseName, className, teacher, lessonIds: [] });
    map.get(key).lessonIds.push(index + 1);
  }
  return [...map.values()];
}

function matchesQuery(candidates, query, labels) {
  if (!query) return candidates;
  const matches = candidates.filter((c) => labels(c).some((label) => exact(label, query)));
  return matches.length
    ? matches
    : candidates.filter((c) => labels(c).some((label) => norm(label).includes(norm(query))));
}

function selection(semester, kind, rows, selected = {}) {
  const candidates = rows.map((row) =>
    kind === 'courseId'
      ? { courseId: row.id, name: row.name, code: row.code, term: row.term, archived: row.archived }
      : {
          lessonId: row.lessonIds[0],
          courseCode: row.courseCode,
          courseName: row.courseName,
          className: row.className,
          teacher: row.teacher,
        },
  );
  return {
    semester,
    ...selected,
    needsSelection: kind,
    candidates: candidates.slice(0, 50),
    total: candidates.length,
    coverage: { complete: false, warnings: ['请核对候选的学期和教学班，选定后再查询。'] },
  };
}

function relatedTitle(value, name, code) {
  const title = norm(value);
  return (
    (norm(name).length >= 2 && title.includes(norm(name))) ||
    (norm(code).length >= 3 &&
      new RegExp('(?<![a-z0-9])' + RegExp.escape(norm(code)) + '(?![a-z0-9])', 'u').test(title))
  );
}

export async function courseContext(args, io) {
  const parsed = schema.safeParse(args);
  if (!parsed.success)
    io.fail('请提供课程名称、课程代码、Canvas 课程 ID 或课表 lessonId，并检查学期和教学周。');
  const {
    query,
    courseId,
    lessonId,
    semester = currentSemester(),
    week,
    includeMail,
    includeExams,
  } = parsed.data;
  const warnings = [];
  const info = status({}, io);
  const term = io.account('campus') ? await cachedTerm(io, semester) : null;
  const groups = sectionsFor(term);
  const chosen = lessonId ? groups.find((c) => c.lessonIds.includes(lessonId)) : null;
  if (lessonId && !chosen) io.fail('指定教学班未出现在该学期的已同步课表中。');
  const courses = courseId
    ? info.courses.filter((c) => c.id === courseId)
    : info.courses.filter((c) => !c.archived && (!termCode(c.term) || termCode(c.term) === semester));
  let hits = courseId
    ? courses
    : chosen
      ? courses.filter((c) => teachingMatches(chosen, c))
      : matchesQuery(courses, query, (c) => [c.code, c.name]);
  const byQuery =
    !chosen && !courseId ? matchesQuery(groups, query, (g) => [g.courseCode, g.courseName]) : [];
  const exactLessons = byQuery.filter((g) => exact(query, g.courseCode) || exact(query, g.courseName));
  if (exactLessons.length && !hits.some((c) => exact(query, c.code) || exact(query, c.name))) {
    hits = courses.filter((course) => exactLessons.some((row) => teachingMatches(row, course)));
  } else if (!hits.length && byQuery.length === 1)
    hits = courses.filter((c) => teachingMatches(byQuery[0], c));
  if (courseId && !hits.length) io.fail('本机未找到该 Canvas 课程，请先同步课程目录。');
  if (hits.length > 1) return selection(semester, 'courseId', hits, { lessonId });
  const course = hits[0];
  if (course && termCode(course.term) && termCode(course.term) !== semester)
    io.fail('Canvas 课程与指定学期不一致，请核对学期。');
  if (course && !termCode(course.term)) warnings.push('Canvas 学期标签无法自动核实，请核对课程与学期。');
  if (course?.archived) warnings.push('所选 Canvas 课程已归档。');
  const matched = chosen ? [chosen] : course ? preferredSections(groups, course) : byQuery;
  if (course && !courseId && !termCode(course.term) && matched.length)
    return selection(semester, 'courseId', [course], { lessonId, reason: 'unverified_term' });
  if (matched.length > 1) return selection(semester, 'lessonId', matched, { courseId: course?.id });
  const teaching = matched[0];
  if (!course && !teaching)
    return {
      semester,
      found: false,
      coverage: {
        complete: false,
        warnings: [
          '已同步数据中没有匹配结果。请核对学期，或使用 sync_schedule 和 refresh_canvas_courses 更新数据。',
        ],
      },
    };
  const name = teaching?.courseName || course.name;
  const code = teaching?.courseCode || course?.code;
  const result = {
    found: true,
    semester,
    name,
    code,
    timezone: 'Asia/Shanghai',
    association:
      course && teaching
        ? courseId && lessonId
          ? 'explicit'
          : exact(course.code, teaching.courseCode)
            ? 'code'
            : 'name'
        : 'single_source',
    canvas: course ?? null,
    teaching: teaching ?? null,
    freshness: {
      schedule: term?.synced_at ?? null,
      canvas: info.courseListSyncedAt,
      materials: course?.contentSyncedAt ?? null,
    },
  };
  let weekWindow;
  if (!teaching) warnings.push('尚未关联教务课表，可重新同步或指定已核对的 lessonId。');
  if (chosen && courseId && !teachingMatches(chosen, course))
    warnings.push('指定的课号或名称不一致，仅按本次显式选择关联。');
  if (teaching && term.semester_start) {
    const start = Date.parse(term.semester_start + 'T00:00:00+08:00') + (week ? week - 1 : 0) * 7 * day;
    const end = start + (week ? 7 : 210) * day;
    const data = expandTimetable(term, semester, { from: start, to: end });
    result.classes = digestList(
      data.items.filter((item) => teaching.lessonIds.includes(item.lessonId)),
      100,
    );
    result.week = week ?? null;
    if (week) {
      result.weekRange = { startDate: campusDate(start), endDate: campusDate(end - 1) };
      weekWindow = (value) => Date.parse(value) >= start && Date.parse(value) < end;
    }
    warnings.push(...(data.coverage.warnings ?? []));
  } else if (teaching) warnings.push('未取得第一周日期，请补充 semesterStart 后再查。');
  if (!course) warnings.push('没有唯一匹配的 Canvas 课程，请先同步课程目录，再核对 courseId。');
  if (course) {
    const index = search({ courseId: course.id }, io, true);
    // The date of a file or assignment is only a hint. Keep older course resources accessible.
    const dateOf = (r) => r.updatedAt ?? r.postedAt ?? r.dueAt;
    const prioritize = (r) => (weekWindow && dateOf(r) ? { ...r, inWeek: weekWindow(dateOf(r)) } : r);
    const byWeek = (a, b) => Number(!!b.inWeek) - Number(!!a.inWeek);
    const ordered = index.items
      .map(prioritize)
      .sort((a, b) => byWeek(a, b) || (Date.parse(dateOf(b)) || 0) - (Date.parse(dateOf(a)) || 0));
    const rows = ordered.filter((r) => !r.announcement && !['link', 'assignment'].includes(r.kind));
    const materials = digestList(rows, 25);
    result.materials = await exposeResources('search_canvas_sources', {}, materials, io);
    result.announcements = await exposeResources(
      'search_canvas_sources',
      {},
      digestList(
        ordered.filter((r) => r.announcement),
        10,
      ),
      io,
    );
    warnings.push(...(index.coverage.warnings ?? []));
    const state = await (io.cachedAssignmentsState?.() ?? cachedAssignmentsState(io));
    result.freshness.assignments = state.syncedAt;
    if (!state.syncedAt) warnings.push('Canvas 作业未同步，请先运行 refresh_assignments。');
    if (state.error && (!state.failedCourses?.length || state.failedCourses.includes(course.id)))
      warnings.push('该课程的作业同步不完整。');
    const assignments = state.items
      .filter((a) => a.courseId === course.id && a.status !== 'done')
      .map((a) => ({ ...prioritize(a), id: Number(String(a.id).split(':').at(-1)) }))
      .sort(byWeek);
    if (!state.syncedAt) {
      for (const item of ordered.filter((r) => r.kind === 'assignment'))
        assignments.push({ ...item, status: 'unknown', source: 'course_index' });
    }
    result.assignments = await exposeResources('canvas_assignments', {}, digestList(assignments), io);
  }
  // These are suggestions only. A title match never establishes access or course identity.
  if (includeMail) {
    result.possibleMail = await mailHeadings(io, (r) => relatedTitle(r.subject, name, code), true);
    if (result.possibleMail.status !== 'indexed_only') warnings.push('请先连接并同步邮箱。');
    else if (result.possibleMail.folders.some((f) => f.stale)) warnings.push('部分邮件标题可能已过期。');
    if (result.possibleMail.items.some((r) => r.attachmentCount > r.attachments.length))
      warnings.push('每封候选邮件最多列 10 个附件，完整列表请读原邮件。');
  }
  if (includeExams && io.account('campus')) {
    try {
      const exams = await upcomingExams(io, semester, Date.parse(campusDate() + 'T00:00:00+08:00'));
      result.possibleExams = digestList(
        exams.items.filter(
          (e) =>
            teachingMatches(e, { name, code }) &&
            (!e.className || !teaching?.className || exact(e.className, teaching.className)),
        ),
      );
      if (exams.nextPage) warnings.push('考试安排未全部读取。');
    } catch {
      io.signal?.throwIfAborted();
      warnings.push('未能读取考试安排，请单独查询 exam_schedule。');
    }
  } else if (includeExams) warnings.push('考试安排需要校园统一登录。');
  if (io.refs && io.account('campus')) {
    result.possibleTranscripts = digestList(
      io.refs
        .recent('campus')
        .filter((r) => r.transcript && relatedTitle(r.title, name, code))
        .map((r) => ({ title: r.title, ref: r.ref, videoId: r.transcript.videoId })),
      10,
    );
  }
  for (const category of [
    'classes',
    'assignments',
    'announcements',
    'materials',
    'possibleMail',
    'possibleExams',
    'possibleTranscripts',
  ])
    if (result[category]?.truncated) warnings.push(category + ' 只展示前一部分结果。');
  io.signal?.throwIfAborted();
  io.checkBinding?.();
  result.coverage = { scope: 'synced_course_data', complete: !warnings.length, warnings };
  return result;
}

const semester = { type: 'string', description: '学期，如 2025-2026-1，末位 1 秋、2 春、3 夏。' };
const includeMail = { type: 'boolean', description: '只在用户明确要求时包含已同步的邮件标题，默认 false' };
export default [
  {
    name: 'sjtu_campus_brief',
    description:
      '按上海日期汇总课表、个人待办、未来七天作业和近期资料。可选查考试、教务通知及邮件标题。默认离线。',
    parameters: {
      startDate: { type: 'string', description: '上海起始日 YYYY-MM-DD，默认今天' },
      days: { type: 'integer', description: '课表和个人日程天数，1–7，默认 1' },
      semester,
      includeMail,
      live: { type: 'boolean', description: '联网查询 Canvas 作业、考试和教务通知，默认 false' },
    },
    run: campusBrief,
  },
  {
    name: 'sjtu_course_context',
    description:
      '按课程关联已同步的教务课表、Canvas 资料、公告和待交作业。可选查考试、邮件标题及附件引用。遇到同名教学班或学期不明时返回候选。',
    parameters: {
      query: { type: 'string', description: '课程名称或课程代码关键词。' },
      courseId: { type: 'integer', description: 'Canvas 课程数字 ID' },
      lessonId: { type: 'integer', description: '课表返回的 lessonId，用于选择教学班' },
      semester,
      week: { type: 'integer', description: '教学周，1 至 30。' },
      includeMail: {
        type: 'boolean',
        description: '用户明确要求时才列出已同步的相关邮件标题与附件引用，默认 false',
      },
      includeExams: { type: 'boolean', description: '是否联网查询该学期考试安排，默认 false' },
    },
    run: courseContext,
  },
];
