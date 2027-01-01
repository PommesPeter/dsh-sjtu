import { z } from 'zod';
import { ServiceError } from '../runtime.mjs';
import { currentSemester, teachingSemester } from './teaching-site.mjs';
import { querySchedule } from './teaching-cache.mjs';
import { examSchedule } from './teaching-schedule.mjs';
import { personalItems, todoRange } from './todo.mjs';
import { cachedAssignmentsState, search as canvasIndex, status as canvasStatus } from './canvas-cache.mjs';
import { activity } from './canvas-api.mjs';
import jwc from './canvas-jwc.mjs';
import { accountState } from './mail.mjs';
import { exposeResources, mailReferences } from './resources.mjs';

const day = 86_400_000;
const chinaOffset = 8 * 3600_000;
const listNotices = jwc.find((t) => t.name === 'sjtu_jwc_notices');
const input = z.strictObject({
  startDate: z.iso.date().optional(),
  days: z.int().min(1).max(7).default(1),
  semester: teachingSemester.optional(),
  live: z.boolean().default(false),
  includeMail: z.boolean().default(false),
});

export function campusDate(time = Date.now()) {
  return new Date(time + chinaOffset).toISOString().slice(0, 10);
}

export function campusTime(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms + chinaOffset).toISOString().slice(0, 16).replace('T', ' ') : '';
}

export function todoTime(time) {
  if (time?.kind === 'due') return campusTime(time.at);
  if (time?.kind === 'span') return campusTime(time.start) + ' – ' + campusTime(time.end);
  if (time?.kind === 'allDay')
    return time.startDate === time.endDate ? time.startDate : time.startDate + ' – ' + time.endDate;
  return null;
}

export function digestList(items, limit = 30) {
  return { items: items.slice(0, limit), total: items.length, truncated: items.length > limit };
}

export async function mailHeadings(io, filter, withAttachments = false) {
  if (!io.account('mail')) return { ...digestList([]), status: 'not_connected' };
  const folders = accountState(io)?.folders;
  if (!folders?.size) return { ...digestList([]), status: 'not_synced' };
  const items = [];
  const sync = [];
  const seen = new Set();
  for (const snapshot of folders.values()) {
    sync.push({
      folder: snapshot.folder,
      syncedAt: snapshot.syncedAt,
      stale: Boolean(snapshot.refreshFailed),
    });
    for (const item of snapshot.items.values()) {
      if (!filter(item)) continue;
      const key = item.messageId && JSON.stringify([item.messageId, item.date, item.subject]);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      items.push({
        folder: snapshot.folder,
        uidValidity: snapshot.uidValidity,
        uid: item.uid,
        subject: item.subject,
        date: item.date,
        seen: item.seen,
        flagged: item.flagged,
        ...(withAttachments && {
          attachments: (item.attachmentIndex ?? []).slice(0, 10),
          attachmentCount: item.attachmentIndex?.length ?? 0,
        }),
      });
    }
  }
  items.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  const list = digestList(items, 10);
  if (io.refs) {
    list.items = list.items.map((row) => mailReferences(row, io));
  }
  return { ...list, status: 'indexed_only', folders: sync, scope: 'synced_headers' };
}

export async function upcomingExams(io, semester, from) {
  const items = [];
  let page = 1;
  do {
    const result = await examSchedule.run({ semester, page }, io);
    for (const row of result.items) {
      // Free text is common. Only compute a countdown for a complete, valid calendar date.
      const parts = row.time?.match(/\b(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})(?!\d)/);
      const date = parts && [parts[1], parts[2].padStart(2, '0'), parts[3].padStart(2, '0')].join('-');
      const remaining =
        date && z.iso.date().safeParse(date).success
          ? Math.round((Date.parse(date + 'T00:00:00+08:00') - from) / day)
          : null;
      if (remaining === null || remaining >= 0) items.push({ ...row, daysUntil: remaining });
    }
    page = result.nextPage;
  } while (page && page <= 10);
  items.sort((a, b) => (a.daysUntil ?? Infinity) - (b.daysUntil ?? Infinity));
  return { items, nextPage: page };
}

