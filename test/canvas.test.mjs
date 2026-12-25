import assert from 'node:assert/strict';
import test from 'node:test';
import tools from '../services/canvas.mjs';

const oc = 'https://oc.sjtu.edu.cn';
const jwc = 'https://jwc.sjtu.edu.cn';
const run = (name, args, io) => tools.find((t) => t.name === `sjtu_${name}`).run(args, io);
const json = (data, headers) => Response.json(data, { headers });
function mock(respond) {
  return {
    fail(message) {
      throw new Error(message);
    },
    secret(key) {
      assert.equal(key, 'CANVAS_TOKEN');
      return 'mock-bearer';
    },
    async fetch(input, init = {}) {
      const url = new URL(input);
      const auth = new Headers(init.headers).get('authorization');
      if (url.origin === oc) assert.equal(auth, 'Bearer mock-bearer');
      else assert.equal(auth, null);
      return respond(url, init);
    },
  };
}

test('Canvas 按服务器 Link 翻页并跨页按学期筛选，拒绝跨域、重复或切换接口的分页', async () => {
  const io = mock((url) => {
    assert.equal(url.pathname, '/api/v1/courses');
    if (!url.searchParams.has('page')) {
      assert.equal(url.searchParams.get('include[]'), 'term');
      return json([{ id: 1, name: '线代' }], { Link: '<?page=2>; rel="next", <?page=9>; rel="last"' });
    }
    assert.equal(url.searchParams.get('page'), '2');
    return json([{ id: 2, name: '算法', term: { name: '2026 Fall' } }]);
  });
  const result = await run('canvas_courses', { query: 'fall' }, io);
  assert.equal(result.items[0].id, 2);
  assert.equal(result.total, 1);
  for (const link of ['https://elsewhere.invalid/api/v1/courses', '/login/session_token', 'self']) {
    let calls = 0;
    const unsafe = mock((url) => {
      calls++;
      return json([], { Link: `<${link === 'self' ? url : link}>; rel="next"` });
    });
    await assert.rejects(run('canvas_courses', {}, unsafe), /地址无效/);
    assert.equal(calls, 1);
  }
});

test('作业按截止排序，区分未知、零分、已提交、重交和线下状态，报告无权限的活跃课程', async () => {
  const rows = [
    { id: 1 },
    { id: 2, due_at: '2026-01-01T03:00:00Z', submission: { workflow_state: 'graded', score: 0 } },
    {
      id: 3,
      due_at: '2026-01-01T02:00:00Z',
      submission: { submitted_at: '2026-01-01T00:00:00Z', redo_request: true },
    },
    { id: 4, submission_types: ['on_paper'], submission: { workflow_state: 'unsubmitted' } },
    { id: 5, submission: { workflow_state: 'pending_review' } },
    { id: 6, submission: { excused: true } },
    { id: 7, published: false },
    { id: 8, submission_types: ['on_paper'], submission: { workflow_state: 'graded' } },
  ];
  const io = mock((url) => {
    if (url.pathname === '/api/v1/courses') {
      assert.equal(url.searchParams.get('enrollment_state'), 'active');
      return json([{ id: 12 }, { id: 13 }]);
    }
    if (url.pathname === '/api/v1/courses/13/assignments') return new Response(null, { status: 403 });
    assert.equal(url.searchParams.get('include[]'), 'submission');
    return json(rows);
  });
  const all = await run('canvas_assignments', {}, io);
  assert.deepEqual(all.unavailableCourses, [13]);
  assert.deepEqual(
    all.items.map((x) => x.id),
    [3, 2, 1, 4, 5, 6, 8],
  );
  assert.deepEqual(
    all.items.map((x) => x.status),
    ['open', 'open', 'unknown', 'unknown', 'done', 'done', 'done'],
  );
  const open = await run('canvas_assignments', { courseId: 12, completed: false, limit: 1 }, io);
  assert.equal(open.nextOffset, 1);
  assert.equal(open.items[0].statusLabel, '需重新提交');
  const between = await run(
    'canvas_assignments',
    {
      courseId: 12,
      startAt: '2026-01-01T10:00:00+08:00',
      endAt: '2026-01-01T11:00:00+08:00',
    },
    io,
  );
  assert.deepEqual(
    between.items.map((a) => a.id),
    [3],
  );
  await assert.rejects(run('canvas_assignments', { startAt: 'tomorrow' }, io), /ISO 8601/);
});

