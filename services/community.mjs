import { z } from 'zod';
import { id, readable, request, text, tool } from './community-common.mjs';
import jcourse, { changes as jcourseChanges } from './community-jcourse.mjs';

const origin = 'https://shuiyuan.sjtu.edu.cn';
const topicId = id.describe('水源主题 ID，正整数');
const batchSize = 20;

function shuiyuan(io, path, body) {
  return request(
    io,
    '水源社区',
    new URL(path, origin),
    {
      'User-Api-Key': io.secret('SHUIYUAN_KEY'),
      'User-Api-Client-Id': io.secret('SHUIYUAN_CLIENT_ID'),
    },
    body ? 'POST' : 'GET',
    body,
  );
}

function summary(topic, users, excerpt) {
  const op = topic.posters?.find((p) => p.description?.includes('Original Poster')) ?? topic.posters?.[0];
  return {
    id: topic.id,
    title: readable(topic.title ?? topic.fancy_title, 300),
    excerpt: readable(excerpt ?? topic.excerpt, 400),
    categoryId: topic.category_id,
    archetype: topic.archetype,
    tags: (topic.tags ?? []).map((tag) => (typeof tag === 'string' ? tag : tag.name)),
    authorUsername: users?.get(op?.user_id),
    postsCount: topic.posts_count,
    views: topic.views,
    likeCount: topic.like_count,
    createdAt: topic.created_at,
    lastPostedAt: topic.last_posted_at,
    closed: topic.closed,
    pinned: topic.pinned,
  };
}

function topics(data) {
  const users = new Map((data.users ?? []).map((user) => [user.id, user.username]));
  const excerpts = new Map();
  for (const post of data.posts ?? []) {
    if (post.blurb && !excerpts.has(post.topic_id)) excerpts.set(post.topic_id, post.blurb);
  }
  return (data.topic_list?.topics ?? data.topics ?? []).map((item) =>
    summary(item, users, excerpts.get(item.id)),
  );
}

async function structure(io) {
  const data = await shuiyuan(io, '/site.json');
  const categories = data.categories
    .filter((c) => c.slug !== 'uncategorized')
    .map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      parentId: c.parent_category_id,
      topicCount: c.topic_count,
    }));
  const tags = (data.top_tags ?? []).map((t) => ({ name: t.name ?? t.id, topicCount: t.topic_count }));
  return { categories, tags };
}

async function feed({ kind = 'latest', tag, categoryId, page = 0 }, io) {
  if ((kind === 'category') !== (categoryId !== undefined))
    io.fail('仅 kind=category 时必须指定 categoryId。');
  if ((kind === 'tag') !== (tag !== undefined)) io.fail('仅 kind=tag 时必须指定 tag。');
  let path = '/latest.json';
  if (kind === 'category') {
    const category = (await structure(io)).categories.find((c) => c.id === categoryId);
    if (!category?.slug || /^\.{1,2}$/.test(category.slug)) io.fail('无法找到该分类，请重新查询水源分类。');
    path = `/c/${encodeURIComponent(category.slug)}/${categoryId}.json`;
  } else if (kind === 'featured' || kind === 'tag') {
    path = `/tag/${encodeURIComponent(kind === 'featured' ? '精品' : tag)}.json`;
  }
  // Never forward a caller- or server-supplied URL with authentication headers.
  const data = await shuiyuan(io, page ? `${path}?page=${page}` : path);
  return { topics: topics(data), nextPage: data.topic_list?.more_topics_url ? page + 1 : null };
}

function post(item, count) {
  const like = item.actions_summary?.find((action) => action.id === 2);
  return {
    id: item.id,
    postNumber: item.post_number,
    username: item.username,
    createdAt: item.created_at,
    replyToPostNumber: item.reply_to_post_number,
    likeCount: like?.count ?? 0,
    liked: like?.acted ?? false,
    yours: item.yours,
    text: readable(item.cooked, Math.min(20000, Math.floor(20000 / count))),
  };
}

async function postsById(io, topicId, ids) {
  const query = new URLSearchParams();
  for (const value of ids) query.append('post_ids[]', value);
  const data = await shuiyuan(io, `/t/${topicId}/posts.json?${query}`);
  const found = new Map(data.post_stream.posts.map((item) => [item.id, item]));
  return {
    topicId,
    posts: ids.filter((n) => found.has(n)).map((n) => post(found.get(n), ids.length)),
    missingPostIds: ids.filter((n) => !found.has(n)),
  };
}

async function topic({ topicId, postNumber, offset }, io) {
  if (postNumber && offset !== undefined) io.fail('postNumber 和 offset 只能选择一项。');
  const data = await shuiyuan(io, `/t/${topicId}${postNumber ? `/${postNumber}` : ''}.json`);
  const { stream = [], posts = [] } = data.post_stream;
  const visible = posts.slice(0, batchSize);
  let batch = { posts: visible.map((item) => post(item, visible.length)) };
  let next = stream.indexOf(visible.at(-1)?.id) + 1;
  if (offset !== undefined) {
    const ids = stream.slice(offset, offset + batchSize);
    batch = ids.length ? await postsById(io, topicId, ids) : { posts: [] };
    next = offset + ids.length;
  }
  const nextIds = stream.slice(next, next + batchSize);
  return {
    ...summary(data),
    ...batch,
    continuation: nextIds.length
      ? {
          nextOffset: next,
          nextPostIds: nextIds.join(','),
          remainingCount: stream.length - next,
        }
      : null,
  };
}

