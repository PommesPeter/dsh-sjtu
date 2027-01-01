import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIO, settings, ServiceError } from '../runtime.mjs';
import { campusCommand } from '../commands.mjs';
import { campusBrief, campusDate, campusTime, upcomingExams } from '../services/campus-brief.mjs';
import overview, { courseContext } from '../services/course-context.mjs';
import { currentSemester } from '../services/teaching-site.mjs';
import { syncSchedule } from '../services/teaching-cache.mjs';
import todo from '../services/todo.mjs';
import canvas from '../services/canvas.mjs';
import resources, { exposeResources } from '../services/resources.mjs';
import { createResourceStore } from '../services/resource-refs.mjs';
import { createMailCache } from '../services/mail-cache.mjs';

const semester = '2026-2027-1';
const startDate = '2026-09-14';
const course = { id: 1, name: '机器学习', course_code: 'CS101', term: { name: '2026-2027 秋季' } };
const lesson = {
  kcmc: course.name,
  kch: course.course_code,
  jxbmc: '一班',
  xm: '老师甲',
  xqj: '1',
  jcs: '1-2',
  cdmc: '上院',
  zcd: '1-2周',
};
const env = {
  SJTU_CANVAS_TOKEN: 'private-token',
  SJTU_CAMPUS_JAR: '{"cookies":[]}',
  SJTU_MAIL_USER: 'test@sjtu.edu.cn',
  SJTU_MAIL_PASSWORD: 'private-password',
};
const jwc =
  '<div class="ny_right_con"><div class="Newslist"><ul><li><div class="wz"><a href="/info/17/334.htm"><h2>考试通知</h2></a></div><div class="sj"><p>2026.09</p><h2>13</h2></div></li></ul></div></div>';
const due = '2026-09-13T16:00:00Z';

