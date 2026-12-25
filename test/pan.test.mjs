import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CookieJar } from 'tough-cookie';
import { createIO } from '../runtime.mjs';
import queries, { changes } from '../services/pan.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const jar = new CookieJar();
  jar.setCookieSync('session=only-campus; Secure', 'https://pan.sjtu.edu.cn/');
  const sent = [];
  const io = createIO(
    new AbortController().signal,
    { secret: () => jar.serializeSync() },
    dir,
    async (url, init) => {
      sent.push({ url: new URL(url), init });
      if (url.hostname === 'objects.example.org') {
        assert(!new Headers(init.headers).has('Cookie'));
        if (init.method === 'PUT') return new Response(null, { status: 204 });
        return new Response('example');
      }
      assert.equal(url.hostname, 'pan.sjtu.edu.cn');
      assert.equal(init.headers.get('cookie'), 'session=only-campus');
      if (url.pathname.includes('sso-login-redirect'))
        return Response.redirect('https://pan.sjtu.edu.cn/?code=returned');
      if (url.pathname.includes('verify-account-login')) return Response.json({ userToken: 'personal' });
      if (url.pathname.endsWith('/personal'))
        return Response.json({ accessToken: 'space-token', libraryId: 'lib', spaceId: 'me' });
      assert.equal(url.searchParams.get('access_token'), 'space-token');
      if (url.searchParams.has('multipart'))
        return Response.json({
          confirmKey: 'accept',
          domain: 'objects.example.org',
          path: '/content',
          uploadId: 'upload',
          parts: {
            1: { headers: { Cookie: 'ignore', Authorization: 'signed' } },
            2: { headers: { Authorization: 'signed' } },
          },
        });
      if (url.searchParams.has('confirm')) return new Response(null, { status: 204 });
      if (url.pathname.includes('/file/'))
        return Response.redirect('https://objects.example.org/lecture?sig=temp');
      return Response.json({ contents: [{ name: 'report.pdf', type: 'file', private: 'hidden' }] });
    },
  );
  return { io, sent };
}

const [list, download] = queries;
const upload = changes.find((c) => c.name === 'sjtu_pan_upload');
test('Pan SSO, listing, and signed download keep credentials with their own origin', async (t) => {
  const { io, sent } = await fixture(t);
  const result = await list.run({ path: '选修/2026 #1' }, io);
  assert.deepEqual(result.files, [{ name: 'report.pdf', type: 'file' }]);
  assert.equal(decodeURIComponent(sent.at(-1).url.pathname), '/api/v1/directory/lib/me/选修/2026 #1');
  const saved = await download.run({ path: '选修/课件.pdf' }, io);
  assert.equal(await readFile(saved.path, 'utf8'), 'example');
  assert(!JSON.stringify([result, saved]).includes('space-token'));
});

test('upload forbids arbitrary files, sends bounded parts then confirms without overwrite', async (t) => {
  const { io, sent } = await fixture(t);
  const dir = join(io.home, 'downloads');
  await mkdir(dir);
  await writeFile(join(dir, 'a.pdf'), Buffer.alloc(4 * 1024 ** 2 + 7));
  await symlink(join(dir, 'a.pdf'), join(dir, 'link'));
  for (const filename of ['../outside', 'link'])
    await assert.rejects(upload.run({ filename, path: 'report.pdf' }, io));
  await assert.rejects(download.run({ path: 'folder/../report.pdf' }, io));
  assert.equal(sent.length, 0);
  const result = await upload.run({ filename: 'a.pdf', path: '报告.pdf' }, io);
  const parts = sent.filter((r) => r.url.hostname === 'objects.example.org');
  assert.deepEqual(
    parts.map((r) => r.init.body.length),
    [4 * 1024 ** 2, 7],
  );
  assert.equal(parts[0].init.headers.get('Authorization'), 'signed');
  assert.equal(result.uploaded, '报告.pdf');
  assert(sent.at(-1).url.searchParams.has('confirm'));
  assert.equal(sent.at(-1).url.searchParams.get('conflict_resolution_strategy'), 'ask');
});

