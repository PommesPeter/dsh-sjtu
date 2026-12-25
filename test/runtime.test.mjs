import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { constants, publicEncrypt } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserJar, createIO, saveDownload, settings, vault } from '../runtime.mjs';
import { discourseGrant } from '../auth.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('credentials use OS-held key; tampered vault is rejected; status contains no values', async (t) => {
  const dir = await temporary(t);
  let key;
  const store = vault(dir, () => ({
    getPassword: () => key,
    setPassword: (v) => {
      key = v;
    },
    deletePassword: () => {
      key = null;
    },
  }));
  assert.deepEqual(store.read(), {});
  store.update({ CANVAS_TOKEN: 'local-value' });
  store.update({ JCOURSE_KEY: 'community-value' });
  const config = settings(store, {});
  assert.equal(config.secret('CANVAS_TOKEN'), 'local-value');
  assert.equal(config.status().configured.jcourse, true);
  assert(!JSON.stringify(config.status()).includes('-value'));
  const path = join(dir, 'accounts.bin');
  const data = await readFile(path);
  assert(!data.includes('local-value'));
  data[30] ^= 1;
  await writeFile(path, data);
  assert.throws(() => store.read(), /无法读取/);
  store.clear();
  assert.deepEqual(store.read(), {});
  assert(!key);
});

test('vault caches OS master key in memory across repeated reads and updates, and clears on clear()', async (t) => {
  const dir = await temporary(t);
  let key;
  let reads = 0;
  let writes = 0;
  const store = vault(dir, () => ({
    getPassword: () => {
      reads++;
      return key;
    },
    setPassword: (v) => {
      writes++;
      key = v;
    },
    deletePassword: () => {
      key = null;
    },
  }));
  store.update({ A: '1' });
  store.update({ B: '2' });
  assert.deepEqual(store.read(), { A: '1', B: '2' });
  assert.deepEqual(store.read(), { A: '1', B: '2' });
  assert.equal(reads, 1);
  assert.equal(writes, 1);
  store.clear();
  assert.equal(key, null);
  store.update({ C: '3' });
  assert.equal(reads, 2);
  assert.equal(writes, 2);
});

test('campus bindings respect domain, path, secure, redirects and cancellation', async (t) => {
  const jar = browserJar([
    { domain: 'i.sjtu.edu.cn', name: 'student', value: 'one', path: '/jw', secure: true, httpOnly: true },
    { domain: '.sjtu.edu.cn', name: 'shared', value: 'two', path: '/' },
    { domain: 'other.test', name: 'external', value: 'not-saved', path: '/' },
  ]);
  assert(!JSON.stringify(jar).includes('not-saved'));
  const signal = new AbortController();
  const seen = [];
  const io = createIO(
    signal.signal,
    settings(null, { SJTU_CAMPUS_JAR: JSON.stringify(jar) }),
    await temporary(t),
    async (url, init) => {
      assert.equal(init.redirect, 'manual');
      seen.push(init.headers.get('cookie'));
      return new Response(null, {
        status: 302,
        headers: { 'set-cookie': 'rev=3; Path=/; Secure', location: 'https://other.test/redirect' },
      });
    },
  );
  await io.campus('https://i.sjtu.edu.cn/jw/schedule');
  await io.campus('https://i.sjtu.edu.cn/');
  await io.campus('https://v.sjtu.edu.cn/');
  await assert.rejects(io.campus('https://i.sjtu.edu.cn.other.test/path'));
  await assert.rejects(io.campus('http://i.sjtu.edu.cn/jw'));
  await assert.rejects(io.fetch('https://other.test', { redirect: 'follow' }));
  signal.abort();
  await assert.rejects(io.campus('https://i.sjtu.edu.cn/'), { name: 'AbortError' });
  assert.deepEqual(seen, ['student=one; shared=two', 'shared=two; rev=3', 'shared=two']);
});

