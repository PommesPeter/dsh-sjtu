// Course discovery, recording and transcript protocol adapted from Dela's sjtu/classroom.
import { z } from 'zod';
import { startSharedTask } from '../runtime.mjs';
import { exportDirectory, tool } from './teaching-site.mjs';

const api = 'https://v.sjtu.edu.cn/jy-application-resourcemanage';
const headers = { Accept: 'application/json', Referer: `${api}-ui/` };
const loginError = '课堂视频暂时无法使用校园单点登录，请检查课程权限或重新验证 jAccount。';
const formatError = '交大视频返回的数据格式有变，请在官网核对。';
const id = z.int().positive();
const remoteId = z.coerce.number().int().positive();
const paging = { offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(100).default(30) };
const order = { 'page.orders[0].asc': 'false', 'page.orders[0].field': 'courBeginTime' };

const LOGIN_TTL_MS = 60_000;
const COURSES_TTL_MS = 300_000;
const VIDEOS_TTL_MS = 120_000;
const TRANSCRIPT_TTL_MS = 300_000;
const MAX_TRANSCRIPT_BYTES = 1024 * 1024;
const MAX_TRANSCRIPT_ENTRIES = 8;
const MAX_PAGES = 50;
const MAX_RECORDS = 10_000;

function emptyClassroomState(scopeKey) {
  return {
    scopeKey,
    controller: new AbortController(),
    verifiedUntil: 0,
    courses: null,
    coursesInflight: null,
    videos: new Map(),
    videosInflight: new Map(),
    transcripts: new Map(),
    transcriptsInflight: new Map(),
  };
}

function scopeKeyOf(io) {
  const campusId = io.account?.('campus') ?? '__default__';
  const canvasId = io.account?.('canvas') ?? '';
  return `${campusId}\0${canvasId}`;
}

export function createClassroomCache() {
  let state = emptyClassroomState(null);
  return {
    scope(io) {
      const scopeKey = scopeKeyOf(io);
      if (state.scopeKey !== scopeKey) {
        state.controller.abort();
        state = emptyClassroomState(scopeKey);
      }
      return state;
    },
    isCurrent(target) {
      return Boolean(target) && state === target && !target.controller.signal.aborted;
    },
    clear() {
      state.controller.abort();
      state = emptyClassroomState(null);
    },
  };
}

function cacheState(io) {
  return io.classroomCache ? io.classroomCache.scope(io) : null;
}

function isCurrentState(io, target) {
  if (!target) return true;
  if (io.signal?.aborted || target.controller.signal.aborted) return false;
  if (typeof io.classroomCache?.isCurrent === 'function') {
    return io.classroomCache.isCurrent(target) && target.scopeKey === scopeKeyOf(io);
  }
  return true;
}

function assertCurrent(io, originState) {
  io.signal?.throwIfAborted();
  if (originState && !isCurrentState(io, originState)) {
    originState.controller.signal.throwIfAborted();
    throw new DOMException('Aborted', 'AbortError');
  }
}

function parse(io, schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) io.fail(formatError);
  return result.data;
}

async function request(io, path, originState) {
  const state = originState !== undefined ? originState : cacheState(io);
  assertCurrent(io, state);
  const response = await io.campus(api + path, {
    headers,
    ...(io.signal ? { signal: io.signal } : {}),
  });
  const resetVerified = () => {
    if (state && isCurrentState(io, state)) {
      state.verifiedUntil = 0;
    }
  };
  if (io.signal?.aborted || (state && !isCurrentState(io, state))) {
    await response.body?.cancel().catch(() => {});
    assertCurrent(io, state);
  }
  if (!response.ok) {
    await response.body?.cancel();
    // The identity endpoint also uses HTTP 500 for expired sessions.
    if (
      [301, 302, 303, 307, 308, 401, 403].includes(response.status) ||
      (path === '/authority/me' && response.status === 500)
    ) {
      resetVerified();
      io.fail(loginError);
    }
    io.fail('交大视频请求失败，请稍后再试。');
  }
  const payload = await response.json().catch(() => {
    assertCurrent(io, state);
    resetVerified();
    io.fail(loginError);
  });
  assertCurrent(io, state);
  if (!payload || typeof payload !== 'object') io.fail(formatError);
  if ([401, 403].includes(payload.status) || String(payload.code) === '-1') {
    resetVerified();
    io.fail(loginError);
  }
  // The transcript endpoint signals a missing transcript with dataOk:false and data:null.
  if (
    path.startsWith('/v1/course/ai/translate/') &&
    payload.code === null &&
    payload.status === 200 &&
    payload.ok === true &&
    payload.data === null
  )
    return payload;
  if (
    payload.ok === false ||
    payload.dataOk === false ||
    (typeof payload.status === 'number' && payload.status !== 200)
  ) {
    io.fail('交大视频接口请求失败，请检查录像权限。');
  }
  return payload;
}

