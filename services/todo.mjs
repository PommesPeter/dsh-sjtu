import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { CANVAS_CACHE_META } from './canvas-cache.mjs';

const colors = ['rose', 'peach', 'sand', 'sage', 'teal', 'blue', 'lilac', 'slate'];
const instant = z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
const timeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('due'), at: instant }),
  z.strictObject({ kind: z.literal('span'), start: instant, end: instant }),
  z.strictObject({ kind: z.literal('allDay'), startDate: z.iso.date(), endDate: z.iso.date() }),
]);
const saveSchema = z.strictObject({
  id: z.uuid().optional(),
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(10000).optional(),
  time: timeSchema.nullable().optional(),
  completed: z.boolean().optional(),
  color: z.enum(colors).optional(),
});
const querySchema = z.strictObject({
  query: z.string().trim().max(500).default(''),
  completed: z.boolean().optional(),
  startAt: instant.optional(),
  endAt: instant.optional(),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(100).default(30),
});

const day = 86400000;
const shanghaiOffset = 8 * 3600000;
const midnight = (date) => Date.parse(`${date}T00:00:00+08:00`);

export function todoRange(time) {
  if (!time) return [Infinity, Infinity];
  if (time.kind === 'span') return [Date.parse(time.start), Date.parse(time.end)];
  if (time.kind === 'allDay') return [midnight(time.startDate), midnight(time.endDate) + day];
  const due = Date.parse(time.at);
  return [due, due];
}

function checkTime(time, io) {
  if (time?.kind === 'span') {
    const [start, end] = todoRange(time);
    const nextMidnight = (Math.floor((start + shanghaiOffset) / day) + 1) * day - shanghaiOffset;
    if (end <= start || end > nextMidnight)
      io.fail('时段结束须晚于开始，最晚可到上海时间次日零点。跨日请用 allDay。');
  }
  if (time?.kind === 'allDay' && time.endDate < time.startDate) io.fail('结束日期不能早于开始日期。');
}

export function personalItems(io) {
  const path = join(io.home, 'todos.sqlite');
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true, timeout: 3000 });
  try {
    return db
      .prepare('SELECT data FROM todos')
      .all()
      .map((row) => JSON.parse(row.data));
  } finally {
    db.close();
  }
}

