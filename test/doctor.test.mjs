import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { diagnose } from '../services/doctor.mjs';
import pkg from '../package.json' with { type: 'json' };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-doctor-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const profile = join(dir, 'profiles/desktop');
  const plugin = join(profile, 'node_modules/dsh-sjtu');
  await mkdir(plugin, { recursive: true });
  await writeFile(
    join(profile, 'package.json'),
    JSON.stringify({
      dsh: { profile: { bundles: ['dsh-sjtu'] } },
      other: 'sensitive-fixture',
    }),
  );
  await writeFile(join(plugin, 'package.json'), JSON.stringify(pkg));
  return {
    dir,
    profile,
    plugin,
    env: { DSH_HOME: dir, HOME: dir, USERPROFILE: dir },
  };
}

const statuses = (report) => Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
const options = { 'host-version': '0.4.0-rc.2', profile: 'desktop' };

test('doctor reads metadata only, checks real SQLite, parser and registration, and never contacts services by default', async (t) => {
  const context = await fixture(t);
  context.env.SJTU_CANVAS_TOKEN = 'sensitive-fixture';
  context.entry = () => assert.fail('keyring');
  await writeFile(join(context.dir, 'accounts.bin'), 'unreadable');
  const db = new DatabaseSync(join(context.dir, 'canvas.sqlite'));
  db.exec('CREATE TABLE snapshots (id INTEGER)');
  db.close();
  await writeFile(join(context.dir, 'todos.sqlite'), 'malformed');
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('offline'));
  const report = await diagnose(options, context);
  assert.equal(report.ok, true);
  const checks = statuses(report);
  for (const name of [
    'bundle',
    'dsh',
    'installed',
    'installed.dsh',
    'registration',
    'parser',
    'canvas.sqlite',
  ])
    assert.equal(checks[name], 'pass', name);
  assert.equal(checks['todos.sqlite'], 'warn');
  assert.equal(checks.accounts, 'skip');
  assert.equal(fetch.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(report), /sensitive-fixture/);
});

test('doctor diagnoses a skipped version even when the current diagnostic package is compatible', async (t) => {
  const context = await fixture(t);
  await writeFile(
    join(context.plugin, 'package.json'),
    JSON.stringify({
      name: pkg.name,
      version: '1.8.0',
      engines: { dsh: '>=0.3.0-rc.4 <0.4.0' },
    }),
  );
  const report = await diagnose(options, context);
  assert.equal(report.ok, false);
  assert.equal(statuses(report).dsh, 'pass');
  assert.equal(statuses(report).installed, 'warn');
  assert.equal(statuses(report)['installed.dsh'], 'fail');
});

test('doctor online checks only requested services without displaying credentials or identity', async (t) => {
  const context = await fixture(t);
  context.env.SJTU_CANVAS_TOKEN = 'sensitive-fixture';
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://oc.sjtu.edu.cn/api/v1/users/self/profile');
    return Response.json({ id: 9, name: 'sensitive-fixture' });
  });
  const report = await diagnose({ ...options, online: true }, context);
  assert.equal(statuses(report).canvas, 'pass');
  assert.equal(statuses(report).graduate, 'skip');
  assert.equal(fetch.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(report), /sensitive-fixture/);
  context.env.SJTU_WEB_STORE = 'memory';
  const memory = await diagnose({ ...options, online: true }, context);
  assert.equal(statuses(memory).accounts, 'warn');
  assert.equal(fetch.mock.callCount(), 1);
});

test('standalone doctor JSON exits non-zero for incompatible or disabled profiles and rejects path traversal', async (t) => {
  const { env, profile } = await fixture(t);
  await writeFile(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [] } } }));
  const run = (...args) =>
    promisify(execFile)(process.execPath, ['cli.mjs', 'doctor', '--json', ...args], {
      cwd: new URL('..', import.meta.url),
      env: { ...env, SJTU_TOOL_MODE: 'flat' },
    });
  await assert.rejects(run('--host-version', '0.2.2-rc.1'), (error) => {
    const report = JSON.parse(error.stdout);
    assert.equal(error.code, 1);
    assert.equal(statuses(report).bundle, 'fail');
    assert.equal(statuses(report).dsh, 'fail');
    assert.equal(statuses(report).registration, 'pass');
    return true;
  });
  await assert.rejects(run('--profile', '../../outside'), { code: 1 });
  await assert.rejects(run('--unknown'), { code: 1 });
});