export async function checkLogin(io, { force = false, originState } = {}) {
  const state = originState !== undefined ? originState : cacheState(io);
  if (!force && state && isCurrentState(io, state) && Date.now() < state.verifiedUntil) return;
  const identity = await request(io, '/authority/me', state);
  assertCurrent(io, state);
  if (String(identity.code) !== '0' || !identity.result?.user) {
    if (state && isCurrentState(io, state)) state.verifiedUntil = 0;
    io.fail(loginError);
  }
  if (state && isCurrentState(io, state)) {
    state.verifiedUntil = Date.now() + LOGIN_TTL_MS;
  }
}

function validatePageData(io, payload, page) {
  const data = payload.result ?? payload.data;
  // A successful empty response can have records:null. Reject partial and inconsistent pages.
  if (
    page === 1 &&
    payload.ok === true &&
    payload.dataOk === true &&
    data?.records === null &&
    data.rowCount === 0 &&
    data.pageCount === 0
  )
    return { empty: true, records: [], pageCount: 0, rowCount: 0 };
  if (
    !Array.isArray(data?.records) ||
    (data.pageCount !== undefined && (!Number.isSafeInteger(data.pageCount) || data.pageCount < 0)) ||
    (data.rowCount !== undefined && (!Number.isSafeInteger(data.rowCount) || data.rowCount < 0))
  )
    io.fail(formatError);
  if (data.rowCount !== undefined && (data.rowCount > MAX_RECORDS || (data.rowCount === 0 && data.records.length > 0))) {
    io.fail(formatError);
  }
  return { empty: false, records: data.records, pageCount: data.pageCount, rowCount: data.rowCount };
}

async function allPages(io, path, filters, { parallel = false, originState } = {}) {
  const fetchPage = async (page) => {
    const query = new URLSearchParams({
      ...filters,
      'page.pageIndex': String(page),
      'page.pageSize': '1000',
    });
    const payload = await request(io, `/v1/${path}?${query}`, originState);
    assertCurrent(io, originState);
    return validatePageData(io, payload, page);
  };
  const pageSignature = (records) =>
    JSON.stringify(
      records.map((r) => [
        r?.id ?? null,
        r?.teclId ?? null,
        r?.courBeginTime ?? null,
        r?.acteId ?? null,
        r?.subjCode ?? null,
        r?.subjName ?? null,
      ]),
    );
  const first = await fetchPage(1);
  if (first.empty) return [];
  if (first.pageCount !== undefined && first.pageCount > MAX_PAGES) io.fail(formatError);
  if (first.records.length > MAX_RECORDS) io.fail(formatError);
  if (first.pageCount === undefined ? first.records.length < 1000 : 1 >= first.pageCount) {
    if (first.rowCount !== undefined && first.records.length !== first.rowCount) io.fail(formatError);
    return [...first.records];
  }
  if (!first.records.length) io.fail(formatError);
  const seenPages = new Set([pageSignature(first.records)]);
  if (parallel && first.pageCount !== undefined && first.pageCount > 1) {
    const pages = new Array(first.pageCount - 1);
    const totalRemaining = first.pageCount - 1;
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= totalRemaining) return;
        const pageNum = index + 2;
        const res = await fetchPage(pageNum);
        if (!res.records.length) io.fail(formatError);
        if (res.pageCount !== undefined && res.pageCount !== first.pageCount) io.fail(formatError);
        if (first.rowCount !== undefined && res.rowCount !== undefined && res.rowCount !== first.rowCount) {
          io.fail(formatError);
        }
        const sig = pageSignature(res.records);
        if (seenPages.has(sig)) io.fail(formatError);
        seenPages.add(sig);
        pages[index] = res.records;
      }
    };
    const concurrency = Math.min(4, totalRemaining);
    await Promise.all(Array.from({ length: concurrency }, worker));
    const combined = [...first.records, ...pages.flat()];
    if (combined.length > MAX_RECORDS) io.fail(formatError);
    if (first.rowCount !== undefined && combined.length !== first.rowCount) io.fail(formatError);
    return combined;
  }
  const records = [...first.records];
  for (let page = 2; ; page++) {
    if (page > MAX_PAGES) io.fail(formatError);
    const res = await fetchPage(page);
    if (first.pageCount !== undefined && res.pageCount !== undefined && res.pageCount !== first.pageCount) {
      io.fail(formatError);
    }
    if (first.rowCount !== undefined && res.rowCount !== undefined && res.rowCount !== first.rowCount) {
      io.fail(formatError);
    }
    const sig = pageSignature(res.records);
    if (res.records.length && seenPages.has(sig)) io.fail(formatError);
    seenPages.add(sig);
    records.push(...res.records);
    if (records.length > MAX_RECORDS) io.fail(formatError);
    if (res.pageCount === undefined ? res.records.length < 1000 : page >= res.pageCount) {
      if (first.rowCount !== undefined && records.length !== first.rowCount) io.fail(formatError);
      return records;
    }
    if (!res.records.length) io.fail(formatError);
  }
}