function writePersonal(io, action) {
  const path = join(io.home, 'todos.sqlite');
  mkdirSync(io.home, { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path, { timeout: 3000 });
  try {
    db.exec('CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    return action(db);
  } finally {
    db.close();
  }
}

function canvasItem({ id, title, dueAt, status, courseId, courseName }) {
  return {
    id: `canvas:${id}`,
    source: 'canvas',
    title,
    notes: '',
    time: dueAt ? { kind: 'due', at: dueAt } : null,
    status,
    group: { id: String(courseId), label: courseName || `课程 ${courseId}` },
  };
}

async function query(args, io) {
  const parsed = querySchema.safeParse(args);
  if (!parsed.success)
    io.fail('请检查关键词（最多 500 字）、含时区的 ISO 8601 时间、非负整数 offset 和 1–100 的整数 limit。');
  const { query, completed, startAt, endAt, offset, limit } = parsed.data;
  const from = startAt ? Date.parse(startAt) : -Infinity;
  const until = endAt ? Date.parse(endAt) : Infinity;
  if (from >= until) io.fail('开始时间须早于结束时间。');
  const keyword = query.toLowerCase();
  const tasks = personalItems(io);
  let canvasState;
  if (io.cachedAssignmentsState) {
    canvasState = await io.cachedAssignmentsState();
  } else {
    const list = (await io.cachedAssignments?.()) ?? [];
    const meta = list?.[CANVAS_CACHE_META];
    canvasState = meta
      ? { ...meta, items: list }
      : { configured: false, syncedAt: null, error: null, failedCourses: [], items: list };
  }
  const assignments = canvasState.items ?? [];
  const matches = [];
  for (const item of tasks.concat(assignments.map(canvasItem))) {
    if (completed !== undefined && item.status !== (completed ? 'done' : 'open')) continue;
    if (!`${item.title} ${item.notes} ${item.group?.label ?? ''}`.toLowerCase().includes(keyword)) continue;
    const [start, end] = todoRange(item.time);
    // 截止是一个时间点；时段和全天为左闭右开区间。不限时间时，未排期的条目排在最后。
    if (startAt || endAt) {
      if (!item.time || start >= until || (item.time.kind === 'due' ? end < from : end <= from)) continue;
    }
    matches.push({ start, item });
  }
  matches.sort(
    (a, b) =>
      a.start - b.start || a.item.title.localeCompare(b.item.title) || a.item.id.localeCompare(b.item.id),
  );
  const warnings = [];
  if (canvasState.configured) {
    if (!canvasState.syncedAt) warnings.push('Canvas 作业尚未同步，请先运行 sjtu_refresh_assignments。');
    else if (canvasState.error) warnings.push(canvasState.error);
  }
  return {
    items: matches.slice(offset, offset + limit).map(({ item }) => item),
    total: matches.length,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
    freshness: { kind: 'cached', ...(canvasState.syncedAt ? { syncedAt: canvasState.syncedAt } : {}) },
    canvas: {
      configured: Boolean(canvasState.configured),
      syncedAt: canvasState.syncedAt ?? null,
      ...(canvasState.error ? { error: canvasState.error } : {}),
      ...(canvasState.failedCourses?.length ? { failedCourses: canvasState.failedCourses } : {}),
      complete: warnings.length === 0,
      ...(warnings.length ? { warnings } : {}),
    },
    coverage: {
      scope: 'todos_and_canvas',
      complete: warnings.length === 0,
      ...(warnings.length ? { warnings } : {}),
    },
  };
}

async function save(args, io) {
  if (args.id?.startsWith('canvas:')) io.fail('Canvas 作业只读，请在来源处修改。');
  const parsed = saveSchema.safeParse(args);
  if (!parsed.success)
    io.fail('请检查个人待办 ID、标题（1–200 字）、备注（最多 10000 字）、颜色和时间格式。时刻须含时区。');
  const { id, title, notes, time, completed, color } = parsed.data;
  checkTime(time, io);
  return updatePersonal({ id, title, notes, time, completed, color }, io);
}

function updatePersonal({ id, title, notes, time, completed, color }, io) {
  return writePersonal(io, (db) => {
    // 串行读取与修改，避免另一进程的更新丢失。异常关闭连接时 SQLite 回滚未提交的写入。
    db.exec('BEGIN IMMEDIATE');
    const row = id && db.prepare('SELECT data FROM todos WHERE id = ?').get(id);
    if (id && !row) io.fail('个人待办不存在。');
    const old = row && JSON.parse(row.data);
    const now = new Date().toISOString();
    const done = completed ?? old?.status === 'done';
    const item = {
      id: id ?? randomUUID(),
      source: 'personal',
      title: title ?? old.title,
      notes: notes ?? old?.notes ?? '',
      time: time === undefined ? (old?.time ?? null) : time,
      status: done ? 'done' : 'open',
      completedAt: done ? (old?.completedAt ?? now) : null,
      createdAt: old?.createdAt ?? now,
    };
    if (color || old?.color) item.color = color ?? old.color;
    db.prepare(
      'INSERT INTO todos (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
    ).run(item.id, JSON.stringify(item));
    db.exec('COMMIT');
    return { item };
  });
}

async function remove({ id }, io) {
  if (id.startsWith('canvas:')) io.fail('Canvas 作业只读，请在来源处删除。');
  const result = writePersonal(io, (db) => db.prepare('DELETE FROM todos WHERE id = ?').run(id));
  if (!result.changes) io.fail('个人待办不存在。');
  return { removedId: id };
}

function schedule(kind, ...fields) {
  const properties = { kind: { type: 'string', required: true, const: kind } };
  for (const field of fields) properties[field] = { type: 'string', required: true };
  return { type: 'object', properties, additionalProperties: false };
}

export default [
  {
    name: 'sjtu_set_todo_completed',
    description: '按 UUID 标记个人待办完成或重新打开，保留标题、时间、颜色和备注。Canvas 作业只读。',
    parameters: {
      id: { type: 'string', required: true, description: '个人待办 UUID' },
      completed: { type: 'boolean', required: true, description: 'true 标为完成，false 重新打开个人待办' },
    },
    async run({ id, completed }, io) {
      if (typeof id === 'string' && id.startsWith('canvas:')) io.fail('Canvas 作业只读。');
      if (!z.uuid().safeParse(id).success || typeof completed !== 'boolean')
        io.fail('请输入个人待办 UUID 和完成状态。');
      return updatePersonal({ id, completed }, io);
    },
  },
  {
    name: 'sjtu_query_todos',
    description:
      '按时间查询本机个人待办和只读 Canvas 作业缓存。范围匹配重叠事项，未排期事项仅在不限时间时返回。',
    parameters: {
      query: { type: 'string', description: '标题、备注或课程名关键词，最多 500 字' },
      completed: { type: 'boolean', description: 'true 已完成，false 明确未完成，省略包含未知状态' },
      startAt: { type: 'string', description: '起点（含），带时区的 ISO 8601 时间' },
      endAt: { type: 'string', description: '终点（不含），带时区的 ISO 8601 时间' },
      offset: { type: 'integer', description: '跳过的匹配条数，默认 0' },
      limit: { type: 'integer', description: '每页 1–100 条，默认 30' },
    },
    run: query,
  },
  {
    name: 'sjtu_save_todo',
    description: '在本机新增个人待办，或按 ID 修改。修改时须提供标题，其他字段省略则保留。',
    parameters: {
      id: { type: 'string', description: '已有个人待办 UUID；新建时省略' },
      title: { type: 'string', required: true, description: '标题，1–200 字' },
      notes: { type: 'string', description: '备注，最多 10000 字，传空字符串清除' },
      time: {
        description:
          'due 截止；span 上海同日时段，最晚到次日零点。时刻用带时区的 ISO 8601。allDay 为上海日期 YYYY-MM-DD，含结束日。传 null 清除。',
        oneOf: [
          schedule('due', 'at'),
          schedule('span', 'start', 'end'),
          schedule('allDay', 'startDate', 'endDate'),
          { type: 'null' },
        ],
      },
      completed: { type: 'boolean', description: '是否已完成，新建默认 false' },
      color: { type: 'string', enum: colors, description: '日历颜色' },
    },
    run: save,
  },
  {
    name: 'sjtu_remove_todo',
    description: '从本机删除一条个人待办。Canvas 作业只读。',
    parameters: { id: { type: 'string', required: true, description: '个人待办 UUID' } },
    run: remove,
  },
];
