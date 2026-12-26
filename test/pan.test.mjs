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
