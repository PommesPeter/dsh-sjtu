import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  assignment,
  assignmentFilter,
  assignmentsPath,
  authError,
  byDue,
  checkId,
  cleanTime,
  courseId,
  courses,
  list,
  matches,
  materialSection,
  origin,
  page,
  paging,
  sections,
  validId,
} from './canvas-api.mjs';
import { hideCredentials } from './canvas-text.mjs';
import { exportSource } from './canvas-export.mjs';
import { changedStamp, fileStamp, olderStamp, refreshSnapshot } from './canvas-version.mjs';

// 每个账号独立保存课程目录、分课资料索引和待办快照。网络请求在事务外完成。
function cache(io, write, work) {
  const owner = io.account('canvas');
  if (!owner) io.fail('尚未配置 Canvas，请在「设置 → 交大账号」或 /sjtu login 中授权。');
  const path = join(io.home, 'canvas.sqlite');
  if (!write && !existsSync(path)) return work(() => null);
  const db = new DatabaseSync(path, { readOnly: !write, timeout: 5000 });
  try {
    if (write)
      db.exec(`CREATE TABLE IF NOT EXISTS snapshots (
      owner TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner, key)
    )`);
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const select = db.prepare('SELECT data FROM snapshots WHERE owner = ? AND key = ?');
    const get = (key) => JSON.parse(select.get(owner, key)?.data ?? 'null');
    const put = (key, data) =>
      db.prepare('INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)').run(owner, key, JSON.stringify(data));
    const result = work(get, put);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

const now = () => new Date().toISOString();
const fresh = (syncedAt) => ({ kind: 'cached', ...(syncedAt ? { syncedAt } : {}) });
const coverage = (scope, warnings) => ({
  scope,
  complete: !warnings.length,
  ...(warnings.length ? { warnings } : {}),
});
const missing = '尚未同步课程目录，请先运行 sjtu_refresh_canvas_courses。';

export function status(_, io) {
  const credentialSaved = !!io.account('canvas');
  const index = credentialSaved ? cache(io, false, (get) => get('courses')) : null;
  return {
    credentialSaved,
    courseListSyncedAt: index?.syncedAt ?? null,
    courses: index?.courses ?? [],
    ...(!index ? { warnings: [credentialSaved ? missing : '尚未配置 Canvas。'] } : {}),
  };
}

async function refreshCourses(io, check) {
  const rows = await courses(io, false, true);
  check();
  io.canvasActivityCache?.clear();
  return cache(io, true, (get, put) => {
    const old = new Map(get('courses')?.courses.map((c) => [c.id, c]));
    const current = rows.map(({ id, name, code, term, archived }) => {
      const previous = old.get(id);
      old.delete(id);
      return {
        id,
        name: hideCredentials(name),
        code: hideCredentials(code),
        term: hideCredentials(term),
        archived,
        contentSyncedAt: previous?.contentSyncedAt ?? null,
        error: previous?.error ?? null,
        ...(previous?.failedSections && { failedSections: previous.failedSections }),
      };
    });
    // 目录不再返回的课程仍保留本地资料及已有引用，重新出现时恢复上游状态。
    for (const course of old.values()) current.push({ ...course, archived: true });
    const syncedAt = now();
    put('courses', { syncedAt, courses: current });
    return { courseListSyncedAt: syncedAt, courses: current, freshness: fresh(syncedAt) };
  });
}

function listCourses(args, io) {
  const paginate = page(args, io);
  const index = cache(io, false, (get) => get('courses'));
  if (!index) io.fail(missing);
  const items = index.courses.filter(
    (c) => (args.includeArchived || !c.archived) && matches(`${c.name} ${c.code} ${c.term}`, args.query),
  );
  return { ...paginate(items), freshness: fresh(index.syncedAt), coverage: coverage('cached_courses', []) };
}

export function sourceRef(courseId, kind, id) {
  if (kind === 'link') return `canvas-module-item:${id}`;
  if (kind === 'file' || kind === 'assignment') return `canvas-${kind}:${id}`;
  return `canvas-${kind}:${courseId}:${id}`;
}

// 只保存标题和定位所需的 ID。文件地址、HTML 和签名参数均按需重新获取。
function source(courseId, row) {
  const { id, title } = row;
  const kind = row.kind === 'announcement' ? 'discussion' : row.kind;
  return {
    ref: { type: 'canvas', id: sourceRef(courseId, kind, id) },
    courseId,
    kind,
    id,
    title,
    ...(kind === 'file' && fileStamp(row)),
    ...(row.kind === 'announcement' && { announcement: true }),
    ...(row.postedAt && { postedAt: cleanTime(row.postedAt) }),
    ...(row.submissionFor && { submissionFor: hideCredentials(row.submissionFor) }),
    dueAt: cleanTime(row.dueAt),
  };
}

function sectionError(io, error) {
  io.signal?.throwIfAborted();
  if (error.message === authError) throw error;
  // 网络异常可能带有请求地址，禁止把原始错误写入数据库。
  return '获取失败，保留已有缓存。';
}

async function refreshCourse({ courseId }, io, check) {
  checkId(courseId, io);
  const find = (index) =>
    index?.courses.find((c) => c.id === courseId) ??
    io.fail('未找到课程，请先运行 sjtu_refresh_canvas_courses。');
  cache(io, false, (get) => find(get('courses')));
  const updates = {};
  const branches = [];
  for (const [key, label] of Object.entries(sections)) {
    let error = null;
    try {
      const items = await materialSection(io, courseId, key);
      const syncedAt = now();
      updates[key] = items.map((row) => ({ ...source(courseId, row), syncedAt }));
    } catch (e) {
      error = sectionError(io, e);
    }
    branches.push({ key, label, ok: !error, error });
  }
  const warnings = branches.filter((b) => !b.ok).map((b) => `${b.label}：${b.error}`);
  check();
  io.canvasActivityCache?.clear();
  const current = new Map();
  const previous = new Set();
  const result = cache(io, true, (get, put) => {
    const index = get('courses');
    const course = find(index);
    const key = `sources:${courseId}`;
    if (Object.keys(updates).length) {
      const old = get(key);
      for (const rows of Object.values(old ?? {})) for (const row of rows) previous.add(row.ref.id);
      const merged = { ...old, ...updates };
      put(key, merged);
      for (const section of Object.keys(sections)) {
        for (const row of merged[section] ?? []) {
          const first = current.get(row.ref.id);
          if (!first || olderStamp(first, row)) current.set(row.ref.id, row);
        }
      }
      course.contentSyncedAt = now();
    }
    course.error = warnings.join('\n') || null;
    course.failedSections = branches.filter((b) => !b.ok).map((b) => b.key);
    put('courses', index);
    return {
      courseId,
      name: course.name,
      contentSyncedAt: course.contentSyncedAt,
      branches,
      complete: !warnings.length,
      ...(warnings.length ? { warnings } : {}),
      freshness: fresh(course.contentSyncedAt),
    };
  });
  // Never evict a whole course on partial failure, or touch downloaded copies on disk.
  io.refs?.invalidate((entry) => {
    if (entry.type !== 'canvas' || entry.source?.courseId !== courseId) return false;
    const row = current.get(entry.id);
    if (!row) return result.complete || previous.has(entry.id);
    return entry.isFile && !olderStamp(row, entry.stamp) && changedStamp(entry.stamp, fileStamp(row));
  });
  return result;
}

function* sources(get, courseId, failed = []) {
  const groups = get(`sources:${courseId}`);
  if (groups)
    for (const key of Object.keys(sections)) {
      if (!failed.includes(key)) yield* groups[key] ?? [];
      else for (const row of groups[key] ?? []) yield { ...row, stale: true };
    }
}

export function search(args, io, all = false) {
  const paginate = page(args, io);
  if (args.courseId !== undefined) checkId(args.courseId, io);
  if (args.kind !== undefined && !['file', 'page', 'assignment', 'discussion', 'link'].includes(args.kind))
    io.fail('资料类型应为 file、page、assignment、discussion 或 link。');
  const recent = new Map(
    io.refs
      ?.recent('canvas')
      .filter((r) => r.type === 'canvas' && r.isFile)
      .map((r) => [r.id, r]),
  );
  return cache(io, false, (get) => {
    const index = get('courses');
    const courses = (index?.courses ?? []).filter(
      (c) => (!args.activeOnly || !c.archived) && (args.courseId === undefined || c.id === args.courseId),
    );
    const warnings = !index ? [missing] : courses.length ? [] : ['未找到课程。'];
    const unique = new Map();
    for (const c of courses) {
      if (c.error || !c.contentSyncedAt) warnings.push(`${c.name}：${c.error || '尚未同步资料。'}`);
      for (let row of sources(get, c.id, c.failedSections)) {
        if (args.kind && row.kind !== args.kind) continue;
        const live = recent.get(row.ref.id);
        if (live && olderStamp(row, live.stamp))
          row = { ...row, title: live.title, ...live.stamp, newerLiveVersion: true };
        const first = unique.get(row.ref.id);
        if (matches(row.title, args.query) && (!first || row.announcement || olderStamp(first, row)))
          unique.set(row.ref.id, {
            ...row,
            courseName: c.name,
            syncedAt: row.syncedAt ?? (row.stale ? null : c.contentSyncedAt),
          });
      }
    }
    return {
      ...(all ? { items: [...unique.values()] } : paginate([...unique.values()])),
      courses,
      freshness: fresh(index?.syncedAt),
      coverage: coverage('cached_titles', warnings),
    };
  });
}

async function link(args, io) {
  const source = cache(io, false, (get) => {
    for (const c of get('courses')?.courses ?? []) {
      for (const row of sources(get, c.id)) if (row.ref.id === args.sourceId) return row;
    }
  });
  if (!source) io.fail('未找到该 Canvas 资料，请从 sjtu_search_canvas_sources 获取 ref.id。');
  return exportSource(source, args, io);
}

function archived(get) {
  return new Set(
    get('courses')
      ?.courses.filter((c) => c.archived)
      .map((c) => c.id),
  );
}

async function refreshAssignments(io, check) {
  const excluded = cache(io, false, archived);
  const remote = await courses(io, true, true);
  const reactivated = new Map();
  const active = remote.filter((c) => {
    if (c.archived) return false;
    if (excluded.has(c.id)) {
      if (!c.explicitActive) return false;
      reactivated.set(c.id, c);
    }
    return true;
  });
  const perCourse = new Array(active.length);
  const failures = [];
  const batchCtrl = new AbortController();
  const batchSignal = io.signal ? AbortSignal.any([io.signal, batchCtrl.signal]) : batchCtrl.signal;
  let nextIndex = 0;
  const concurrency = Math.min(4, active.length);
  const worker = async () => {
    for (;;) {
      const idx = nextIndex++;
      if (idx >= active.length) return;
      batchSignal.throwIfAborted();
      const course = active[idx];
      const courseId = course.id;
      try {
        const rows = await list(io, `courses/${courseId}/${assignmentsPath}`, undefined, batchSignal);
        const batch = new Map();
        for (const a of rows) {
          if (!validId(a.id) || a.published === false) continue;
          const info = assignment(a);
          batch.set(a.id, {
            id: `${courseId}:${a.id}`,
            courseId,
            courseName: hideCredentials(course.name),
            title: hideCredentials(a.name || '未命名作业'),
            status: info.status,
            statusLabel: info.statusLabel,
            dueAt: cleanTime(info.dueAt),
            submittedAt: cleanTime(info.submittedAt),
            url: `${origin}/courses/${courseId}/assignments/${a.id}`,
          });
        }
        perCourse[idx] = [...batch.values()];
      } catch (e) {
        if (batchSignal.aborted || e?.message === authError) {
          batchCtrl.abort(e);
          throw e;
        }
        sectionError(io, e);
        failures.push(courseId);
        perCourse[idx] = [];
      }
    }
  };
  await Promise.all(
    Array.from({ length: concurrency }, () =>
      worker().catch((err) => {
        batchCtrl.abort(err);
        throw err;
      }),
    ),
  );
  check();
  const items = perCourse.flat();
  failures.sort((a, b) => a - b);
  return cache(io, true, (get, put) => {
    if (reactivated.size > 0) {
      const index = get('courses');
      if (index?.courses?.length) {
        let changed = false;
        const updatedCourses = index.courses.map((entry) => {
          const live = reactivated.get(entry.id);
          if (!live) return entry;
          changed = true;
          return {
            ...entry,
            name: live.name ? hideCredentials(live.name) : entry.name,
            code: live.code ? hideCredentials(live.code) : entry.code,
            term: live.term ? hideCredentials(live.term) : entry.term,
            archived: false,
          };
        });
        if (changed) put('courses', { ...index, courses: updatedCourses });
      }
    }
    const error = failures.length ? `课程 ${failures.join('、')} 作业获取失败，保留已有缓存。` : null;
    if (error) {
      for (const item of get('assignments')?.items ?? []) {
        if (failures.includes(item.courseId)) items.push(item);
      }
    }
    const syncedAt = now();
    put('assignments', { syncedAt, error, failedCourses: failures, items: items.sort(byDue) });
    io.canvasActivityCache?.clear();
    return { syncedAt, error, total: items.length };
  });
}

function assignmentCache(io) {
  return cache(io, false, (get) => {
    const state = get('assignments');
    const excluded = archived(get);
    return { ...state, items: (state?.items ?? []).filter((a) => !excluded.has(a.courseId)) };
  });
}

export const CANVAS_CACHE_META = Symbol.for('dsh-sjtu.canvasAssignmentsMeta');

function parseFailedCourses(state) {
  if (Array.isArray(state?.failedCourses)) return state.failedCourses;
  if (typeof state?.error === 'string') {
    const matched = state.error.match(/课程\s*([\d、,\s]+)\s*作业获取失败/);
    if (matched) {
      return matched[1]
        .split(/[、,\s]+/)
        .map(Number)
        .filter((n) => Number.isSafeInteger(n) && n > 0);
    }
  }
  return [];
}

export async function cachedAssignmentsState(io) {
  if (!io.account?.('canvas')) {
    return { configured: false, syncedAt: null, error: null, failedCourses: [], items: [] };
  }
  const state = assignmentCache(io);
  const { items, syncedAt = null, error = null } = state;
  return {
    configured: true,
    syncedAt,
    error,
    failedCourses: parseFailedCourses(state),
    items: items.map(({ id, title, dueAt, status, courseId, courseName }) => ({
      id,
      title,
      dueAt,
      status,
      courseId,
      courseName,
    })),
  };
}

export async function cachedAssignments(io) {
  const state = await cachedAssignmentsState(io);
  const items = state.items;
  Object.defineProperty(items, CANVAS_CACHE_META, {
    value: {
      configured: state.configured,
      syncedAt: state.syncedAt,
      error: state.error,
      failedCourses: state.failedCourses,
    },
    enumerable: false,
  });
  return items;
}

function queryAssignments(args, io) {
  const paginate = page(args, io);
  if (args.courseId !== undefined) checkId(args.courseId, io);
  const include = assignmentFilter(args, io);
  const { items, syncedAt, error } = assignmentCache(io);
  const warnings = !syncedAt ? ['请先运行 sjtu_refresh_assignments。'] : error ? [error] : [];
  return {
    ...paginate(
      items.filter(
        (a) =>
          (args.courseId === undefined || args.courseId === a.courseId) &&
          matches(a.title, args.query) &&
          include(a),
      ),
    ),
    freshness: fresh(syncedAt),
    coverage: coverage('cached_assignments', warnings),
  };
}

const optionalCourse = { type: 'number', description: '课程数字 ID，省略时跨课查询' };
export default [
  {
    name: 'sjtu_get_canvas_status',
    description: '本地查看 Canvas 凭据配置和课程同步状态，不联网验证令牌。',
    parameters: {},
    run: status,
  },
  {
    name: 'sjtu_list_canvas_courses',
    description: '按名称、课程代码或学期检索 Canvas 缓存课程，默认排除已归档课程。',
    parameters: {
      ...paging,
      includeArchived: { type: 'boolean', description: '包含已结束或已从目录移除的课程' },
    },
    run: listCourses,
  },
  {
    name: 'sjtu_search_canvas_sources',
    description: '跨课搜索已同步的 Canvas 资料标题（含归档）。用 ref.id 导出，查看 courses 了解同步范围。',
    parameters: {
      ...paging,
      courseId: optionalCourse,
      kind: { type: 'string', description: 'file、assignment、page、discussion（含公告）或 link' },
    },
    run: search,
  },
  {
    name: 'sjtu_refresh_assignments',
    description: '联网刷新活跃且未归档课程的 Canvas 作业和提交状态，供缓存查询与待办共用。',
    parameters: {},
    run: (_, io) => refreshSnapshot(io, 'assignments', (check) => refreshAssignments(io, check)),
  },
  {
    name: 'sjtu_query_assignments',
    description: '查询缓存的 Canvas 作业，按截止时间升序。用 sjtu_refresh_assignments 刷新。',
    parameters: {
      ...paging,
      courseId: optionalCourse,
      startAt: { type: 'string', description: '截止下界（含），带时区的 ISO 8601 时间' },
      endAt: { type: 'string', description: '截止上界（不含），带时区的 ISO 8601 时间' },
      completed: { type: 'boolean', description: 'true 已完成，false 明确未完成，省略包含待确认状态' },
    },
    run: queryAssignments,
  },
  {
    name: 'sjtu_refresh_canvas_courses',
    description: '联网刷新 Canvas 课程目录；课程资料需按课另行同步。',
    parameters: {},
    run: (_, io) => refreshSnapshot(io, 'courses', (check) => refreshCourses(io, check)),
  },
  {
    name: 'sjtu_refresh_canvas_course',
    description: '按已缓存课程 ID 联网同步资料索引。查看 branches 了解失败分支，失败时保留旧索引。',
    parameters: { courseId },
    run: (args, io) =>
      refreshSnapshot(io, 'sources:' + args.courseId, (check) => refreshCourse(args, io, check)),
  },
  {
    name: 'sjtu_link_canvas_source',
    description: '将 Canvas 文件下载或将页面、作业、讨论和链接导出为 Markdown 到指定本地目录。',
    parameters: {
      directory: { type: 'string', required: true, description: '已有本地目录的绝对路径' },
      sourceId: { type: 'string', required: true, description: 'sjtu_search_canvas_sources 返回的 ref.id' },
      name: { type: 'string', description: '自定义文件名，不含目录，自动补扩展名' },
    },
    run: link,
  },
];
