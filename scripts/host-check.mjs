// Usage: node scripts/host-check.mjs /path/to/node_modules/@deepseek-ai
// Install the chosen DSH host separately, e.g. npm install --prefix ... @deepseek-ai/dsh@0.4.0-rc.1
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pack } from './check-package.mjs';

const root = resolve(process.argv[2]);
const cli = join(root, 'dsh/lib/bin.js');
const tmp = mkdtempSync(join(tmpdir(), 'sjtu-host-'));
const home = join(tmp, 'home');
const profiles = join(tmp, 'dsh');
const profile = join(profiles, 'profiles', 'test-sjtu');
const script = fileURLToPath(new URL('host-smoke.mjs', import.meta.url));
const patch = join(profile, 'cordis.patch.yml');
try {
  const pkg = pack(tmp);
  const env = {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    DSH_HOME: profiles,
    DSH_TELEMETRY_DISABLED: '1',
    SJTU_LOCALE: 'zh',
    SJTU_WEB_STORE: 'memory',
    SJTU_TEST_HOME: home,
    SJTU_TEST_PROFILES: profiles,
    SJTU_TEST_HOST: root,
    SJTU_TEST_VERSION: pkg.version,
    PATH: dirname(process.execPath) + delimiter + process.env.PATH,
  };
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SystemRoot'])
    if (process.env[key]) env[key] = process.env[key];
  const run = (args, extra = {}, timeout = 120_000) =>
    execFileSync(process.execPath, ['--expose-internals', ...args], {
      cwd: tmp,
      env: { ...env, ...extra },
      timeout,
      stdio: 'inherit',
    });
  mkdirSync(profile, { recursive: true });
  mkdirSync(home);
  const manifest = {
    name: 'sjtu-test',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-sjtu'] } },
  };
  writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(profile, 'cordis.yml'), '[]\n');
  writeFileSync(patch, '[]\n');
  writeFileSync(
    join(profile, 'pnpm-workspace.yaml'),
    'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n',
  );
  run([cli, 'plugin', '--profile', 'test-sjtu', 'add', '--ignore-scripts', pkg.path], {}, 420_000);
  const installed = JSON.parse(readFileSync(join(profile, 'package.json')));
  assert(installed.dependencies['dsh-sjtu']?.startsWith('file:'));
  for (const registry of ['native', 'ptc']) {
    if (registry === 'ptc')
      writeFileSync(
        patch,
        '- id: tool-registry-native\n  disabled: true\n- id: tool-registry-ptc\n  disabled: false\n',
      );
    for (const mode of ['compact', 'flat']) run([script, 'test-sjtu', registry], { SJTU_TOOL_MODE: mode });
  }
} finally {
  rmSync(tmp, { force: true, recursive: true, maxRetries: 3 });
}