// The classroom API uses epoch milliseconds for terms, but Shanghai calendar days for queries.
const campusDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const termId = z.union([id, z.string().regex(/^\d+$/).pipe(remoteId)]);
const termDate = z.int().nonnegative().pipe(z.coerce.date());
const termSchema = z
  .object({
    id: termId,
    currentTerm: z.boolean().optional(),
    acteBeginDate: termDate,
    acteEndDate: termDate,
  })
  .refine((term) => term.acteBeginDate <= term.acteEndDate)
  .transform((term) => ({
    id: term.id,
    begin: campusDay.format(term.acteBeginDate),
    end: campusDay.format(term.acteEndDate),
  }));
const termList = z.array(termSchema);

function selectTerm(io, payload, today) {
  const terms = Array.isArray(payload) ? payload : (payload.result ?? payload.data);
  if (!Array.isArray(terms)) io.fail(formatError);
  // A marked term is authoritative. Older entries may not include their calendar dates.
  const marked = terms.filter((term) => term?.currentTerm === true);
  const candidates = termList.safeParse(marked.length ? marked : terms);
  if (!candidates.success) io.fail('交大视频返回的学期编号或日期无效，请在官网核对。');
  const matches = marked.length
    ? candidates.data
    : candidates.data.filter(({ begin, end }) => begin <= today && today <= end);
  if (matches.length > 1) io.fail('交大视频返回了多个匹配的学期，请在官网核对。');
  return matches[0];
}

const courseSchema = z.object({
  teclId: remoteId.nullable(),
  subjCode: z.string().nullish(),
  subjName: z.string(),
});
const videoSchema = z.object({
  id: remoteId,
  courBeginTime: z.string(),
  courEndTime: z.string(),
  clroName: z.string().nullish(),
  letiNumber: z.union([z.string(), z.number()]).nullish(),
});