test('公告专用筛选、正文提取和内嵌文件识别不回传 verifier、脚本或存储签名地址', async () => {
  const io = mock((url) => {
    if (url.pathname === '/api/v1/courses/12/discussion_topics') {
      assert.equal(url.searchParams.get('only_announcements'), 'true');
      return json([
        { id: 1, read_state: 'read' },
        { id: 2, title: '复习', read_state: 'unread' },
      ]);
    }
    assert.equal(url.pathname, '/api/v1/courses/12/discussion_topics/2');
    return json({
      title: '复习',
      message:
        '<p>重点</p><script>secret</script><p><a href="/courses/12/files/8?verifier=secret">提纲</a></p><p><a href="/courses/12/files/9">https://oc.sjtu.edu.cn/files/9?verifier=secret</a></p>',
      attachments: [{ id: 7, display_name: '参考.pdf', url: 'https://bucket.invalid/?token=secret' }],
    });
  });
  const result = await run('canvas_announcements', { courseId: 12, unreadOnly: true }, io);
  assert.deepEqual(
    result.items.map((x) => x.id),
    [2],
  );
  const body = await run('canvas_read', { courseId: 12, kind: 'announcement', id: '2' }, io);
  assert.equal(body.text, '重点\n提纲\n[临时链接已隐藏]');
  assert.deepEqual(
    body.files.map((x) => x.fileId),
    [7, 8, 9],
  );
  assert.doesNotMatch(JSON.stringify(body), /secret/);
});

test('课程资料合并同一文件的模块引用，保留仅模块可见的文件和提交附件', async () => {
  const io = mock((url) => {
    const data = {
      folders: [{ id: 2, full_name: '资料/第一章' }],
      files: [{ id: 5, display_name: '讲义 A', folder_id: 2 }],
      assignments: [
        { id: 20, name: '作业', submission: { attachments: [{ id: 10, filename: '讲义批注' }] } },
      ],
      modules: [{ id: 42, name: '第一章', items_count: 2 }],
      'modules/42/items': [
        { type: 'File', content_id: 5, title: '讲义 A' },
        { type: 'File', content_id: 6, title: '讲义 B' },
      ],
    };
    const key = url.pathname.split('/courses/1/')[1];
    return data[key] ? json(data[key]) : new Response(null, { status: 403 });
  });
  const files = await run('canvas_materials', { courseId: 1, query: '讲义', kind: 'file' }, io);
  assert.deepEqual(
    files.items.map((x) => x.id),
    [5, 10, 6],
  );
  assert.equal(files.items[0].folder, '资料/第一章');
  assert.equal(files.items[0].module, '第一章');
  assert.equal(files.items[1].submissionFor, '作业');
  const all = await run('canvas_materials', { courseId: 1 }, io);
  assert.ok(all.unavailable.includes('pages'));
  assert.ok(all.items.some((x) => x.kind === 'assignment'));
});

