import { randomUUID } from 'node:crypto';
import { load } from 'cheerio/slim';
import {
  authError,
  canvasContent,
  detail,
  list,
  materialSection,
  origin,
  validId,
  validPage,
} from './canvas-api.mjs';
import { assignmentContent, visibleAssignment } from './canvas-requirements.mjs';
import { fileStamp } from './canvas-version.mjs';
import { hideCredentials } from './canvas-text.mjs';
import { searchText } from './document-reader.mjs';
import { parseDocument } from './resource-files.mjs';
import { canvas } from './resources.mjs';

const sources = ['assignments', 'rubrics', 'syllabus', 'announcements', 'pages', 'documents'];
const maxEntries = 2000;
const ttl = 5 * 60_000;
const titleOf = (value) => hideCredentials(String(value ?? '')).slice(0, 180);
const courseUrl = (courseId) => origin + '/courses/' + courseId;

// Only expand an explicit count next to 次. Never interpret a user's query as a regex.
export function coursePattern(query) {
  const space = String.raw`\s{0,8}`;
  const phrase = (s) => Array.from(s, (c) => RegExp.escape(c)).join(space);
  const compact = query.replace(/\s+/gu, '').replace(/[０-９]/g, (c) => c.normalize('NFKC'));
  const digits = '零一二三四五六七八九';
  const count = compact.match(/^(\d|[一二三四五六七八九])次(\p{Script=Han}{1,12})$/u);
  const reverse = compact.match(/^(\p{Script=Han}{1,12}?)(\d|[一二三四五六七八九])次$/u);
  if (count || reverse) {
    const value = count?.[1] ?? reverse[2];
    const n = /\d/.test(value) ? Number(value) : digits.indexOf(value);
    const action = phrase(count?.[2] ?? reverse[1]);
    const times = '[' + n + digits[n] + String.fromCharCode(0xff10 + n) + ']' + space + '次';
    return new RegExp(
      '(?<![0-9０-９零〇一二三四五六七八九十百千万])' + times + space + action + '|' + action + space + times,
      'giu',
    );
  }
  if (/^\p{Script=Han}{2,32}$/u.test(compact)) return new RegExp(phrase(compact), 'giu');
  return new RegExp(RegExp.escape(query), 'giu');
}

function scope(args, io) {
  const query = args.query?.trim();
  if (!query || query.length > 128) io.fail('请填写 1–128 字的课程正文关键词。');
  const ids = args.courseIds ?? [args.courseId];
  if (
    (args.courseIds !== undefined && args.courseId !== undefined) ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 5 ||
    !ids.every(validId)
  )
    io.fail('请明确指定 courseId 或 1–5 个 courseIds。');
  const selected = args.sources ?? sources;
  if (!Array.isArray(selected) || !selected.length || !selected.every((s) => sources.includes(s)))
    io.fail('请指定有效的非空检索范围。');
  return { query, courseIds: [...new Set(ids)], sources: [...new Set(selected)] };
}

function start(input) {
  const { courseIds, sources } = input;
  const sections = new Set(sources);
  if (sections.has('rubrics')) sections.add('assignments');
  if (sections.has('documents')) sections.add('assignments');
  if (sections.has('pages') || sections.has('documents')) sections.add('modules');
  const discovery = [];
  for (const section of ['syllabus', 'assignments', 'announcements', 'pages', 'documents', 'modules']) {
    if (sections.has(section)) for (const courseId of courseIds) discovery.push({ section, courseId });
  }
  const counts = Object.fromEntries(sources.map((s) => [s, { checked: 0, matched: 0 }]));
  return {
    discovery,
    counts,
    seen: new Set(),
    pages: [],
    documents: [],
    results: [],
    gaps: 0,
    truncated: false,
  };
}

function collect(state, input, pattern, io) {
  const wants = (source) => input.sources.includes(source);
  const gap = (info, reason, extra) => {
    state.gaps++;
    if (state.results.length < maxEntries) state.results.push({ ...info, reason, ...extra });
    else state.truncated = true;
  };
  function enqueue(job) {
    if (!wants(job.source)) return;
    const key = JSON.stringify([job.courseId, job.source, job.id]);
    if (state.seen.has(key)) return;
    if (state.seen.size >= maxEntries) {
      state.truncated = true;
      return;
    }
    state.seen.add(key);
    (job.source === 'documents' ? state.documents : state.pages).push(job);
  }
  function linked(courseId, files) {
    if (!wants('documents')) return;
    for (const file of files) {
      enqueue({
        courseId,
        id: file.fileId,
        source: 'documents',
        title: titleOf(file.name),
        ...fileStamp(file),
      });
    }
  }
  function match(info, data) {
    if (!wants(info.source)) return;
    const { total, items, pagesWithoutText, pagesWithoutTextCount } = searchText(
      data,
      { query: input.query, limit: 3 },
      io,
      pattern,
    );
    const stats = state.counts[info.source];
    stats.checked++;
    if (total) {
      stats.matched++;
      if (state.results.length < maxEntries)
        state.results.push({
          ...info,
          total,
          hits: items.map((hit) => ({ ...hit, excerpt: hideCredentials(hit.excerpt) })),
        });
      else state.truncated = true;
    }
    if (pagesWithoutTextCount) gap(info, 'pages_without_text', { pagesWithoutText, pagesWithoutTextCount });
  }
  return { wants, gap, enqueue, linked, match };
}