const shuiyuanTools = [
  tool('shuiyuan_status', '在线验证水源社区授权，返回当前用户名。', {}, async (_, io) => {
    const { current_user } = await shuiyuan(io, '/session/current.json');
    if (typeof current_user?.username !== 'string' || !current_user.username)
      io.fail('无法验证水源社区账号。');
    return { username: current_user.username };
  }),
  tool('shuiyuan_categories', '列出水源社区分类树与热门标签，获取 categoryId。', {}, (_, io) =>
    structure(io),
  ),
  tool(
    'shuiyuan_search',
    '用关键词搜索水源社区主题及命中片段，用主题 ID 读取正文。',
    {
      query: text.describe('搜索词，1～200 字'),
      page: id.optional().describe('页码，从 1 开始，续查传 nextPage'),
    },
    async ({ query, page = 1 }, io) => {
      const data = await shuiyuan(io, `/search.json?${new URLSearchParams({ q: query, page })}`);
      return {
        topics: topics(data),
        nextPage: data.grouped_search_result?.more_full_page_results ? page + 1 : null,
      };
    },
  ),
  tool(
    'shuiyuan_topics',
    '浏览水源社区最新、精品、分类或标签主题。',
    {
      kind: z
        .enum(['latest', 'featured', 'category', 'tag'])
        .optional()
        .describe('latest（默认）、featured、category 或 tag'),
      categoryId: id.optional().describe('分类 ID，仅用于 category'),
      tag: text.max(60).optional().describe('标签名，最多 60 字，仅用于 tag'),
      page: z.int().nonnegative().optional().describe('页码，从 0 开始，续查传 nextPage'),
    },
    feed,
  ),
  tool(
    'shuiyuan_topic',
    '读取水源主题与一批楼层。连续翻页用 continuation.nextOffset，单批精读用 posts 工具。',
    {
      topicId,
      postNumber: id.optional().describe('定位到指定楼号附近，与 offset 互斥'),
      offset: z.int().nonnegative().optional().describe('从主题开头计算的楼层偏移量，续读传 nextOffset'),
    },
    topic,
  ),
  tool(
    'shuiyuan_posts',
    '按帖子 ID 读取水源楼层，返回不可用的帖子 ID。长正文被截断时，可单独传该 ID 精读。',
    {
      topicId,
      postIds: z
        .string()
        .max(1000)
        .describe('逗号分隔的 1～50 个帖子 ID（例如 continuation.nextPostIds），请勿填楼号'),
    },
    ({ topicId, postIds }, io) => {
      const parts = postIds.split(/[,，]/).map((s) => s.trim());
      if (parts.length > 50 || parts.some((s) => !/^\d+$/.test(s) || !id.safeParse(Number(s)).success)) {
        io.fail('postIds 请输入 1～50 个用逗号分隔的正整数。');
      }
      return postsById(io, topicId, parts.map(Number));
    },
  ),
];

export default [...shuiyuanTools, ...jcourse];

const raw = z.string().max(20000).regex(/\S/).describe('完整正文，1～20000 字');
async function sendPost(io, body) {
  const data = await shuiyuan(io, '/posts.json', body);
  if (!id.safeParse(data.id).success) io.fail('水源未返回帖子 ID，请先到原站核对，避免重复发送。');
  return { ok: true, postId: data.id, topicId: data.topic_id, postNumber: data.post_number };
}

export const changes = [
  ...jcourseChanges,
  tool(
    'shuiyuan_reply',
    '在水源社区回复主题或指定楼层。',
    {
      topicId,
      raw,
      replyToPostNumber: id.max(100000).optional().describe('要回复的楼号，省略则回复主题'),
    },
    ({ topicId, raw, replyToPostNumber }, io) =>
      sendPost(io, {
        topic_id: topicId,
        raw,
        reply_to_post_number: replyToPostNumber,
      }),
  ),
  tool(
    'shuiyuan_message',
    '向指定水源用户名发送私信。多名收件人共享同一会话。',
    {
      to: z.string().max(700).describe('1～10 位收件人的水源用户名，逗号分隔，每个至多 60 字'),
      title: z.string().max(255).regex(/\S/).describe('私信标题，1～255 字'),
      raw,
    },
    ({ to, title, raw }, io) => {
      const recipients = to.split(/[,，]/).map((name) => name.trim());
      if (recipients.length > 10 || recipients.some((name) => !name || name.length > 60 || /\s/.test(name))) {
        io.fail('请填写 1～10 个有效的水源用户名，用逗号分隔。');
      }
      return sendPost(io, { raw, title, archetype: 'private_message', target_usernames: recipients });
    },
  ),
  tool(
    'shuiyuan_like',
    '给水源社区指定帖子点赞。取消点赞请到水源网页操作。',
    {
      postId: id.describe('帖子 ID，取自楼层的 id 字段，请勿填楼号'),
    },
    async ({ postId }, io) => {
      await shuiyuan(io, '/post_actions.json', { id: postId, post_action_type_id: 2 });
      return { ok: true, postId };
    },
  ),
];