async function setup(t, creds = env) {
  const home = await mkdtemp(join(tmpdir(), 'sjtu-brief-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = { requests: [], courses: [course], lessons: [lesson], assignments: [], exams: [] };
  const ctrl = new AbortController();
  const io = createIO(ctrl.signal, settings({ read: () => ({}) }, creds), home, (url) => {
    state.requests.push(url.href);
    if (url.hostname === 'jwc.sjtu.edu.cn') return new Response(jwc, { status: state.noNews ? 503 : 200 });
    assert.equal(url.hostname, 'oc.sjtu.edu.cn');
    if (url.pathname.endsWith('/courses')) return Response.json(state.courses);
    if (url.pathname.endsWith('/assignments'))
      return state.noAssignments ? new Response(null, { status: 403 }) : Response.json(state.assignments);
    if (url.pathname.endsWith('/files'))
      return Response.json([{ id: 48, display_name: '课件.txt', updated_at: due, size: 5 }]);
    if (url.pathname.endsWith('/files/48'))
      return Response.json({ url: '/download', filename: '课件.txt', size: 5, updated_at: due });
    if (url.pathname === '/download') return new Response('hello');
    if (url.pathname.endsWith('/discussion_topics'))
      return Response.json([{ id: 77, title: '小测通知', posted_at: due }]);
    return Response.json([]);
  });
  io.campus = async (url) => {
    state.requests.push(url);
    if (url.includes('/kwgl/'))
      return Response.json({ items: state.exams, totalResult: state.exams.length, totalPage: 1 });
    if (!url.includes('xskbcx')) throw new Error('unexpected endpoint');
    return Response.json({ kbList: state.lessons, rqazcList: [startDate] });
  };
  io.refs = createResourceStore().bind(io);
  io.mailCache = createMailCache();
  const run = async (name, args = {}) => {
    const tool = [...canvas, ...todo, ...overview, ...resources].find((t) => t.name === 'sjtu_' + name);
    const result = await exposeResources(name, args, await tool.run(args, io), io);
    assert.doesNotMatch(JSON.stringify(result), /private-token|private-password/);
    return result;
  };
  const sync = async () => {
    await syncSchedule.run({ semester }, io);
    await run('refresh_canvas_courses');
    await run('refresh_canvas_course', { courseId: 1 });
    await run('refresh_assignments');
    state.requests.length = 0;
  };
  return { io, home, state, ctrl, sync, run };
}

test('Shanghai midnight, term boundaries and seven-day deadline window are independent of host TZ', async (t) => {
  const { run, state, sync } = await setup(t);
  assert.equal(campusDate(Date.parse(due) - 1), '2026-09-13');
  assert.equal(campusDate(Date.parse(due)), startDate);
  assert.equal(campusTime(due), startDate + ' 00:00');
  assert.equal(currentSemester(Date.parse('2026-08-31T15:59:59Z')), '2025-2026-3');
  assert.equal(currentSemester(Date.parse('2026-08-31T16:00:00Z')), semester);
  state.assignments = [
    { id: 1, name: 'earlier', due_at: '2026-09-13T15:59:59Z' },
    { id: 2, name: 'at start', due_at: due, submission: { workflow_state: 'unsubmitted' } },
    { id: 3, name: 'completed', due_at: due, submission: { workflow_state: 'submitted' } },
    { id: 4, name: 'unknown', due_at: '2026-09-20T15:59:59Z' },
    { id: 5, name: 'next Monday', due_at: '2026-09-20T16:00:00Z' },
    { id: 6, name: 'no date' },
  ];
  await sync();
  await run('save_todo', { title: '未排期' });
  await run('save_todo', { title: '完成项', completed: true });
  await run('save_todo', { title: '刚好零点', time: { kind: 'due', at: due } });
  await run('save_todo', { title: '上周', time: { kind: 'span', start: '2026-09-13T14:00:00Z', end: due } });
  await run('save_todo', {
    title: '周三',
    time: { kind: 'allDay', startDate: '2026-09-16', endDate: '2026-09-16' },
  });
  const today = await run('campus_brief', { startDate });
  assert.equal(today.deadlineEndDate, '2026-09-20');
  assert.equal(today.timetable.items[0].title, course.name);
  assert.equal(today.week, 1);
  assert.equal(today.personal.unscheduled, 1);
  assert.deepEqual(
    today.personal.items.map((x) => x.title),
    ['刚好零点'],
  );
  assert.deepEqual(
    today.assignments.items.map((x) => [x.title, x.status]),
    [
      ['at start', 'open'],
      ['unknown', 'unknown'],
    ],
  );
  assert.equal(today.materials.items[0].ref.id, 'canvas-file:48');
  assert.equal(today.mail, undefined);
  assert.equal(today.coverage.complete, true);
  const week = await run('campus_brief', { startDate, days: 7 });
  assert.equal(week.personal.total, 2);
  assert.equal(week.endDate, today.deadlineEndDate);
  assert.equal(week.timetable.total, 1);
  assert.deepEqual(state.requests, []);
});

test('empty and disconnected are distinguishable, do not create databases, consult mail or make requests', async (t) => {
  const { io, home, state, ctrl } = await setup(t);
  const owner = io.account;
  const inspected = [];
  io.account = (key) => {
    inspected.push(key);
    return owner(key);
  };
  const unsynced = await campusBrief({ startDate }, io);
  assert(!unsynced.coverage.complete);
  assert.deepEqual(
    unsynced.coverage.warnings.map((x) => x.reason),
    ['not_synced', 'not_synced', 'not_synced'],
  );
  assert(!inspected.includes('mail'));
  assert.equal((await courseContext({ query: '未知', semester }, io)).found, false);
  assert.deepEqual(await readdir(home), []);
  io.account = () => null;
  const absent = await campusBrief({ startDate, includeMail: true }, io);
  assert(absent.coverage.warnings.every((x) => x.reason === 'not_connected'));
  assert.equal(absent.mail.status, 'not_connected');
  await assert.rejects(campusBrief({ days: 8 }, io), /天数/);
  await assert.rejects(campusBrief({ startDate: '2026-02-29' }, io), /日期/);
  await assert.rejects(courseContext({ semester }, io), /课程/);
  ctrl.abort();
  await assert.rejects(campusBrief({}, io), { name: 'AbortError' });
  assert.deepEqual(state.requests, []);
});

test('a live brief filters completed assignments before display limits and falls back per failed course', async (t) => {
  const { io, run, state, sync } = await setup(t);
  state.assignments = [{ id: 55, name: '保留旧作业', due_at: due }];
  state.courses.push({ ...course, id: 88, archived: true });
  state.exams = [
    { kcmc: '物理', kssj: '2026年9月17日 10:00', cdmc: '东上' },
    { kcmc: '过期', kssj: '2026-09-13' },
    { kcmc: '未知', kssj: '待定' },
  ];
  await sync();
  state.assignments = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    name: 'done',
    due_at: due,
    submission: { workflow_state: 'submitted' },
  }));
  state.assignments.push({ id: 101, name: '仍待交', due_at: due });
  const live = await run('campus_brief', { startDate, live: true });
  assert.equal(live.assignments.total, 1);
  assert.equal(live.assignments.items[0].title, '仍待交');
  assert(!state.requests.some((url) => url.includes('/courses/88/')));
  assert.equal(live.notices.items[0].title, '考试通知');
  assert.deepEqual(
    live.exams.items.map((e) => e.daysUntil),
    [3, null],
  );
  assert(live.coverage.complete);
  state.noAssignments = true;
  state.noNews = true;
  const fallback = await run('campus_brief', { startDate, live: true });
  assert.equal(fallback.assignments.items[0].title, '保留旧作业');
  assert.equal(fallback.assignments.items[0].cached, true);
  assert.equal(fallback.coverage.complete, false);
  assert.deepEqual(fallback.coverage.warnings.map((w) => w.source).sort(), ['live_assignments', 'notices']);
  io.checkBinding = () => io.fail('账号已更改');
  await assert.rejects(campusBrief({ startDate }, io), /账号已更改/);
});