test('partial and cancelled downloads are removed, traversal and overwrites are prevented', async (t) => {
  const dir = await temporary(t);
  const save = (name, expected, signal = new AbortController().signal) =>
    saveDownload(dir, name, new Response('中文'), signal, expected);
  const result = await save('../../report.txt', 6);
  assert.equal(result.path, join(dir, 'downloads', 'report.txt'));
  assert.equal(result.bytes, 6);
  await assert.rejects(save('report.txt', 6), /已存在/);
  await assert.rejects(save('short.txt', 7), /不完整/);
  await assert.rejects(save('..', 6));
  await assert.rejects(save('cancel.txt', 6, AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual(await readdir(join(dir, 'downloads')), ['report.txt']);
});

test('Discourse authorization binds a response to the current nonce and requests minimal scopes', () => {
  const grant = discourseGrant(false);
  const params = grant.url.searchParams;
  assert.equal(params.get('scopes'), 'read');
  const payload = (nonce) =>
    publicEncrypt(
      { key: params.get('public_key'), padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({ nonce, key: 'issued' })),
    ).toString('base64');
  assert.throws(() => grant.finish(payload('unrelated')), /不匹配/);
  assert.deepEqual(grant.finish(payload(params.get('nonce'))), {
    SHUIYUAN_KEY: 'issued',
    SHUIYUAN_CLIENT_ID: params.get('client_id'),
  });
});

test('vault survives cross-instance clear() and key rotation without saving under a deleted key', async (t) => {
  const dir = await temporary(t);
  let key = null;
  let gets = 0;
  let sets = 0;
  let deletes = 0;
  const mockEntry = () => ({
    getPassword: () => {
      gets++;
      return key;
    },
    setPassword: (v) => {
      sets++;
      key = v;
    },
    deletePassword: () => {
      deletes++;
      key = null;
    },
  });

  const a = vault(dir, mockEntry);
  const b = vault(dir, mockEntry);

  // Scenario 1: A writes -> B clears -> A writes again -> fresh C reads cleanly
  a.update({ CANVAS_TOKEN: 'tok-1' });
  assert.deepEqual(b.read(), { CANVAS_TOKEN: 'tok-1' });
  b.clear();
  assert.equal(key, null);
  assert.equal(deletes, 1);

  a.update({ JCOURSE_KEY: 'jc-2' });
  assert.ok(key);
  assert.equal(sets, 2);
  const c = vault(dir, mockEntry);
  assert.deepEqual(c.read(), { JCOURSE_KEY: 'jc-2' });

  // Scenario 2: A writes -> B clears -> B writes new key -> A reads & updates with B's new key
  b.clear();
  b.update({ MAIL_USER: 'u@sjtu.edu.cn' });
  assert.deepEqual(a.read(), { MAIL_USER: 'u@sjtu.edu.cn' });
  a.update({ CANVAS_TOKEN: 'tok-3' });
  assert.deepEqual(vault(dir, mockEntry).read(), {
    MAIL_USER: 'u@sjtu.edu.cn',
    CANVAS_TOKEN: 'tok-3',
  });
  assert.ok(gets >= 3);
});

test('vault serializes concurrent multi-process updates, cleans lock on error, and breaks stale locks', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { randomBytes } = await import('node:crypto');
  const { stat } = await import('node:fs/promises');
  const { serverVault } = await import('../runtime.mjs');
  const execFileAsync = promisify(execFile);

  const dir = await temporary(t);
  const key = randomBytes(32).toString('base64');
  const count = 8;

  // Concurrent cross-process updates must lose zero fields.
  await Promise.all(
    Array.from({ length: count }, (_, i) =>
      execFileAsync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { serverVault } from './runtime.mjs'; serverVault(${JSON.stringify(key)}, ${JSON.stringify(dir)}).update({ ${JSON.stringify(`K${i}`)}: ${JSON.stringify(`V${i}`)} });`,
        ],
        { cwd: new URL('..', import.meta.url) },
      ),
    ),
  );
  const expected = Object.fromEntries(Array.from({ length: count }, (_, i) => [`K${i}`, `V${i}`]));
  const store = serverVault(key, dir);
  assert.deepEqual(store.read(), expected);
  const webDir = join(dir, 'web');
  const files = await readdir(webDir);
  assert.deepEqual(files, ['accounts.bin']);
  if (process.platform !== 'win32') {
    const mode = (await stat(join(webDir, 'accounts.bin'))).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  // Exception inside update releases accounts.lock.
  await writeFile(join(webDir, 'accounts.bin'), Buffer.from('corrupt-bytes-01234567890123456789'));
  assert.throws(() => store.update({ X: '1' }), /无法读取/);
  assert.deepEqual(await readdir(webDir), ['accounts.bin']);

  // Stale lock referencing a dead PID is recovered automatically.
  await writeFile(join(webDir, 'accounts.lock'), JSON.stringify({ pid: 999999, nonce: 'stale' }));
  await writeFile(join(webDir, 'accounts.bin'), Buffer.alloc(0));
  store.clear();
  store.update({ RECOVERED: 'yes' });
  assert.deepEqual(store.read(), { RECOVERED: 'yes' });
  assert.deepEqual(await readdir(webDir), ['accounts.bin']);
});

test('vault preserves live-PID locks past 30s and tracks persistent per-service binding generations', async (t) => {
  const { randomBytes } = await import('node:crypto');
  const { utimes } = await import('node:fs/promises');
  const { serverVault } = await import('../runtime.mjs');

  const dir = await temporary(t);
  const key = randomBytes(32).toString('base64');
  const webDir = join(dir, 'web');
  const storeA = serverVault(key, dir);
  const storeB = serverVault(key, dir);

  // Old lock held by a LIVE PID (current process) must NOT be broken even if mtime > 30s ago.
  storeA.update({ CANVAS_TOKEN: 'init' });
  const lockPath = join(webDir, 'accounts.lock');
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, nonce: 'live-lock' }));
  const oldTime = new Date(Date.now() - 60_000);
  await utimes(lockPath, oldTime, oldTime);
  const start = Date.now();
  assert.throws(() => storeA.update({ CANVAS_TOKEN: 'blocked' }), /占用/);
  assert(Date.now() - start < 4000, 'lock wait should stay bounded');
  // Live lock file must still exist untouched.
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).nonce, 'live-lock');
  await rm(lockPath);

  // Persistent binding generations across two separate vault instances sharing disk.
  const gen1 = storeA.generations().canvas;
  assert.ok(gen1);
  assert.equal(storeB.generations().canvas, gen1);
  assert.equal(storeA.read().__generations__, undefined);

  // Disconnect + reconnect with the exact same token rotates the persisted generation.
  storeB.update({ CANVAS_TOKEN: undefined });
  const genAfterDisconnect = storeA.generations().canvas;
  assert.notEqual(genAfterDisconnect, gen1);
  storeB.update({ CANVAS_TOKEN: 'init' });
  assert.notEqual(storeA.generations().canvas, gen1);
  assert.notEqual(storeA.generations().canvas, genAfterDisconnect);

  // Same-identity campus cookie refresh keeps campus generation unchanged.
  storeA.update({ CAMPUS_JAR: { cookies: [{ key: 'a' }] }, CAMPUS_BINDING: 'bind-same' });
  const campusGen = storeA.generations().campus;
  storeB.update({ CAMPUS_JAR: { cookies: [{ key: 'b' }] }, CAMPUS_BINDING: 'bind-same' });
  assert.equal(storeA.generations().campus, campusGen);
  // New CAMPUS_BINDING rotates campus generation.
  storeB.update({ CAMPUS_JAR: { cookies: [{ key: 'c' }] }, CAMPUS_BINDING: 'bind-new' });
  assert.notEqual(storeA.generations().campus, campusGen);
});

test('paired env credentials (mail, shuiyuan) never mix with vault values when partially configured', async () => {
  const { memoryStore, serviceEnvState } = await import('../runtime.mjs');
  const store = memoryStore();
  store.update({
    MAIL_USER: 'old@sjtu.edu.cn',
    MAIL_PASSWORD: 'old-mail-password',
    SHUIYUAN_KEY: 'old-sy-key',
    SHUIYUAN_CLIENT_ID: 'old-sy-client',
  });

  const cases = [
    {
      service: 'mail',
      env: { SJTU_MAIL_USER: 'new@sjtu.edu.cn' },
      present: 'MAIL_USER',
      missing: 'MAIL_PASSWORD',
      missingEnv: 'SJTU_MAIL_PASSWORD',
      secretVal: 'old-mail-password',
    },
    {
      service: 'mail',
      env: { SJTU_MAIL_PASSWORD: 'new-mail-password' },
      present: 'MAIL_PASSWORD',
      missing: 'MAIL_USER',
      missingEnv: 'SJTU_MAIL_USER',
      secretVal: 'old@sjtu.edu.cn',
    },
    {
      service: 'shuiyuan',
      env: { SJTU_SHUIYUAN_CLIENT_ID: 'new-sy-client' },
      present: 'SHUIYUAN_CLIENT_ID',
      missing: 'SHUIYUAN_KEY',
      missingEnv: 'SJTU_SHUIYUAN_KEY',
      secretVal: 'old-sy-key',
    },
    {
      service: 'shuiyuan',
      env: { SJTU_SHUIYUAN_KEY: 'new-sy-key' },
      present: 'SHUIYUAN_KEY',
      missing: 'SHUIYUAN_CLIENT_ID',
      missingEnv: 'SJTU_SHUIYUAN_CLIENT_ID',
      secretVal: 'old-sy-client',
    },
  ];

  for (const c of cases) {
    const st = serviceEnvState(c.service, c.env);
    assert.equal(st.managed, true);
    assert.equal(st.partial, true);
    assert.equal(st.complete, false);

    const cfg = settings(store, c.env);
    assert.equal(cfg.get(c.missing), undefined);
    assert.equal(cfg.account(c.service), null);
    const status = cfg.status();
    assert.equal(status.configured[c.service], false);
    assert.deepEqual(status.incomplete[c.service], [c.missingEnv]);
    assert(!JSON.stringify(status).includes(c.secretVal));
    assert.throws(() => cfg.secret(c.present), new RegExp(c.missingEnv));
    assert.throws(() => cfg.secret(c.missing), new RegExp(c.missingEnv));
  }
});