function nearDeadlines(items, from, until) {
  return items
    .filter(
      (item) => item.status !== 'done' && Date.parse(item.dueAt) >= from && Date.parse(item.dueAt) < until,
    )
    .map(({ id, title, courseId, courseName, dueAt, status }) => ({
      id,
      title,
      courseId,
      courseName,
      dueAt,
      status,
    }))
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
}

export async function campusBrief(args, io) {
  const parsed = input.safeParse(args);
  if (!parsed.success) io.fail('请核对上海日期、学期和天数（1–7）。');
  const { days, live, includeMail, startDate = campusDate() } = parsed.data;
  const from = Date.parse(startDate + 'T00:00:00+08:00');
  const until = from + days * day;
  const dueUntil = from + 7 * day;
  const semester = parsed.data.semester ?? currentSemester(from);
  const endDate = campusDate(until - 1);
  const warnings = [];
  const result = {
    timezone: 'Asia/Shanghai',
    startDate,
    endDate,
    deadlineEndDate: campusDate(dueUntil - 1),
    semester,
  };
  const actions = {
    timetable: 'sync_schedule',
    assignments: 'refresh_assignments',
    materials: 'refresh_canvas_course',
    live_assignments: 'canvas_assignments',
    exams: 'exam_schedule',
    mail: 'mail_sync',
    notices: 'jwc_notices',
  };
  const warn = (source, reason) =>
    warnings.push({ source, reason, action: reason === 'not_connected' ? '/sjtu login' : actions[source] });
  async function section(name, load) {
    try {
      return await load();
    } catch (error) {
      io.signal?.throwIfAborted();
      warn(name, error instanceof ServiceError ? error.code : 'unavailable');
    }
  }
  const campus = Boolean(io.account('campus'));
  const canvas = Boolean(io.account('canvas'));
  const jobs = [];
  if (campus) {
    jobs.push(
      section('timetable', async () => {
        const data = await querySchedule.run({ semester, startDate, endDate }, io);
        result.timetable = { ...digestList(data.items, 100), ...data.freshness, coverage: data.coverage };
        if (!data.coverage.complete) warn('timetable', data.freshness.syncedAt ? 'partial' : 'not_synced');
        if (data.semesterStart) {
          const week =
            Math.floor((from - Date.parse(data.semesterStart + 'T00:00:00+08:00')) / (7 * day)) + 1;
          if (week > 0 && week <= 30) {
            result.week = week;
            result.endWeek =
              Math.floor((until - 1 - Date.parse(data.semesterStart + 'T00:00:00+08:00')) / (7 * day)) + 1;
          }
        }
      }),
    );
    if (live)
      jobs.push(
        section('exams', async () => {
          const exams = await upcomingExams(io, semester, from);
          result.exams = { ...digestList(exams.items, 10), kind: 'realtime', nextPage: exams.nextPage };
          if (exams.nextPage) warn('exams', 'partial');
        }),
      );
  } else {
    warn('timetable', 'not_connected');
    if (live) warn('exams', 'not_connected');
  }
  jobs.push(
    section('personal', () => {
      const scheduled = [];
      let unscheduled = 0;
      for (const item of personalItems(io)) {
        if (item.status === 'done') continue;
        if (!item.time) {
          unscheduled++;
          continue;
        }
        const [a, b] = todoRange(item.time);
        if (a < until && (item.time.kind === 'due' ? b >= from : b > from))
          scheduled.push({ id: item.id, title: item.title, time: item.time });
      }
      scheduled.sort((a, b) => todoRange(a.time)[0] - todoRange(b.time)[0]);
      result.personal = { ...digestList(scheduled), unscheduled };
    }),
  );
  if (canvas) {
    jobs.push(
      section('assignments', async () => {
        let cached;
        if (live) {
          const online = await section('live_assignments', () =>
            activity(
              {
                startAt: new Date(from).toISOString(),
                endAt: new Date(dueUntil).toISOString(),
              },
              io,
              true,
              {
                all: true,
                archived: new Set(
                  canvasStatus({}, io)
                    .courses.filter((c) => c.archived)
                    .map((c) => c.id),
                ),
              },
            ),
          );
          if (online) {
            const unavailable = online.unavailableCourses;
            if (unavailable.length) warn('live_assignments', 'partial');
            const rows = nearDeadlines(
              online.items.filter((item) => !unavailable.includes(item.courseId)),
              from,
              dueUntil,
            );
            if (unavailable.length) {
              cached = await section('cached_assignments', () => cachedAssignmentsState(io));
              if (cached)
                rows.push(
                  ...nearDeadlines(
                    cached.items.filter((item) => unavailable.includes(item.courseId)),
                    from,
                    dueUntil,
                  ).map((item) => ({ ...item, cached: true })),
                );
            }
            rows.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
            result.assignments = {
              ...digestList(rows),
              kind: 'realtime',
              unavailableCourses: unavailable,
              ...(cached && { cachedAt: cached.syncedAt }),
            };
            return;
          }
        }
        cached = await (io.cachedAssignmentsState?.() ?? cachedAssignmentsState(io));
        if (!cached.syncedAt || cached.error) warn('assignments', cached.syncedAt ? 'partial' : 'not_synced');
        result.assignments = {
          ...digestList(nearDeadlines(cached.items, from, dueUntil)),
          kind: 'cached',
          syncedAt: cached.syncedAt,
          failedCourses: cached.failedCourses,
        };
      }),
    );
    jobs.push(
      section('materials', async () => {
        const indexed = canvasIndex({ kind: 'file', activeOnly: true }, io, true);
        const files = indexed.items.filter((r) => !r.submissionFor);
        const undated = files.filter((r) => !r.updatedAt).length;
        const records = files
          .filter((r) => Date.parse(r.updatedAt) >= from - 6 * day && Date.parse(r.updatedAt) < from + day)
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        const latest = digestList(records, 10);
        if (io.refs) latest.items = (await exposeResources('search_canvas_sources', {}, latest, io)).items;
        result.materials = {
          ...latest,
          kind: 'indexed_only',
          undated,
          complete: indexed.coverage.complete && !undated,
          since: campusDate(from - 6 * day),
          through: startDate,
        };
        if (!indexed.coverage.complete)
          warn('materials', indexed.courses.some((c) => c.contentSyncedAt) ? 'partial' : 'not_synced');
        else if (undated) warn('materials', 'undated');
      }),
    );
  } else {
    warn('assignments', 'not_connected');
    warn('materials', 'not_connected');
  }
  if (includeMail)
    jobs.push(
      section('mail', async () => {
        result.mail = await mailHeadings(io, (r) => r.flagged || !r.seen);
        if (result.mail.status !== 'indexed_only') warn('mail', result.mail.status);
        else if (result.mail.folders.some((x) => x.stale)) warn('mail', 'partial');
      }),
    );
  if (live)
    jobs.push(
      section('notices', async () => {
        const notices = await listNotices.run({}, io);
        result.notices = {
          ...digestList(
            notices.items.map(({ title, date, url }) => ({ title, date, url })),
            5,
          ),
          kind: 'latest_page',
        };
      }),
    );
  await Promise.all(jobs);
  io.signal?.throwIfAborted();
  io.checkBinding?.();
  for (const source of ['timetable', 'personal', 'assignments', 'materials', 'exams', 'mail', 'notices'])
    if (result[source]?.truncated) warn(source, 'truncated');
  result.coverage = { scope: 'brief', complete: !warnings.length, warnings };
  return result;
}
