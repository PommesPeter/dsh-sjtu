import { z } from 'zod';
import { id, readable, request, text, tool } from './community-common.mjs';

const site = '选课社区';
const base = 'https://course.sjtu.plus';
const page = {
  page: id.optional().describe('页码，从 1 开始'),
  page_size: id.max(50).optional().describe('每页 1～50 条，默认 10 条'),
};
const course = { course_id: id.describe('选课社区课程 ID，正整数') };
const teacher = { teacher_id: id.describe('选课社区教师 ID，正整数') };
const department = text.optional().describe('院系名称，可先查询筛选项');
const ascend = z.boolean().optional().describe('是否按指定字段升序排列');
const csv = z.string().trim().min(1).max(500).optional();

// The community API has different result envelopes for filters, lists and details.
// Preserve their structure, but omit account metadata, links and opaque credentials.
const hidden =
  /password|passwd|secret|token|cookie|authorization|headers?|session|key|credential|signature|href|url|link|avatar|email|phone|jaccount|student_?id|openid/i;
function clean(value, key, limit = 12000) {
  if (typeof value === 'string') return readable(value.replaceAll(key, '[已隐藏]'), limit);
  if (Array.isArray(value)) {
    const perItem = Math.max(400, Math.floor(20000 / value.length));
    return value.map((item) => clean(item, key, Math.min(limit, perItem)));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => !hidden.test(name) && !name.includes(key) && !name.includes('//'))
        .map(([name, item]) => [name, clean(item, key, limit)]),
    );
  }
  return value;
}

async function query(io, path, filters = {}) {
  const url = new URL(`${base}/api/${path}`);
  for (const [name, value] of Object.entries(filters)) {
    if (value === undefined) continue;
    if (name === 'categories' || name === 'target_years') {
      const items = value.split(/[,，]/).map((item) => item.trim());
      if (items.some((item) => !item)) io.fail(`${name} 请用逗号分隔非空筛选项。`);
      for (const item of items) url.searchParams.append(name, item);
    } else {
      url.searchParams.set(name, typeof value === 'boolean' ? Number(value) : value);
    }
  }
  const key = io.secret('JCOURSE_KEY');
  const result = await request(io, site, url, { Authorization: `Bearer ${key}` });
  const data = clean(result, key);
  return Array.isArray(data) ? { items: data } : data;
}

async function me(io) {
  const { id: userId, username } = await query(io, 'auth/me');
  if (!id.safeParse(userId).success || typeof username !== 'string' || !username) {
    io.fail('无法验证选课社区账号，请检查本机授权。');
  }
  return { id: userId, username };
}

function community(name, description, params, run) {
  return tool(`jcourse_${name}`, `选课社区：${description}`, params, run);
}

export default [
  community('me', '验证当前账号，查看个人记录前先确认账号。', {}, (_, io) => me(io)),
  community('course_filters', '查询可用的课程筛选项。', {}, (_, io) => query(io, 'course/filter')),
  community(
    'courses',
    '按课程名、课程代码、教师或个人列表搜索课程，返回社区课程 ID 和评分。',
    {
      ...page,
      q: text.optional().describe('课程名或课程代码（最多 200 字）'),
      teacher_id: id.optional().describe('教师 ID，与 list 互斥'),
      list: z
        .enum(['followed', 'ignored'])
        .optional()
        .describe('个人课程列表：followed（关注）或 ignored（忽略），与 teacher_id 互斥'),
      department,
      language: text.optional().describe('授课语言'),
      categories: csv.describe('课程类别，多个用逗号分隔'),
      target_years: csv.describe('面向年级，多个用逗号分隔'),
      credit: z.number().nonnegative().optional().describe('学分，非负数'),
      has_review: z.boolean().optional().describe('是否有评价'),
      order_by: z
        .enum(['rating_score', 'rating_count', 'rating_avg'])
        .optional()
        .describe('排序字段：rating_score、rating_count 或 rating_avg'),
      ascend,
    },
    ({ teacher_id, list, page_size = 10, ...filters }, io) => {
      if (teacher_id && list) io.fail('teacher_id 和 list 只能选择一项。');
      const path = teacher_id ? `teacher/${teacher_id}/course` : `course/${list ?? ''}`;
      return query(io, path, { ...filters, page_size });
    },
  ),
  community(
    'hot_courses',
    '按活跃度查询热门课程，热度反映关注程度。',
    {
      period: z.enum(['week', 'month']).optional().describe('统计周期：week 或 month'),
      limit: id.max(50).optional().describe('返回 1～50 条，默认 10 条'),
    },
    ({ period, limit = 10 }, io) => query(io, 'course/hot', { period, limit }),
  ),
  community(
    'course',
    '按课程 ID 查看授课教师、开课学期、评分和个人状态。',
    course,
    async ({ course_id }, io) => ({
      ...(await query(io, `course/${course_id}`)),
      url: `${base}/course/${course_id}`,
    }),
  ),
  community('teacher_filters', '查询教师院系和职称筛选项。', {}, (_, io) => query(io, 'teacher/filter')),
  community(
    'teachers',
    '按姓名、院系或职称搜索教师，获取教师 ID。',
    {
      ...page,
      q: text.optional().describe('教师姓名'),
      department,
      title: text.optional().describe('教师职称'),
    },
    ({ page_size = 10, ...filters }, io) => query(io, 'teacher/', { ...filters, page_size }),
  ),
  community('teacher', '按教师 ID 查询教师详情。', teacher, ({ teacher_id }, io) =>
    query(io, `teacher/${teacher_id}`),
  ),
  community('review_filters', '查询指定课程有评价的学期及评分。', course, ({ course_id }, io) =>
    query(io, `course/${course_id}/review/filter`),
  ),
  community('review_trend', '按学期查看指定课程的评分趋势。', course, ({ course_id }, io) =>
    query(io, `course/${course_id}/review/trend`),
  ),
  community(
    'reviews',
    '查询全站、指定课程、我发表的或关注课程的评价。评价为用户观点，请结合时间和样本量解读。',
    {
      ...page,
      course_id: id.optional().describe('课程 ID，与 list 互斥'),
      list: z
        .enum(['mine', 'followed'])
        .optional()
        .describe('mine（我发表的）或 followed（关注课程），与 course_id 互斥'),
      q: text.optional().describe('评价关键词'),
      semester: text.optional().describe('学期，取自评价筛选项'),
      rating: id.max(5).optional().describe('评分，1～5 的整数'),
      order_by: z
        .enum(['like_count', 'created_at', 'updated_at'])
        .optional()
        .describe('排序字段：like_count、created_at 或 updated_at'),
      ascend,
    },
    async ({ course_id, list, page_size = 10, ...filters }, io) => {
      if (course_id && list) io.fail('course_id 和 list 只能选择一项。');
      let path = 'review';
      if (course_id) path = `course/${course_id}/review`;
      if (list === 'mine') path = `user/${(await me(io)).id}/review`;
      if (list === 'followed') path = 'review/followed';
      return query(io, path, { ...filters, page_size });
    },
  ),
  community(
    'review',
    '查询单条评价及投票状态。',
    { review_id: id.describe('评价 ID，正整数') },
    ({ review_id }, io) => query(io, `review/${review_id}`),
  ),
  community('enrollments', '查看我在社区登记的选课记录，正式选课结果以教务系统为准。', {}, (_, io) =>
    query(io, 'course/enrolled'),
  ),
  community('points', '查询我的积分和明细。', page, async ({ page_size = 10, ...filters }, io) =>
    query(io, `user/${(await me(io)).id}/point`, { ...filters, page_size }),
  ),
  community('announcements', '查看社区当前公告。', {}, (_, io) => query(io, 'announcement/')),
];

