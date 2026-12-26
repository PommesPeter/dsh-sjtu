import { load } from 'cheerio/slim';
import { z } from 'zod';
import { hideCredentials, plainText } from './canvas-text.mjs';

const origin = 'https://oc.sjtu.edu.cn';
const root = `${origin}/api/v1/`;
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const matches = (text, query = '') => text.toLowerCase().includes(query.trim().toLowerCase());
const courseId = { type: 'number', required: true, description: 'Canvas 课程数字 ID' };
const activeCourse = { type: 'number', description: '课程数字 ID，省略时查询所有活跃课程' };
const paging = {
  query: { type: 'string', description: '标题关键词，不区分大小写' },
  offset: { type: 'number', description: '跳过匹配的条数，默认 0' },
  limit: { type: 'number', description: '最多返回条数，1–100，默认 20' },
};

function page({ offset = 0, limit = 20 }, io) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !validId(limit) || limit > 100) {
    io.fail('offset 应为非负整数，limit 应为 1–100 的整数。');
  }
  return (items) => ({
    total: items.length,
    items: items.slice(offset, offset + limit),
    nextOffset: offset + limit < items.length ? offset + limit : null,
  });
}

function checkId(id, io) {
  if (!validId(id)) io.fail('Canvas ID 应为正整数。');
  return id;
}

async function request(io, url, redirect = 'error') {
  if (url.origin !== origin || url.username || url.password) io.fail('Canvas 地址无效。');
  return io.fetch(url.href, { headers: { Authorization: `Bearer ${io.secret('CANVAS_TOKEN')}` }, redirect });
}

export const authError =
  'Canvas 令牌已失效或无权访问，请在本机重新执行 dsh-sjtu login canvas 或检查 SJTU_CANVAS_TOKEN。';

function checkResponse(response, io) {
  if (response.status === 401) io.fail(authError);
  if (!response.ok) io.fail(`Canvas 请求失败（HTTP ${response.status}）。`);
}

async function detail(io, path) {
  const response = await request(io, new URL(path, root));
  checkResponse(response, io);
  return response.json();
}

