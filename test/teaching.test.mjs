import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import tools from '../services/teaching.mjs';
import { createClassroomCache } from '../services/teaching-classroom.mjs';

const semester = '2025-2026-2';
const grid = (...items) => ({ items, totalResult: items.length, totalPage: 1 });
function fixture(...replies) {
  const calls = [];
  const files = [];
  const io = {
    signal: new AbortController().signal,
    async fetch(url, init) {
      assert.deepEqual(init, { redirect: 'error' });
      calls.push({ mediaUrl: new URL(url) });
      const response = replies.shift();
      assert.ok(response instanceof Response);
      Object.defineProperty(response, 'url', { value: String(url) });
      return response;
    },
    fail(message) {
      throw new Error(message);
    },
    async campus(url, init = {}) {
      calls.push({
        url: new URL(url),
        form: Object.fromEntries(new URLSearchParams(init.body)),
        headers: init.headers,
      });
      assert.ok(replies.length, `Unexpected request: ${new URL(url).pathname}`);
      const reply = replies.shift();
      if (reply instanceof Response) return reply;
      return typeof reply === 'string' ? new Response(reply) : Response.json(reply);
    },
    async exportFile(directory, name, response) {
      return this.save(join(directory, name), response);
    },
    async save(path, response, expectedBytes) {
      if (path.endsWith('.mp4')) assert.equal(new URL(response.url).origin, 'https://live.sjtu.edu.cn');
      const text = await response.text();
      if (expectedBytes !== undefined) assert.equal(Buffer.byteLength(text), expectedBytes);
      files.push({ path, text });
      return { path, bytes: Buffer.byteLength(text) };
    },
  };
  async function run(key, args = {}) {
    const result = await tools.find((t) => t.name === 'sjtu_' + key).run(args, io);
    assert.doesNotMatch(JSON.stringify(result), /private/);
    return result;
  }
  return { calls, files, run };
}

const grade = { xnm: '2025', xqm: '12', kch: 'CS01', kcmc: '课程', cj: 'A', bfzcj: 90, xh: 'private' };

test('grades: validate consecutive years, term code, pagination and session boundary', async () => {
  const { run, calls } = fixture(
    { items: [grade], totalResult: 61, totalPage: 3 },
    Response.redirect('https://jaccount.sjtu.edu.cn/?code=private'),
  );
  await assert.rejects(run('grades', { semester: '2024-2026-1' }), /semester/);
  const page = await run('grades', { semester, page: 2 });
  assert.equal(page.nextPage, 3);
  assert.equal(page.items[0].semester, semester);
  assert.equal(page.items[0].percent, 90);
  assert.deepEqual(calls[0].form, {
    xnm: '2025',
    xqm: '12',
    'queryModel.currentPage': '2',
    'queryModel.showCount': '30',
  });
  await assert.rejects(run('grades'), /登录/);
  assert.equal(calls.length, 2);
});

test('grade breakdown: disambiguate section using the signed-in list and retain zero scores', async () => {
  const item = { ...grade, jxbmc: '甲', jxb_id: 'private' };
  const list = grid(item, { ...item, jxbmc: '乙', jxb_id: 'other' });
  const { run, calls } = fixture(list, list, grid({ xmblmc: '期末', xmcj: 0 }));
  const args = { semester, courseCode: 'CS01' };
  await assert.rejects(run('grade_details', { ...args, jxb_id: 'other' }));
  await assert.rejects(run('grade_details', args), /教学班/);
  const result = await run('grade_details', { ...args, className: '甲' });
  assert.equal(result.components.items[0].score, 0);
  assert.equal(calls[2].form.jxb_id, 'private');
});

test('GPA uses official settings, successful calculation and matching detail ID', async () => {
  const form = `<button id="btn_tj"></button>
    <select id="qsXnxq"><option value="202503"></option></select>
    <select id="zzXnxq"><option value="202512"></option></select>
    <input id="tjfw" value="njzy"><input id="cjblws" value="3"><input id="jdblws" value="4">
    <input id="tjqckc_id"><input type="radio" name="cjxzm" value="last" checked>
    <select id="cjcx"><option value="hxkc">核心课程</option></select>`;
  const prefs = [{ zdm: 'tjqckc', szzlx: '5', szz: 'X1,X2' }];
  const { run, calls } = fixture(
    form,
    prefs,
    Response.json('统计成功！'),
    grid({ tj_id: 'private', gpa: '3.5', gpapm: '3/50', ms: '1', kcfw: '核心课程' }),
    grid(grade),
    form,
    prefs,
    Response.json('未成功'),
  );
  const args = { startSemester: '2025-2026-1', endSemester: semester, detail: 'counted' };
  const result = await run('gpa', args);
  assert.equal(result.gpaRank, '3/50');
  assert.equal(result.records.items[0].score, 'A');
  assert.equal(calls[2].form.kch_ids, 'X1,X2');
  assert.equal(calls[4].form.tj_id, 'private');
  await assert.rejects(run('gpa', args), /未确认/);
  assert.equal(calls.length, 8);
});

test('study progress resolves student and module IDs from authenticated responses', async () => {
  const { run, calls } = fixture(
    '<input id="xh_id" value="private-student">',
    grid({ level2: '<b>通识</b>', level3: '选修', hdxf: '0', xfyqjd_id: 'private-module' }),
    grid({ kcmc: '课程', xdzt: '1', cj: 'private' }),
  );
  const result = await run('study_progress', { module: 1 });
  assert.deepEqual(result.path, ['通识', '选修']);
  assert.equal(result.requiredCredits, null);
  assert.equal(result.earnedCredits, '0');
  assert.equal(result.courses[0].status, '在修');
  assert.deepEqual(calls[2].form, { xh_id: 'private-student', xfyqjd_id: 'private-module' });
});

