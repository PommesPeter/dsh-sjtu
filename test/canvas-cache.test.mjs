import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createIO, settings } from '../runtime.mjs';
import tools, { cachedAssignments } from '../services/canvas.mjs';

const run = async (io, name, args = {}) => tools.find((t) => t.name === `sjtu_${name}`).run(args, io);
const json = (value) => Response.json(value);
const denied = () => new Response(null, { status: 403 });
const offline = () => assert.fail('缓存查询不应联网');
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'sjtu-canvas-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return (reply = offline, token = 'mock-canvas-bearer') => {
    const config = settings({ read: () => ({}) }, { SJTU_CANVAS_TOKEN: token });
    return createIO(new AbortController().signal, config, home, (url, init) => {
      assert.equal(url.origin, 'https://oc.sjtu.edu.cn');
      assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${token}`);
      return reply(url.pathname.replace(/^\/api\/v1\//, ''), url.searchParams);
    });
  };
}

const courses = [
  { id: 1, name: '线代', course_code: 'MA101', term: { name: '秋季' } },
  { id: 2, name: '算法' },
  { id: 3, name: '历史课', workflow_state: 'completed' },
];

test('按账号持久化目录和作业，区分未配置、未同步与已归档；按截止时间跨课筛选', async (t) => {
  const io = await fixture(t);
  const empty = io(offline, null);
  assert.deepEqual(await cachedAssignments(empty), []);
  assert.equal((await run(empty, 'get_canvas_status')).credentialSaved, false);
  assert.deepEqual(await cachedAssignments(io()), []);
  await assert.rejects(run(io(), 'list_canvas_courses'), /refresh_canvas_courses/);
  assert.equal((await run(io(), 'query_assignments')).coverage.complete, false);
  const online = io((path, params) => {
    if (path === 'courses') return json(params.has('enrollment_state') ? [...courses, { id: 4 }] : courses);
    assert.equal(params.get('include[]'), 'submission');
    if (path === 'courses/4/assignments') return denied();
    if (path === 'courses/1/assignments')
      return json([
        {
          id: 11,
          name: '复习',
          submission: { workflow_state: 'graded', score: 0 },
          due_at: '2026-11-01T02:00:00Z',
        },
        { id: 12, name: '未定' },
        { id: 13, published: false },
      ]);
    assert.equal(path, 'courses/2/assignments');
    return json([
      { id: 11, name: '上机', submission: { workflow_state: 'submitted' }, due_at: '2026-11-01T01:00:00Z' },
    ]);
  });
  const directory = await run(online, 'refresh_canvas_courses');
  assert.equal(directory.courses.length, 3);
  assert.equal((await run(io(), 'list_canvas_courses', { query: 'ma10' })).total, 1);
  assert.equal((await run(io(), 'list_canvas_courses')).total, 2);
  assert.equal((await run(io(), 'list_canvas_courses', { includeArchived: true })).total, 3);
  const sync = await run(online, 'refresh_assignments');
  assert.equal(sync.total, 3);
  assert.match(sync.error, /4/);
  const query = (args) => run(io(), 'query_assignments', args);
  const result = await query();
  assert.equal(result.coverage.complete, false);
  assert.deepEqual(
    result.items.map((a) => a.id),
    ['2:11', '1:11', '1:12'],
  );
  assert.deepEqual(
    (await query({ completed: false })).items.map((a) => a.title),
    ['复习'],
  );
  assert.equal((await query({ courseId: 1, limit: 1 })).nextOffset, 1);
  const range = await query({ startAt: '2026-11-01T09:00:00+08:00', endAt: '2026-11-01T10:00:00+08:00' });
  assert.deepEqual(
    range.items.map((a) => a.title),
    ['上机'],
  );
  await assert.rejects(query({ startAt: '2026-11-02T00:00:00Z', endAt: '2026-11-01T00:00:00Z' }), /时间/);
  assert.deepEqual((await cachedAssignments(io()))[2], {
    id: '1:12',
    title: '未定',
    courseId: 1,
    courseName: '线代',
    status: 'unknown',
    dueAt: null,
  });
  const other = io(offline, 'other-user');
  assert.equal((await run(other, 'get_canvas_status')).courseListSyncedAt, null);
  assert.deepEqual(await cachedAssignments(other), []);
  await run(
    io(() => json([courses[0]])),
    'refresh_canvas_courses',
  );
  assert.equal((await run(io(), 'list_canvas_courses')).total, 1);
  assert.equal((await run(io(), 'list_canvas_courses', { includeArchived: true })).total, 3);
  assert.deepEqual(
    (await cachedAssignments(io())).map((a) => a.id),
    ['1:11', '1:12'],
  );
  const failed = io((path) => (path === 'courses' ? json(courses) : denied()));
  assert.equal((await run(failed, 'refresh_assignments')).total, 2);
  assert.equal((await query()).total, 2);
});

test('跨课搜索资料，模块、提交附件和公告去重；故障分支沿用旧索引，成功分支清理已删除资料', async (t) => {
  const io = await fixture(t);
  let partial = false;
  const online = io((path, params) => {
    if (path === 'courses') return json(courses.slice(0, 2));
    if (path === 'courses/1/files') return partial ? denied() : json([{ id: 7, filename: '课件.pdf' }]);
    if (path === 'courses/2/pages') return json([{ title: '课件', url: 'week-2' }]);
    if (path === 'courses/1/assignments' && !partial)
      return json([
        {
          id: 12,
          name: '作业',
          submission: { attachments: [{ id: 8, filename: '我的提交' }] },
        },
      ]);
    if (path === 'courses/1/modules')
      return json([
        {
          id: 77,
          items: [
            { type: 'File', content_id: 7, title: '课件' },
            { type: 'Page', page_url: 'unit-1', title: '课件一' },
          ],
        },
      ]);
    if (path === 'courses/1/discussion_topics' && params.has('only_announcements'))
      return json([{ id: 9, title: '公告' }]);
    return json([]);
  });
  await run(online, 'refresh_canvas_courses');
  const search = (args) => run(io(), 'search_canvas_sources', args);
  assert.equal((await search()).coverage.complete, false);
  for (const courseId of [1, 2])
    assert.equal((await run(online, 'refresh_canvas_course', { courseId })).complete, true);
  assert.equal((await search({ query: '课件' })).total, 3);
  assert.equal((await search({ kind: 'discussion' })).items[0].ref.id, 'canvas-discussion:1:9');
  assert.equal((await search({ courseId: 1, kind: 'file' })).total, 2);
  partial = true;
  const refresh = await run(online, 'refresh_canvas_course', { courseId: 1 });
  assert.equal(refresh.branches.find((b) => !b.ok).key, 'files');
  assert.equal((await search()).coverage.complete, false);
  assert.equal((await search({ kind: 'assignment' })).total, 0);
  assert.deepEqual(
    (await search({ kind: 'file' })).items.map((i) => i.title),
    ['课件.pdf'],
  );
  assert.equal((await run(io(offline, 'other'), 'search_canvas_sources')).total, 0);
  const expired = io(() => new Response(null, { status: 401 }));
  await assert.rejects(run(expired, 'refresh_canvas_course', { courseId: 1 }), /令牌/);
  assert.equal((await search({ query: '课件' })).total, 3);
});

test('导出 Markdown 和文件到绝对目录，保留格式及安全链接，拒绝覆盖、跨账号和签名泄露', async (t) => {
  const io = await fixture(t);
  const temporary = 'https://oc.sjtu.edu.cn/files/7?X-Amz-Signature=private-secret';
  const online = io((path) => {
    if (path === 'courses') return json([courses[0]]);
    if (path === 'courses/1/pages')
      return json([
        { url: 'notes', title: '讲义', body: temporary },
        { url: 'bad?verifier=private-secret', title: '无效' },
      ]);
    if (path === 'courses/1/files') return json([{ id: 7, filename: '讲义.pdf', url: temporary }]);
    if (path === 'courses/1/assignments') return json([{ id: 5, name: temporary, description: temporary }]);
    if (path === 'courses/1/pages/notes')
      return json({
        html_url: temporary,
        body: `<h2>课前</h2><script>private-secret</script><p><strong>重点</strong>
        <a href="/courses/1">主页</a><a href="${temporary}">资料</a>
        <a href="javascript:alert(1)">非法</a><img src="/files/1?verifier=private-secret">
        ${temporary}</p>`,
      });
    if (path === 'files/7')
      return json({ url: '/files/7/download?verifier=private-secret', filename: '讲义.pdf', size: 3 });
    if (path === '/files/7/download') return new Response('PDF');
    return json([]);
  });
  await run(online, 'refresh_canvas_courses');
  await run(online, 'refresh_canvas_course', { courseId: 1 });
  const results = await run(io(), 'search_canvas_sources');
  const id = (kind) => results.items.find((row) => row.kind === kind).ref.id;
  const directory = online.home;
  const args = { sourceId: id('page'), directory };
  await assert.rejects(run(io(), 'link_canvas_source', { ...args, directory: '.' }), /绝对路径/);
  await assert.rejects(run(io(offline, 'other'), 'link_canvas_source', args), /未找到/);
  const { path, ref } = await run(online, 'link_canvas_source', args);
  assert.equal(path, join(directory, '讲义.md'));
  assert.equal(ref.id, path);
  const text = await readFile(path, 'utf8');
  assert.match(text, /^# 讲义/);
  assert.match(text, /## 课前/);
  assert.match(text, /\*\*重点\*\*/);
  assert.match(text, /\[主页\]\(https:\/\/oc.sjtu.edu.cn\/courses\/1\)/);
  await assert.rejects(run(online, 'link_canvas_source', args), /同名文件/);
  const exported = await run(online, 'link_canvas_source', { directory, sourceId: id('file'), name: '课堂' });
  assert.equal(exported.path, join(directory, '课堂.pdf'));
  assert.equal(await readFile(exported.path, 'utf8'), 'PDF');
  const cache = await readFile(join(directory, 'canvas.sqlite'), 'utf8');
  assert.doesNotMatch(
    text + cache + JSON.stringify(results),
    /javascript:|private-secret|mock-canvas-bearer|X-Amz-Signature/,
  );
});