// Only exposed to the host's confirmation flow. Never include the upstream account or review in the receipt.
async function change(io, method, path, body) {
  const url = new URL(`${base}/api/${path}`);
  const headers = { Authorization: `Bearer ${io.secret('JCOURSE_KEY')}` };
  const data = await request(io, site, url, headers, method, body);
  return { ok: true, ...(id.safeParse(data.id).success && { id: data.id }) };
}

const reviewId = { review_id: id.describe('评价 ID，正整数') };
const semester = text.describe('社区学期标识，例如 2025-2026-1');
const review = {
  rating: id.max(5).describe('评分，1～5 的整数'),
  content: z.string().regex(/\S/).describe('拟发表的完整评价正文'),
  score: z.string().optional().describe('用户明确要求公开的成绩，默认不发送'),
  semester: semester.optional().describe('选课学期，取自社区学期标识'),
};

export const changes = [
  community(
    'set_notification',
    '设置课程的关注或忽略状态。',
    {
      ...course,
      level: z.int().min(0).max(2).describe('0 普通，1 关注，2 忽略'),
    },
    ({ course_id, level }, io) => change(io, 'POST', `course/${course_id}/notification`, { level }),
  ),
  community(
    'create_review',
    '公开发表新评价，先查看课程及已有评价。',
    { ...course, ...review },
    ({ course_id, ...body }, io) => change(io, 'POST', 'review/', { course_id, ...body }),
  ),
  community(
    'update_review',
    '替换自己的评价。先读取原评价，保留所有未要求更改的字段。',
    { ...reviewId, ...review },
    ({ review_id, ...body }, io) => change(io, 'PUT', `review/${review_id}`, body),
  ),
  community('delete_review', '删除自己的指定评价。', reviewId, ({ review_id }, io) =>
    change(io, 'DELETE', `review/${review_id}`),
  ),
  community(
    'vote',
    '对指定评价投票或撤票。',
    {
      ...reviewId,
      vote_type: z.int().min(-1).max(1).describe('1 赞同，-1 反对，0 撤票'),
    },
    ({ review_id, vote_type }, io) => change(io, 'POST', `review/${review_id}/vote`, { vote_type }),
  ),
  community(
    'add_enrollment',
    '添加社区选课记录。正式选课须在教务系统进行。',
    { ...course, semester },
    ({ course_id, semester }, io) => change(io, 'POST', `course/${course_id}/enrollment`, { semester }),
  ),
  community(
    'delete_enrollment',
    '删除社区选课记录。正式退课须在教务系统进行。',
    {
      enrollment_id: id.describe('社区选课记录 ID（取自 enrollments）'),
    },
    ({ enrollment_id }, io) => change(io, 'DELETE', `course/enrollment/${enrollment_id}`),
  ),
];