async function discover({ section, courseId }, out, io) {
  const base = 'courses/' + courseId;
  const url = courseUrl(courseId);
  const unavailable = () => out.gap({ courseId, section }, 'unavailable');
  const visible = (row) =>
    row.published !== false && !row.locked_for_user && (row.course_id == null || row.course_id === courseId);
  if (section === 'syllabus') {
    const row = await detail(io, base + '?include[]=syllabus_body');
    if (row.id !== courseId || row.syllabus_body === undefined) return unavailable();
    const data = canvasContent(load(row.syllabus_body ?? ''), courseId);
    out.match(
      { courseId, source: section, title: titleOf(row.name), url: url + '/assignments/syllabus' },
      data,
    );
    out.linked(courseId, data.files);
    return;
  }
  if (section === 'modules') {
    const failed = [];
    const rows = await materialSection(io, courseId, section, {}, failed);
    if (failed.length) unavailable();
    for (const row of rows) {
      if (row.kind === 'file' || row.kind === 'page')
        out.enqueue({
          courseId,
          id: row.id,
          title: titleOf(row.title),
          source: row.kind === 'page' ? 'pages' : 'documents',
        });
    }
    return;
  }
  const paths = {
    assignments: 'assignments?override_assignment_dates=true',
    announcements: 'discussion_topics?only_announcements=true',
    pages: 'pages',
    documents: 'files',
  };
  const rows = await list(io, base + '/' + paths[section], unavailable, io.signal, maxEntries + 1);
  if (rows.length > maxEntries) out.gap({ courseId, section }, 'listing_limit');
  for (const row of rows.slice(0, maxEntries)) {
    if (section === 'assignments') {
      if (!visibleAssignment(row, courseId)) {
        out.gap({ courseId, section }, 'not_visible');
        continue;
      }
      const { text, title, url, files, rubric } = assignmentContent(row);
      const meta = { courseId, title: titleOf(title), url, assignmentId: row.id };
      out.match({ ...meta, source: 'assignments' }, { text });
      if (out.wants('rubrics') && rubric.length) {
        const fields = rubric
          .flatMap((item) => [item, ...item.ratings])
          .flatMap((item) => [item.title, item.detail]);
        out.match({ ...meta, source: 'rubrics' }, { text: fields.filter(Boolean).join('\n') });
      } else if (out.wants('rubrics') && row.rubric_settings && !Array.isArray(row.rubric)) {
        out.gap({ ...meta, source: 'rubrics' }, 'rubric_unavailable');
      }
      out.linked(courseId, files);
      continue;
    }
    if (!visible(row) || !(section === 'pages' ? validPage(row.url) : validId(row.id))) {
      out.gap({ courseId, section }, 'not_visible');
      continue;
    }
    const title = titleOf(row.title || row.display_name || row.filename);
    if (section === 'announcements' && typeof row.message === 'string') {
      const data = canvasContent(load(row.message), courseId, row.attachments);
      out.match({ courseId, source: section, title, url: url + '/discussion_topics/' + row.id }, data);
      out.linked(courseId, data.files);
    } else {
      out.enqueue({
        courseId,
        source: section,
        title,
        id: section === 'pages' ? row.url : row.id,
        ...fileStamp(row),
      });
    }
  }
}

async function inspect(job, out, io) {
  const { courseId, source, id, title } = job;
  const info = { courseId, source, title };
  if (source === 'documents') {
    info.url = courseUrl(courseId) + '/files/' + id;
    const ref = io.refs.issue(canvas({ ...job, kind: 'file' }, courseId, true));
    job.ref = ref;
    job.url = info.url;
    info.ref = ref;
    if (job.bytes > 32 * 1024 ** 2) return out.gap(info, 'SJTU_RESOURCE_TOO_LARGE');
    const data = await io.refs.read(ref, false, (request) =>
      parseDocument(request.refs.resolve(ref, true), request),
    );
    out.match({ ...info, title: titleOf(data.title) }, data);
    return;
  }
  const path = (source === 'pages' ? 'pages/' : 'discussion_topics/') + encodeURIComponent(id);
  const row = await detail(io, 'courses/' + courseId + '/' + path);
  if (
    row.published === false ||
    row.locked_for_user ||
    (row.course_id != null && row.course_id !== courseId) ||
    (source === 'pages' ? row.url !== id : row.id !== id)
  )
    return out.gap(info, 'not_visible');
  const raw = source === 'pages' ? row.body : row.message;
  if (typeof raw !== 'string') return out.gap(info, 'body_unavailable');
  const data = canvasContent(load(raw), courseId, row.attachments);
  out.match({ ...info, url: courseUrl(courseId) + '/' + path }, data);
  out.linked(courseId, data.files);
}

