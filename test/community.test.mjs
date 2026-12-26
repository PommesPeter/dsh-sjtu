import { test } from 'node:test';
import assert from 'node:assert/strict';
import reads, { changes } from '../services/community.mjs';

const credentials = {
  SHUIYUAN_KEY: 'water-test-key',
  SHUIYUAN_CLIENT_ID: 'water-test-client',
  JCOURSE_KEY: 'course-test-key',
};
function mock(...responses) {
  const requests = [];
  const io = {
    secret(name) {
      assert.ok(name in credentials);
      return credentials[name];
    },
    fail(message) {
      throw new Error(message);
    },
    async fetch(url, init) {
      requests.push({
        url: new URL(url),
        headers: new Headers(init.headers),
        method: init.method,
        body: init.body && JSON.parse(init.body),
      });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next instanceof Response ? next : Response.json(next);
    },
  };
  return {
    requests,
    read: (name, args = {}) => reads.find((t) => t.name === `sjtu_${name}`).run(args, io),
    change: (name, args) => changes.find((t) => t.name === `sjtu_${name}`).run(args, io),
  };
}

test('水源搜索按主题合并摘要，保留翻页和作者，移除嵌入资源', async () => {
  const { read, requests } = mock({
    topics: [{ id: 2, title: '标题', tags: [{ name: '选课' }, '教材'], posters: [{ user_id: 3 }] }],
    posts: [{ topic_id: 2, blurb: '<p>摘要<a href="https://example.org/?token=secret">正文</a></p>' }],
    users: [{ id: 3, username: 'author', email: 'secret' }],
    grouped_search_result: { more_full_page_results: true },
  });
  const { topics, nextPage } = await read('shuiyuan_search', { query: 'A & B', page: 2 });
  assert.equal(nextPage, 3);
  assert.equal(topics[0].excerpt, '摘要正文');
  assert.deepEqual(topics[0].tags, ['选课', '教材']);
  assert.equal(topics[0].authorUsername, 'author');
  assert.doesNotMatch(JSON.stringify(topics), /secret/);
  const [{ url, headers }] = requests;
  assert.equal(url.origin + url.pathname, 'https://shuiyuan.sjtu.edu.cn/search.json');
  assert.deepEqual(Object.fromEntries(url.searchParams), { q: 'A & B', page: '2' });
  assert.equal(headers.get('User-Api-Key'), credentials.SHUIYUAN_KEY);
  assert.equal(headers.get('User-Api-Client-Id'), credentials.SHUIYUAN_CLIENT_ID);
  assert.equal(headers.get('Authorization'), null);
});

test('从站点分类定位列表，续页只发送本地构造的路径', async () => {
  const { read, requests } = mock(
    { categories: [{ id: 32, slug: 'talk', name: '交流' }] },
    { topic_list: { topics: [], more_topics_url: '//example.org/?key=private' } },
    { topic_list: { topics: [] } },
  );
  const result = await read('shuiyuan_topics', { kind: 'category', categoryId: 32 });
  assert.deepEqual(result, { topics: [], nextPage: 1 });
  assert.equal(requests[1].url.pathname, '/c/talk/32.json');
  await read('shuiyuan_topics', { kind: 'featured', page: 1 });
  assert.equal(decodeURIComponent(requests[2].url.href), 'https://shuiyuan.sjtu.edu.cn/tag/精品.json?page=1');
});

test('水源按可见帖子流翻页，按 ID 补读时标出不可用的帖子', async () => {
  const data = {
    id: 9,
    title: '主题',
    post_stream: {
      stream: [101, 104, 107],
      posts: [
        {
          id: 101,
          post_number: 1,
          actions_summary: [{ id: 2, count: 3 }],
          cooked: '<p>一</p><script>private</script><p>二</p>',
        },
      ],
    },
  };
  const more = { post_stream: { posts: [{ id: 107, post_number: 4, cooked: '<p>四</p>' }] } };
  const { read, requests } = mock(data, more, data, more);
  const first = await read('shuiyuan_topic', { topicId: 9, postNumber: 1 });
  assert.equal(requests[0].url.pathname, '/t/9/1.json');
  assert.equal(first.posts[0].text, '一\n二');
  assert.equal(first.posts[0].likeCount, 3);
  const batch = await read('shuiyuan_posts', { topicId: 9, postIds: first.continuation.nextPostIds });
  assert.deepEqual(requests[1].url.searchParams.getAll('post_ids[]'), ['104', '107']);
  assert.deepEqual(batch.missingPostIds, [104]);
  const last = await read('shuiyuan_topic', { topicId: 9, offset: first.continuation.nextOffset });
  assert.equal(last.posts[0].postNumber, 4);
  assert.equal(last.continuation, null);
});

test('长帖批量阅读限制正文，单独读取可取得完整长文', async () => {
  const posts = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, cooked: '文'.repeat(3000) }));
  const { read } = mock({ post_stream: { posts } }, { post_stream: { posts: [posts[0]] } });
  const many = await read('shuiyuan_posts', { topicId: 1, postIds: posts.map((p) => p.id).join(',') });
  const one = await read('shuiyuan_posts', { topicId: 1, postIds: '1' });
  assert.ok(many.posts[0].text.length < 1500);
  assert.equal(one.posts[0].text, posts[0].cooked);
});

