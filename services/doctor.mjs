import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const pkg = read(new URL('../package.json', import.meta.url));
const desktop = 'DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/runtime.json';

function hostVersion(profile, env, home) {
  if (profile === 'desktop') {
    for (const app of ['/Applications', join(home, 'Applications')]) {
      const path = join(app, desktop);
      if (existsSync(path)) return read(path).desktopVersion;
    }
    return;
  }
  // Inspect the PATH entry, never execute a command or read a user's shell configuration.
  for (const dir of (env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    const path = join(dir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh');
    if (!existsSync(path)) continue;
    const bin = dirname(realpathSync(path));
    for (const root of [join(bin, '..'), join(bin, 'node_modules/@deepseek-ai/dsh')]) {
      const manifest = join(root, 'package.json');
      if (existsSync(manifest) && read(manifest).name === '@deepseek-ai/dsh') return read(manifest).version;
    }
    return;
  }
}

async function probe(file, workerData, mode) {
  const worker = new Worker(new URL(file, import.meta.url), {
    env: { SJTU_WEB_STORE: 'memory', SJTU_TOOL_MODE: mode },
    execArgv: [],
    workerData,
  });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), 12000);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('no response')));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function checkCache(dir, file, table) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, file), { readOnly: true, timeout: 1000 });
  try {
    return (
      !!db.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?').get('table', table) &&
      db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok'
    );
  } finally {
    db.close();
  }
}

async function connections({ env, dir, entry }, add) {
  if (env.SJTU_WEB_STORE === 'memory') {
    add('accounts', 'warn', 'CLI 无法读取另一个进程的内存账号。');
    return;
  }
  const { createIO, settings, resolveStore } = await import('../runtime.mjs');
  const { store } = resolveStore(env, { dir, entry });
  const config = settings(store, env);
  const { configured } = config.status();
  for (const service of ['canvas', 'campus']) {
    const id = service === 'campus' ? 'graduate' : 'canvas';
    if (!configured[service]) {
      add(id, 'skip', '未连接，按需使用 /sjtu login。');
      continue;
    }
    const signal = AbortSignal.timeout(15000);
    try {
      if (service === 'canvas') {
        const { verifyAccess } = await import('../auth.mjs');
        await verifyAccess(service, { CANVAS_TOKEN: config.secret('CANVAS_TOKEN') }, signal);
      } else {
        const { verifyCampus } = await import('../campus.mjs');
        await verifyCampus('graduate', createIO(signal, config, dir));
      }
      add(id, 'pass', '在线验证通过。');
    } catch {
      add(id, 'warn', '未能核实连接，请检查网络、登录有效期及该站点权限。');
    }
  }
}