test('仅取受信存储的跳转，不转发令牌，向保存器传递原始大小', async () => {
  let target = 'https://bucket.s3.jcloud.sjtu.edu.cn/file?signature=secret';
  const io = mock((url, init) => {
    if (url.pathname === '/api/v1/files/7')
      return json({ url: '/files/7/download?verifier=secret', filename: 'A.pdf', size: 3 });
    if (url.pathname === '/files/7/download') {
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 302, headers: { location: target } });
    }
    assert.equal(url.origin, 'https://bucket.s3.jcloud.sjtu.edu.cn');
    assert.equal(init.redirect, 'error');
    return new Response('PDF');
  });
  io.save = async (name, response, size) => {
    assert.equal(size, 3);
    assert.equal(await response.text(), 'PDF');
    return { path: name, bytes: size };
  };
  assert.deepEqual(await run('canvas_download', { fileId: 7 }, io), { path: 'A.pdf', bytes: 3 });
  for (target of [
    'https://s3.jcloud.sjtu.edu.cn.attacker.invalid/',
    'http://s3.jcloud.sjtu.edu.cn/',
    'https://s3.jcloud.sjtu.edu.cn:8443/',
  ]) {
    await assert.rejects(run('canvas_download', { fileId: 7 }, io), /重定向地址无效/);
  }
  await assert.rejects(
    run(
      'canvas_download',
      { fileId: 7 },
      mock(() => json({ url: 'https://evil.invalid/' })),
    ),
    /文件地址无效/,
  );
});

test('教务处：按真实下页地址读取静态、动态和外部文章，拒绝外部正文和分页', async () => {
  const row = (href) =>
    `<li><div class="sj"><p>2026.03</p><h2>2</h2></div><div class="wz"><a href="${href}"><h2>教学通知</h2></a><p>A &amp; B</p></div></li>`;
  const html = `<div class="ny_right_con"><div class="Newslist"><ul>${row('../info/12/13.htm')}${row('/content.jsp?wbnewsid=20&wbtreeid=12')}${row('https://mp.weixin.qq.com/s/article')}</ul></div></div><span class="p_next"><a href="mxxsdtz/98.htm">下页</a></span>`;
  let count = 0;
  const io = mock((url) => {
    count++;
    assert.equal(url.origin, jwc);
    if (url.pathname.startsWith('/index/')) return new Response(html);
    return new Response(
      '<div class="content-title"><h3>教学通知</h3><i>发布日期：2026-03-02</i></div><div class="v_news_content"><table><tr><td>日期</td><td>科目</td></tr></table></div><div class="Newslist2"><a href="/system/_content/download.jsp?wbfileid=ABC">附件.pdf</a></div>',
    );
  });
  const { items, nextPage } = await run('jwc_notices', {}, io);
  assert.equal(nextPage, `${jwc}/index/mxxsdtz/98.htm`);
  assert.equal(items[0].date, '2026-03-02');
  assert.equal(items[0].summary, 'A & B');
  assert.equal(items[1].onSite, true);
  assert.equal(items[1].mayRequireCampusNetwork, true);
  assert.equal(items[2].onSite, false);
  const restricted = mock(
    () => new Response('<div class="prompt">该栏目内容已设置访问权限，请切换到校内IP访问。</div>'),
  );
  await assert.rejects(run('jwc_notice', { url: items[1].url }, restricted), /校内 IP 访问/);
  for (const { url } of items.slice(0, 2)) {
    const detail = await run('jwc_notice', { url }, io);
    assert.equal(detail.title, '教学通知');
    assert.equal(detail.date, '2026-03-02');
    assert.equal(detail.text, '日期 科目');
    assert.deepEqual(detail.attachments, ['附件.pdf']);
  }
  await assert.rejects(run('jwc_notice', { url: items[2].url }, io), /仅支持/);
  await assert.rejects(
    run('jwc_notices', { pageUrl: 'https://elsewhere.invalid/index/mxxsdtz.htm' }, io),
    /nextPage/,
  );
  assert.equal(count, 3);
  await assert.rejects(
    run(
      'jwc_notices',
      {},
      mock(() => new Response('<p>维护中</p>')),
    ),
    /未能读取/,
  );
});