// Canvas 用 Link 提供不透明分页参数；只允许继续同一个接口。
async function list(io, path, onUnavailable) {
  let url = new URL(path, root);
  url.searchParams.set('per_page', '100');
  const endpoint = url.pathname;
  const seen = new Set();
  const rows = [];
  while (url) {
    if (url.pathname !== endpoint || seen.has(url.href) || seen.size >= 100)
      io.fail('Canvas 分页地址无效或过多。');
    seen.add(url.href);
    const response = await request(io, url);
    if (onUnavailable && [403, 404].includes(response.status)) {
      await response.body?.cancel();
      onUnavailable();
      break;
    }
    checkResponse(response, io);
    const data = await response.json();
    if (!Array.isArray(data)) io.fail('Canvas 返回的列表格式异常。');
    rows.push(...data);
    const next = response.headers.get('link')?.match(/<([^>]+)>\s*;\s*rel="?next\b/i)?.[1];
    url = next ? new URL(next, url) : null;
  }
  return rows;
}

async function courses(io, active, withArchive = false) {
  const rows = await list(io, `courses?include[]=term${active ? '&enrollment_state=active' : ''}`);
  const unique = new Map(rows.map((course) => [course.id, course]));
  return [...unique.values()]
    .filter((c) => validId(c.id))
    .map((c) => ({
      id: c.id,
      name: c.name || c.course_code || `课程 ${c.id}`,
      code: c.course_code || '',
      term: c.term?.name || '',
      url: `${origin}/courses/${c.id}`,
      ...(withArchive
        ? { archived: c.archived === true || ['completed', 'deleted'].includes(c.workflow_state) }
        : {}),
    }));
}

// 与 Dela 一致：线上作业不根据分数推断是否提交，重交请求优先于历史提交。
function progress({ submission: sub, submission_types: types }) {
  if (!sub) return ['unknown', '待确认'];
  if (sub.excused) return ['done', '已豁免'];
  if (sub.redo_request) return ['open', '需重新提交'];
  const state = sub.workflow_state;
  if (sub.submitted_at || ['submitted', 'pending_review'].includes(state)) {
    return ['done', state === 'graded' ? '已批改' : '已提交'];
  }
  if (types?.length && types.every((t) => ['on_paper', 'none'].includes(t))) {
    return state === 'graded' && !sub.missing ? ['done', '已批改'] : ['unknown', '线下 / 无需在线提交'];
  }
  return sub.missing || ['graded', 'unsubmitted'].includes(state)
    ? ['open', '未完成']
    : ['unknown', '待确认'];
}

function assignment(a) {
  const [status, statusLabel] = progress(a);
  return { dueAt: a.due_at || null, status, statusLabel, submittedAt: a.submission?.submitted_at || null };
}

const timestamp = z.iso.datetime({ offset: true });
export const cleanTime = (value) => (timestamp.safeParse(value).success ? value : null);

function time(value, fallback, io) {
  if (value === undefined) return fallback;
  if (!cleanTime(value)) io.fail('请传入含时区的 ISO 8601 时间。');
  return Date.parse(value);
}

const assignmentsPath = 'assignments?include[]=submission';
const announcementsPath = 'discussion_topics?only_announcements=true';

export function assignmentFilter(args, io) {
  const start = time(args.startAt, -Infinity, io);
  const end = time(args.endAt, Infinity, io);
  if (start >= end) io.fail('开始时间须早于结束时间。');
  return (item) => {
    if (args.completed !== undefined && item.status !== (args.completed ? 'done' : 'open')) return false;
    const due = Date.parse(item.dueAt);
    return !(args.startAt || args.endAt) || (due >= start && due < end);
  };
}

export const byDue = (a, b) => Date.parse(a.dueAt || '9999-12-31') - Date.parse(b.dueAt || '9999-12-31');

async function activity(args, io, isAssignment) {
  const paginate = page(args, io);
  const include = assignmentFilter(args, io);
  const selected =
    args.courseId === undefined ? await courses(io, true) : [{ id: checkId(args.courseId, io) }];
  const items = [];
  const unavailableCourses = [];
  for (const course of selected) {
    const path = `courses/${course.id}/${isAssignment ? assignmentsPath : announcementsPath}`;
    const rows = await list(
      io,
      path,
      args.courseId === undefined ? () => unavailableCourses.push(course.id) : undefined,
    );
    for (const row of rows) {
      const title = (isAssignment ? row.name : row.title) || '';
      if (!validId(row.id) || row.published === false || !matches(title, args.query)) continue;
      const base = { courseId: course.id, courseName: course.name, id: row.id, title };
      if (isAssignment) {
        const item = assignment(row);
        if (!include(item)) continue;
        items.push({ ...base, ...item, url: `${origin}/courses/${course.id}/assignments/${row.id}` });
      } else {
        if (args.unreadOnly && row.read_state !== 'unread') continue;
        items.push({
          ...base,
          postedAt: row.posted_at || null,
          readState: row.read_state || null,
          url: `${origin}/courses/${course.id}/discussion_topics/${row.id}`,
        });
      }
    }
  }
  items.sort(
    isAssignment
      ? byDue
      : (a, b) => Date.parse(b.postedAt || '1970-01-01') - Date.parse(a.postedAt || '1970-01-01'),
  );
  return { ...paginate(items), unavailableCourses };
}

const kinds = ['file', 'page', 'assignment', 'discussion', 'announcement', 'link'];
const moduleKinds = { File: 'file', Page: 'page', Assignment: 'assignment', Discussion: 'discussion' };

export const sections = {
  files: '文件',
  assignments: '作业',
  pages: '页面',
  discussions: '通知与讨论',
  modules: '课程模块',
};

// 实时查询可略过不可用接口；缓存同步按分支整体替换，失败时保留该分支旧数据。
export async function materialSection(io, id, section, args = {}, unavailable) {
  const want = (kind) => args.kind === undefined || args.kind === kind;
  const get = (path) =>
    list(io, `courses/${id}/${path}`, unavailable && (() => unavailable.push(path.split('?')[0])));
  const items = [];
  function add(kind, key, title, extra = {}) {
    if (!want(kind) || !title || !matches(title, args.query)) return;
    if (kind === 'page' ? !validPage(key) : !validId(key)) return;
    items.push({ kind, id: key, title: hideCredentials(title), ...extra });
  }
  if (section === 'files' && want('file')) {
    // 标题索引无需目录名，文件夹入口关闭也能同步可访问的文件。
    const folders = unavailable && new Map((await get('folders')).map((f) => [f.id, f.full_name || f.name]));
    for (const f of await get('files')) {
      add('file', f.id, f.display_name || f.filename, {
        folder: folders?.get(f.folder_id),
        bytes: f.size,
        updatedAt: f.updated_at,
      });
    }
  }
  if (section === 'assignments' && (want('assignment') || want('file'))) {
    for (const a of await get(assignmentsPath)) {
      if (a.published === false) continue;
      add('assignment', a.id, a.name, { dueAt: a.due_at || null });
      for (const f of a.submission?.attachments || []) {
        add('file', f.id, f.display_name || f.filename, { submissionFor: a.name, bytes: f.size });
      }
    }
  }
  if (section === 'pages' && want('page')) {
    for (const p of await get('pages')) add('page', p.url, p.title);
  }
  if (section === 'discussions') {
    if (want('discussion')) for (const d of await get('discussion_topics')) add('discussion', d.id, d.title);
    if (want('announcement'))
      for (const d of await get(announcementsPath)) add('announcement', d.id, d.title);
  }
  if (section === 'modules' && args.kind !== 'announcement') {
    // 有些课程关闭文件或页面入口，仅在模块中提供资料。
    for (const m of await get('modules?include[]=items')) {
      const rows =
        Array.isArray(m.items) && !(m.items_count > m.items.length)
          ? m.items
          : await get(`modules/${checkId(m.id, io)}/items`);
      for (const row of rows) {
        if (row.type === 'SubHeader') continue;
        const kind = moduleKinds[row.type] || 'link';
        const key = kind === 'page' ? row.page_url : kind === 'link' ? row.id : row.content_id;
        const extra = { module: m.name };
        if (kind === 'link') extra.url = `${origin}/courses/${id}/modules/items/${row.id}`;
        add(kind, key, row.title, extra);
      }
    }
  }
  return items;
}

async function materials(args, io) {
  const paginate = page(args, io);
  const id = checkId(args.courseId, io);
  if (args.kind !== undefined && !kinds.includes(args.kind))
    io.fail(`资料类型应为 ${kinds.join('、')} 之一。`);
  const unavailable = [];
  const found = new Map();
  for (const section of Object.keys(sections)) {
    for (const item of await materialSection(io, id, section, args, unavailable)) {
      const key = `${item.kind}:${item.id}`;
      if (!found.has(key)) found.set(key, item);
      if (item.module) found.get(key).module = item.module;
    }
  }
  return { courseId: id, ...paginate([...found.values()]), unavailable };
}

function validPage(id) {
  return (
    typeof id === 'string' && id && !/[/?#\\]/.test(id) && !/^\.{1,2}$/.test(id) && hideCredentials(id) === id
  );
}

export async function body({ courseId, kind, id }, io) {
  checkId(courseId, io);
  let endpoint;
  if (kind === 'page') {
    if (!validPage(id)) io.fail('请使用课程资料中的页面 ID。');
    endpoint = `pages/${encodeURIComponent(id)}`;
  } else if (kind === 'assignment') {
    endpoint = `assignments/${checkId(Number(id), io)}?include[]=submission`;
  } else if (['discussion', 'announcement'].includes(kind)) {
    endpoint = `discussion_topics/${checkId(Number(id), io)}`;
  } else io.fail('正文类型应为 page、assignment、discussion 或 announcement。');
  const item = await detail(io, `courses/${courseId}/${endpoint}`);
  const url = `${origin}/courses/${courseId}/${endpoint.split('?')[0]}`;
  return { item, url, $: load(item.body || item.description || item.message || '') };
}

async function read({ courseId, kind, id }, io) {
  const { item, $ } = await body({ courseId, kind, id }, io);
  const files = new Map();
  for (const file of item.attachments || []) files.set(file.id, file.display_name || file.filename);
  for (const a of $('a[href]')) {
    const url = URL.parse($(a).attr('href'), origin);
    const fileId =
      url?.origin === origin &&
      url.pathname.match(/^\/(?:api\/v1\/)?(?:courses\/\d+\/)?files\/(\d+)(?:\/|$)/)?.[1];
    if (fileId && !files.has(Number(fileId)))
      files.set(Number(fileId), $(a).text().trim() || `文件 ${fileId}`);
  }
  return {
    courseId,
    kind,
    id,
    title: item.title || item.name,
    text: plainText($, $('body').length ? $('body') : $.root()),
    ...(kind === 'assignment' ? assignment(item) : {}),
    files: [...files].map(([fileId, name]) => ({ fileId, name: hideCredentials(name || `文件 ${fileId}`) })),
  };
}

export async function fileResponse(fileId, io) {
  const meta = await detail(io, `files/${checkId(fileId, io)}`);
  const url = meta.url && URL.parse(meta.url, origin);
  if (!url || url.origin !== origin) io.fail('Canvas 文件地址无效或文件尚未开放。');
  let response = await request(io, url, 'manual');
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    const location = response.headers.get('location');
    const target = location && URL.parse(location, url);
    if (
      !target ||
      target.protocol !== 'https:' ||
      target.port ||
      target.username ||
      target.password ||
      !(target.origin === origin || /(^|\.)s3\.jcloud\.sjtu\.edu\.cn$/.test(target.hostname))
    ) {
      io.fail('Canvas 文件下载重定向地址无效。');
    }
    // 对象存储的签名 URL 自带凭证，不转发令牌，也不输出该链接。
    response = await io.fetch(target.href, { redirect: 'error' });
  }
  checkResponse(response, io);
  if (!response.body) io.fail('Canvas 文件没有返回内容。');
  return { filename: meta.display_name || meta.filename || `canvas-${fileId}`, response, size: meta.size };
}

async function download({ fileId }, io) {
  const { filename, response, size } = await fileResponse(fileId, io);
  return io.save(filename, response, size);
}

export {
  activeCourse,
  activity,
  assignment,
  assignmentsPath,
  checkId,
  courseId,
  courses,
  download,
  kinds,
  list,
  matches,
  materials,
  origin,
  page,
  paging,
  read,
  validId,
};
