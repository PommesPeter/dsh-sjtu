import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { ImapFlow } from 'imapflow';
import { createIO, settings } from '../runtime.mjs';
import { createResourceStore } from '../services/resource-refs.mjs';
import resources, { exposeResources } from '../services/resources.mjs';
import canvas from '../services/canvas.mjs';
import mail, { createMailCache } from '../services/mail.mjs';
import pan from '../services/pan.mjs';
import { apply } from '../index.mjs';

async function setup(t, fetch = () => assert.fail('unexpected network access')) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-refs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    SJTU_CANVAS_TOKEN: 'private-token',
    SJTU_MAIL_USER: 'test@sjtu.edu.cn',
    SJTU_MAIL_PASSWORD: 'private-password',
    SJTU_CAMPUS_JAR: '{"cookies":[]}',
  };
  const io = createIO(new AbortController().signal, settings({ read: () => ({}) }, env), dir, fetch);
  io.mailCache = createMailCache();
  const store = createResourceStore();
  io.refs = store.bind(io);
  const run = async (op, args = {}) => {
    const tool = [...resources, ...canvas, ...mail, ...pan].find((s) => s.name === 'sjtu_' + op);
    const result = await exposeResources(op, args, await tool.run(args, io), io);
    assert.doesNotMatch(JSON.stringify(result), /private-token|private-password|signed-secret/);
    return result;
  };
  const local = async (name, data) => {
    const file = await io.save(name, new Response(data));
    return (await exposeResources('canvas_download', {}, file, io)).ref;
  };
  return { dir, io, run, local, store };
}

test('live Canvas page, attachment, continuation and draft share one reference without confusing page and file', async (t) => {
  let downloads = 0;
  const { dir, run } = await setup(t, (url) => {
    if (url.pathname.endsWith('/pages')) return Response.json([{ url: 'lesson', title: '课件' }]);
    if (url.pathname.endsWith('/pages/lesson'))
      return Response.json({
        title: '课件',
        body: '<p>摘要</p>',
        attachments: [{ id: 7, filename: '讲义.txt' }],
      });
    if (url.pathname.endsWith('/files/7'))
      return Response.json({ url: '/file?verifier=signed-secret', filename: '讲义.txt' });
    if (url.pathname === '/file') {
      downloads++;
      return new Response('甲😺乙丙');
    }
    return Response.json([]);
  });
  const [page] = (await run('canvas_materials', { courseId: 1, kind: 'page' })).items;
  assert.equal(page.ref.id, 'canvas-page:1:lesson');
  assert.equal(page.isFile, false);
  await assert.rejects(run('read_document', { ref: page.ref }), /正文/);
  const body = await run('read_resource', { ref: page.ref });
  assert.equal(body.text, '摘要');
  const ref = body.files[0].ref;
  assert.equal(ref.id, 'canvas-file:7');
  const first = await run('read_document', { ref, limit: 2 });
  assert.equal(first.text, '甲😺');
  const rest = await run('read_document', { ref, offset: first.nextOffset });
  assert.equal(rest.text, '乙丙');
  assert.equal(rest.nextOffset, null);
  assert.equal(downloads, 1);
  assert.equal((await run('read_resource', { ref })).text, '甲😺乙丙');
  assert.equal(downloads, 2);
  const draft = { subject: '课程', to: 'test@example.org', text: '见附件' };
  await assert.rejects(run('mail_draft', { ...draft, attachmentRefs: [ref, page.ref] }), /正文/);
  await assert.rejects(
    run('mail_draft', { ...draft, attachmentRefs: [ref], attachments: 'a' }),
    /二选一|同时/,
  );
  assert.equal(downloads, 2);
  const saved = await run('mail_draft', { ...draft, attachmentRefs: [ref] });
  assert.equal(saved.sent, false);
  assert.equal(await readFile(join(dir, 'downloads', saved.attachments), 'utf8'), '甲😺乙丙');
  assert.ok(!(await readFile(join(dir, 'drafts', saved.draftId + '.json'), 'utf8')).includes(ref.key));
  const copy = await run('export_resource', { ref, directory: dir, name: '副本' });
  assert.equal(await readFile(join(dir, '副本.txt'), 'utf8'), '甲😺乙丙');
  assert.equal(copy.bytes, 13);
  await assert.rejects(run('export_resource', { ref, directory: dir, name: '副本' }), /同名/);
  await assert.rejects(run('export_resource', { ref, directory: dir, name: '../外部' }), /文件名/);
  const md = await run('export_resource', { ref: page.ref, directory: dir });
  assert.match(await readFile(md.path, 'utf8'), /摘要/);
});