async function courses(io) {
  const state = cacheState(io);
  const now = Date.now();
  const today = campusDay.format(now);
  if (state) {
    if (state.courses?.day === today && now < state.courses.expiresAt) {
      return [...state.courses.value];
    }
    const inflight = state.coursesInflight;
    if (inflight?.day === today && !inflight.task.controller.signal.aborted)
      return [...(await inflight.task.join(io.signal))];
  }
  const runLoad = async (reqIO) => {
    await checkLogin(reqIO, { originState: state });
    assertCurrent(reqIO, state);
    const payload = await request(reqIO, '/v1/list/termYear', state);
    assertCurrent(reqIO, state);
    const term = selectTerm(reqIO, payload, today);
    if (!term) return [];

    // Without both dates the server can ignore acteId and return multiple terms.
    const options = { parallel: Boolean(state), originState: state };
    const filters = {
      acteId: String(term.id),
      courBeginTime: `${term.begin} 00:00:00`,
      courEndTime: `${term.end} 23:59:59`,
    };
    const timetable = () => allPages(reqIO, 'myself/curriculum', filters, options);
    const onDemand = () => allPages(reqIO, 'group_subject_vod_list/t-1', order, options);
    const sources = state
      ? await Promise.all([timetable(), onDemand()])
      : [await timetable(), await onDemand()];
    assertCurrent(reqIO, state);

    // Filter both feeds before deduplication so an old section cannot replace a current one.
    const byId = new Map();
    for (const rows of sources) {
      for (const row of rows) {
        if (parse(reqIO, termId, row?.acteId) !== term.id) continue;
        const { teclId, subjCode, subjName } = parse(reqIO, courseSchema, row);
        if (teclId) byId.set(teclId, { id: teclId, code: subjCode ?? '', name: subjName });
      }
    }
    const list = [...byId.values()];
    if (state && isCurrentState(reqIO, state) && campusDay.format(Date.now()) === today) {
      state.courses = { day: today, value: list, expiresAt: Date.now() + COURSES_TTL_MS };
    }
    return list;
  };
  const withTaskSignal = (taskSignal) =>
    typeof io.withSignal === 'function' ? io.withSignal(taskSignal) : { ...io, signal: taskSignal };
  if (state) {
    const task = startSharedTask((taskSignal) => runLoad(withTaskSignal(taskSignal)), state.controller.signal);
    state.coursesInflight = { day: today, task };
    const clear = () => {
      if (state.coursesInflight?.task === task) state.coursesInflight = null;
    };
    task.onSettled(clear);
    return [...(await task.join(io.signal))];
  }
  return [...(await runLoad(io))];
}

async function videos(io, courseId) {
  const state = cacheState(io);
  if (state) {
    const cached = state.videos.get(courseId);
    if (cached && Date.now() < cached.expiresAt) return [...cached.value];
    const inflight = state.videosInflight.get(courseId);
    if (inflight && !inflight.controller.signal.aborted) return [...(await inflight.join(io.signal))];
  }
  const runLoad = async (reqIO) => {
    const records = await allPages(
      reqIO,
      'subject_vod_list_new',
      { teclIds: String(courseId), ...order },
      { parallel: Boolean(state), originState: state },
    );
    assertCurrent(reqIO, state);
    const list = parse(reqIO, z.array(videoSchema), records).map((row) => ({
      id: row.id,
      start: row.courBeginTime,
      end: row.courEndTime,
      room: row.clroName ?? '',
      period: String(row.letiNumber ?? ''),
    }));
    if (state && isCurrentState(reqIO, state)) {
      state.videos.set(courseId, { value: list, expiresAt: Date.now() + VIDEOS_TTL_MS });
    }
    return list;
  };
  const withTaskSignal = (taskSignal) =>
    typeof io.withSignal === 'function' ? io.withSignal(taskSignal) : { ...io, signal: taskSignal };
  if (state) {
    const task = startSharedTask((taskSignal) => runLoad(withTaskSignal(taskSignal)), state.controller.signal);
    state.videosInflight.set(courseId, task);
    const clear = () => {
      if (state.videosInflight.get(courseId) === task) state.videosInflight.delete(courseId);
    };
    task.onSettled(clear);
    return [...(await task.join(io.signal))];
  }
  return [...(await runLoad(io))];
}

function page(items, offset, limit) {
  const end = offset + limit;
  return {
    items: items.slice(offset, end),
    total: items.length,
    nextOffset: end < items.length ? end : null,
  };
}

export const classroomCourses = tool(
  'classroom_courses',
  '列出本人在交大视频当前学期的课表及点播课程，返回教学班 id。',
  z.strictObject({ query: z.string().trim().max(500).default(''), ...paging }),
  async ({ query, offset, limit }, io) => {
    const items = (await courses(io)).filter((item) =>
      `${item.name} ${item.code}`.toLowerCase().includes(query.toLowerCase()),
    );
    return page(items, offset, limit);
  },
);

export const classroomVideos = tool(
  'classroom_videos',
  '查询指定教学班的课堂回放列表和录像 id。',
  z.strictObject({ courseId: id, ...paging }),
  async ({ courseId, offset, limit }, io) => {
    await checkLogin(io);
    return page(await videos(io, courseId), offset, limit);
  },
);

