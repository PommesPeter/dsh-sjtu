import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fail } from '../runtime.mjs';

// Reviewed allowlist: installing another skill or updating its help must never silently add a write tool.
const operations = {
  academics:
    'grades grade_details gpa study_progress training_plan program_plans download_plan course_equivalences',
  canvas:
    'get_canvas_status list_canvas_courses search_canvas_sources refresh_assignments query_assignments refresh_canvas_courses refresh_canvas_course link_canvas_source',
  classroom:
    'list_classroom_courses list_classroom_videos read_classroom_transcript download_classroom_transcripts',
  curriculum: 'query_schedule online_schedule exam_schedule',
  jcourse:
    'offerings syllabi syllabus teaching_progress me course_filters courses hot_courses course teacher_filters teachers teacher review_filters review_trend reviews review enrollments points announcements set_notification create_review update_review delete_review vote add_enrollment delete_enrollment',
  mail: 'search_mail list_mail_folders prepare_email',
  shuiyuan:
    'shuiyuan_status search_shuiyuan_topics list_shuiyuan_topics list_shuiyuan_categories read_shuiyuan_topic read_shuiyuan_posts link_shuiyuan_topic',
  todo: 'query_todos save_todo remove_todo',
};
const writes = new Set(
  'set_notification create_review update_review delete_review vote add_enrollment delete_enrollment'.split(
    ' ',
  ),
);
const isFile = (p) => !!statSync(p, { throwIfNoEntry: false })?.isFile();
const isDirectory = (p) => !!statSync(p, { throwIfNoEntry: false })?.isDirectory();
function paths(env) {
  const home = homedir();
  const config =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : env.APPDATA || env.XDG_CONFIG_HOME || join(home, '.config');
  const executable = env.DELA_EXECUTABLE || process.execPath;
  const root =
    env.DELA_ROOT ||
    join(dirname(executable), process.platform === 'darwin' ? '../Resources' : 'resources', 'app.asar');
  const userData = env.DELA_USER_DATA || join(config, 'Dela');
  const storage = env.DELA_STORAGE || join(home, 'Documents', 'Dela');
  const modules = env.DELA_NODE_MODULES || join(root, 'node_modules');
  const skills =
    env.DELA_SKILLS_DIR || (env.DELA_ROOT ? join(root, 'out', 'skills') : join(home, '.dela', 'skills'));
  for (const path of [executable, skills, modules, userData, storage])
    if (!isAbsolute(path)) fail('Dela 目录和运行时请配置绝对路径。');
  return { executable, skills, modules: resolve(modules), userData, storage };
}
function scriptFor(p, domain) {
  const script = join(p.skills, domain, 'scripts', 'run.cjs');
  if (domain === 'curriculum' && !isFile(script)) return join(p.skills, 'timetable', 'scripts', 'run.cjs');
  return script;
}
function run(p, domain, op, args, signal) {
  const env = {};
  for (const key of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PATH',
    'SystemRoot',
    'LANG',
    'TEMP',
    'TMP',
    'TMPDIR',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_CONFIG_HOME',
    'DISPLAY',
  ])
    if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, {
    ELECTRON_RUN_AS_NODE: '1',
    NODE_PATH: p.modules,
    DELA_USER_DATA: p.userData,
    DELA_STORAGE: p.storage,
  });
  const help = op === 'help';
  return new Promise((resolve, reject) => {
    const child = execFile(
      p.executable,
      [scriptFor(p, domain), op, ...(help ? [] : ['-'])],
      { env, signal, windowsHide: true, timeout: help ? 15000 : 180000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (signal.aborted) return reject(signal.reason);
        if (error) return reject(new Error(error.killed ? 'timeout' : 'startup or operation failed'));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('invalid output'));
        }
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(help ? '' : JSON.stringify(args));
  });
}
async function inspectDomain(p, domain, probe, signal) {
  const path = scriptFor(p, domain);
  const expected = operations[domain].split(' ');
  const info = { domain, path, exists: isFile(path), expected: expected.length };
  if (!probe) return { info };
  signal.throwIfAborted();
  if (!info.exists || !isFile(p.executable))
    return { info: { ...info, started: false, reason: '脚本或运行时不存在' } };
  try {
    const help = await run(p, domain, 'help', {}, signal);
    if (!Array.isArray(help)) throw new Error();
    const commands = expected.map((name) =>
      help.find((c) => c.name === name && c.parameters?.type === 'object'),
    );
    const missing = expected.filter((_, i) => !commands[i]);
    return {
      info: { ...info, started: true, available: expected.length - missing.length, missing },
      commands,
    };
  } catch {
    signal.throwIfAborted();
    return { info: { ...info, started: false, reason: 'help 未正常返回，请检查运行时、依赖与脚本版本' } };
  }
}
export async function doctor(
  { probe = false } = {},
  signal = new AbortController().signal,
  env = process.env,
) {
  const p = paths(env);
  const skills = [];
  for (const domain of Object.keys(operations))
    skills.push((await inspectDomain(p, domain, probe, signal)).info);
  const checks = {
    runtime: isFile(p.executable),
    skills: isDirectory(p.skills),
    dependencies: isDirectory(p.modules),
    database: isFile(join(p.userData, 'dela.db')),
    storage: isDirectory(p.storage),
  };
  const started = skills.filter((x) => x.started).length;
  return {
    mode: env.SJTU_DELA_MODE === 'bridge' ? 'bridge' : 'standalone',
    paths: p,
    checks,
    skills,
    probe,
    ...(probe ? { started, available: skills.reduce((n, x) => n + (x.available ?? 0), 0) } : {}),
    note: '只检查文件和 help 命令；不会读取账号或发起校园请求。独立模式无需安装 Dela。',
  };
}
export const doctorTool = {
  name: 'sjtu_dela_doctor',
  description:
    '检查 Dela 目录、数据库、运行时与八个技能脚本。probe=true 逐个运行 help 检查 62 项命令是否可启动。',
  parameters: { probe: { type: 'boolean', description: '实际逐个启动脚本帮助，默认 false' } },
  run: (args, io) => doctor(args, io.signal),
};