test('mail index, body, attachment, UIDVALIDITY and one IMAP download across document pages', async (t) => {
  const { run, dir } = await setup(t);
  let validity = 39n;
  const row = {
    uid: 6,
    envelope: { subject: '讲义来信' },
    bodyStructure: {
      childNodes: [
        { part: '1', type: 'text/plain' },
        { part: '2', type: 'text/plain', disposition: 'attachment', parameters: { name: '讲义.md' } },
      ],
    },
  };
  const mock = (key, fn) => t.mock.method(ImapFlow.prototype, key, fn);
  mock('connect', async () => {});
  mock('close', () => {});
  mock('mailboxOpen', async (_, options) => {
    assert.equal(options.readOnly, true);
    return { uidValidity: validity, uidNext: 7, exists: 1 };
  });
  mock('fetchAll', async () => [row]);
  mock('fetchOne', async () => row);
  const download = mock('download', async (_, part) => ({
    content: Readable.from([Buffer.from(part === '1' ? '邮件正文' : '附件内容😺')]),
  }));
  await run('mail_sync');
  const titles = await run('search_resources', { query: '讲义' });
  assert.equal(titles.total, 2);
  const [msg, file] = titles.items;
  const body = await run('read_resource', { ref: msg.ref, limit: 2 });
  assert.equal(body.text, '邮件');
  assert.deepEqual(body.attachments[0].ref, file.ref);
  const start = download.mock.callCount();
  assert.equal((await run('read_resource', { ref: msg.ref, offset: 2 })).text, '正文');
  const ref = file.ref;
  assert.equal((await run('read_document', { ref, limit: 2 })).text, '附件');
  assert.equal((await run('read_document', { ref, offset: 2 })).text, '内容😺');
  assert.equal(download.mock.callCount(), start + 1);
  assert.deepEqual(await readdir(dir), []);
  const exported = await run('export_resource', { ref: msg.ref, directory: dir });
  assert.equal(await readFile(exported.path, 'utf8'), '邮件正文');
  validity++;
  await assert.rejects(run('read_document', { ref }), /UID/);
});

test('references are opaque, bound to one manager and account, and cannot follow replaced local files', async (t) => {
  const { run, io, store, local, dir } = await setup(t);
  const ref = await local('本地.txt', '数据');
  assert.equal((await run('read_document', { ref })).text, '数据');
  for (const bad of [
    { ...ref, id: '../a' },
    { ...ref, path: '/tmp' },
    { ...ref, type: 'canvas' },
    { ...ref, key: '' },
  ])
    await assert.rejects(run('read_document', { ref: bad }), /引用/);
  assert.throws(() => createResourceStore().bind(io).resolve(ref), /引用/);
  assert.throws(() => store.bind({ ...io, account: () => 'other' }).resolve(ref), /引用/);
  const path = join(dir, 'downloads', '本地.txt');
  await writeFile(path, '修改');
  await assert.rejects(run('read_document', { ref }), /更改/);
  await unlink(path);
  await symlink(join(dir, 'secret'), path);
  await assert.rejects(run('read_document', { ref }), /不可用/);
  store.clear('canvas');
  await assert.rejects(run('read_resource', { ref, offset: 1 }), /引用/);
});

test('Pan yields refs only for files, with stable pagination and exact paths', async (t) => {
  const { run, io } = await setup(t);
  io.campus = async (url) => {
    if (url.pathname.includes('sso-login-redirect'))
      return Response.redirect('https://pan.sjtu.edu.cn/?code=abc');
    if (url.pathname.includes('verify-account-login')) return Response.json({ userToken: 'private-token' });
    if (url.pathname.endsWith('/personal'))
      return Response.json({ libraryId: 'l', spaceId: 's', accessToken: 'private-token' });
    if (url.pathname.includes('/file/')) {
      assert.ok(decodeURIComponent(url.pathname).endsWith('/资料/a.md'));
      return new Response('这是云盘资料');
    }
    return Response.json({
      contents: ['..', 'sub', 'a.md', 'b.md', 'c.md'].map((name) => ({
        name,
        type: name === 'sub' ? 'dir' : 'file',
      })),
    });
  };
  const { files } = await run('pan_list', { path: '资料' });
  assert.ok(!files[0].ref && !files[1].ref);
  const first = await run('search_resources', { source: 'pan', limit: 1 });
  const more = await run('search_resources', { source: 'pan', offset: first.nextOffset });
  assert.deepEqual(
    [...first.items, ...more.items].map((r) => r.title),
    ['a.md', 'b.md', 'c.md'],
  );
  assert.equal((await run('read_document', { ref: files[2].ref })).text, '这是云盘资料');
});