const streamSchema = z.object({
  url: z.string(),
  viewNum: remoteId,
  vodTime: z.coerce.number().nonnegative().nullish(),
});

async function streams(io, videoId) {
  await checkLogin(io);
  const payload = await request(io, `/v1/course_vod_urls_new?courseId=${videoId}`);
  const data = payload.result ?? payload.data;
  const list = parse(io, z.array(streamSchema), data?.courseVodViewList);
  return list.map((row) => {
    const url = URL.parse(row.url);
    if (
      url?.protocol !== 'https:' ||
      url.origin !== 'https://live.sjtu.edu.cn' ||
      url.username ||
      url.password ||
      !url.pathname.toLowerCase().endsWith('.mp4')
    )
      io.fail('交大视频返回了不支持的媒体地址。');
    return { view: row.viewNum, duration: row.vodTime ?? 0, url: url.href };
  });
}

export const classroomStreams = tool(
  'classroom_streams',
  '列出指定课堂录像可用的画面编号及各画面时长（秒）。',
  z.strictObject({ videoId: id }),
  async ({ videoId }, io) => ({
    items: (await streams(io, videoId)).map(({ view, duration }) => ({ view, duration })),
  }),
);

export const downloadVideo = tool(
  'download_classroom_video',
  '按录像 id 和画面编号下载一条完整的课堂回放 MP4。',
  z.strictObject({ videoId: id, view: id }),
  async ({ videoId, view }, io) => {
    // Resolve a fresh signed URL for the selected view; never expose it as tool output.
    const selected = (await streams(io, videoId)).find((item) => item.view === view);
    if (!selected) io.fail('该画面暂不可用，请核对画面列表。');
    const response = await io.fetch(selected.url, { redirect: 'error' });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      io.fail('课堂录像下载失败，请刷新画面列表后重试。');
    }
    const { fileTypeStream } = await import('file-type');
    // Keep the original Response.url so io.save applies the live-site file limit.
    // Cancelling one tee branch may wait for the other branch to finish reading.
    const probe = await fileTypeStream(response.clone().body, { signal: io.signal });
    void probe.cancel().catch(() => {});
    if (probe.fileType?.mime !== 'video/mp4') {
      await response.body.cancel();
      io.fail('交大视频未返回可识别的 MP4 录像。');
    }
    const length = response.headers.get('content-length');
    const expected = length && !response.headers.has('content-encoding') ? Number(length) : undefined;
    return io.save(`${videoId}-画面${view}.mp4`, response, expected);
  },
);

const segment = z
  .object({ bg: z.number().nonnegative(), ed: z.number().nonnegative(), res: z.string() })
  .refine((row) => row.ed >= row.bg);
async function transcript(io, videoId) {
  const state = cacheState(io);
  if (state) {
    const cached = state.transcripts.get(videoId);
    if (cached && Date.now() < cached.expiresAt) {
      // Refresh LRU position.
      state.transcripts.delete(videoId);
      state.transcripts.set(videoId, cached);
      return cached.rows;
    }
    if (cached) state.transcripts.delete(videoId);
    const inflight = state.transcriptsInflight.get(videoId);
    if (inflight && !inflight.controller.signal.aborted) return inflight.join(io.signal);
  }
  const runLoad = async (reqIO) => {
    const payload = await request(reqIO, `/v1/course/ai/translate/${videoId}?useOriginal=true`, state);
    assertCurrent(reqIO, state);
    const data = payload.result ?? payload.data;
    if (data === null && payload.code === null && payload.ok === true && payload.status === 200) return [];
    const rows = parse(reqIO, z.array(segment), data?.afterAssemblyList)
      .filter((row) => row.res.trim())
      .sort((a, b) => a.bg - b.bg);
    if (
      state &&
      isCurrentState(reqIO, state) &&
      rows.length > 0 &&
      Buffer.byteLength(JSON.stringify(rows), 'utf8') <= MAX_TRANSCRIPT_BYTES
    ) {
      state.transcripts.delete(videoId);
      state.transcripts.set(videoId, { rows, expiresAt: Date.now() + TRANSCRIPT_TTL_MS });
      while (state.transcripts.size > MAX_TRANSCRIPT_ENTRIES) {
        state.transcripts.delete(state.transcripts.keys().next().value);
      }
    }
    return rows;
  };
  const withTaskSignal = (taskSignal) =>
    typeof io.withSignal === 'function' ? io.withSignal(taskSignal) : { ...io, signal: taskSignal };
  if (state) {
    const task = startSharedTask((taskSignal) => runLoad(withTaskSignal(taskSignal)), state.controller.signal);
    state.transcriptsInflight.set(videoId, task);
    const clear = () => {
      if (state.transcriptsInflight.get(videoId) === task) state.transcriptsInflight.delete(videoId);
    };
    task.onSettled(clear);
    return task.join(io.signal);
  }
  return runLoad(io);
}

