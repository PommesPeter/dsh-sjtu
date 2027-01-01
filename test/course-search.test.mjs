import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createIO, settings } from '../runtime.mjs';
import canvas from '../services/canvas.mjs';
import { coursePattern } from '../services/course-search.mjs';
import { createResourceStore } from '../services/resource-refs.mjs';
import resources, { exposeResources } from '../services/resources.mjs';
import { pdf } from './sample-pdf.mjs';

const query = { courseId: 42, query: '5次提问' };
const ids = { courseId: 42, assignmentId: 11 };
const assignment = {
  id: 11,
  course_id: 42,
  name: '课堂参与',
  published: true,
  locked_for_user: false,
  allowed_attempts: 2,
  allowed_extensions: ['pdf'],
  submission_types: ['online_upload'],
  due_at: '2026-12-20T00:00:00Z',
  lock_at: '2026-12-27T00:00:00Z',
  description: '<p>课堂需五次提问</p><a href="/courses/42/files/5?verifier=private">说明</a>',
  rubric: [
    { description: '参与度', points: 8, ratings: [{ points: 8, long_description: '<p>提问 5 次</p>' }] },
  ],
  submission: { body: 'private-answer', grade: 'private-grade' },
};

async function setup(t, fetch) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  const env = { SJTU_CANVAS_TOKEN: 'private-token' };
  const calls = [];
  const io = createIO(controller.signal, settings({ read: () => ({}) }, env), dir, (url, init) => {
    calls.push(url);
    return fetch(url, init);
  });
  io.courseSearches = new Map();
  io.refs = createResourceStore().bind(io);
  const run = async (op, args) => {
    const spec = [...canvas, ...resources].find((s) => s.name === 'sjtu_' + op);
    const result = await exposeResources(op, args, await spec.run(args, io), io);
    assert.doesNotMatch(JSON.stringify(result), /private|signed-secret|verifier=/);
    assert(calls.every((url) => url.origin === 'https://oc.sjtu.edu.cn' && !url.href.includes('submission')));
    return result;
  };
  return { io, env, calls, controller, run, search: (args = query) => run('search_course_content', args) };
}

test('assignment requirements expose visible rubric and file refs but neither signed URLs nor submissions', async (t) => {
  const { run, calls } = await setup(t, () =>
    Response.json([
      {
        ...assignment,
        description:
          assignment.description +
          '<a href="/courses/43/files/6">other</a>' +
          '<a href="https://other.invalid/courses/42/files/7">external</a>' +
          '<div hidden><a href="/courses/42/files/8">private</a></div>',
      },
    ]),
  );
  const result = await run('canvas_assignment_requirements', ids);
  assert.equal(calls[0].searchParams.get('assignment_ids[]'), '11');
  assert.equal(calls[0].searchParams.get('override_assignment_dates'), 'true');
  assert.equal(result.rubric[0].ratings[0].detail, '提问 5 次');
  assert.equal(result.rubric[0].points, 8);
  assert.equal(result.dueAt, assignment.due_at);
  assert.equal(result.lockAt, assignment.lock_at);
  assert.equal(result.allowedAttempts, 2);
  assert.deepEqual(result.allowedExtensions, ['pdf']);
  assert.deepEqual(
    result.files.map((f) => f.ref.id),
    ['canvas-file:5'],
  );
});

test('deny mismatched or locked assignments, distinguish readable past work from availability', async (t) => {
  let row;
  const { run } = await setup(t, () => Response.json([{ ...assignment, ...row }]));
  for (row of [
    { id: 10 },
    { course_id: 2 },
    { published: false },
    { locked_for_user: true },
    { locked_for_user: true, lock_info: { can_view: true, context_module: {} } },
  ]) {
    await assert.rejects(run('canvas_assignment_requirements', ids), { code: 'SJTU_ASSIGNMENT_UNAVAILABLE' });
  }
  row = { locked_for_user: true, lock_info: { can_view: true }, submission_types: ['external_tool'] };
  const result = await run('canvas_assignment_requirements', ids);
  assert.equal(result.locked, true);
  assert.equal(result.allowedAttempts, null);
  row = { description: '一'.repeat(12001), allowed_attempts: -1 };
  const long = await run('canvas_assignment_requirements', ids);
  assert.equal(long.truncated, true);
  assert.equal(long.allowedAttempts, -1);
});

test('count variants, line breaks, word order and literal metacharacters', () => {
  const forms = ['5次提问', '五次提问', '提问 5 次', '提问五次', '5 次提\n问', '５次提问'];
  for (const term of forms) {
    for (const other of forms) assert.match(other, coursePattern(term));
    for (const other of ['15次提问', '十五次提问', '提问 15 次', '四次提问'])
      assert.doesNotMatch(other, coursePattern(term));
  }
  assert.match('提\n问', coursePattern('提问'));
  assert.doesNotMatch('xyz', coursePattern('.*'));
});