test('host rejects unapproved exports and reads a Canvas ref through the compact tool', async (t) => {
  const before = { ...process.env };
  const tools = new Map();
  process.env.SJTU_WEB_STORE = 'memory';
  process.env.SJTU_TOOL_MODE = 'compact';
  process.env.SJTU_CANVAS_TOKEN = 'private-token';
  t.after(() => {
    process.env = before;
  });
  apply({ tools: { register: (tool) => tools.set(tool.name, tool) }, get: () => undefined });
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname.endsWith('pages/chapter')) return Response.json({ body: '章节', title: '章' });
    return Response.json(url.pathname.endsWith('/pages') ? [{ url: 'chapter', title: '章' }] : []);
  });
  const run = (op, args = {}) =>
    tools.get('sjtu').execute({ op, args }, { signal: AbortSignal.timeout(6000) });
  const { ref } = (await run('canvas_materials', { kind: 'page', courseId: 5 })).items[0];
  assert.equal((await run('read_resource', { ref })).text, '章节');
  await assert.rejects(run('export_resource', { ref, directory: tmpdir() }), {
    code: 'APPROVAL_UNAVAILABLE',
  });
  process.env.SJTU_CANVAS_TOKEN = 'another';
  await assert.rejects(run('read_resource', { ref }), /引用/);
});

// Minimal stored ZIPs keep the tests offline and make slide order explicit.
function zip(files) {
  const local = [],
    central = [];
  let size = 0;
  for (const [path, value] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = Buffer.from(value);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc32(data), 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50);
    h.copy(c, 6, 4, 30);
    c.writeUInt32LE(size, 42);
    local.push(h, name, data);
    central.push(c, name);
    size += h.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(size, 16);
  return Buffer.concat([...local, ...central, end]);
}

test('DOCX extracts entities and PPTX preserves presentation order instead of archive order', async (t) => {
  const { run, local } = await setup(t);
  const types = (path, kind) =>
    '<Types><Override PartName="/' +
    path +
    '" ContentType="application/vnd.openxmlformats-officedocument.' +
    kind +
    '.main+xml"/></Types>';
  const word = await local(
    'notes.docx',
    zip({
      '[Content_Types].xml': types('word/document.xml', 'wordprocessingml.document'),
      'word/document.xml':
        '<w:document xmlns:w="w"><w:p><w:r><w:t>你好 &amp; SJTU</w:t></w:r></w:p></w:document>',
    }),
  );
  assert.equal((await run('read_document', { ref: word })).text, '你好 & SJTU');
  const slides = await local(
    'talk.pptx',
    zip({
      '[Content_Types].xml': types('ppt/presentation.xml', 'presentationml.presentation'),
      'ppt/slides/slide1.xml': '<p><t>末页</t></p>',
      'ppt/slides/slide2.xml': '<p><t>首页</t></p>',
      'ppt/presentation.xml': '<p xmlns:r="test/relationships"><sldId r:id="b"/><sldId r:id="a"/></p>',
      'ppt/_rels/presentation.xml.rels':
        '<rels><Relationship Id="a" Target="slides/slide1.xml" Type="test/slide"/>' +
        '<Relationship Id="b" Target="slides/slide2.xml" Type="test/slide"/></rels>',
    }),
  );
  const result = await run('read_document', { ref: slides });
  assert.equal(result.pages, 2);
  assert.equal(result.text, '[1]\n首页\n\n[2]\n末页');
});

function pdf() {
  const page = 'BT /F1 12 Tf 20 50 Td (Sample campus document) Tj ET';
  let data = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + page.length + ' >>\nstream\n' + page + '\nendstream',
  ]) {
    offsets.push(data.length);
    data += offsets.length + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const xref = data.length;
  data += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets) data += String(offset).padStart(10, '0') + ' 00000 n \n';
  return data + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}

test('PDF is parsed locally and mismatched, invalid and oversized files are rejected', async (t) => {
  const { run, local } = await setup(t);
  const ref = await local('reading.pdf', pdf());
  const parsed = await run('read_document', { ref });
  assert.equal(parsed.pages, 1);
  assert.equal(parsed.text, '[1]\nSample campus document');
  for (const name of ['fake.pdf', 'fake.docx', 'fake.pptx', 'bad.exe', 'embedded-null.txt']) {
    const bad = await local(name, 'ABC\0');
    await assert.rejects(run('read_document', { ref: bad }), /解析/);
  }
  const huge = await local('huge.txt', 'x'.repeat(2_000_001));
  await assert.rejects(run('read_document', { ref: huge }), /解析/);
});

test('partial drafts roll back files, and oversized responses never get parsed', async (t) => {
  const { run, io, dir } = await setup(t, (url) => {
    if (url.pathname.endsWith('/files/2'))
      return Response.json({ url: '/2', filename: 'b.txt', size: 100_000_000 });
    if (url.pathname.endsWith('/files/1')) return Response.json({ url: '/1', filename: 'a.txt', size: 2 });
    return new Response('ok');
  });
  const result = await exposeResources(
    'canvas_read',
    {},
    {
      courseId: 5,
      files: [
        { fileId: 1, name: 'a.txt' },
        { fileId: 2, name: 'b.txt' },
      ],
    },
    io,
  );
  const attachmentRefs = result.files.map((file) => file.ref);
  await assert.rejects(run('read_document', { ref: attachmentRefs[1] }), /大小/);
  await assert.rejects(
    run('mail_draft', {
      to: 'a@example.org',
      subject: 'test',
      text: 'draft',
      attachmentRefs,
    }),
    /大小/,
  );
  assert.deepEqual(await readdir(join(dir, 'downloads')), []);
});