test('exam dates are validated before computing countdowns and page traversal is bounded', async (t) => {
  const { io } = await setup(t);
  let n = 0;
  io.campus = async () =>
    Response.json({ totalResult: 31, totalPage: 31, items: [{ kcmc: '考试' + ++n, kssj: '2026-02-30' }] });
  const data = await upcomingExams(io, semester, Date.parse(due));
  assert.equal(data.items.length, 10);
  assert.equal(data.nextPage, 11);
  assert(data.items.every((x) => x.daysUntil === null));
});

test('course context keeps academic terms and sections separate and returns usable course references', async (t) => {
  const { io, run, state, sync } = await setup(t);
  state.courses.push(
    { ...course, id: 2, archived: true },
    { ...course, id: 3, term: { name: '2025-2026-2' } },
  );
  state.lessons.push({ ...lesson, jxbmc: '二班', xm: '老师乙' });
  state.assignments = [
    { id: 33, name: '重要作业', due_at: due },
    { id: 34, name: '已交', submission: { workflow_state: 'submitted' } },
  ];
  await sync();
  const found = await run('course_context', { semester, query: 'ＣＳ101' });
  assert.equal(found.needsSelection, 'lessonId');
  assert.equal(found.courseId, 1);
  assert.deepEqual(
    found.candidates.map((c) => c.className),
    ['一班', '二班'],
  );
  assert(!found.assignments);
  const ctx = await run('course_context', { semester, courseId: 1, lessonId: 2, week: 1 });
  assert.equal(ctx.association, 'explicit');
  assert.equal(ctx.classes.items[0].teacher, '老师乙');
  assert.equal(ctx.classes.total, 1);
  assert.equal(ctx.assignments.total, 1);
  assert.equal(ctx.assignments.items[0].inWeek, true);
  assert.equal(ctx.assignments.items[0].ref.id, 'canvas-assignment:33');
  assert.equal(ctx.announcements.items[0].title, '小测通知');
  assert.equal(ctx.materials.items[0].inWeek, true);
  assert.deepEqual(state.requests, []);
  const offWeek = await run('course_context', { semester, courseId: 1, lessonId: 1, week: 3 });
  assert.equal(offWeek.classes.total, 0);
  assert.equal(offWeek.materials.items[0].inWeek, false);
  assert.equal((await run('read_document', { ref: ctx.materials.items[0].ref })).text, 'hello');
  await assert.rejects(courseContext({ courseId: 3, semester }, io), /学期不一致/);
  await assert.rejects(courseContext({ lessonId: 5, semester }, io), /教学班/);
  state.courses.push({ ...course, id: 4 });
  await run('refresh_canvas_courses');
  const ambiguous = await run('course_context', { semester, query: course.name });
  assert.equal(ambiguous.needsSelection, 'courseId');
  assert.deepEqual(
    ambiguous.candidates.map((x) => x.courseId),
    [1, 4],
  );
});