test('Canvas 跨课作业支持受限并发、稳定排序与短时分页快照，不缓存失败结果', async () => {
  const { createCanvasActivityCache } = await import('../services/canvas-api.mjs');
  const cache = createCanvasActivityCache({ ttlMs: 30_000, maxEntries: 4 });
  const courseList = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: `C${i + 1}` }));
  let courseCalls = 0;
  let assignCalls = 0;
  let active = 0;
  let maxActive = 0;
  let fail429 = false;
  const io = mock(async (url) => {
    const path = url.pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') {
      courseCalls++;
      return json(courseList);
    }
    if (fail429) return new Response(null, { status: 429 });
    assignCalls++;
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => {
      setTimeout(r, 8);
    });
    active--;
    const cid = Number(path.split('/')[1]);
    return json([
      {
        id: cid * 100 + 1,
        name: `HW-${cid}`,
        due_at: '2026-12-01T00:00:00Z',
        submission: { workflow_state: 'unsubmitted' },
      },
    ]);
  });
  io.account = () => 'canvas-user-a';
  io.canvasActivityCache = cache;

  // Page 1 (offset 0) is live with bounded concurrency <= 4
  const p1 = await run('canvas_assignments', { offset: 0, limit: 5 }, io);
  assert.equal(p1.total, 12);
  assert.equal(courseCalls, 1);
  assert.equal(assignCalls, 12);
  assert(maxActive > 1 && maxActive <= 4, `expected concurrency in 2..4, got ${maxActive}`);
  // Deterministic tie-break order by courseId
  assert.deepEqual(
    p1.items.map((x) => x.courseId),
    [1, 2, 3, 4, 5],
  );

  // Page 2 & 3 reuse snapshot -> 0 extra API calls
  const p2 = await run('canvas_assignments', { offset: 5, limit: 5 }, io);
  const p3 = await run('canvas_assignments', { offset: 10, limit: 5 }, io);
  assert.deepEqual(p2.items.map((x) => x.courseId), [6, 7, 8, 9, 10]);
  assert.deepEqual(p3.items.map((x) => x.courseId), [11, 12]);
  assert.equal(courseCalls, 1);
  assert.equal(assignCalls, 12);

  // offset=0 always fetches live; 429 error is NOT cached
  fail429 = true;
  await assert.rejects(run('canvas_assignments', { offset: 0, limit: 5 }, io), /429/);
  fail429 = false;
  // Clearing cache invalidates snapshot
  cache.clear();
  const afterClear = await run('canvas_assignments', { offset: 5, limit: 5 }, io);
  assert.equal(afterClear.items.length, 5);
  assert.equal(courseCalls, 3);
  assert.equal(assignCalls, 24);
});

