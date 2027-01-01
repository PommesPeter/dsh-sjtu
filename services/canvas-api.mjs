import { load } from 'cheerio/slim';
import { z } from 'zod';
import { hideCredentials, plainText } from './canvas-text.mjs';
import { fileStamp, changedStamp } from './canvas-version.mjs';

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

async function request(io, url, redirect = 'error', signal) {
  if (url.origin !== origin || url.username || url.password) io.fail('Canvas 地址无效。');
  return io.fetch(url.href, {
    headers: { Authorization: `Bearer ${io.secret('CANVAS_TOKEN')}` },
    redirect,
    ...(signal ? { signal } : {}),
  });
}

export const authError = 'Canvas 令牌已失效或无权访问，请通过 /sjtu login 重新授权或检查 SJTU_CANVAS_TOKEN。';

function checkResponse(response, io) {
  if (response.status === 401) io.fail(authError);
  if (!response.ok) io.fail(`Canvas 请求失败（HTTP ${response.status}）。`);
}

export async function detail(io, path) {
  const response = await request(io, new URL(path, root));
  checkResponse(response, io);
  return response.json();
}

// Canvas 用 Link 提供不透明分页参数；只允许继续同一个接口。
async function list(io, path, onUnavailable, signal, maxRows = Infinity) {
  let url = new URL(path, root);
  url.searchParams.set('per_page', '100');
  const endpoint = url.pathname;
  const seen = new Set();
  const rows = [];
  while (url) {
    signal?.throwIfAborted();
    if (url.pathname !== endpoint || seen.has(url.href) || seen.size >= 100)
      io.fail('Canvas 分页地址无效或过多。');
    seen.add(url.href);
    const response = await request(io, url, 'error', signal);
    if (onUnavailable && [403, 404].includes(response.status)) {
      await response.body?.cancel();
      onUnavailable();
      break;
    }
    checkResponse(response, io);
    const data = await response.json();
    if (!Array.isArray(data)) io.fail('Canvas 返回的列表格式异常。');
    for (const row of data) {
      rows.push(row);
      if (rows.length >= maxRows) return rows;
    }
    const next = response.headers.get('link')?.match(/<([^>]+)>\s*;\s*rel="?next\b/i)?.[1];
    url = next ? new URL(next, url) : null;
  }
  return rows;
}

async function courses(io, active, withArchive = false, signal) {
  const rows = await list(
    io,
    `courses?include[]=term${active ? '&enrollment_state=active' : ''}`,
    undefined,
    signal,
  );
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
        ? (() => {
            const isArchived = c.archived === true || ['completed', 'deleted'].includes(c.workflow_state);
            const explicitActive = !isArchived && (c.archived === false || c.workflow_state === 'available');
            return { archived: isArchived, explicitActive };
          })()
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

export function createCanvasActivityCache({ ttlMs = 30_000, maxEntries = 8, maxItems = 2000 } = {}) {
  let accountId = null;
  let epoch = 0;
  const entries = new Map();
  const latestTokens = new Map();
  function clear() {
    epoch += 1;
    entries.clear();
    latestTokens.clear();
    accountId = null;
  }
  function ensureAccount(nextAccount) {
    if (accountId !== nextAccount) {
      epoch += 1;
      entries.clear();
      latestTokens.clear();
      accountId = nextAccount;
    }
  }
  return {
    clear,
    begin(owner, key) {
      if (!owner) return null;
      ensureAccount(owner);
      // Drop any stale entry immediately so a failed/aborted fresh fetch never leaves old pages.
      entries.delete(key);
      const token = Symbol('canvas-activity');
      latestTokens.set(key, token);
      return { epoch, owner, key, token };
    },
    get(owner, key) {
      if (!owner) return null;
      ensureAccount(owner);
      const hit = entries.get(key);
      if (!hit) return null;
      if (Date.now() >= hit.expiresAt) {
        entries.delete(key);
        return null;
      }
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    },
    get pendingSize() {
      return latestTokens.size;
    },
    isCurrent(ticket) {
      return (
        ticket?.epoch === epoch && accountId === ticket.owner && latestTokens.get(ticket.key) === ticket.token
      );
    },
    release(ticket) {
      if (!ticket?.owner) return;
      if (epoch !== ticket.epoch || accountId !== ticket.owner) return;
      if (latestTokens.get(ticket.key) === ticket.token) {
        latestTokens.delete(ticket.key);
      }
    },
    commit(ticket, value) {
      if (!ticket?.owner) return false;
      if (epoch !== ticket.epoch || accountId !== ticket.owner) return false;
      if (latestTokens.get(ticket.key) !== ticket.token) return false;
      latestTokens.delete(ticket.key);
      if (value.unavailableCourses?.length > 0 || value.unavailable?.length > 0) return false;
      if (value.items.length > maxItems) return false;
      if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 512 * 1024) return false;
      entries.delete(ticket.key);
      entries.set(ticket.key, { ...value, expiresAt: Date.now() + ttlMs });
      while (entries.size > maxEntries) {
        entries.delete(entries.keys().next().value);
      }
      return true;
    },
  };
}

async function activity(args, io, isAssignment, { all = false, archived } = {}) {
  const paginate = page(args, io);
  const include = assignmentFilter(args, io);
  const singleCourse = args.courseId === undefined ? null : checkId(args.courseId, io);
  const offset = args.offset ?? 0;
  const owner = io.account?.('canvas') ?? null;
  const filterKey = JSON.stringify([
    isAssignment ? 'a' : 'n',
    singleCourse ?? '',
    args.query ?? '',
    args.completed ?? '',
    args.startAt ?? '',
    args.endAt ?? '',
    args.unreadOnly ?? '',
  ]);
  const cache = all ? undefined : io.canvasActivityCache;
  const cached = offset > 0 && cache?.get(owner, filterKey);
  if (cached) {
    return { ...paginate(cached.items), unavailableCourses: [...cached.unavailableCourses] };
  }
  const ticket = cache?.begin(owner, filterKey);
  try {
    const selected =
      singleCourse !== null
        ? [{ id: singleCourse }]
        : (await courses(io, true, !!archived)).filter(
            (c) => !archived || (!c.archived && (c.explicitActive || !archived.has(c.id))),
          );
    const batchCtrl = new AbortController();
    const batchSignal = io.signal ? AbortSignal.any([io.signal, batchCtrl.signal]) : batchCtrl.signal;
    const perCourse = new Array(selected.length);
    const unavailable = [];
    let nextIndex = 0;
    const concurrency = Math.min(4, selected.length);
    const worker = async () => {
      for (;;) {
        const idx = nextIndex++;
        if (idx >= selected.length) return;
        batchSignal.throwIfAborted();
        const course = selected[idx];
        const path = `courses/${course.id}/${isAssignment ? assignmentsPath : announcementsPath}`;
        const rows = await list(
          io,
          path,
          singleCourse === null ? () => unavailable.push(course.id) : undefined,
          batchSignal,
        );
        const found = [];
        for (const row of rows) {
          const title = (isAssignment ? row.name : row.title) || '';
          if (!validId(row.id) || row.published === false || !matches(title, args.query)) continue;
          const base = { courseId: course.id, courseName: course.name, id: row.id, title };
          if (isAssignment) {
            const item = assignment(row);
            if (!include(item)) continue;
            found.push({ ...base, ...item, url: `${origin}/courses/${course.id}/assignments/${row.id}` });
          } else {
            if (args.unreadOnly && row.read_state !== 'unread') continue;
            found.push({
              ...base,
              postedAt: row.posted_at || null,
              readState: row.read_state || null,
              url: `${origin}/courses/${course.id}/discussion_topics/${row.id}`,
            });
          }
        }
        perCourse[idx] = found;
      }
    };
    try {
      await Promise.all(
        Array.from({ length: concurrency }, () =>
          worker().catch((err) => {
            batchCtrl.abort(err);
            throw err;
          }),
        ),
      );
    } catch (err) {
      io.signal?.throwIfAborted();
      throw err;
    }
    io.signal?.throwIfAborted();
    const items = perCourse.flat();
    items.sort(
      isAssignment
        ? (a, b) => byDue(a, b) || a.courseId - b.courseId || a.id - b.id
        : (a, b) =>
            Date.parse(b.postedAt || '1970-01-01') - Date.parse(a.postedAt || '1970-01-01') ||
            a.courseId - b.courseId ||
            a.id - b.id,
    );
    const unavailableCourses = [...new Set(unavailable)].sort((a, b) => a - b);
    if (
      ticket &&
      cache &&
      !batchSignal.aborted &&
      unavailableCourses.length === 0 &&
      io.account?.('canvas') === owner
    ) {
      cache.commit(ticket, { items, unavailableCourses });
    }
    return { ...(all ? { items } : paginate(items)), unavailableCourses };
  } finally {
    cache?.release(ticket);
  }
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
        add('file', f.id, f.display_name || f.filename, { submissionFor: a.name, ...fileStamp(f) });
      }
    }
  }
  if (section === 'pages' && want('page')) {
    for (const p of await get('pages')) add('page', p.url, p.title);
  }
  if (section === 'discussions') {
    if (want('discussion'))
      for (const d of await get('discussion_topics'))
        add('discussion', d.id, d.title, { postedAt: d.posted_at });
    if (want('announcement'))
      for (const d of await get(announcementsPath))
        add('announcement', d.id, d.title, { postedAt: d.posted_at });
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
  const cache = io.canvasActivityCache;
  const owner = io.account?.('canvas');
  const key = JSON.stringify(['materials', id, args.kind ?? '', args.query ?? '']);
  const cached = args.offset > 0 && cache?.get(owner, key);
  if (cached) return { courseId: id, ...paginate(cached.items), unavailable: [] };
  const ticket = cache?.begin(owner, key);
  try {
    const result = await collectMaterials(args, io, id);
    io.signal?.throwIfAborted();
    io.checkBinding?.();
    if (ticket && !cache.isCurrent(ticket))
      io.fail('资料列表已刷新，请改用最新结果或重新查询。', 'SJTU_STALE_REQUEST');
    cache?.commit(ticket, result);
    return { courseId: id, ...paginate(result.items), unavailable: result.unavailable };
  } finally {
    cache?.release(ticket);
  }
}