test('class labels disambiguate groups and unverified term matches require an explicit course choice', async (t) => {
  const { run, state, sync } = await setup(t);
  state.lessons.push({ ...lesson, jxbmc: '二班', xm: '老师乙' });
  state.courses = [
    { ...course, name: '机器学习（二班）', term: { name: '2026 秋季学期' } },
    { ...course, id: 2, term: { name: 'Spring 2026' } },
    { ...course, id: 3, term: { name: '2025—2026 学年 第1学期' } },
  ];
  await sync();
  const result = await run('course_context', { semester, query: 'CS101' });
  assert.equal(result.canvas.id, 1);
  assert.equal(result.teaching.className, '二班');
  assert.equal(result.classes.total, 2);
  state.courses = [{ ...state.courses[0], term: { name: 'Default term' } }];
  await run('refresh_canvas_courses');
  const uncertain = await run('course_context', { semester, query: 'CS101' });
  assert.equal(uncertain.needsSelection, 'courseId');
  assert.equal(uncertain.reason, 'unverified_term');
  assert(!uncertain.materials);
  const confirmed = await run('course_context', { semester, courseId: 1 });
  assert.equal(confirmed.teaching.className, '二班');
  assert(!confirmed.coverage.complete);
});

test('course-only and schedule-only results stay usable, and an exam must match the selected section', async (t) => {
  const { io, run, state } = await setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(due) });
  state.exams = [
    { kcmc: course.name, kch: 'CS101', kssj: '2026-09-21', jxbmc: '二班' },
    { kcmc: course.name, kch: 'CS101', kssj: '2026-09-22', jxbmc: '一班' },
    { kcmc: course.name, kch: 'CS112', kssj: '2026-09-23', jxbmc: '一班' },
  ];
  await syncSchedule.run({ semester }, io);
  const data = await run('course_context', { query: 'CS101', includeExams: true });
  assert.equal(data.association, 'single_source');
  assert.equal(data.possibleExams.total, 1);
  assert.equal(data.possibleExams.items[0].daysUntil, 8);
  state.courses = [{ ...course, course_code: 'CS999' }];
  state.assignments = [{ id: 33, name: '需要确认' }];
  await run('refresh_canvas_courses');
  await run('refresh_canvas_course', { courseId: 1 });
  const indexed = await run('course_context', { courseId: 1 });
  assert.equal(indexed.teaching, null);
  assert.equal(indexed.assignments.items[0].source, 'course_index');
  assert.equal(indexed.assignments.items[0].status, 'unknown');
  const brief = await run('campus_brief', { startDate: '2026-09-20', days: 7 });
  assert.deepEqual([brief.week, brief.endWeek], [1, 2]);
});