export async function diagnose(options, { env = process.env, dir, entry } = {}) {
  const home = env.HOME || env.USERPROFILE || homedir();
  dir ??= join(home, '.dsh-sjtu');
  const profiles = join(env.DSH_HOME || join(home, '.dsh'), 'profiles');
  const profile = options.profile ?? (existsSync(join(profiles, 'desktop/package.json')) ? 'desktop' : 'web');
  const report = { version: pkg.version, profile, online: !!options.online, checks: [] };
  const add = (id, status, message) => report.checks.push({ id, status, message });
  const semver = (await import('semver').catch(() => null))?.default;
  if (!semver) add('semver', 'fail', '依赖缺失，请重新安装 dsh-sjtu。');
  const checkVersion = (id, value, range) => {
    if (
      !semver ||
      typeof value !== 'string' ||
      !semver.valid(value) ||
      typeof range !== 'string' ||
      !semver.validRange(range)
    )
      return add(id, 'fail', '版本或兼容性声明无效。');
    const valid = semver.satisfies(value, range);
    add(id, valid ? 'pass' : 'fail', value + (valid ? ' 兼容。' : ' 不满足 ' + range + '，请使用匹配版本。'));
  };
  checkVersion('node', process.versions.node, pkg.engines.node);
  let host;
  try {
    host = options['host-version'] ?? hostVersion(profile, env, home);
  } catch {
    /* Unreadable host metadata is not proof of compatibility. */
  }
  if (host) checkVersion('dsh', host, pkg.engines.dsh);
  else add('dsh', 'warn', '无法确定该宿主版本，可用 --host-version 指定。');
  const root = join(profiles, profile);
  if (!existsSync(join(root, 'package.json'))) {
    add('profile', 'warn', '找不到配置，请核对 --profile 与 DSH_HOME。');
  } else {
    try {
      const manifest = read(join(root, 'package.json'));
      const enabled = manifest.dsh?.profile?.bundles?.includes(pkg.name);
      add(
        'bundle',
        enabled ? 'pass' : 'fail',
        enabled ? '配置已启用插件。' : '请在插件页安装并启用 dsh-sjtu。',
      );
      const installed = read(join(root, 'node_modules/dsh-sjtu/package.json'));
      if (installed.name !== pkg.name || !semver?.valid(installed.version)) throw new Error('manifest');
      const match = installed.version === pkg.version;
      add(
        'installed',
        match ? 'pass' : 'warn',
        installed.version + (match ? ' 与本次诊断包一致。' : ' 与本次诊断包不同，请核对更新。'),
      );
      if (host) checkVersion('installed.dsh', host, installed.engines?.dsh);
    } catch {
      add('installed', 'fail', '未找到有效插件清单，请检查配置或重新安装。');
    }
  }
  try {
    const mode = env.SJTU_TOOL_MODE || 'compact';
    const result = await probe('./doctor-probe.mjs', undefined, mode);
    if (result.hostPeer)
      add('registration', 'warn', '缺少独立运行所需的 DSH 宿主依赖，请在宿主输入 /sjtu 验证。');
    else if (result.count)
      add('registration', 'pass', '诊断包隔离注册 ' + result.count + ' 个工具；不代表运行中的宿主已加载。');
    else throw new Error('registration');
  } catch {
    add('registration', 'fail', '隔离注册失败，请检查依赖与 SJTU_TOOL_MODE。');
  }
  try {
    const bytes = new TextEncoder().encode('SJTU');
    await import('unpdf');
    const result = await probe('./document-worker.mjs', { bytes, filename: 'doctor.txt' }, 'compact');
    if (result.text !== 'SJTU') throw new Error('parser');
    add('parser', 'pass', '文档工作线程和 PDF 依赖正常。');
  } catch {
    add('parser', 'fail', '文档组件不可用，请检查 Node.js 和插件依赖。');
  }
  for (const [file, table] of [
    ['canvas.sqlite', 'snapshots'],
    ['timetable.sqlite', 'timetable'],
    ['todos.sqlite', 'todos'],
  ]) {
    if (!existsSync(join(dir, file))) {
      add(file, 'skip', '尚未建立。');
      continue;
    }
    try {
      if (!(await checkCache(dir, file, table))) throw new Error('cache');
      add(file, 'pass', '只读检查通过。');
    } catch {
      add(file, 'warn', '缓存不可读或结构异常，请先备份并核对权限。');
    }
  }
  if (options.online) {
    try {
      await connections({ env, dir, entry }, add);
    } catch {
      add('accounts', 'fail', '无法读取本机账号配置，请检查存储模式与钥匙串状态。');
    }
  } else add('accounts', 'skip', '离线模式，不读取登录凭据；--online 可验证 Canvas 和研究生课表。');
  report.ok = !report.checks.some((c) => c.status === 'fail');
  return report;
}

export async function doctorCli(args, context) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        profile: { type: 'string' },
        'host-version': { type: 'string' },
        json: { type: 'boolean' },
        online: { type: 'boolean' },
      },
    }));
    if (values.profile !== undefined && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,79}$/.test(values.profile))
      throw new Error('profile');
  } catch {
    console.error('用法：dsh-sjtu doctor [--profile desktop|web] [--host-version 版本] [--json] [--online]');
    return { ok: false };
  }
  const report = await diagnose(values, context);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('dsh-sjtu ' + report.version + ' · ' + report.profile);
    for (const { id, status, message } of report.checks)
      console.log('[' + status.toUpperCase() + '] ' + id + ': ' + message);
  }
  return report;
}