test('live full-text search follows same-course materials, modules and inline attachments once', async (t) => {
  const { search, calls, run } = await setup(t, (url) => {
    const path = url.pathname.replace('/api/v1/courses/42', '');
    if (path === '') return Response.json({ id: 42, name: '示例课程', syllabus_body: '五次提问' });
    if (path === '/assignments') return Response.json([assignment]);
    if (path === '/discussion_topics') return Response.json([{ id: 3, title: '通知', message: '需提问5次' }]);
    if (path === '/modules')
      return Response.json([
        {
          id: 4,
          items: [
            { id: 12, type: 'Page', page_url: 'week-1', title: '第一页' },
            { id: 13, type: 'File', content_id: 5, title: '讲义' },
            { id: 14, type: 'ExternalUrl', external_url: 'https://other.invalid', title: '链接' },
          ],
        },
      ]);
    if (path === '/pages/week-1') return Response.json({ url: 'week-1', body: '<p>五次提问</p>' });
    if (path === '/files/5') return Response.json({ id: 5, filename: '附件.txt', url: '/content' });
    if (path === '/content') return new Response('开学要求：提问五次。');
    return Response.json([]);
  });
  const rows = [];
  let result;
  do {
    result = await search({ ...query, cursor: result?.nextCursor, batchSize: 2 });
    rows.push(...result.items);
    assert.equal(result.coverage.complete, !result.nextCursor);
    assert.deepEqual(result.unavailable, []);
    assert(calls.length < 20);
  } while (result.nextCursor);
  assert.deepEqual(rows.map((row) => row.source).sort(), [...result.sources].sort());
  const item = rows.find((r) => r.source === 'documents');
  assert.equal(item.hits[0].excerpt, '开学要求：提问五次。');
  const read = await run('read_document', { ref: item.ref, offset: item.hits[0].offset });
  assert.equal(read.text, '提问五次。');
  assert.equal(calls.filter((url) => url.pathname === '/content').length, 1);
});

test('cross-course hits preserve PDF pages, offsets, partial text and unavailable-source coverage', async (t) => {
  const { search, run } = await setup(t, (url) => {
    const path = url.pathname;
    if (path.endsWith('/43/files')) return new Response(null, { status: 403 });
    if (path.endsWith('/42/files'))
      return Response.json([
        { id: 1, filename: 'lecture.pdf' },
        { id: 2, filename: 'scan.pdf' },
        { id: 3, filename: 'stale.pdf' },
      ]);
    if (path.endsWith('/files/1')) return Response.json({ filename: 'lecture.pdf', url: '/lecture' });
    if (path.endsWith('/files/2')) return Response.json({ filename: 'scan.pdf', url: '/scan' });
    if (path.endsWith('/files/3'))
      return Response.json({ filename: 'stale.pdf', url: '/b', locked_for_user: true });
    if (path === '/lecture') return new Response(pdf(['Intro', 'Ask five questions', '']));
    if (path === '/scan') return new Response(pdf(['']));
    return Response.json([]);
  });
  const result = await search({ query: 'FIVE', courseIds: [42, 43], sources: ['documents'] });
  assert.equal(result.nextCursor, null);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.items.length, 1);
  const [{ hits, ref, courseId }] = result.items;
  assert.equal(courseId, 42);
  assert.equal(hits[0].page, 2);
  assert.match((await run('read_document', { ref, offset: hits[0].offset })).text, /^five/);
  assert.deepEqual(result.unavailable.map((g) => g.reason).sort(), [
    'SJTU_DOCUMENT_NO_TEXT',
    'SJTU_FILE_LOCKED',
    'pages_without_text',
    'unavailable',
  ]);
  assert.deepEqual(result.unavailable.find((g) => g.pagesWithoutText).pagesWithoutText, [3]);
});

test('bounded result batches are single-use, query- and account-bound and never silently drop matches', async (t) => {
  const { search, env, calls, io } = await setup(t, () =>
    Response.json(Array.from({ length: 14 }, (_, id) => ({ ...assignment, id: id + 1 }))),
  );
  const input = { ...query, sources: ['assignments'] };
  const first = await search(input);
  assert.equal(first.items.length, 12);
  assert.equal(first.coverage.buffered, 2);
  const next = { ...input, cursor: first.nextCursor };
  const expired = { code: 'SJTU_SEARCH_EXPIRED' };
  await assert.rejects(search({ ...next, query: 'other' }), expired);
  await assert.rejects(search({ ...next, courseId: 43 }), expired);
  const last = await search(next);
  assert.deepEqual(
    last.items.map((r) => r.assignmentId),
    [13, 14],
  );
  assert.equal(last.coverage.complete, true);
  assert.equal(calls.length, 1);
  await assert.rejects(search(next), expired);
  const { nextCursor } = await search(input);
  io.courseSearches.get(nextCursor).expires = 0;
  await assert.rejects(search({ ...input, cursor: nextCursor }), expired);
  const pending = await search(input);
  env.SJTU_CANVAS_TOKEN = 'changed';
  await assert.rejects(search({ ...input, cursor: pending.nextCursor }), expired);
  assert.equal(io.courseSearches.size, 0);
});