// Dela validates full Zod constraints again in its own runtime.
function properties(schema) {
  return Object.fromEntries(
    Object.entries(schema.properties ?? {}).map(([key, field]) => [
      key,
      { ...toSpec(field), ...(schema.required?.includes(key) ? { required: true } : {}) },
    ]),
  );
}
function toSpec(field) {
  const branches = field.oneOf ?? field.anyOf;
  if (branches?.length > 1) return { oneOf: branches.map(toSpec) };
  if (field.type === 'object')
    return {
      type: 'object',
      additionalProperties: field.additionalProperties !== false,
      properties: properties(field),
    };
  if (field.type === 'array') return { type: 'array', items: toSpec(field.items ?? {}) };
  const spec = { type: field.type ?? 'json' };
  for (const key of ['description', 'enum', 'const']) if (field[key] !== undefined) spec[key] = field[key];
  return spec;
}
export async function bridgeTools(env = process.env) {
  const p = paths(env);
  const tools = [];
  for (const domain of Object.keys(operations)) {
    const { info, commands } = await inspectDomain(p, domain, true, new AbortController().signal);
    if (!info.started || info.missing.length)
      fail(`Dela ${domain} 命令不完整，请运行 dsh-sjtu doctor --probe。`);
    for (const { name, description, parameters: schema } of commands) {
      const parameters = properties(schema);
      const write = domain === 'jcourse' && writes.has(name);
      if (write) delete parameters.confirmed;
      tools.push({
        name: `sjtu_dela_${domain}_${name}`,
        description: `Dela · ${description}`,
        parameters,
        approval:
          write ||
          [
            'save_todo',
            'remove_todo',
            'prepare_email',
            'download_plan',
            'download_classroom_transcripts',
            'link_canvas_source',
            'link_shuiyuan_topic',
          ].includes(name),
        async run(args, io) {
          const result = await run(
            p,
            domain,
            name,
            write ? { ...args, confirmed: true } : args,
            io.signal,
          ).catch(() => null);
          io.signal.throwIfAborted();
          if (result?.ok !== true)
            fail(
              write
                ? 'Dela 写入结果未知，请在原站核对后再决定是否重试。'
                : 'Dela 操作失败，请检查本机账号配置、数据目录、输入与权限。',
            );
          return { result: result.result ?? null };
        },
      });
    }
  }
  return tools;
}