test('plans distinguish cohort and recommended semester, and disambiguate majors', async () => {
  const majors = ['专业甲', '专业乙'].map((zymc, i) => ({ zymc, zyh_id: 'private' + i }));
  const { run, calls } = fixture(
    majors,
    majors,
    grid({ ...grade, njdm_id: '2024' }),
    grid({ thkch: 'A', thkcmc: '甲', tkkch: 'B', tkkcmc: '乙', tybj: '0' }),
  );
  const args = { cohort: '2024', major: '专业' };
  assert.deepEqual((await run('training_plan', args)).majorChoices, ['专业甲', '专业乙']);
  await run('training_plan', { ...args, major: '专业乙', semester });
  assert.equal(calls[2].form.zyh_id, 'private1');
  assert.equal(calls[2].form.njdm_id, '2024');
  assert.equal(calls[2].form.jyxdxnm, '2025');
  assert.equal(calls[2].form.jyxdxqm, '12');
  const pair = (await run('course_equivalences', { course: '甲' })).items[0];
  assert.equal(pair.left.courseCode, 'A');
  assert.equal(pair.enabled, true);
});

test('plan export accepts only listed files of a supported type', async () => {
  const record = grid({ jxzxjhxx_id: 'p1', njdm: '2024', zymc: '专业', fjm: '方案.pdf', fjsclj: 'private' });
  const { run, files, calls } = fixture(
    record,
    record,
    record,
    '<html>登录</html>',
    record,
    '%PDF-1.7\nbody',
  );
  const args = { cohort: '2024', programId: 'p1' };
  assert.equal((await run('program_plans', { cohort: '2024' })).items[0].attachment, '方案.pdf');
  await assert.rejects(run('download_plan', { ...args, programId: 'unlisted' }), /附件/);
  await assert.rejects(run('download_plan', args), /PDF/);
  await run('download_plan', args);
  assert.equal(calls.at(-1).form.fjsclj, 'private');
  assert.deepEqual(files, [{ path: '方案.pdf', text: '%PDF-1.7\nbody' }]);
});

test('plan export requires absolute output directories and passes the chosen destination to the host', async () => {
  const record = grid({ jxzxjhxx_id: 'p1', njdm: '2024', zymc: '专业', fjm: '方案.pdf', fjsclj: 'private' });
  const { run, files } = fixture(record, '%PDF-1.7\nbody');
  const args = { cohort: '2024', programId: 'p1' };
  await assert.rejects(run('download_plan', { ...args, directory: './relative' }), /directory/);
  await run('download_plan', { ...args, directory: tmpdir() });
  assert.equal(files[0].path, join(tmpdir(), '方案.pdf'));
});

test('offerings and teaching progress preserve explicit false, zero, and week; hide staff numbers', async () => {
  const { run, calls } = fixture(
    '<select name="kkbm_id"><option value="10">学院</option></select>',
    grid({ ...grade, kcdm: 'CS01', rkjs: 'private|教师', xkrs: 0, kcap: '周一<br>周二' }),
    grid(grade),
  );
  const [row] = (await run('offerings', { semester, generalEducation: false, department: '学院' })).items;
  assert.equal(row.enrolled, 0);
  assert.equal(row.teacher, '教师');
  assert.equal(row.schedule, '周一\n周二');
  assert.equal(calls[1].form.sftsk, '否');
  assert.equal(calls[1].form.kkbm_id, '10');
  await run('teaching_progress', { semester, courseCode: 'CS01', week: 4 });
  assert.equal(calls[2].form.zc, '4');
});

test('syllabi: read official HTML, chapters and books without scripts or internal course keys', async () => {
  const { run, calls } = fixture(
    grid({ ...grade, kcdg_id: 'a-1', kcfzrmc: '教师(private)' }),
    '<input id="kch_id" value="private"><input id="xnm" value="2025"><input id="xqm" value="12"><input id="kcmc_cx" value="课程"><input id="khfs" value="&lt;b&gt;考试&lt;/b&gt;">',
    { items: [{ zj: '绪论', jxnr: '<b>内容</b><script>private</script>' }], totalResult: 0 },
    grid({ jcmc: '教材' }),
  );
  const [row] = (await run('syllabi', { semester, course: 'CS01' })).items;
  await assert.rejects(run('syllabus', { syllabusId: '../other' }));
  const result = await run('syllabus', { syllabusId: row.syllabusId });
  assert.equal(result.assessment, '考试');
  assert.equal(result.chapters[0].content, '内容');
  assert.equal(result.textbooks[0].title, '教材');
  assert.equal(calls[2].url.searchParams.get('model.kch_id'), 'private');
});

test('undergraduate semester and week modes use different forms and verify returned week', async () => {
  const table = {
    kbList: [{ ...grade, xqj: '1', jcs: '1-2' }],
    sjkList: [{ kcmc: '实习' }],
    rqazcList: [{ xqj: 1, rq: '2026-03-02' }],
    zs: '1',
  };
  const { run, calls } = fixture(table, table, table, grid({ ...grade, kssj: '08:00' }));
  assert.equal((await run('online_schedule', { semester })).practice[0].courseName, '实习');
  const [item] = (await run('online_schedule', { semester, week: 1 })).items;
  assert.equal(item.date, '2026-03-02');
  assert.equal(item.periods, '1-2');
  assert.equal(calls[0].form.kzlx, 'ck');
  assert.equal(calls[1].form.zs, '1');
  assert.notEqual(calls[0].url.pathname, calls[1].url.pathname);
  await assert.rejects(run('online_schedule', { week: 2 }), /教学周/);
  assert.equal((await run('exam_schedule', { semester })).items[0].time, '08:00');
});