test('Canvas 403 不入分页快照、慢旧响应不覆盖新快照、批量 401/429 通过 batchSignal 中止同批 fetch', async () => {
  const { createCanvasActivityCache } = await import('../services/canvas-api.mjs');
  const { createIO, settings } = await import('../runtime.mjs');

  // 1) 403 unavailableCourses is NOT cached; recovery exposes the course on next offset call
  const cache = createCanvasActivityCache({ ttlMs: 30_000, maxEntries: 4 });
  let course2Forbidden = true;
  let hits = 0;
  const io = mock(async (url) => {
    const path = url.pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') return json([{ id: 1, name: 'C1' }, { id: 2, name: 'C2' }]);
    hits++;
    if (path === 'courses/2/assignments' && course2Forbidden) return new Response(null, { status: 403 });
    const cid = Number(path.split('/')[1]);
    return json([
      {
        id: cid * 100 + 1,
        name: `HW-${cid}`,
        due_at: '2026-12-01T00:00:00Z',
        submission: { workflow_state: 'unsubmitted' },
      },
    ]);
  });
  io.account = () => 'canvas-r5';
  io.canvasActivityCache = cache;

  const partial = await run('canvas_assignments', { offset: 0, limit: 1 }, io);
  assert.equal(partial.total, 1);
  assert.deepEqual(partial.unavailableCourses, [2]);
  course2Forbidden = false;
  const recovered = await run('canvas_assignments', { offset: 1, limit: 1 }, io);
  assert.equal(recovered.total, 2);
  assert.deepEqual(recovered.items.map((x) => x.courseId), [2]);
  assert(hits > 2, '403 result must not be reused from snapshot');

  // 2) Concurrent same-filter page 1: older slow request MUST NOT overwrite newer snapshot
  cache.clear();
  let seq = 0;
  const slowOld = Promise.withResolvers();
  const raceIO = mock(async (url) => {
    const path = url.pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') return json([{ id: 1, name: 'C1' }, { id: 2, name: 'C2' }]);
    const reqNum = ++seq;
    const isOld = reqNum <= 2;
    const label = isOld ? 'OLD' : 'NEW';
    if (isOld) await slowOld.promise;
    const cid = Number(path.split('/')[1]);
    return json([
      {
        id: cid,
        name: `${label}-${cid}`,
        due_at: '2026-12-01T00:00:00Z',
        submission: { workflow_state: 'unsubmitted' },
      },
    ]);
  });
  raceIO.account = () => 'canvas-r5';
  raceIO.canvasActivityCache = cache;

  const pOld = run('canvas_assignments', { offset: 0, limit: 1 }, raceIO);
  await new Promise((r) => {
    setImmediate(r);
  });
  const pNew = await run('canvas_assignments', { offset: 0, limit: 1 }, raceIO);
  assert.equal(pNew.items[0].title, 'NEW-1');
  slowOld.resolve();
  await pOld;
  const p2 = await run('canvas_assignments', { offset: 1, limit: 1 }, raceIO);
  assert.equal(p2.items[0].title, 'NEW-2');

  // 3) Failing fresh page 1 evicts previous snapshot
  const failIO = mock(async () => new Response(null, { status: 429 }));
  failIO.account = () => 'canvas-r5';
  failIO.canvasActivityCache = cache;
  await assert.rejects(run('canvas_assignments', { offset: 0, limit: 1 }, failIO), /429/);
  const hitsBefore = hits;
  await run('canvas_assignments', { offset: 1, limit: 1 }, io);
  assert(hits > hitsBefore, 'failed page 1 must evict stale snapshot');

  // 4) Real createIO: batch failure (429) actually aborts sibling in-flight fetch via batchSignal
  let siblingAborted = false;
  const abortStarted = Promise.withResolvers();
  const config = settings({ read: () => ({}) }, { SJTU_CANVAS_TOKEN: 'tok-r5' });
  const realIO = createIO(new AbortController().signal, config, undefined, async (url, init) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') {
      return json([
        { id: 1, name: 'C1' },
        { id: 2, name: 'C2' },
      ]);
    }
    if (path === 'courses/1/assignments') {
      abortStarted.resolve();
      return new Promise((resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          siblingAborted = true;
          reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    }
    await abortStarted.promise;
    return new Response(null, { status: 429 });
  });
  await assert.rejects(run('canvas_assignments', { offset: 0, limit: 2 }, realIO), /429/);
  assert.equal(siblingAborted, true);
});