test('pan_download rejects 206, length mismatch, and login HTML on direct and redirected responses while allowing empty files and HTML attachments', async (t) => {
  const { captureUploadSnapshot } = await import('../services/pan.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'pan-dl-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const jar = new CookieJar();
  jar.setCookieSync('session=only-campus; Secure', 'https://pan.sjtu.edu.cn/');

  const makeIO = (fileReply, storageReply) =>
    createIO(
      new AbortController().signal,
      { secret: () => jar.serializeSync() },
      dir,
      async (url, init) => {
        if (url.hostname === 'objects.example.org') {
          assert(!new Headers(init.headers).has('Cookie'));
          return storageReply(url);
        }
        if (url.pathname.includes('sso-login-redirect'))
          return Response.redirect('https://pan.sjtu.edu.cn/?code=returned');
        if (url.pathname.includes('verify-account-login')) return Response.json({ userToken: 'personal' });
        if (url.pathname.endsWith('/personal'))
          return Response.json({ accessToken: 'space-token', libraryId: 'lib', spaceId: 'me' });
        return fileReply(url);
      },
    );

  // Direct 206 rejected
  await assert.rejects(
    download.run(
      { path: 'a.bin' },
      makeIO(() => new Response('part', { status: 206 })),
    ),
    /206/,
  );
  // Redirected 206 rejected
  await assert.rejects(
    download.run(
      { path: 'b.bin' },
      makeIO(
        () => Response.redirect('https://objects.example.org/b'),
        () => new Response('part', { status: 206 }),
      ),
    ),
    /206/,
  );
  // Length mismatch rejected
  await assert.rejects(
    download.run(
      { path: 'c.bin' },
      makeIO(() => new Response('abc', { status: 200, headers: { 'content-length': '10' } })),
    ),
    /不完整/,
  );
  // Login HTML on direct response rejected
  await assert.rejects(
    download.run(
      { path: 'd.pdf' },
      makeIO(
        () =>
          new Response('<html><title>上海交通大学统一身份认证</title></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      ),
    ),
    /单点登录/,
  );
  // Login HTML on redirected response rejected
  await assert.rejects(
    download.run(
      { path: 'e.pdf' },
      makeIO(
        () => Response.redirect('https://objects.example.org/e'),
        () =>
          new Response('<html><form action="https://jaccount.sjtu.edu.cn/jaccount/login"></form></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      ),
    ),
    /单点登录/,
  );
  // Empty 200 file succeeds
  const empty = await download.run(
    { path: 'empty.txt' },
    makeIO(() => new Response(new Uint8Array(0), { status: 200, headers: { 'content-length': '0' } })),
  );
  assert.equal(empty.bytes, 0);
  // Legitimate HTML attachment succeeds
  const htmlFile = await download.run(
    { path: 'notes.html' },
    makeIO(
      () =>
        new Response('<html><title>Lecture Notes</title><p>Hello</p></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    ),
  );
  assert.match(await readFile(htmlFile.path, 'utf8'), /Lecture Notes/);

  // upload detects modified file against pre-approval snapshot with 0 network calls
  const dlDir = join(dir, 'downloads');
  const filePath = join(dlDir, 'snap.txt');
  await writeFile(filePath, 'original-content');
  const snap = await captureUploadSnapshot('snap.txt', dir);
  await writeFile(filePath, 'tampered-content');
  let called = false;
  const uploadIO = makeIO(() => {
    called = true;
    return new Response('nope');
  });
  uploadIO.uploadSnapshot = snap;
  await assert.rejects(upload.run({ filename: 'snap.txt', path: 'snap.txt' }, uploadIO), /已变化/);
  assert.equal(called, false);
});

test('pan_upload detects mid-upload Part 2 tamper even with same size and mtime before sending Part 2 PUT', async (t) => {
  const { utimes, stat } = await import('node:fs/promises');
  const { captureUploadSnapshot } = await import('../services/pan.mjs');
  const { io } = await fixture(t);
  const dlDir = join(io.home, 'downloads');
  await mkdir(dlDir, { recursive: true });
  const filePath = join(dlDir, 'big.bin');
  const size = 4 * 1024 * 1024 + 16;
  const buf = Buffer.alloc(size, 0x41);
  await writeFile(filePath, buf);
  const before = await stat(filePath);
  const snap = await captureUploadSnapshot('big.bin', io.home);

  const puts = [];
  const origFetch = io.fetch;
  io.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'objects.example.org' && init?.method === 'PUT') {
      const partNum = u.searchParams.get('partNumber');
      puts.push(partNum);
      if (partNum === '1') {
        // Tamper Part 2 bytes in-place, preserving exact length and mtime!
        const tampered = Buffer.from(buf);
        tampered[4 * 1024 * 1024] = 0x42;
        await writeFile(filePath, tampered);
        await utimes(filePath, before.atime, before.mtime);
      }
      return new Response(null, { status: 204 });
    }
    return origFetch(url, init);
  };
  io.uploadSnapshot = snap;
  await assert.rejects(upload.run({ filename: 'big.bin', path: 'big.bin' }, io), /已变化/);
  assert.deepEqual(puts, ['1']);
});

test('pan_upload allows ctimeMs-only metadata change via SHA-256 recheck while rejecting tamper, mode, replace and hardlink changes', async (t) => {
  const { chmod, link, rename, stat, unlink, utimes } = await import('node:fs/promises');
  const { captureUploadSnapshot, verifyUploadMetadata } = await import('../services/pan.mjs');
  const { io } = await fixture(t);
  const dlDir = join(io.home, 'downloads');
  await mkdir(dlDir, { recursive: true });
  const filePath = join(dlDir, 'meta.bin');
  const content = Buffer.alloc(4 * 1024 * 1024 + 12, 0x5a);
  await writeFile(filePath, content);
  const snap = await captureUploadSnapshot('meta.bin', io.home);

  // 1) Simulate ctimeMs-only bump (same dev, ino, size, mtimeMs, mode, nlink, content)
  const ctimeChangedSnap = { ...snap, ctimeMs: snap.ctimeMs - 5000 };
  assert.equal(await verifyUploadMetadata(ctimeChangedSnap), true);
  // Also allow full multi-part upload when only ctimeMs differs
  io.uploadSnapshot = ctimeChangedSnap;
  const uploaded = await upload.run({ filename: 'meta.bin', path: 'meta.bin' }, io);
  assert.equal(uploaded.bytes, content.length);

  // 2) ctimeMs change + same-length in-place tamper + restored mtime MUST fail verifyUploadMetadata
  const stBefore = await stat(filePath);
  const tampered = Buffer.from(content);
  tampered[tampered.length - 1] = 0x5b;
  await writeFile(filePath, tampered);
  await utimes(filePath, stBefore.atime, stBefore.mtime);
  assert.equal(await verifyUploadMetadata(ctimeChangedSnap), false);

  // Restore original content & mtime for subsequent identity checks
  await writeFile(filePath, content);
  await utimes(filePath, stBefore.atime, stBefore.mtime);
  const freshSnap = await captureUploadSnapshot('meta.bin', io.home);

  // 3) Permission (mode) change rejected
  await chmod(filePath, 0o600);
  const modeChanged = (await stat(filePath)).mode !== freshSnap.mode;
  if (modeChanged) assert.equal(await verifyUploadMetadata(freshSnap), false);
  await chmod(filePath, freshSnap.mode & 0o777);

  // 4) Hardlink (nlink > 1) rejected
  const extraLink = join(dlDir, 'meta-link.bin');
  await link(filePath, extraLink);
  assert.equal(await verifyUploadMetadata(freshSnap), false);
  await unlink(extraLink);

  // 5) Replacement (new inode, same name/size/mtime) rejected
  const replacement = join(dlDir, 'meta-new.bin');
  await writeFile(replacement, content);
  await utimes(replacement, stBefore.atime, stBefore.mtime);
  await rename(replacement, filePath);
  assert.equal(await verifyUploadMetadata(freshSnap), false);
});
