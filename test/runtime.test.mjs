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