test('graduate schedule decodes masked weeks, merges adjacent periods only and derives dates', async () => {
  const entry = { BJDM: 'private', KCMC: '研究课', XQ: '2', ZCBH: '101', JASMC: 'A' };
  const rows = [1, 4, 2].map((n) => ({ ...entry, KSJCDM: n, JSJCDM: n }));
  rows.push({ ...entry, JASMC: 'B', KSJCDM: 3, JSJCDM: 3 }, { ...entry, XQ: null });
  const schedule = { code: '0', datas: { xspkjgcx: { rows } } };
  const courses = { code: 0, datas: { xsjxrwcx: { rows: [{ BJDM: 'private', SCSKRQ: '2026-03-03' }] } } };
  const { run, calls } = fixture(schedule, courses, schedule, courses);
  const result = await run('graduate_schedule', { semester, week: 3 });
  assert.deepEqual(
    result.items.map((x) => [x.startPeriod, x.endPeriod]),
    [
      [1, 2],
      [3, 3],
      [4, 4],
    ],
  );
  assert.equal(result.semesterStart, '2026-03-02');
  assert.equal(result.items[0].date, '2026-03-17');
  assert.equal(calls[1].form.XNXQDM, '202602');
  assert.equal(calls[1].url.hostname, 'yjs.sjtu.edu.cn');
  assert.deepEqual((await run('graduate_schedule', { semester, week: 2 })).items, []);
});

const identity = { code: '0', result: { user: { userName: 'private' } } };
const spring = {
  id: 9,
  acteBeginDate: Date.parse('2026-02-23T00:00:00+08:00'),
  acteEndDate: Date.parse('2026-06-30T00:00:00+08:00'),
};
const fall = {
  id: 10,
  acteBeginDate: Date.parse('2026-09-14T00:00:00+08:00'),
  acteEndDate: Date.parse('2027-01-31T00:00:00+08:00'),
};
const current = [{ ...fall, currentTerm: true }, { id: 11 }];
const classroom = { acteId: 10, teclId: 3, subjCode: 'CS', subjName: '测试/课程' };
const recording = { id: 11, courBeginTime: '2026-09-15 08:00', courEndTime: '08:45', letiNumber: 1 };
const videoPage = (records, pageCount = 1) => ({ ok: true, data: { records, pageCount } });
const emptyPage = { ok: true, dataOk: true, data: { records: null, rowCount: 0, pageCount: 0 } };
const emptyTranscript = { code: null, status: 200, ok: true, dataOk: false, data: null };
const transcript = {
  ok: true,
  data: {
    afterAssemblyList: [
      { bg: 300000, ed: 360000, res: '后段' },
      { bg: 1250, ed: 5000, res: ' 起始 ' },
      { bg: 0, ed: 1250, res: '开头' },
      { bg: 7000, ed: 8000, res: ' ' },
    ],
  },
};