async function run(args, io) {
  const input = scope(args, io);
  const { batchSize = 12, cursor } = args;
  if (!validId(batchSize) || batchSize > 24) io.fail('batchSize 应为 1–24 的整数。');
  const owner = io.refs.owner('canvas');
  if (!owner) io.fail('请先通过 /sjtu login 连接 Canvas。');
  const cache = io.courseSearches;
  for (const [key, row] of cache) if (row.expires <= Date.now() || row.owner !== owner) cache.delete(key);
  const signature = JSON.stringify(input);
  const previous = cache.get(cursor);
  if (cursor !== undefined && previous?.signature !== signature)
    io.fail('课程检索游标已过期或条件不符，请从第一批重新查询。', 'SJTU_SEARCH_EXPIRED');
  // A cancelled attempt leaves its cursor retryable. Never cache raw HTML or file buffers.
  const state = previous ? structuredClone(previous.state) : start(input);
  const out = collect(state, input, coursePattern(input.query), io);
  const deadline = Date.now() + 20000;
  let processed = 0;
  while (processed < batchSize && state.results.length < 12 && Date.now() < deadline) {
    const queue = state.discovery.length
      ? state.discovery
      : state.pages.length
        ? state.pages
        : state.documents;
    if (!queue.length) break;
    const jobs = queue.splice(0, Math.min(queue === state.discovery ? 1 : 2, batchSize - processed));
    processed += jobs.length;
    const group = new AbortController();
    await Promise.all(
      jobs.map(async (job) => {
        io.checkBinding?.();
        const timer = AbortSignal.timeout(15000);
        const request = io.refs.sharedIO(AbortSignal.any([io.signal, timer, group.signal]));
        try {
          if (job.section) await discover(job, out, request);
          else await inspect(job, out, request);
        } catch (error) {
          io.signal.throwIfAborted();
          io.checkBinding?.();
          if (error.message === authError || error.code === 'SJTU_REFERENCE_EXPIRED') throw error;
          const reason = timer.aborted
            ? 'timeout'
            : /^SJTU_(DOCUMENT_[A-Z_]+|FILE_LOCKED|RESOURCE_CHANGED|RESOURCE_TOO_LARGE|STALE_REQUEST)$/.test(
                  error.code,
                )
              ? error.code
              : 'unavailable';
          out.gap(job, reason);
        }
      }),
    ).catch((error) => {
      group.abort(error);
      throw error;
    });
  }
  io.signal.throwIfAborted();
  io.checkBinding?.();
  if (previous && cache.get(cursor) !== previous)
    io.fail('游标已使用，请勿并行续查。', 'SJTU_SEARCH_EXPIRED');
  const records = state.results.splice(0, 12);
  const pending = state.discovery.length + state.pages.length + state.documents.length;
  const nextCursor = pending || state.results.length ? randomUUID() : null;
  if (previous) cache.delete(cursor);
  if (nextCursor) {
    cache.set(nextCursor, { owner, signature, state, expires: Date.now() + ttl });
    if (cache.size > 6) cache.delete(cache.keys().next().value);
  }
  return {
    ...input,
    items: records.filter((r) => !r.reason),
    unavailable: records.filter((r) => r.reason),
    coverage: {
      complete: !nextCursor && !state.gaps && !state.truncated,
      counts: state.counts,
      gaps: state.gaps,
      pending,
      buffered: state.results.length,
      truncated: state.truncated,
    },
    nextCursor,
  };
}

export default {
  name: 'sjtu_search_course_content',
  description:
    '在指定 Canvas 课程中分批搜课件全文、作业、评分量规、大纲、公告和页面。返回原文、页码和未覆盖范围。保持检索条件，用 nextCursor 续查。',
  parameters: {
    courseId: { type: 'integer', description: '单门课程数字 ID，与 courseIds 二选一' },
    courseIds: { type: 'array', items: { type: 'integer' }, description: '明确指定的 1–5 门 Canvas 课程 ID' },
    query: { type: 'string', required: true, description: '课程正文关键词，1–128 字，如 5次提问' },
    sources: {
      type: 'array',
      items: { type: 'string', enum: sources },
      description: '限定检索来源，默认全部六类',
    },
    batchSize: { type: 'integer', description: '每批最多处理的列表、页面和文件任务数，默认 12，最大 24' },
    cursor: { type: 'string', description: '续查时传上一批的 nextCursor，保持课程、关键词和来源不变' },
  },
  run,
};
