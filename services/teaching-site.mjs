// SJTU teaching-site protocol and term codes adapted from Dela's sjtu/campus module.
import { isAbsolute } from 'node:path';
import { z } from 'zod';

export const CAMPUS_ORIGIN = 'https://i.sjtu.edu.cn';
export const teachingSemester = z
  .string()
  .regex(/^\d{4}-\d{4}-[123]$/)
  .refine((value) => Number(value.slice(5, 9)) === Number(value.slice(0, 4)) + 1);
export const teachingPage = z.int().positive().default(1);
export const exportDirectory = z.string().refine(isAbsolute).optional();

export function currentSemester(instant = Date.now()) {
  const now = new Date(instant + 8 * 3600000);
  const month = now.getUTCMonth() + 1;
  const year = now.getUTCFullYear() - (month < 9 ? 1 : 0);
  const term = month >= 9 || month <= 2 ? 1 : month <= 7 ? 2 : 3;
  return `${year}-${year + 1}-${term}`;
}

export function semesterParams(semester) {
  const [xnm, , term] = semester.split('-');
  return { xnm, xqm: { 1: '3', 2: '12', 3: '16' }[term] };
}

const descriptions = {
  semester: '学期，如 2025-2026-1，末位 1 秋、2 春、3 夏。',
  semesterStart: '第一教学周的日期，YYYY-MM-DD；可手动补充或校正学校返回的开学日期。',
  resetSemesterStart: '设为 true 可清除人工校正的开学日期，恢复使用学校接口自动推断。',
  source: '课表来源：undergraduate 本科、graduate 研究生，默认 auto（本科课表为空时查研究生）。',
  startDate: '上海时区起始日期（含），YYYY-MM-DD，与 endDate 同用。',
  endDate: '上海时区结束日期（含），YYYY-MM-DD，与 startDate 同用。',
  startAt: '起始 UTC 时间（含），如 2026-03-02T00:00:00Z，与 endAt 同用。',
  endAt: '结束 UTC 时间（不含），如 2026-03-02T08:00:00Z，与 startAt 同用。',
  directory: '已存在的本地绝对目录，省略时保存到插件下载目录。',
  startSemester: '起始学期（含），如 2024-2025-1。',
  endSemester: '结束学期（含），如 2025-2026-2。',
  page: '页码，从 1 开始，每页 30 条。',
  componentPage: '成绩分项页码，从 1 开始。',
  course: '课程名称或课程代码。',
  courseCode: '课程代码。',
  className: '教学班名称。',
  teacher: '教师姓名。',
  department: '开课院系名称或关键词。',
  generalEducation: '是否为通识课。',
  cohort: '入学年份（四位数字），如 2024。',
  major: '专业名称或关键词。',
  module: '修业要求列表中的模块编号，从 1 开始。',
  scope: 'core 核心课程，all 全部课程；默认使用学校设置。',
  detail: 'counted 返回计入统计的成绩，all 返回全部成绩；默认只返回统计。',
  week: '教学周，1 至 30。',
  syllabusId: 'sjtu_syllabi 返回的大纲编号。',
  programId: 'sjtu_program_plans 返回的培养方案编号。',
  videoIds: '同一教学班的录像 id，多个用英文逗号分隔，最多 100 个。',
  query: '课程名称或课程代码关键词。',
  courseId: 'sjtu_classroom_courses 返回的教学班 id。',
  videoId: 'sjtu_classroom_videos 返回的录像 id。',
  view: 'sjtu_classroom_streams 返回的画面编号。',
  startSeconds: '开始秒数，默认 0。',
  endSeconds: '结束秒数，默认开始后 300 秒。',
  offset: '从 0 开始的偏移量；续读使用上次的 nextOffset。',
  limit: '返回条数（默认 30，最多 100）；文稿使用字符数（默认 6000，最多 12000）。',
};

// Generate dsh's parameter descriptors from the same schema used at invocation.
const HELP_SCHEMA_KEYS = [
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'default',
];

export function tool(name, description, schema, execute) {
  const input = z.toJSONSchema(schema, { io: 'input' });
  const parameters = {};
  const helpParameters = {};
  for (const [key, field] of Object.entries(input.properties)) {
    const required = Boolean(input.required?.includes(key));
    parameters[key] = {
      type: field.type === 'integer' ? 'number' : field.type,
      description: descriptions[key],
      ...(required ? { required: true } : {}),
    };
    const rich = {
      type: field.type,
      description: descriptions[key],
      ...(required ? { required: true } : {}),
    };
    for (const k of HELP_SCHEMA_KEYS) {
      if (field[k] !== undefined) rich[k] = field[k];
    }
    helpParameters[key] = rich;
  }
  return {
    name: `sjtu_${name}`,
    description,
    parameters,
    helpParameters,
    async run(args, io) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const key = parsed.error.issues[0]?.path[0];
        io.fail(
          key && parameters[key] ? `请核对 ${key}：${descriptions[key]}` : '请核对查询参数和筛选范围。',
        );
      }
      return execute(parsed.data, io);
    },
  };
}

export function teachingPost(params, referer) {
  return {
    method: 'POST',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: referer,
    },
    body: new URLSearchParams(params).toString(),
  };
}

export async function requestTeaching(
  io,
  url,
  options = { headers: { 'X-Requested-With': 'XMLHttpRequest' } },
) {
  const response = await io.campus(url, options);
  if (!response.ok) {
    await response.body?.cancel();
    io.fail('教务网请求失败，请重新登录 i.sjtu.edu.cn 并检查访问权限。');
  }
  return response.text();
}

export function readTeachingJson(io, text, schema) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    io.fail('教务网未返回预期数据，请重新登录 i.sjtu.edu.cn。');
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) io.fail('教务网返回的数据格式有变，请在教务网核对。');
  return parsed.data;
}

export async function queryTeachingPage(io, url, params, row, page, referer = url) {
  const text = await requestTeaching(
    io,
    url,
    teachingPost(
      {
        ...params,
        'queryModel.showCount': '30',
        'queryModel.currentPage': String(page),
      },
      referer,
    ),
  );
  const result = readTeachingJson(
    io,
    text,
    z.object({
      totalResult: z.int().nonnegative(),
      totalPage: z.int().nonnegative(),
      items: z.array(row),
    }),
  );
  return {
    total: result.totalResult,
    page,
    nextPage: page < result.totalPage ? page + 1 : null,
    items: result.items,
  };
}