test('classroom discovery merges only current-term sections across pages and keeps same-name classes', async () => {
  const { run, calls } = fixture(
    identity,
    { result: current },
    videoPage([classroom], 2),
    videoPage([{ ...classroom, teclId: '3' }], 2),
    videoPage([
      { ...classroom, teclId: 4 },
      { ...classroom, acteId: 11, teclId: 5 },
    ]),
  );
  const page = await run('classroom_courses', { query: 'cs', limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  assert.equal(page.items[0].id, 3);
  assert.equal(calls[3].url.searchParams.get('page.pageIndex'), '2');
  assert.equal(calls[3].url.searchParams.get('acteId'), '10');
  assert.equal(calls[4].url.hostname, 'v.sjtu.edu.cn');
});

test('classroom checks both sources before deduplication and sends Shanghai date bounds on every page', async () => {
  const { run, calls } = fixture(
    identity,
    { result: current },
    videoPage([classroom, { ...classroom, acteId: 9, teclId: 7 }], 2),
    videoPage([{ ...classroom, acteId: 11, subjName: '另一学期同一编号' }], 2),
    videoPage([{ ...classroom, acteId: '10', teclId: 4 }, { ...classroom, acteId: 11, teclId: 8 }]),
  );
  const result = await run('classroom_courses');
  assert.deepEqual(
    result.items.map((c) => [c.id, c.name]),
    [[3, classroom.subjName], [4, classroom.subjName]],
  );
  for (const call of calls.slice(2, 4)) {
    assert.equal(call.url.searchParams.get('acteId'), '10');
    assert.equal(call.url.searchParams.get('courBeginTime'), '2026-09-14 00:00:00');
    assert.equal(call.url.searchParams.get('courEndTime'), '2027-01-31 23:59:59');
  }
});

test('an explicit classroom term takes precedence over dates and incomplete history', async (t) => {
  t.mock.method(Date, 'now', () => spring.acteBeginDate);
  const terms = [spring, { ...fall, currentTerm: true }, { id: 8 }];
  const { run, calls } = fixture(identity, terms, videoPage([classroom]), emptyPage);
  assert.equal((await run('classroom_courses')).total, 1);
  assert.equal(calls[2].url.searchParams.get('acteId'), '10');
});

test('classroom falls back to the date range, including both boundary days, and expires the cache at term rollover', async (t) => {
  let now = Date.parse('2026-09-14T00:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const autumn = { ...fall, id: '10' };
  let terms;
  const queries = [];
  const io = {
    signal: new AbortController().signal,
    classroomCache: createClassroomCache(),
    fail: (message) => { throw new Error(message); },
    async campus(url) {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/authority/me')) return Response.json(identity);
      if (pathname.endsWith('/termYear')) return Response.json({ data: terms });
      if (pathname.endsWith('/myself/curriculum')) {
        queries.push(searchParams);
        return Response.json(videoPage([classroom, { ...classroom, acteId: 9, teclId: 7 }]));
      }
      assert.ok(pathname.endsWith('/group_subject_vod_list/t-1'));
      return Response.json(videoPage([{ ...classroom, acteId: 9, teclId: 5 }]));
    },
  };
  const list = () => tools.find((item) => item.name === 'sjtu_classroom_courses').run({}, io);
  for (const order of [[autumn, spring], [spring, autumn]]) {
    io.classroomCache.clear();
    terms = order;
    const result = await list();
    assert.deepEqual(result.items.map((item) => item.id), [3]);
    assert.equal(queries.at(-1).get('acteId'), '10');
    assert.equal(queries.at(-1).get('courBeginTime'), '2026-09-14 00:00:00');
    assert.equal(queries.at(-1).get('courEndTime'), '2027-01-31 23:59:59');
  }
  now = Date.parse('2027-01-31T23:59:59.999+08:00');
  assert.equal((await list()).total, 1);
  now++;
  assert.deepEqual(await list(), { items: [], total: 0, nextOffset: null });
  assert.equal(queries.length, 3);
});

test('a request still running at Shanghai midnight cannot supply the new term or overwrite its cache', async (t) => {
  let now = Date.parse('2027-01-31T23:59:59.999+08:00');
  t.mock.method(Date, 'now', () => now);
  const nextTerm = { id: 11, acteBeginDate: now + 1, acteEndDate: now + 86_400_000 };
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const queries = [];
  const io = {
    classroomCache: createClassroomCache(),
    fail(message) { throw new Error(message); },
    async campus(url) {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/authority/me')) return Response.json(identity);
      if (pathname.endsWith('/termYear')) return Response.json([fall, nextTerm]);
      if (pathname.endsWith('/group_subject_vod_list/t-1')) return Response.json(emptyPage);
      assert.ok(pathname.endsWith('/myself/curriculum'));
      const acteId = Number(searchParams.get('acteId'));
      queries.push(acteId);
      if (acteId === fall.id) {
        started.resolve();
        await release.promise;
      }
      return Response.json(videoPage([{ ...classroom, acteId, teclId: acteId + 100 }]));
    },
  };
  const list = () => tools.find((item) => item.name === 'sjtu_classroom_courses').run({}, io);
  const before = list();
  await started.promise;
  now++;
  const after = list();
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  release.resolve();
  assert.equal((await before).items[0].id, 110);
  assert.equal((await after).items[0].id, 111);
  assert.equal((await list()).items[0].id, 111);
  assert.deepEqual(queries, [10, 11]);
});

test('classroom avoids guessing in breaks or when multiple terms match', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-08-01T12:00:00+08:00'));
  for (const terms of [[], [spring, fall]]) {
    const { run, calls } = fixture(identity, terms);
    assert.deepEqual(await run('classroom_courses'), { items: [], total: 0, nextOffset: null });
    assert.equal(calls.length, 2);
  }
  for (const terms of [
    [{ ...spring, currentTerm: true }, { ...fall, currentTerm: true }],
    [{ ...spring, acteEndDate: fall.acteEndDate }, { ...fall, acteBeginDate: spring.acteBeginDate }],
    [{ id: 10, currentTerm: true }],
    [{ ...fall, currentTerm: true, id: true }],
    [{ ...fall, currentTerm: true, acteBeginDate: null }],
    [{ ...fall, currentTerm: true, acteEndDate: Number.MAX_SAFE_INTEGER }],
    [{ ...fall, acteEndDate: spring.acteEndDate }],
  ]) {
    const { run, calls } = fixture(identity, terms);
    await assert.rejects(run('classroom_courses'), /学期|格式/);
    assert.equal(calls.length, 2);
  }
});

test('classroom rejects unidentifiable term rows and excludes prior-term courses from transcript exports', async () => {
  for (const acteId of [undefined, null, true, 'invalid']) {
    for (const input of ['timetable', 'on-demand']) {
      const bad = videoPage([{ ...classroom, acteId }]);
      const { run } = fixture(identity, current, ...(input === 'timetable' ? [bad, emptyPage] : [emptyPage, bad]));
      await assert.rejects(run('classroom_courses'), /学期|格式/);
    }
  }
  const { run, calls, files } = fixture(identity, current, videoPage([{ ...classroom, acteId: 9 }]), emptyPage);
  await assert.rejects(run('download_classroom_transcripts', { courseId: 3, videoIds: '11' }), /本学期/);
  assert.equal(calls.length, 4);
  assert.equal(files.length, 0);
});

test('recordings distinguish empty data, missing permissions and failed sessions', async () => {
  const { run, calls } = fixture(
    identity,
    videoPage([recording]),
    identity,
    emptyPage,
    identity,
    videoPage(null),
    new Response('private', { status: 500 }),
  );
  const list = () => run('classroom_videos', { courseId: 3 });
  const [video] = (await list()).items;
  assert.equal(video.id, 11);
  assert.equal(video.period, '1');
  assert.equal(calls[1].url.searchParams.get('teclIds'), '3');
  assert.deepEqual((await list()).items, []);
  await assert.rejects(list(), /格式/);
  await assert.rejects(list(), /登录/);
});

const streams = (url) => ({
  result: {
    courseVodViewList: [
      { viewNum: 1, vodTime: '3000', url: 'https://live.sjtu.edu.cn/a.mp4?key=private' },
      { viewNum: 5, vodTime: 3600, url },
    ],
  },
});

test('classroom streams hide signed URLs, refresh them on download and save only the selected MP4', async () => {
  const mp4 = '\x00\x00\x00\x18ftypisom\x00\x00\x00\x00isommp42';
  const { run, calls, files } = fixture(
    identity,
    streams('https://live.sjtu.edu.cn/b.mp4?key=private1'),
    identity,
    streams('https://live.sjtu.edu.cn/b.mp4?key=private2'),
    new Response(mp4, { headers: { 'content-length': String(mp4.length) } }),
  );
  const list = await run('classroom_streams', { videoId: 11 });
  assert.deepEqual(list.items, [
    { view: 1, duration: 3000 },
    { view: 5, duration: 3600 },
  ]);
  assert.equal(calls[1].url.searchParams.get('courseId'), '11');
  const saved = await run('download_classroom_video', { videoId: 11, view: 5 });
  assert.equal(calls.at(-1).mediaUrl.searchParams.get('key'), 'private2');
  assert.equal(saved.bytes, mp4.length);
  assert.deepEqual(files, [{ path: '11-画面5.mp4', text: mp4 }]);
});

test('video download rejects foreign origins, non-MP4 paths, credentials, redirects and login HTML', async () => {
  for (const url of [
    'https://live.sjtu.edu.cn.example.org/a.mp4',
    'http://live.sjtu.edu.cn/a.mp4',
    'https://live.sjtu.edu.cn:444/a.mp4',
    'https://live.sjtu.edu.cn/a.htm',
    'https://user@live.sjtu.edu.cn/a.mp4',
  ]) {
    const { run, calls } = fixture(identity, streams(url));
    await assert.rejects(run('download_classroom_video', { videoId: 11, view: 5 }), /媒体地址/);
    assert.equal(calls.length, 2);
  }
  const list = streams('https://live.sjtu.edu.cn/b.mp4?key=private');
  const { run, files } = fixture(
    identity,
    list,
    Response.redirect('https://example.com/'),
    identity,
    list,
    new Response('<html>private</html>'),
    identity,
    list,
  );
  const download = (view) => run('download_classroom_video', { videoId: 11, view });
  await assert.rejects(download(5), /下载失败/);
  await assert.rejects(download(5), /MP4/);
  await assert.rejects(download(6), /画面/);
  assert.equal(files.length, 0);
});

test('transcript: exact time boundaries, character pagination and absence versus empty interval', async () => {
  const { run } = fixture(transcript, transcript, transcript, emptyTranscript, { code: '-1', data: null });
  const args = { videoId: 11, startSeconds: 1.25, endSeconds: 300 };
  const first = await run('classroom_transcript', { ...args, limit: 10 });
  assert.equal(first.nextStartSeconds, 300);
  assert.equal(first.nextOffset, 10);
  const second = await run('classroom_transcript', { ...args, offset: first.nextOffset });
  assert.equal(first.text + second.text, '[00:00:01.250–00:00:05.000] 起始');
  const after = await run('classroom_transcript', { videoId: 11, startSeconds: 400 });
  assert.equal(after.available, true);
  assert.equal(after.text, '');
  assert.equal((await run('classroom_transcript', args)).available, false);
  await assert.rejects(run('classroom_transcript', args), /登录/);
});

test('transcript export supports an explicit existing directory', async () => {
  const { run, files } = fixture(
    identity,
    current,
    videoPage([classroom]),
    emptyPage,
    videoPage([recording]),
    transcript,
  );
  const args = { courseId: 3, videoIds: '11' };
  await assert.rejects(
    run('download_classroom_transcripts', { ...args, directory: 'relative' }),
    /directory/,
  );
  const output = await run('download_classroom_transcripts', { ...args, directory: tmpdir() });
  assert.equal(output.results[0].status, 'saved');
  assert.equal(files[0].path, join(tmpdir(), '测试_课程-2026-09-15 08_00-11.txt'));
});

test('transcript export checks every id, deduplicates and reports each outcome', async () => {
  const prelude = [
    identity,
    current,
    videoPage([classroom]),
    emptyPage,
    videoPage([recording, { ...recording, id: 12 }, { ...recording, id: 13 }]),
  ];
  const { run, files } = fixture(...prelude, ...prelude, transcript, emptyTranscript, { status: 500 });
  const download = (videoIds) => run('download_classroom_transcripts', { courseId: 3, videoIds });
  await assert.rejects(download('11,99'), /不匹配/);
  const result = await download('11, 12,13,11');
  assert.deepEqual(
    result.results.map((r) => r.status),
    ['saved', 'unavailable', 'failed'],
  );
  assert.equal(files.length, 1);
  assert.doesNotMatch(files[0].path, /[/:]/);
  assert.match(files[0].text, /开头[\s\S]*起始[\s\S]*后段/);
});

test('classroomCache reuses login, courses, videos and transcripts across paginated calls and clears cleanly', async () => {
  const cache = createClassroomCache();
  let meCalls = 0;
  let termCalls = 0;
  let curriculumCalls = 0;
  let vodCalls = 0;
  let videoListCalls = 0;
  let transcriptCalls = 0;
  const io = {
    signal: new AbortController().signal,
    classroomCache: cache,
    account: () => 'campus-user-1',
    fail(message) {
      throw new Error(message);
    },
    async campus(url) {
      const p = new URL(url).pathname;
      if (p.endsWith('/authority/me')) {
        meCalls++;
        return Response.json(identity);
      }
      if (p.endsWith('/v1/list/termYear')) {
        termCalls++;
        return Response.json({ result: current });
      }
      if (p.endsWith('/v1/myself/curriculum')) {
        curriculumCalls++;
        return Response.json(videoPage([classroom]));
      }
      if (p.endsWith('/v1/group_subject_vod_list/t-1')) {
        vodCalls++;
        return Response.json(emptyPage);
      }
      if (p.endsWith('/v1/subject_vod_list_new')) {
        videoListCalls++;
        return Response.json(videoPage([recording]));
      }
      if (p.includes('/v1/course/ai/translate/')) {
        transcriptCalls++;
        return Response.json(transcript);
      }
      throw new Error(`Unexpected path: ${p}`);
    },
  };
  const run = (key, args = {}) => tools.find((t) => t.name === 'sjtu_' + key).run(args, io);
  await run('classroom_courses', { query: 'cs' });
  await run('classroom_courses', { query: '测试' });
  await run('classroom_videos', { courseId: 3 });
  await run('classroom_videos', { courseId: 3 });
  const t1 = await run('classroom_transcript', { videoId: 11, startSeconds: 0, endSeconds: 300, limit: 8 });
  await run('classroom_transcript', { videoId: 11, startSeconds: 0, endSeconds: 300, offset: t1.nextOffset });
  await run('classroom_transcript', { videoId: 11, startSeconds: t1.nextStartSeconds });
  assert.equal(meCalls, 1);
  assert.equal(termCalls, 1);
  assert.equal(curriculumCalls, 1);
  assert.equal(vodCalls, 1);
  assert.equal(videoListCalls, 1);
  assert.equal(transcriptCalls, 1);

  cache.clear();
  await run('classroom_videos', { courseId: 3 });
  assert.equal(meCalls, 2);
  assert.equal(videoListCalls, 2);
});

test('classroom inflight failures emit no unhandledRejection, deduplicate concurrently, clear and retry cleanly', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const cache = createClassroomCache();
    let failCourses = true;
    let failVideos = true;
    let failTranscript = true;
    let meCalls = 0;
    let videoListCalls = 0;
    let transcriptCalls = 0;
    const io = {
      signal: new AbortController().signal,
      classroomCache: cache,
      account: () => 'campus-retry-user',
      fail(message) {
        throw new Error(message);
      },
      async campus(url) {
        const p = new URL(url).pathname;
        await new Promise((r) => {
          setTimeout(r, 10);
        });
        if (p.endsWith('/authority/me')) {
          meCalls++;
          if (failCourses) return Response.json({ status: 401, code: -1 });
          return Response.json(identity);
        }
        if (p.endsWith('/v1/list/termYear')) return Response.json({ result: current });
        if (p.endsWith('/v1/myself/curriculum')) return Response.json(videoPage([classroom]));
        if (p.endsWith('/v1/group_subject_vod_list/t-1')) return Response.json(emptyPage);
        if (p.endsWith('/v1/subject_vod_list_new')) {
          videoListCalls++;
          if (failVideos) return Response.json({ status: 401, code: -1 });
          return Response.json(videoPage([recording]));
        }
        if (p.includes('/v1/course/ai/translate/')) {
          transcriptCalls++;
          if (failTranscript) return Response.json({ status: 401, code: -1 });
          return Response.json(transcript);
        }
        throw new Error(`Unexpected path: ${p}`);
      },
    };
    const run = (key, args = {}) => tools.find((t) => t.name === 'sjtu_' + key).run(args, io);

    const courseRejects = await Promise.allSettled([
      run('classroom_courses'),
      run('classroom_courses'),
    ]);
    assert.equal(courseRejects[0].status, 'rejected');
    assert.equal(courseRejects[1].status, 'rejected');
    assert.equal(meCalls, 1);

    failCourses = false;
    assert.equal((await run('classroom_courses')).items.length, 1);

    const videoRejects = await Promise.allSettled([
      run('classroom_videos', { courseId: 3 }),
      run('classroom_videos', { courseId: 3 }),
    ]);
    assert.equal(videoRejects[0].status, 'rejected');
    assert.equal(videoRejects[1].status, 'rejected');
    assert.equal(videoListCalls, 1);

    failVideos = false;
    assert.equal((await run('classroom_videos', { courseId: 3 })).items.length, 1);

    const transcriptRejects = await Promise.allSettled([
      run('classroom_transcript', { videoId: 11 }),
      run('classroom_transcript', { videoId: 11 }),
    ]);
    assert.equal(transcriptRejects[0].status, 'rejected');
    assert.equal(transcriptRejects[1].status, 'rejected');
    assert.equal(transcriptCalls, 1);

    failTranscript = false;
    assert.equal((await run('classroom_transcript', { videoId: 11 })).available, true);

    await new Promise((r) => {
      setImmediate(r);
    });
    assert.equal(unhandled.length, 0, `unexpected unhandledRejection: ${unhandled.join(', ')}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('classroom shared inflight tasks cancel independently per waiter, scope by canvas, guard pagination and slice emoji by code point', async () => {
  const cache = createClassroomCache();
  let canvasAcc = 'cv-1';
  let requestSignalAborted = false;
  let release;
  const started = Promise.withResolvers();
  const makeIO = (signal, campusFn) => ({
    signal,
    classroomCache: cache,
    account: (k) => (k === 'canvas' ? canvasAcc : 'campus-1'),
    fail(msg) {
      throw new Error(msg);
    },
    campus: campusFn,
  });
  const runWith = (io, key, args = {}) => tools.find((t) => t.name === 'sjtu_' + key).run(args, io);

  // 1) Waiter 1 aborting MUST NOT cancel Waiter 2
  const c1 = new AbortController();
  const c2 = new AbortController();
  const slowCampus = async (url, init) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/authority/me')) return Response.json(identity);
    if (p.endsWith('/v1/subject_vod_list_new')) {
      started.resolve();
      init?.signal?.addEventListener('abort', () => {
        requestSignalAborted = true;
      });
      await new Promise((r) => {
        release = r;
      });
      return Response.json(videoPage([recording]));
    }
    throw new Error(`Unexpected: ${p}`);
  };
  const p1 = runWith(makeIO(c1.signal, slowCampus), 'classroom_videos', { courseId: 3 });
  const p2 = runWith(makeIO(c2.signal, slowCampus), 'classroom_videos', { courseId: 3 });
  await started.promise;
  c1.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(requestSignalAborted, false);
  release();
  assert.equal((await p2).items.length, 1);

  // 2) Switching Canvas account isolates classroom cache scope
  let meCalls = 0;
  const countMe = async (url) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/authority/me')) {
      meCalls++;
      return Response.json(identity);
    }
    if (p.endsWith('/v1/subject_vod_list_new')) return Response.json(videoPage([recording]));
    throw new Error(`Unexpected: ${p}`);
  };
  canvasAcc = 'cv-2';
  await runWith(makeIO(new AbortController().signal, countMe), 'classroom_videos', { courseId: 3 });
  assert.equal(meCalls, 1);

  // 3) Pagination guard rejects duplicate page & conflicting pageCount
  const dupIO = makeIO(new AbortController().signal, async (url) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/authority/me')) return Response.json(identity);
    if (p.endsWith('/v1/subject_vod_list_new')) return Response.json(videoPage([recording], 2));
    throw new Error(`Unexpected: ${p}`);
  });
  await assert.rejects(runWith(dupIO, 'classroom_videos', { courseId: 9 }), /格式有变/);

  // 4) Transcript slicing respects Unicode code points without splitting emoji surrogate pairs
  const emojiText = '😀😁😂';
  const emojiIO = makeIO(new AbortController().signal, async (url) => {
    const p = new URL(url).pathname;
    if (p.includes('/v1/course/ai/translate/')) {
      return Response.json({
        ok: true,
        data: { afterAssemblyList: [{ bg: 0, ed: 1000, res: emojiText }] },
      });
    }
    throw new Error(`Unexpected: ${p}`);
  });
  const prefixLen = Array.from('[00:00:00.000–00:00:01.000] ').length;
  const first = await runWith(emojiIO, 'classroom_transcript', {
    videoId: 77,
    startSeconds: 0,
    endSeconds: 10,
    offset: prefixLen,
    limit: 2,
  });
  assert.equal(first.text, '😀😁');
  const second = await runWith(emojiIO, 'classroom_transcript', {
    videoId: 77,
    startSeconds: 0,
    endSeconds: 10,
    offset: first.nextOffset,
    limit: 2,
  });
  assert.equal(second.text, '😂');
});

test('classroom real createIO shared inflight handles cancel/retry, late error isolation, and contradictory rowCount', async () => {
  const { createIO } = await import('../runtime.mjs');
  const cache = createClassroomCache();
  let campusAcc = 'campus-r5-a';
  let abortSeen = false;
  let started = Promise.withResolvers();
  let hold = Promise.withResolvers();
  const baseConfig = {
    account: (k) => (k === 'canvas' ? 'cv-r5' : campusAcc),
    secret: () => undefined,
  };
  const makeRealIO = (signal, campusFn) => {
    const io = createIO(signal, { ...baseConfig, campus: campusFn });
    io.classroomCache = cache;
    return io;
  };
  const runWith = (io, key, args = {}) => tools.find((t) => t.name === 'sjtu_' + key).run(args, io);

  // 1) All waiters cancel via real createIO -> underlying signal aborted, immediate retry succeeds
  let callCount = 0;
  const mockCampus = async (url, init, _request, sig) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/authority/me')) return Response.json(identity);
    if (p.endsWith('/v1/subject_vod_list_new')) {
      callCount++;
      if (callCount === 1) {
        started.resolve();
        sig?.addEventListener('abort', () => {
          abortSeen = true;
        });
        await hold.promise;
        sig?.throwIfAborted?.();
      }
      return Response.json(videoPage([recording]));
    }
    throw new Error(`Unexpected: ${p}`);
  };
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = runWith(makeRealIO(c1.signal, mockCampus), 'classroom_videos', { courseId: 42 });
  const p2 = runWith(makeRealIO(c2.signal, mockCampus), 'classroom_videos', { courseId: 42 });
  await started.promise;
  c1.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(abortSeen, false);
  c2.abort();
  await assert.rejects(p2, { name: 'AbortError' });
  assert.equal(abortSeen, true);

  // Immediate retry succeeds
  const retried = await runWith(makeRealIO(new AbortController().signal, mockCampus), 'classroom_videos', {
    courseId: 42,
  });
  assert.equal(retried.items.length, 1);

  // 2) Contradictory rowCount rejected
  const badRowCountIO = makeRealIO(new AbortController().signal, async (url) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/authority/me')) return Response.json(identity);
    if (p.endsWith('/v1/subject_vod_list_new')) {
      return Response.json({
        ok: true,
        dataOk: true,
        result: { records: [recording], pageCount: 1, rowCount: 99 },
      });
    }
    throw new Error(`Unexpected: ${p}`);
  });
  await assert.rejects(runWith(badRowCountIO, 'classroom_videos', { courseId: 55 }), /格式有变/);

  // 3) Late error from old account must NOT reset new account's verifiedUntil
  const oldErrHold = Promise.withResolvers();
  const oldErrStarted = Promise.withResolvers();
  const oldIO = makeRealIO(new AbortController().signal, async (url) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/v1/subject_vod_list_new')) {
      oldErrStarted.resolve();
      await oldErrHold.promise;
      return new Response(null, { status: 401 });
    }
    return Response.json(identity);
  });
  const pendingOld = runWith(oldIO, 'classroom_videos', { courseId: 66 });
  await oldErrStarted.promise;

  // Switch to new account and verify it
  campusAcc = 'campus-r5-b';
  let newMeCalls = 0;
  const newIO = makeRealIO(new AbortController().signal, async (url) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/authority/me')) {
      newMeCalls++;
      return Response.json(identity);
    }
    if (p.endsWith('/v1/list/termYear')) return Response.json({ result: current });
    if (p.endsWith('/v1/myself/curriculum')) return Response.json(videoPage([classroom]));
    if (p.endsWith('/v1/group_subject_vod_list/t-1')) return Response.json(emptyPage);
    throw new Error(`Unexpected: ${p}`);
  });
  await runWith(newIO, 'classroom_courses');
  assert.equal(newMeCalls, 1);

  // Release old account's 401 error: must abort cleanly without touching Account B
  oldErrHold.resolve();
  await assert.rejects(pendingOld, { name: 'AbortError' });

  // New account's verifiedUntil is untouched
  const { checkLogin } = await import('../services/teaching-classroom.mjs');
  await checkLogin(newIO);
  assert.equal(newMeCalls, 1);
});

test('classroom isCurrent isolates late success/401 ignoring abort, clear wakes waiter immediately, and passes init.signal', async () => {
  const cache = createClassroomCache();
  let seenInitSignal = null;
  const runWith = (io, key, args = {}) => tools.find((t) => t.name === 'sjtu_' + key).run(args, io);
  const makeIO = (campusId, campusFn, signal = new AbortController().signal) => ({
    signal,
    classroomCache: cache,
    account: (k) => (k === 'canvas' ? 'cv-iso' : campusId),
    fail(msg) {
      throw new Error(msg);
    },
    campus: campusFn,
  });

  // 1) Account A transcript in-flight -> switch to B -> B caches -> A late success (mock ignores abort)
  const holdA = Promise.withResolvers();
  const startedA = Promise.withResolvers();
  const ioA = makeIO('acc-a', async (_url, init) => {
    seenInitSignal = init?.signal ?? null;
    startedA.resolve();
    await holdA.promise;
    return Response.json({
      ok: true,
      data: { afterAssemblyList: [{ bg: 0, ed: 1000, res: 'SECRET-A' }] },
    });
  });
  const pendingA = runWith(ioA, 'classroom_transcript', { videoId: 88 });
  await startedA.promise;
  assert(seenInitSignal instanceof AbortSignal, 'request must pass signal in io.campus init');

  let bCalls = 0;
  const ioB = makeIO('acc-b', async () => {
    bCalls++;
    return Response.json({
      ok: true,
      data: { afterAssemblyList: [{ bg: 0, ed: 1000, res: 'DATA-B' }] },
    });
  });
  const resB = await runWith(ioB, 'classroom_transcript', { videoId: 88 });
  assert.match(resB.text, /DATA-B/);
  assert.equal(bCalls, 1);

  // A resolves late ignoring abort -> must reject with AbortError and never overwrite B's cache
  holdA.resolve();
  await assert.rejects(pendingA, { name: 'AbortError' });
  const resB2 = await runWith(ioB, 'classroom_transcript', { videoId: 88 });
  assert.match(resB2.text, /DATA-B/);
  assert.equal(bCalls, 1, 'B cache must remain intact after A late response');

  // 2) Account B late 401 after switch to C must not clear C's cache
  const holdB401 = Promise.withResolvers();
  const startedB401 = Promise.withResolvers();
  const ioB2 = makeIO('acc-b2', async () => {
    startedB401.resolve();
    await holdB401.promise;
    return new Response(null, { status: 401 });
  });
  const pB401 = runWith(ioB2, 'classroom_transcript', { videoId: 99 });
  await startedB401.promise;

  let cCalls = 0;
  const ioC = makeIO('acc-c', async () => {
    cCalls++;
    return Response.json({
      ok: true,
      data: { afterAssemblyList: [{ bg: 0, ed: 1000, res: 'DATA-C' }] },
    });
  });
  assert.match((await runWith(ioC, 'classroom_transcript', { videoId: 99 })).text, /DATA-C/);
  holdB401.resolve();
  await assert.rejects(pB401, { name: 'AbortError' });
  assert.match((await runWith(ioC, 'classroom_transcript', { videoId: 99 })).text, /DATA-C/);
  assert.equal(cCalls, 1);

  // 3) classroomCache.clear() wakes waiter immediately even when transport never resolves
  const startedHang = Promise.withResolvers();
  const hang = runWith(
    makeIO('acc-hang', async () => {
      startedHang.resolve();
      await new Promise(() => {});
    }),
    'classroom_transcript',
    { videoId: 123 },
  );
  await startedHang.promise;
  cache.clear();
  await assert.rejects(
    Promise.race([
      hang,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('waiter did not wake up')), 2000);
      }),
    ]),
    { name: 'AbortError' },
  );
});