test('课程筛选按社区约定编码，清理嵌套凭据和私密链接', async () => {
  const { read, requests } = mock({
    items: [
      {
        id: 5,
        name: '测试',
        access_token: 'private',
        content: '课程 https://example.org/?token=private',
        user: { avatar: 'private', email: 'private' },
      },
    ],
  });
  const result = await read('jcourse_courses', {
    teacher_id: 7,
    q: 'x & y',
    categories: '核心, 专业',
    target_years: '1，2',
    has_review: false,
    credit: 0,
  });
  const [{ url, headers }] = requests;
  assert.equal(url.origin + url.pathname, 'https://course.sjtu.plus/api/teacher/7/course');
  assert.equal(url.searchParams.get('q'), 'x & y');
  assert.equal(url.searchParams.get('has_review'), '0');
  assert.equal(url.searchParams.get('credit'), '0');
  assert.deepEqual(url.searchParams.getAll('categories'), ['核心', '专业']);
  assert.deepEqual(url.searchParams.getAll('target_years'), ['1', '2']);
  assert.equal(headers.get('Authorization'), `Bearer ${credentials.JCOURSE_KEY}`);
  assert.equal(headers.get('User-Api-Key'), null);
  assert.equal(result.items[0].name, '测试');
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('查我的评价使用已验证账号 ID，课程详情给出固定社区地址', async () => {
  const { read, requests } = mock({ id: 3, username: 'reader' }, [{ content: '课程评价' }], { id: 5 });
  const reviews = await read('jcourse_reviews', { list: 'mine', order_by: 'like_count' });
  assert.deepEqual(
    requests.map((r) => r.url.pathname),
    ['/api/auth/me', '/api/user/3/review'],
  );
  assert.equal(reviews.items[0].content, '课程评价');
  assert.equal((await read('jcourse_course', { course_id: 5 })).url, 'https://course.sjtu.plus/course/5');
});

test('拒绝不合法参数或冲突筛选，不触发网络请求', async () => {
  const { read, change, requests } = mock();
  await assert.rejects(read('jcourse_courses', { list: 'ignored', teacher_id: 3 }), /只能选择/);
  await assert.rejects(read('jcourse_reviews', { course_id: 3, list: 'mine' }), /只能选择/);
  await assert.rejects(read('shuiyuan_posts', { topicId: 1, postIds: '1,2&foo=3' }), /正整数/);
  await assert.rejects(read('jcourse_course', { course_id: '../auth/me' }), /course_id/);
  await assert.rejects(change('shuiyuan_message', { to: 'a,,b', title: '题目', raw: '内容' }), /用户名/);
  await assert.rejects(change('jcourse_vote', { review_id: 1, vote_type: 3 }), /vote_type/);
  assert.equal(requests.length, 0);
});

test('写操作独立导出，只提交确认的目标和字段', async () => {
  const review = { rating: 4, content: '课程评价', semester: '2025-2026-1', score: 'A' };
  const cases = [
    [
      'jcourse_set_notification',
      { course_id: 1, level: 2 },
      'POST',
      '/api/course/1/notification',
      { level: 2 },
    ],
    [
      'jcourse_create_review',
      { course_id: 1, ...review },
      'POST',
      '/api/review/',
      { course_id: 1, ...review },
    ],
    ['jcourse_update_review', { review_id: 2, ...review }, 'PUT', '/api/review/2', review],
    ['jcourse_delete_review', { review_id: 2 }, 'DELETE', '/api/review/2'],
    ['jcourse_vote', { review_id: 2, vote_type: -1 }, 'POST', '/api/review/2/vote', { vote_type: -1 }],
    [
      'jcourse_add_enrollment',
      { course_id: 3, semester: review.semester },
      'POST',
      '/api/course/3/enrollment',
      { semester: review.semester },
    ],
    ['jcourse_delete_enrollment', { enrollment_id: 4 }, 'DELETE', '/api/course/enrollment/4'],
    [
      'shuiyuan_reply',
      { topicId: 3, replyToPostNumber: 5, raw: '回复' },
      'POST',
      '/posts.json',
      { topic_id: 3, reply_to_post_number: 5, raw: '回复' },
    ],
    [
      'shuiyuan_message',
      { to: 'a, b', title: '题目', raw: '内容' },
      'POST',
      '/posts.json',
      { archetype: 'private_message', target_usernames: ['a', 'b'], title: '题目', raw: '内容' },
    ],
    ['shuiyuan_like', { postId: 7 }, 'POST', '/post_actions.json', { id: 7, post_action_type_id: 2 }],
  ];
  for (const [name, args, method, path, body] of cases) {
    assert.ok(!reads.some((t) => t.name === `sjtu_${name}`));
    const { change, requests } = mock(
      method === 'DELETE' ? new Response(null, { status: 204 }) : { id: 12, token: 'private' },
    );
    const receipt = await change(name, args);
    assert.equal(receipt.ok, true);
    assert.doesNotMatch(JSON.stringify(receipt), /private/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, method);
    assert.equal(requests[0].url.pathname, path);
    assert.deepEqual(requests[0].body, body);
  }
});

test('错误不泄漏响应内容，提交中断不重试', async () => {
  const { read, change, requests } = mock(new Response('private', { status: 403 }), new Error('private'));
  await assert.rejects(
    read('shuiyuan_status'),
    (error) => /授权/.test(error.message) && !error.message.includes('private'),
  );
  await assert.rejects(change('jcourse_delete_review', { review_id: 1 }), /避免重复提交/);
  assert.equal(requests.length, 2);
});