function timestamp(ms) {
  const seconds = Math.floor(ms / 1000);
  const hms = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return (
    hms.map((n) => String(n).padStart(2, '0')).join(':') +
    '.' +
    String(Math.floor(ms % 1000)).padStart(3, '0')
  );
}

function format(rows) {
  return rows.map((row) => `[${timestamp(row.bg)}–${timestamp(row.ed)}] ${row.res.trim()}`).join('\n\n');
}

export const classroomTranscript = tool(
  'classroom_transcript',
  '按秒读取与区间重叠的课堂文稿，默认前五分钟。先用 nextOffset 读完本段，再用 nextStartSeconds 进入下一段。',
  z.strictObject({
    videoId: id,
    startSeconds: z.number().nonnegative().default(0),
    endSeconds: z.number().positive().optional(),
    offset: paging.offset,
    limit: z.int().min(1).max(12000).default(6000),
  }),
  async ({ videoId, startSeconds, endSeconds = startSeconds + 300, offset, limit }, io) => {
    if (endSeconds <= startSeconds) io.fail('结束时间必须大于开始时间。');
    const rows = await transcript(io, videoId);
    const text = format(rows.filter((row) => row.ed > startSeconds * 1000 && row.bg < endSeconds * 1000));
    const chars = Array.from(text);
    return {
      videoId,
      available: rows.length > 0,
      startSeconds,
      endSeconds,
      text: chars.slice(offset, offset + limit).join(''),
      totalCharacters: chars.length,
      nextOffset: offset + limit < chars.length ? offset + limit : null,
      nextStartSeconds: rows.some((row) => row.ed > endSeconds * 1000) ? endSeconds : null,
    };
  },
);

export const downloadTranscripts = tool(
  'download_classroom_transcripts',
  '将当前学期同一教学班的完整课堂文稿逐份导出为带时间戳的 TXT。',
  z.strictObject({
    courseId: id,
    directory: exportDirectory,
    videoIds: z
      .string()
      .trim()
      .regex(/^\d+(?:\s*,\s*\d+){0,99}$/),
  }),
  async ({ courseId, videoIds, directory }, io) => {
    const ids = [...new Set(videoIds.split(',').map(Number))];
    if (!ids.every((n) => id.safeParse(n).success)) io.fail('录像 id 必须是正整数。');
    const course = (await courses(io)).find((item) => item.id === courseId);
    if (!course) io.fail('未找到该教学班，请核对本学期课堂视频课程列表。');
    const list = await videos(io, courseId);
    const selection = ids.map((key) => list.find((item) => item.id === key));
    if (selection.includes(undefined)) io.fail('录像与教学班不匹配，请核对回放列表。');
    const results = [];
    for (const video of selection) {
      io.signal?.throwIfAborted();
      try {
        const rows = await transcript(io, video.id);
        if (!rows.length) {
          results.push({ videoId: video.id, status: 'unavailable' });
          continue;
        }
        const title = `${course.name} · ${video.start} · 第 ${video.period || '?'} 节`;
        const name = `${course.name}-${video.start}`.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 70);
        const body = `${title}\n录像 ID：${video.id}\n\n${format(rows)}\n`;
        const filename = `${name}-${video.id}.txt`;
        const file = new Response(body);
        const saved = directory
          ? await io.exportFile(directory, filename, file)
          : await io.save(filename, file);
        results.push({ videoId: video.id, status: 'saved', ...saved });
      } catch (err) {
        io.signal?.throwIfAborted();
        if (err?.name === 'AbortError') throw err;
        results.push({
          videoId: video.id,
          status: 'failed',
          error: '请检查文稿权限、登录状态、导出目录和同名文件。',
        });
      }
    }
    return { courseId, results };
  },
);