async function collectMaterials(args, io, id) {
  const unavailable = [];
  const found = new Map();
  for (const section of Object.keys(sections)) {
    for (const item of await materialSection(io, id, section, args, unavailable)) {
      const key = `${item.kind}:${item.id}`;
      if (!found.has(key)) found.set(key, item);
      if (item.module) found.get(key).module = item.module;
    }
  }
  return { items: [...found.values()], unavailable };
}

export function validPage(id) {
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

export function canvasContent($, courseId, attachments = [], scoped = true) {
  $('script,style,noscript,template,[hidden],[aria-hidden="true"]').remove();
  const files = new Map();
  for (const file of attachments ?? []) {
    if (validId(file.id) && file.locked_for_user !== true)
      files.set(file.id, { name: file.display_name || file.filename, ...fileStamp(file) });
  }
  for (const a of $('a[href]')) {
    const url = URL.parse($(a).attr('href'), origin);
    if (url?.origin !== origin || url.username || url.password) continue;
    const match = url.pathname.match(/^\/(?:api\/v1\/)?(?:courses\/(\d+)\/)?files\/(\d+)(?:\/|$)/);
    if (!match || (scoped && Number(match[1]) !== courseId)) continue;
    const fileId = Number(match[2]);
    if (validId(fileId) && !files.has(fileId)) files.set(fileId, { name: $(a).text().trim() });
  }
  return {
    text: plainText($, $('body').length ? $('body') : $.root()),
    files: [...files].map(([fileId, { name, ...stamp }]) => ({
      fileId,
      name: hideCredentials(name || `文件 ${fileId}`),
      ...stamp,
    })),
  };
}

async function read({ courseId, kind, id }, io) {
  const { item, $ } = await body({ courseId, kind, id }, io);
  return {
    courseId,
    kind,
    id,
    title: item.title || item.name,
    ...canvasContent($, courseId, item.attachments, false),
    ...(kind === 'assignment' ? assignment(item) : {}),
  };
}

export async function fileResponse(fileId, io, { ref, expected, courseScope, preflight } = {}) {
  const prefix = courseScope === undefined ? '' : 'courses/' + checkId(courseScope, io) + '/';
  const meta = await detail(io, prefix + 'files/' + checkId(fileId, io));
  if (meta.id != null && String(meta.id) !== String(fileId)) io.fail('Canvas 返回了其他文件，请重新查询。');
  if (meta.locked_for_user === true) io.fail('Canvas 文件尚未开放。', 'SJTU_FILE_LOCKED');
  preflight?.(meta);
  if (ref) io.refs.confirmFile(ref, fileStamp(meta));
  if (expected && changedStamp(expected, fileStamp(meta)))
    io.fail('Canvas 文件已更新，请重新同步课程资料。', 'SJTU_RESOURCE_CHANGED');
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