test('invalid scopes, authentication and aborts fail closed instead of returning false negatives', async (t) => {
  const { search, calls, controller } = await setup(t, () => new Response(null, { status: 401 }));
  for (const args of [
    {},
    { query: 'A' },
    { ...query, courseId: -1 },
    { ...query, query: ' ' },
    { ...query, courseIds: [1] },
    { ...query, sources: [] },
    { ...query, sources: ['mail'] },
    { ...query, batchSize: 25 },
    { ...query, cursor: 'invalid' },
  ])
    await assert.rejects(search(args));
  assert.equal(calls.length, 0);
  await assert.rejects(search(), /令牌/);
  controller.abort();
  await assert.rejects(search(), { name: 'AbortError' });
  assert.equal(calls.length, 1);
});

test('file preflight is course-scoped and never downloads unsupported, oversized, locked or unrelated bytes', async (t) => {
  const files = [
    { id: 5, filename: 'recording.mp4' },
    { id: 6, filename: 'large.pdf', size: 33 * 1024 ** 2 },
    { id: 7, filename: 'locked.pdf', locked_for_user: true },
    { id: 8, filename: 'other.pdf' },
  ];
  const { run, search, calls } = await setup(t, (url) => {
    const path = url.pathname;
    if (path.endsWith('/assignments')) return Response.json([assignment]);
    if (path.endsWith('/files')) return Response.json(files.map(({ id, filename }) => ({ id, filename })));
    const meta = files.find((f) => path === '/api/v1/courses/42/files/' + f.id);
    if (meta)
      return meta.id === 8 ? new Response(null, { status: 404 }) : Response.json({ ...meta, url: '/bytes' });
    return Response.json([]);
  });
  const { files: links } = await run('canvas_assignment_requirements', ids);
  await assert.rejects(run('read_document', { ref: links[0].ref }), { code: 'SJTU_DOCUMENT_UNSUPPORTED' });
  const result = await search({ ...query, sources: ['documents'] });
  assert.equal(result.coverage.gaps, 4);
  assert.deepEqual(result.unavailable.map((g) => g.reason).sort(), [
    'SJTU_DOCUMENT_UNSUPPORTED',
    'SJTU_FILE_LOCKED',
    'SJTU_RESOURCE_TOO_LARGE',
    'unavailable',
  ]);
  assert(calls.every((url) => url.pathname.startsWith('/api/v1/courses/42/')));
});

test('cancelling a continuation leaves the cursor retryable, without replaying course discovery', async (t) => {
  const { io, search, calls, controller } = await setup(t, (url) => {
    if (url.pathname.endsWith('/pages')) return Response.json([{ url: 'rules', title: 'Rules' }]);
    if (url.pathname.endsWith('/modules')) return Response.json([]);
    if (calls.length === 3) controller.abort();
    return Response.json({ url: 'rules', body: '课堂提问5次' });
  });
  const args = { ...query, sources: ['pages'], batchSize: 2 };
  const { nextCursor } = await search(args);
  await assert.rejects(search({ ...args, cursor: nextCursor }), { name: 'AbortError' });
  const retry = io.refs.sharedIO(new AbortController().signal);
  retry.courseSearches = io.courseSearches;
  const spec = canvas.find((s) => s.name === 'sjtu_search_course_content');
  const result = await spec.run({ ...args, cursor: nextCursor }, retry);
  assert.equal(result.items[0].title, 'Rules');
  assert.equal(result.nextCursor, null);
  assert.equal(calls.filter((url) => url.pathname.endsWith('/pages')).length, 1);
});

test('concurrent attempts cannot both advance the same search', async (t) => {
  const { search } = await setup(t, () => Response.json([]));
  const args = { ...query, sources: ['pages'], batchSize: 1 };
  const { nextCursor: cursor } = await search(args);
  const results = await Promise.allSettled([search({ ...args, cursor }), search({ ...args, cursor })]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'SJTU_SEARCH_EXPIRED');
});

test('oversized course listings stop paging and explicitly disclose the cutoff', async (t) => {
  const { search, calls } = await setup(t, () =>
    Response.json(
      Array.from({ length: 100 }, (_, i) => ({ id: i + calls.length * 100, message: 'other' })),
      { headers: { link: '<?page=' + (calls.length + 1) + '>; rel="next"' } },
    ),
  );
  const result = await search({ ...query, sources: ['announcements'] });
  assert.equal(calls.length, 21);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.unavailable[0].reason, 'listing_limit');
  assert.equal(result.coverage.counts.announcements.checked, 2000);
});
