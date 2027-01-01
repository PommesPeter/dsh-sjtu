import { pdf } from './sample-pdf.mjs';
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
  const headings = await local(
    'headings.docx',
    zip({
      '[Content_Types].xml': types('word/document.xml', 'wordprocessingml.document'),
      'word/document.xml':
        '<w:document xmlns:w="w"><w:p><w:r><w:t>  😺 前言</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>关键步骤</w:t></w:r></w:p></w:document>',
    }),
  );
  const heading = await run('document_outline', { ref: headings });
  assert.deepEqual(heading.items, [{ title: '关键步骤', level: 2, offset: 5 }]);
  assert.equal(
    (await run('read_document', { ref: headings, offset: heading.items[0].offset })).text,
    '关键步骤',
  );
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

test('303-page PDF keeps true pages, bookmarks and blank-page warnings across search and range reads', async (t) => {
  const { run, local } = await setup(t);
  const pages = Array.from({ length: 303 }, (_, i) => 'Lecture ' + (i + 1));
  pages[36] = 'PPO definition';
  pages[37] = '';
  pages[302] = 'PPO review';
  const ref = await local('long.pdf', pdf(pages, { title: 'Policy optimization', page: 37 }));
  const outline = await run('document_outline', { ref });
  assert.equal(outline.pages, 303);
  assert.equal(outline.kind, 'bookmarks');
  assert.deepEqual(outline.items, [{ title: 'Policy optimization', page: 37 }]);
  const hits = await run('search_document', { ref, query: 'PPO' });
  assert.deepEqual(
    hits.items.map((x) => x.page),
    [37, 303],
  );
  assert.deepEqual(hits.pagesWithoutText, [38]);
  assert.match(hits.warning, /ocr_document/);
  const jump = await run('read_document', { ref, offset: hits.items[1].offset });
  assert.equal(jump.firstPage, 303);
  assert.equal(jump.text, 'PPO review');
  const range = { ref, startPage: 30, endPage: 40, limit: 53 };
  let data = await run('read_document', range);
  assert.equal(data.firstPage, 30);
  let text = data.text;
  let missing = data.pagesWithoutText ?? [];
  while (data.nextOffset !== null) {
    data = await run('read_document', { ...range, offset: data.nextOffset });
    text += data.text;
    missing.push(...(data.pagesWithoutText ?? []));
  }
  assert.equal(data.lastPage, 40);
  assert(missing.includes(38));
  assert.equal(
    text,
    pages
      .slice(29, 40)
      .map((p, i) => '[' + (30 + i) + ']\n' + p)
      .join('\n\n'),
  );
  const only = await run('read_document', { ref, startPage: 37 });
  assert.equal(only.text, '[37]\nPPO definition');
  assert.equal(only.warning, undefined);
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

async function editionFixture(t) {
  const state = { version: 1, body: 'AAAA1111', partial: false, missing: false, requests: [], downloads: 0 };
  const file = () => ({
    id: 9,
    display_name: 'lecture.txt',
    size: 8,
    ...(state.undated ? {} : { updated_at: '2026-12-0' + state.version + 'T01:00:00Z' }),
  });
  const ctx = await setup(t, async (url) => {
    state.requests.push(url.pathname);
    if (url.pathname.endsWith('/courses'))
      return Response.json([{ id: 4, name: '网络', course_code: 'CS101' }]);
    if (url.pathname.endsWith('/files')) {
      if (state.partial) return new Response('', { status: 403 });
      const items = state.missing ? [] : [file()];
      if (state.pauseListing) {
        state.pauseListing = false;
        state.started.resolve();
        await state.hold.promise;
      }
      return Response.json(items);
    }
    if (state.blockPages && url.pathname.endsWith('/pages')) return new Response(null, { status: 403 });
    if (state.module && url.pathname.endsWith('/modules'))
      return Response.json([{ id: 100, items: [{ type: 'File', content_id: 9, title: 'lecture.txt' }] }]);
    if (url.pathname.endsWith('/files/9'))
      return state.missing
        ? new Response('', { status: 404 })
        : Response.json({ ...file(), url: '/lecture' });
    if (url.pathname === '/lecture') {
      state.downloads++;
      const snapshot = state.body;
      if (state.hold) {
        state.started.resolve();
        await state.hold.promise;
      }
      return new Response(snapshot);
    }
    return Response.json([]);
  });
  const sync = () => ctx.run('refresh_canvas_course', { courseId: 4 });
  const search = () => ctx.run('search_resources', { source: 'canvas', query: 'lecture' });
  const list = () => ctx.run('canvas_materials', { courseId: 4, kind: 'file' });
  const draft = (ref) =>
    ctx.run('mail_draft', {
      to: 'student@example.org',
      subject: '课程',
      text: '材料',
      attachmentRefs: [ref],
    });
  await ctx.run('refresh_canvas_courses');
  return { ...ctx, state, search, sync, list, draft };
}

test('a same-size Canvas replacement invalidates continuation, export and draft, even after a cache refresh', async (t) => {
  const { state, sync, search, run, dir, draft } = await editionFixture(t);
  await sync();
  const { ref } = (await search()).items[0];
  assert.equal((await run('read_document', { ref, limit: 4 })).text, 'AAAA');
  state.version = 2;
  state.body = 'BBBB2222';
  assert.equal((await sync()).complete, true);
  await assert.rejects(run('read_document', { ref, offset: 4 }), /引用|更新/);
  await assert.rejects(draft(ref), /引用|更新/);
  await assert.rejects(run('export_resource', { ref, directory: dir }), /引用|更新/);
  const fresh = (await search()).items[0];
  assert.notEqual(fresh.ref.key, ref.key);
  assert.equal(fresh.courseId, 4);
  assert.equal(fresh.courseName, '网络');
  assert.equal(fresh.updatedAt, '2026-12-02T01:00:00Z');
  assert.equal((await run('read_document', { ref: fresh.ref })).text, 'BBBB2222');
});

test('Canvas file content changes cannot silently enter export or draft when metadata is absent', async (t) => {
  const { run, dir, state, list, draft } = await editionFixture(t);
  state.undated = true;
  for (const op of ['export_resource', 'mail_draft']) {
    state.body = 'AAAA1111';
    const { ref } = (await list()).items[0];
    await run('read_document', { ref });
    state.body = 'BBBB2222';
    const attempt = op === 'mail_draft' ? draft(ref) : run(op, { ref, directory: dir });
    await assert.rejects(attempt, /更新|变化|变更/);
    await assert.rejects(run('read_document', { ref, offset: 1 }), /引用|更新/);
    assert.deepEqual(await readdir(dir), ['canvas.sqlite']);
  }
});

test('partial sync retains old material with a warning but complete removal cannot resurface through recent refs', async (t) => {
  const { run, io, state, sync, search } = await editionFixture(t);
  await sync();
  const { ref } = (await search()).items[0];
  await run('read_resource', { ref, limit: 3 });
  state.partial = true;
  assert.equal((await sync()).complete, false);
  const partial = await search();
  assert.equal(partial.total, 1);
  assert.equal(partial.items[0].stale, true);
  assert.ok(partial.items[0].syncedAt);
  assert.ok(partial.coverage.warnings.length);
  io.refs.resolve(ref);
  state.partial = false;
  state.missing = true;
  assert.equal((await sync()).complete, true);
  assert.equal((await search()).total, 0);
  await assert.rejects(run('read_resource', { ref, offset: 3 }), /引用|更新/);
});

test('Canvas legacy ID export also checks the digest of a file already read by ref', async (t) => {
  const { state, run, sync, search, dir } = await editionFixture(t);
  state.undated = true;
  await sync();
  const { ref } = (await search()).items[0];
  await run('read_document', { ref });
  state.body = 'BBBB2222';
  await assert.rejects(run('link_canvas_source', { sourceId: ref.id, directory: dir }), {
    code: 'SJTU_RESOURCE_CHANGED',
  });
  assert.deepEqual(await readdir(dir), ['canvas.sqlite']);
});

test('a slow download started before a course refresh cannot publish stale content', async (t) => {
  const { state, run, list, sync, search } = await editionFixture(t);
  const { ref } = (await list()).items[0];
  state.hold = Promise.withResolvers();
  state.started = Promise.withResolvers();
  const pending = run('read_document', { ref });
  const check = assert.rejects(pending, /引用|更新|变更/);
  await state.started.promise;
  state.version++;
  state.body = 'BBBB2222';
  await sync();
  state.hold.resolve();
  await check;
  assert.equal((await run('read_document', { ref: (await search()).items[0].ref })).text, 'BBBB2222');
});

test('a stale SQLite title or an undated module does not downgrade a live file revision', async (t) => {
  const { state, sync, run, list, search } = await editionFixture(t);
  await sync();
  state.version++;
  state.body = 'BBBB2222';
  const live = (await list()).items[0];
  assert.equal((await run('read_document', { ref: live.ref, limit: 4 })).text, 'BBBB');
  const indexed = (await search()).items[0];
  assert.equal(indexed.updatedAt, live.updatedAt);
  assert.deepEqual(indexed.ref, live.ref);
  state.partial = true;
  state.module = true;
  await sync();
  assert.deepEqual((await list()).items[0].ref, live.ref);
  assert.deepEqual((await search()).items[0].ref, live.ref);
  assert.equal((await run('read_resource', { ref: live.ref, offset: 4 })).text, '2222');
  assert.equal(state.downloads, 1);
});

test('a failed page sync cannot resurrect a deleted file from the successful files branch', async (t) => {
  const { state, run, sync, search } = await editionFixture(t);
  await sync();
  const { ref } = (await search()).items[0];
  state.missing = state.blockPages = true;
  assert.equal((await sync()).complete, false);
  assert.equal((await search()).total, 0);
  await assert.rejects(run('read_resource', { ref }), { code: 'SJTU_REFERENCE_EXPIRED' });
});

test('a delayed older course refresh or listing cannot replace the newest successful sync', async (t) => {
  const { createCanvasActivityCache } = await import('../services/canvas-api.mjs');
  for (const action of ['list', 'sync']) {
    const { state, sync, list, search, io } = await editionFixture(t);
    io.canvasActivityCache = createCanvasActivityCache();
    state.hold = Promise.withResolvers();
    state.started = Promise.withResolvers();
    state.pauseListing = true;
    const pending = action === 'list' ? list() : sync();
    const rejected = assert.rejects(pending, { code: 'SJTU_STALE_REQUEST' });
    await state.started.promise;
    state.version++;
    await sync();
    const first = (await search()).items[0];
    state.hold.resolve();
    await rejected;
    const latest = (await search()).items[0];
    assert.equal(latest.updatedAt, '2026-12-02T01:00:00Z');
    assert.deepEqual(latest.ref, first.ref);
    assert.equal(io.canvasActivityCache.pendingSize, 0);
  }
});

test('concurrent cold document readers share one download and parse, and cancelling one keeps the others alive', async (t) => {
  const { io, state, list, store } = await editionFixture(t);
  const { ref } = (await list()).items[0];
  const read = resources.find((x) => x.name === 'sjtu_read_document').run;
  const ctrl = new AbortController();
  const first = io.withSignal(ctrl.signal);
  first.refs = store.bind(first);
  const calls = [first, io, io, io].map((ctx, offset) => read({ ref, offset, limit: 1 }, ctx));
  ctrl.abort();
  const results = await Promise.allSettled(calls);
  assert.equal(results[0].reason.name, 'AbortError');
  assert.deepEqual(
    results.slice(1).map((r) => r.value?.text),
    ['A', 'A', 'A'],
  );
  assert.equal(state.downloads, 1);
});

test('material pagination reuses only complete per-account snapshots, and refresh invalidates them', async (t) => {
  const { createCanvasActivityCache } = await import('../services/canvas-api.mjs');
  let calls = 0,
    unavailable = false;
  const { run, io } = await setup(t, (url) => {
    calls++;
    if (unavailable && url.pathname.endsWith('/folders')) return new Response('', { status: 403 });
    if (url.pathname.endsWith('/courses')) return Response.json([{ id: 4, name: 'Demo' }]);
    return Response.json(
      url.pathname.endsWith('/files')
        ? [1, 2, 3].map((id) => ({ id, display_name: 'file' + id + '.txt' }))
        : [],
    );
  });
  io.canvasActivityCache = createCanvasActivityCache();
  const list = (offset) => run('canvas_materials', { courseId: 4, kind: 'file', limit: 1, offset });
  const top = await list(0);
  const cost = calls;
  assert.equal(cost, 4);
  assert.equal((await list(top.nextOffset)).items[0].id, 2);
  assert.equal(calls, cost);
  await run('refresh_canvas_courses');
  await run('refresh_canvas_course', { courseId: 4 });
  const before = calls;
  await list(1);
  assert.equal(calls - before, cost);
  unavailable = true;
  assert.equal((await list(0)).unavailable.length, 1);
  await list(1);
  assert.equal(calls - before, cost * 3);
  assert.equal(io.canvasActivityCache.pendingSize, 0);
});

test('IMAP continuations reuse the same body across both tools, while revalidation invalidates the old UID', async (t) => {
  const { run } = await setup(t);
  let validity = 98n,
    connections = 0,
    downloads = 0;
  const mock = (k, fn) => t.mock.method(ImapFlow.prototype, k, fn);
  mock('connect', async () => {
    connections++;
  });
  mock('close', () => {});
  mock('mailboxOpen', async () => ({ uidValidity: validity }));
  mock('fetchOne', async (uid) => ({
    uid,
    envelope: { subject: 'demo' },
    bodyStructure: { type: 'text/plain', part: '1' },
  }));
  mock('download', async () => {
    downloads++;
    return { content: Readable.from([Buffer.from('甲😺乙'.repeat(5000))]) };
  });
  const a = await run('mail_read', { uid: 4, uidValidity: 98 });
  const b = await run('mail_read', { uid: 4, uidValidity: 98, offset: a.nextOffset });
  const c = await run('read_resource', { ref: b.ref, offset: b.nextOffset });
  assert.equal(a.bodyText + b.bodyText + c.text, '甲😺乙'.repeat(5000));
  assert.deepEqual([connections, downloads], [1, 1]);
  await run('mail_read', { folder: 'B', uid: 4, offset: 1 });
  assert.equal(downloads, 2);
  validity++;
  await assert.rejects(run('mail_read', { uid: 4, uidValidity: 98 }), /UID/);
  await assert.rejects(run('read_resource', { ref: a.ref, offset: 2 }), /引用|UID/);
});

test('simultaneous mail_read and read_resource share one IMAP fetch even if the first waiter cancels', async (t) => {
  const { io, run, store } = await setup(t);
  const state = io.mailCache.forUser('test@sjtu.edu.cn');
  state.folders.set('INBOX', {
    folder: 'INBOX',
    uidValidity: 8,
    items: new Map([[4, { uid: 4, subject: 'Assignment' }]]),
  });
  const { ref } = (await run('search_resources', { source: 'mail' })).items[0];
  const ready = Promise.withResolvers(),
    wait = Promise.withResolvers();
  const mock = (name, fn) => t.mock.method(ImapFlow.prototype, name, fn);
  const connections = mock('connect', async () => {});
  mock('close', () => {});
  mock('mailboxOpen', async () => ({ uidValidity: 8n }));
  mock('fetchOne', async (uid) => ({
    uid,
    envelope: { subject: 'Assignment' },
    bodyStructure: { type: 'text/plain', part: '1' },
  }));
  const downloads = mock('download', async () => {
    ready.resolve();
    await wait.promise;
    return { content: Readable.from([Buffer.from('甲😺乙丙')]) };
  });
  const cancel = new AbortController();
  const first = io.withSignal(cancel.signal);
  first.refs = store.bind(first);
  const pending = mail.find((t) => t.name === 'sjtu_mail_read').run({ uid: 4 }, first);
  const aborted = assert.rejects(pending, { name: 'AbortError' });
  await ready.promise;
  const next = run('read_resource', { ref, offset: 1, limit: 1 });
  const another = run('mail_read', { uid: 4, limit: 2 });
  cancel.abort();
  wait.resolve();
  await aborted;
  assert.equal((await next).text, '😺');
  assert.equal((await another).bodyText, '甲😺');
  assert.equal((await run('read_resource', { ref, offset: 2 })).text, '乙丙');
  assert.equal(connections.mock.callCount(), 1);
  assert.equal(downloads.mock.callCount(), 1);
  assert.equal(state.pendingBodies.size, 0);
  assert.equal(state.bodies.size, 1);
  io.mailCache.clear();
  assert.equal(state.bodies.size, 0);
});

test('a delayed IMAP response from an old UIDVALIDITY cannot repopulate the shared mail body', async (t) => {
  const { io, run } = await setup(t);
  const state = io.mailCache.forUser('test@sjtu.edu.cn');
  const ready = Promise.withResolvers(),
    wait = Promise.withResolvers();
  const mock = (name, fn) => t.mock.method(ImapFlow.prototype, name, fn);
  let generation = 1n;
  mock('connect', async () => {});
  mock('close', () => {});
  mock('mailboxOpen', async () => ({ uidValidity: generation }));
  mock('fetchOne', async (uid) => ({ uid, bodyStructure: { type: 'text/plain' } }));
  mock('search', async () => []);
  mock('download', async () => {
    const text = String(generation);
    ready.resolve();
    await wait.promise;
    return { content: Readable.from([Buffer.from(text)]) };
  });
  const old = run('mail_read', { uid: 6, uidValidity: 1 });
  const check = assert.rejects(old, { code: 'SJTU_REFERENCE_EXPIRED' });
  await ready.promise;
  generation = 2n;
  await run('mail_search', { online: true });
  wait.resolve();
  await check;
  assert.equal(state.bodies.size, 0);
  assert.equal((await run('mail_read', { uid: 6, uidValidity: 2 })).bodyText, '2');
});

test('OCR rejects invalid selections, missing executables and untrusted relative configuration', async (t) => {
  const { local, run, dir } = await setup(t);
  const ref = await local('test.pdf', pdf());
  const orig = process.env.SJTU_TESSERACT;
  t.after(() => {
    if (orig === undefined) delete process.env.SJTU_TESSERACT;
    else process.env.SJTU_TESSERACT = orig;
  });
  process.env.SJTU_TESSERACT = 'relative-binary';
  await assert.rejects(run('ocr_document', { ref, page: 0 }), { code: 'SJTU_PAGE_RANGE' });
  await assert.rejects(run('ocr_document', { ref, page: 1, language: 'unsafe' }), /语言/);
  await assert.rejects(run('ocr_document', { ref, page: 1 }), { code: 'SJTU_OCR_SETUP' });
  process.env.SJTU_TESSERACT = join(dir, 'not-installed');
  await assert.rejects(run('ocr_document', { ref, page: 1 }), { code: 'SJTU_OCR_SETUP' });
});

test('file metadata changes after selection stop a draft before downloading bytes', async (t) => {
  const { state, draft, list } = await editionFixture(t);
  const { ref } = (await list()).items[0];
  state.version++;
  await assert.rejects(draft(ref), { code: 'SJTU_RESOURCE_CHANGED' });
  assert.equal(state.downloads, 0);
});

test('slide search returns literal Unicode matches and page citations without treating text markers as page dividers', async (t) => {
  const { run, local } = await setup(t);
  const ref = await local(
    'lecture.pptx',
    zip({
      '[Content_Types].xml':
        '<Types><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
      'ppt/slides/slide1.xml': '<p><t>第一讲 😺[2] 学习 PPO</t></p>',
      'ppt/slides/slide2.xml': '<p><t>第二讲 😸ppo 推导</t></p>',
      'ppt/presentation.xml': '<p xmlns:r="test/relationships"><sldId r:id="a"/><sldId r:id="b"/></p>',
      'ppt/_rels/presentation.xml.rels':
        '<rels><Relationship Id="a" Target="slides/slide1.xml" Type="test/slide"/>' +
        '<Relationship Id="b" Target="slides/slide2.xml" Type="test/slide"/></rels>',
    }),
  );
  const outline = await run('document_outline', { ref });
  assert.equal(outline.kind, 'page_previews');
  assert.deepEqual(
    outline.items.map((x) => x.page),
    [1, 2],
  );
  const first = await run('search_document', { ref, query: 'ppo', limit: 1 });
  assert.equal(first.total, 2);
  const second = await run('search_document', { ref, query: 'PPO', offset: first.nextOffset });
  assert.deepEqual([first.items[0].page, second.items[0].page], [1, 2]);
  assert.equal((await run('search_document', { ref, query: '[2]' })).total, 1);
  const slice = await run('read_document', { ref, offset: second.items[0].offset, limit: 3 });
  assert.equal(slice.text, 'ppo');
  assert.equal(slice.firstPage, 2);
  const part = await run('read_document', { ref, startPage: 2, limit: 7 });
  const rest = await run('read_document', { ref, startPage: 2, offset: part.nextOffset });
  assert.equal(part.text + rest.text, '[2]\n第二讲 😸ppo 推导');
  assert.equal(rest.lastPage, 2);
  assert.ok(!Object.hasOwn(rest, 'pageStarts'));
  await assert.rejects(run('read_document', { ref, startPage: 2, endPage: 3 }), /页/);
  await assert.rejects(run('read_document', { ref, endPage: 2 }), /页/);
  await assert.rejects(run('search_document', { ref, query: '   ' }), /关键词/);
});

test('read Markdown headings, search regex metacharacters literally and seek across many Unicode checkpoints', async (t) => {
  const { run, local } = await setup(t);
  const text = '# 第一节\n' + '😺a'.repeat(1600) + '\n## 第二节\n复杂度 O(n) 和 [a.*]';
  const ref = await local('lecture.md', text);
  const toc = await run('document_outline', { ref });
  assert.equal(toc.kind, 'headings');
  assert.equal(toc.total, 2);
  const hit = await run('search_document', { ref, query: '[a.*]' });
  assert.equal(hit.total, 1);
  assert.equal((await run('read_document', { ref, offset: hit.items[0].offset })).text, '[a.*]');
  assert.equal(
    (await run('read_document', { ref, offset: toc.items[1].offset, limit: 6 })).text,
    '## 第二节',
  );
  for (const offset of [0, 509, 511, 512, 513, 2144, 4000]) {
    const data = await run('read_document', { ref, offset, limit: 40 });
    assert.equal(
      data.text,
      Array.from(text)
        .slice(offset, offset + 40)
        .join(''),
    );
    assert.equal(data.totalCharacters, Array.from(text).length);
  }
  await assert.rejects(run('read_document', { ref, startPage: 1 }), /页码/);
});

test('visual reading renders the requested PDF region only and keeps raster bytes out of JSON', async (t) => {
  const { run, local, io } = await setup(t);
  const ref = await local('illustration.pdf', pdf());
  await assert.rejects(run('view_document_page', { ref, page: 1 }), { code: 'SJTU_IMAGE_UNAVAILABLE' });
  const images = [];
  io.savePageImage = async (bytes, name) => {
    const { PNG } = await import('pngjs');
    const img = PNG.sync.read(Buffer.from(bytes));
    images.push(img);
    return {
      attachmentId: 'demo',
      mediaType: 'image/png',
      bytes: bytes.length,
      name,
      width: img.width,
      height: img.height,
    };
  };
  const a = await run('view_document_page', { ref, page: 1 });
  const b = await run('view_document_page', {
    ref,
    page: 1,
    region: { x: 0, y: 50, width: 100, height: 50 },
  });
  assert.equal(b.width, a.width);
  assert.equal(b.height, a.height / 2);
  assert.deepEqual(images[1].data, images[0].data.subarray(images[0].data.length / 2));
  assert.ok(images[1].data.some((x) => x < 64));
  assert.equal(b.image.name, 'page-1.png');
  assert.equal(b.png, undefined);
  await assert.rejects(run('view_document_page', { ref, page: 2 }), { code: 'SJTU_DOCUMENT_PAGE' });
  await assert.rejects(
    run('view_document_page', { ref, page: 1, region: { x: 25, y: 0, width: 98, height: 40 } }),
    { code: 'SJTU_PAGE_RANGE' },
  );
});

test('document queue enforces parallelism and removes cancelled jobs before starting any downloads', async () => {
  const { createDocumentQueue } = await import('../services/document-queue.mjs');
  const queue = createDocumentQueue(1, 1);
  const io = {
    fail: (message) => {
      throw Error(message);
    },
  };
  const wait = Promise.withResolvers();
  const hold = queue(io, () => wait.promise);
  const ctrl = new AbortController();
  const blocked = queue({ ...io, signal: ctrl.signal }, () => assert.fail('cancelled job ran'));
  await assert.rejects(
    queue(io, () => true),
    /待处理/,
  );
  ctrl.abort();
  await assert.rejects(blocked, { name: 'AbortError' });
  const next = queue(io, () => 42);
  wait.resolve();
  await hold;
  assert.equal(await next, 42);
});