test('Canvas latestTokens 按 ticket 身份释放，50 种筛选后无泄漏且并发失败不误删新任务', async () => {
  const { createCanvasActivityCache } = await import('../services/canvas-api.mjs');
  const cache = createCanvasActivityCache({ ttlMs: 30_000, maxEntries: 4, maxItems: 3 });

  let mode = 'ok';
  const io = mock(async (url, init) => {
    const path = url.pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') return json([{ id: 1, name: 'C1' }]);
    if (mode === '403') return new Response(null, { status: 403 });
    if (mode === '429') return new Response(null, { status: 429 });
    if (mode === 'abort') {
      init?.signal?.throwIfAborted?.();
      throw new DOMException('Aborted', 'AbortError');
    }
    if (mode === 'oversize') {
      return json(
        Array.from({ length: 5 }, (_, i) => ({
          id: i + 1,
          name: `HW-${i}`,
          due_at: '2026-12-01T00:00:00Z',
          submission: { workflow_state: 'unsubmitted' },
        })),
      );
    }
    return json([
      {
        id: 1,
        name: 'HW-1',
        due_at: '2026-12-01T00:00:00Z',
        submission: { workflow_state: 'unsubmitted' },
      },
    ]);
  });
  io.account = () => 'canvas-tokens';
  io.canvasActivityCache = cache;

  // 50 distinct filter keys across ok / 403 / 429 / abort / oversize must leave pendingSize === 0
  const modes = ['ok', '403', '429', 'abort', 'oversize'];
  for (let i = 0; i < 50; i++) {
    mode = modes[i % modes.length];
    const query = `filter-${i}`;
    if (mode === '429' || mode === 'abort') {
      await assert.rejects(run('canvas_assignments', { query, offset: 0, limit: 10 }, io));
    } else {
      await run('canvas_assignments', { query, offset: 0, limit: 10 }, io);
    }
  }
  assert.equal(cache.pendingSize, 0);

  // Concurrent same-filter race: t1 fails first -> t2 still commits cleanly
  const gate1 = Promise.withResolvers();
  const gate2 = Promise.withResolvers();
  let call = 0;
  const raceIO = mock(async (url) => {
    const path = url.pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') return json([{ id: 1, name: 'C1' }]);
    const n = ++call;
    if (n === 1) {
      await gate1.promise;
      return new Response(null, { status: 429 });
    }
    await gate2.promise;
    return json([
      {
        id: 20,
        name: 'RACE-OK',
        due_at: '2026-12-01T00:00:00Z',
        submission: { workflow_state: 'unsubmitted' },
      },
    ]);
  });
  raceIO.account = () => 'canvas-tokens';
  raceIO.canvasActivityCache = cache;

  const t1 = run('canvas_assignments', { query: 'race', offset: 0, limit: 1 }, raceIO);
  await new Promise((r) => {
    setImmediate(r);
  });
  const t2 = run('canvas_assignments', { query: 'race', offset: 0, limit: 1 }, raceIO);
  await new Promise((r) => {
    setImmediate(r);
  });
  gate1.resolve();
  await assert.rejects(t1, /429/);
  gate2.resolve();
  await t2;
  assert.equal(cache.pendingSize, 0);
  // Offset 1 hits committed t2 snapshot (0 extra calls)
  const before = call;
  const cachedPage = await run('canvas_assignments', { query: 'race', offset: 1, limit: 1 }, raceIO);
  assert.equal(cachedPage.total, 1);
  assert.equal(call, before);

  // t3 starts, t4 starts, t4 fails first -> t3 arriving late cannot commit stale data
  const g3 = Promise.withResolvers();
  const g4 = Promise.withResolvers();
  let call2 = 0;
  const raceIO2 = mock(async (url) => {
    const path = url.pathname.replace(/^\/api\/v1\//, '');
    if (path === 'courses') return json([{ id: 1, name: 'C1' }]);
    const n = ++call2;
    if (n === 1) {
      await g3.promise;
      return json([
        {
          id: 30,
          name: 'STALE',
          due_at: '2026-12-01T00:00:00Z',
          submission: { workflow_state: 'unsubmitted' },
        },
      ]);
    }
    await g4.promise;
    return new Response(null, { status: 429 });
  });
  raceIO2.account = () => 'canvas-tokens';
  raceIO2.canvasActivityCache = cache;
  const t3 = run('canvas_assignments', { query: 'race2', offset: 0, limit: 1 }, raceIO2);
  await new Promise((r) => {
    setImmediate(r);
  });
  const t4 = run('canvas_assignments', { query: 'race2', offset: 0, limit: 1 }, raceIO2);
  await new Promise((r) => {
    setImmediate(r);
  });
  g4.resolve();
  await assert.rejects(t4, /429/);
  g3.resolve();
  await t3;
  assert.equal(cache.pendingSize, 0);
  assert.equal(cache.get('canvas-tokens', JSON.stringify(['a', '', 'race2', '', '', '', ''])), null);
});