test('mail is opt-in and scoped to synced headers, with no IMAP, replay or transcript lookup', async (t) => {
  const { io, run, state, sync } = await setup(t);
  await sync();
  const item = {
    uid: 7,
    messageId: 'msg',
    subject: 'CS101 考前资料',
    date: due,
    flagged: true,
    seen: true,
    snippet: '隐私正文',
    attachmentIndex: [{ filename: '指南.pdf', part: '3' }],
  };
  const folders = io.mailCache.forUser('test@sjtu.edu.cn').folders;
  for (const folder of ['INBOX', 'copy'])
    folders.set(folder, {
      folder,
      uidValidity: 11,
      syncedAt: due,
      items: new Map([
        [7, item],
        [8, { uid: 8, subject: 'CS1010', seen: false, date: due, messageId: 'other' }],
      ]),
    });
  const saved = await io.save('机器学习-2026-09-14-913.txt', new Response('课堂笔记'));
  await exposeResources(
    'download_classroom_transcripts',
    { courseId: 43 },
    { results: [{ status: 'saved', ...saved, videoId: 913 }] },
    io,
  );
  const base = await run('course_context', { semester, query: '机器学习' });
  assert.equal(base.association, 'code');
  assert.equal(base.possibleMail, undefined);
  assert.equal(base.possibleTranscripts.total, 1);
  assert.equal(base.possibleTranscripts.items[0].videoId, 913);
  const withMail = await run('course_context', { semester, query: '机器学习', includeMail: true });
  assert.equal(withMail.possibleMail.total, 1);
  assert.equal(withMail.possibleMail.items[0].attachments[0].ref.type, 'attachment');
  const brief = await run('campus_brief', { startDate, includeMail: true });
  assert.equal(brief.mail.total, 2);
  assert.equal(brief.mail.items[0].attachments, undefined);
  assert.doesNotMatch(JSON.stringify([withMail, brief]), /隐私正文/);
  assert.doesNotMatch(JSON.stringify(brief), /指南\.pdf/);
  assert.deepEqual(state.requests, []);
  assert.equal((await run('read_document', { ref: base.possibleTranscripts.items[0].ref })).text, '课堂笔记');
});

test('direct commands are bilingual, protect Canvas tasks and retain all personal fields on completion', async (t) => {
  const { io, run, state } = await setup(t, {});
  let lang = 'zh';
  const command = campusCommand(
    [...overview, ...todo],
    () => io,
    () => lang,
  );
  const send = (rawInput) => command.handler({ rawInput, signal: io.signal });
  const task = { title: '报告', color: 'teal', notes: '私人备注', time: { kind: 'due', at: due } };
  const { item } = await run('save_todo', task);
  await run('save_todo', { title: '新建' });
  const list = (await send('todos')).text;
  assert.match(list, /2026-09-14 00:00/);
  assert.match(list, /未排期/);
  assert.doesNotMatch(list, /私人备注/);
  assert.equal((await send('done canvas:1:2')).kind, 'error');
  assert.equal((await send('done ' + item.id)).kind, 'success');
  const updated = (await run('query_todos', { completed: true })).items[0];
  for (const key of Object.keys(task)) assert.deepEqual(updated[key], task[key]);
  assert.match((await send('today')).text, /上海时间/);
  assert.equal((await send('week wrong')).kind, 'error');
  lang = 'en';
  assert.match((await send('reopen ' + item.id)).text, /Reopened/);
  assert.equal((await run('query_todos', { completed: true })).total, 0);
  assert.match((await send('week')).text, /Shanghai time/);
  assert.match((await send('help')).text, /sjtu done/);
  assert.deepEqual(state.requests, []);
  const broken = campusCommand([], () => {
    throw new ServiceError('binding changed');
  });
  assert.equal((await broken.handler({ rawInput: 'today' })).kind, 'error');
});
