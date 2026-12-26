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
