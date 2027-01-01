import {
  activeCourse,
  activity,
  courseId,
  courses,
  download,
  kinds,
  matches,
  materials,
  page,
  paging,
  read,
} from './canvas-api.mjs';
import jwc from './canvas-jwc.mjs';
import cache from './canvas-cache.mjs';
import requirements from './canvas-requirements.mjs';
import searchCourseContent from './course-search.mjs';
export { CANVAS_CACHE_META, cachedAssignments, cachedAssignmentsState } from './canvas-cache.mjs';
export { createCanvasActivityCache } from './canvas-api.mjs';

export default [
  requirements,
  searchCourseContent,
  {
    name: 'sjtu_canvas_courses',
    description: '实时查询交大 Canvas 课程，可按名称、课程代码或学期检索。',
    parameters: { ...paging, activeOnly: { type: 'boolean', description: '仅活跃课程，默认 false' } },
    async run(args, io) {
      const paginate = page(args, io);
      const rows = await courses(io, args.activeOnly);
      return paginate(rows.filter((c) => matches(`${c.name} ${c.code} ${c.term}`, args.query)));
    },
  },
  {
    name: 'sjtu_canvas_assignments',
    description:
      '实时查询 Canvas 作业、截止与提交状态，按截止时间升序，无截止时间排最后。unknown 表示完成情况待确认。',
    parameters: {
      courseId: activeCourse,
      ...paging,
      completed: { type: 'boolean', description: 'true 已完成，false 明确未完成，省略包含未知状态' },
      startAt: { type: 'string', description: '截止时间下界（含），ISO 8601，如 2026-09-01T00:00:00+08:00' },
      endAt: { type: 'string', description: '截止时间上界（不含），ISO 8601，须含时区' },
    },
    run: (args, io) => activity(args, io, true),
  },
  {
    name: 'sjtu_canvas_announcements',
    description: '实时查看 Canvas 课程公告，最新在前。用 sjtu_canvas_read 的 announcement 类型读取正文。',
    parameters: {
      courseId: activeCourse,
      ...paging,
      unreadOnly: { type: 'boolean', description: '只看未读公告' },
    },
    run: (args, io) => activity(args, io, false),
  },
  {
    name: 'sjtu_canvas_materials',
    description:
      '列出或按标题检索课程文件、我的提交附件、页面、作业、公告、讨论及模块资料。file 的 id 用于下载，其他正文可用 sjtu_canvas_read 查看。',
    parameters: {
      courseId,
      ...paging,
      kind: { type: 'string', description: `可选类型：${kinds.join('、')}` },
    },
    run: materials,
  },
  {
    name: 'sjtu_canvas_read',
    description: '查看 Canvas 课程页面、作业、公告或讨论主题的正文，提取可下载的文件 ID。',
    parameters: {
      courseId,
      kind: { type: 'string', required: true, description: 'page、assignment、announcement 或 discussion' },
      id: { type: 'string', required: true, description: '列表中返回的 id，数字也请转成字符串' },
    },
    run: read,
  },
  {
    name: 'sjtu_canvas_download',
    description: '按 Canvas 文件 ID 下载到本地下载目录，返回保存路径与字节数。',
    parameters: {
      fileId: { type: 'number', required: true, description: '资料中 kind=file 的数字 id 或正文中的 fileId' },
    },
    run: download,
  },
  ...cache,
  ...jwc,
];