test('an expired continuation reloads, invalidated refs cannot read cached content or finish a late load', async (t) => {
  const { io, store, local } = await setup(t);
  const ref = await local('clock.txt', 'fresh');
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  let calls = 0;
  const get = () => io.refs.read(ref, 2, async () => ({ text: 'v' + ++calls }));
  assert.equal((await get()).text, 'v1');
  assert.equal((await get()).text, 'v1');
  clock = 301_000;
  assert.equal((await get()).text, 'v2');
  const deferred = Promise.withResolvers();
  const late = io.refs.read(ref, 0, () => deferred.promise);
  store.clear('canvas');
  deferred.resolve({ text: 'old' });
  await assert.rejects(late, /引用/);
  assert.throws(() => store.bind(io).resolve(ref), /引用/);
});

test('flat export checks approval, freezes arguments, and rejects an account change during approval', async (t) => {
  const { dir } = await setup(t);
  const before = { ...process.env };
  const tools = new Map();
  process.env.SJTU_WEB_STORE = 'memory';
  process.env.SJTU_TOOL_MODE = 'flat';
  process.env.SJTU_CANVAS_TOKEN = 'private-token';
  t.after(() => {
    process.env = before;
  });
  let decision = 'rejected',
    change = false,
    requests = 0,
    approvals = 0;
  const args = { name: '工作', directory: dir };
  const approval = {
    async request({ reason }) {
      approvals++;
      assert.doesNotMatch(reason, /private-token/);
      args.name = 'changed';
      if (change) process.env.SJTU_CANVAS_TOKEN = 'new-owner';
      return decision;
    },
  };
  apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    get: (key) => (key === 'approval' ? approval : undefined),
  });
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname.endsWith('/files/5'))
      return Response.json({ filename: 'report.txt', url: '/sample', size: 2 });
    if (url.pathname === '/sample') {
      requests++;
      return new Response('ok');
    }
    return Response.json(url.pathname.endsWith('/files') ? [{ id: 5, display_name: 'report.txt' }] : []);
  });
  const run = (name, input) =>
    tools.get('sjtu_' + name).execute(input, { signal: AbortSignal.timeout(5000), agent: {} });
  args.ref = (await run('canvas_materials', { kind: 'file', courseId: 12 })).items[0].ref;
  await assert.rejects(run('export_resource', args), { code: 'APPROVAL_REJECTED' });
  assert.equal(requests, 0);
  args.name = '工作';
  decision = 'allowed-once';
  await run('export_resource', args);
  assert.equal(await readFile(join(dir, '工作.txt'), 'utf8'), 'ok');
  change = true;
  await assert.rejects(run('export_resource', args), { code: 'APPROVAL_INVALIDATED' });
  assert.equal(approvals, 3);
  assert.equal(requests, 1);
  assert.deepEqual(await readdir(dir), ['工作.txt']);
});

test('search joins persisted Canvas titles and synced mail without network access, preserving legacy source IDs', async (t) => {
  let offline = false;
  const { io, run } = await setup(t, (url) => {
    assert.equal(offline, false);
    if (url.pathname.endsWith('/courses')) return Response.json([{ id: 1, name: '模拟' }]);
    if (url.pathname.endsWith('/files')) return Response.json([{ id: 8, display_name: '汇报.pdf' }]);
    return Response.json([]);
  });
  await run('refresh_canvas_courses');
  await run('refresh_canvas_course', { courseId: 1 });
  offline = true;
  io.mailCache.forUser('test@sjtu.edu.cn').folders.set('INBOX', {
    folder: 'INBOX',
    uidValidity: 123,
    items: new Map([
      [8, { uid: 8, subject: '汇报', attachmentIndex: [{ filename: '汇报.docx', part: '2' }] }],
    ]),
  });
  const hits = await run('search_resources', { query: '汇报', filesOnly: true });
  assert.equal(hits.total, 2);
  assert.equal(hits.items[0].ref.id, 'canvas-file:8');
  assert.equal(hits.items[1].ref.type, 'attachment');
  const canvasHit = (await run('search_canvas_sources', {})).items[0];
  assert.deepEqual(canvasHit.ref, hits.items[0].ref);
  assert.equal((await run('search_resources', { source: 'mail' })).total, 2);
  assert.equal((await run('search_resources', { source: 'canvas' })).total, 1);
});
