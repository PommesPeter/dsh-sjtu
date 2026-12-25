import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { ImapFlow } from 'imapflow';
import tools, { createMailCache, verifyMail } from '../services/mail.mjs';
import { fail } from '../runtime.mjs';
import { accountManager } from '../accounts.mjs';

const run = Object.fromEntries(tools.map((tool) => [tool.name.slice('sjtu_mail_'.length), tool.run]));
function fixture(t) {
  const mock = (key, fn) => t.mock.method(ImapFlow.prototype, key, fn);
  let user = 'mail-cache-a@sjtu.edu.cn';
  const io = {
    signal: new AbortController().signal,
    mailCache: createMailCache(),
    secret: (key) => (key === 'MAIL_USER' ? user : 'dummy'),
    fail,
  };
  const boxes = new Map();
  const add = (path, uidValidity = 1n) => {
    const box = { uidValidity, uidNext: 501, exists: 1, rows: [row(500, path)] };
    boxes.set(path, box);
    return box;
  };
  const inbox = add('INBOX');
  const connect = mock('connect', async () => {});
  mock('close', () => {});
  mock('list', async () => [
    ...Array.from(boxes, ([path]) => ({ path })),
    { path: 'skip', flags: new Set(['\\Noselect']) },
    { path: 'drafts', specialUse: '\\Drafts' },
    { path: 'trash', specialUse: '\\Trash' },
  ]);
  mock('mailboxOpen', async function (folder, options) {
    assert.equal(options.readOnly, true);
    this.selected = boxes.get(folder);
    if (!this.selected) throw Object.assign(new Error('missing'), { mailboxMissing: true });
    return this.selected;
  });
  const fetch = mock('fetchAll', async function (range, query, options) {
    assert.equal(options.uid, true);
    assert.ok(query.envelope && query.flags && query.bodyStructure && !query.source);
    if (this.selected.fail) throw new Error('private failure');
    return this.selected.rows.slice();
  });
  mock('search', async () => []);
  const download = mock('download', async () => {
    throw new Error('no preview');
  });
  return {
    io,
    add,
    boxes,
    inbox,
    connect,
    fetch,
    download,
    mock,
    switchUser() {
      user = 'mail-cache-b@sjtu.edu.cn';
    },
  };
}

function row(uid, subject) {
  return {
    uid,
    envelope: { subject, from: [{ name: '张老师', address: 'Class@example.org' }] },
    internalDate: new Date('2026-09-01T16:30:00Z'),
    flags: new Set(),
  };
}

test('account panel sync shares the plugin cache and unlink clears it without returning mail or credentials', async (t) => {
  const { connect } = fixture(t);
  const manager = accountManager({ SJTU_WEB_STORE: 'memory' });
  t.after(() => manager.dispose());
  const post = async (data) => {
    const response = await manager.handle(
      new Request('https://dsh.example/api/sjtu/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
        body: JSON.stringify({ service: 'mail', ...data }),
      }),
    );
    return response.json();
  };
  const connected = await post({ action: 'connect', user: 'tester@sjtu.edu.cn', password: 'testing-only' });
  assert.equal(connected.services.mail.configured, true);
  const result = await post({ action: 'sync' });
  assert(result.ok);
  assert(!JSON.stringify(result).includes('testing-only'));
  assert(!JSON.stringify(result).includes('INBOX'));
  const cached = await run.search(
    {},
    { mailCache: manager.mailCache, secret: manager.config().secret, fail },
  );
  assert.equal(cached.freshness.kind, 'cached');
  assert.equal(cached.total, 1);
  assert.equal(connect.mock.callCount(), 2);
  await post({ action: 'disconnect' });
  assert(!manager.config().status().configured.mail);
  assert.equal(manager.mailCache.forUser('tester@sjtu.edu.cn').folders.size, 0);
});

test('sync uses a bounded UID interval; cache filters previews, headers, arrival days and flags without connecting', async (t) => {
  const { io, inbox, connect, fetch, download } = fixture(t);
  inbox.rows = [
    row(200, '过期'),
    row(201, '周会'),
    row(501, '新到'),
    { ...row(300, '附件'), bodyStructure: { type: 'text/plain', disposition: 'attachment' } },
    { ...row(490, '已读周会'), flags: new Set(['\\Seen']) },
    { ...row(493, '已删周会'), flags: new Set(['\\Deleted']) },
    { ...row(500, '通知'), bodyStructure: { type: 'text/html' } },
  ];
  download.mock.mockImplementation(async (uid, part, options) => {
    assert.equal(uid, 500);
    assert.equal(part, '1');
    assert.deepEqual(options, { uid: true, chunkSize: 4096, maxBytes: 4096 });
    return { content: Readable.from([Buffer.from('<p>本周   周会</p>' + '文'.repeat(500))]) };
  });
  const result = await run.sync({}, io);
  assert.equal(result.ok, true);
  assert.equal(fetch.mock.calls[0].arguments[0], '201:500');
  assert.equal(download.mock.callCount(), 1);
  assert.equal(result.folders[0].coverage.cached, 4);
  assert.equal(result.folders[0].coverage.previews, 1);
  const args = {
    folder: 'inbox',
    from: 'CLASS@',
    unread: true,
    query: '周会',
    since: '2026-09-02',
    before: '2026-09-03',
    limit: 1,
  };
  const page = await run.search(args, io);
  assert.equal(page.freshness.kind, 'cached');
  assert.equal(page.freshness.syncedAt, result.folders[0].syncedAt);
  assert.equal(page.coverage.complete, false);
  assert.equal(page.total, 2);
  assert.equal(page.items[0].uid, 500);
  assert.equal(page.items[0].snippet.length, 221);
  assert.equal(page.items[0].bodyText, undefined);
  const next = await run.search({ ...args, offset: page.nextOffset }, io);
  assert.equal(next.items[0].uid, 201);
  assert.equal(next.nextOffset, null);
  assert.equal((await run.search({ before: '2026-09-02' }, io)).total, 0);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal((await run.search({ online: true }, io)).freshness.kind, 'realtime');
  assert.equal(connect.mock.callCount(), 2);
});

test('all-folder sync handles partial failures, pruning, expunges, and independent UIDVALIDITY changes', async (t) => {
  const { io, inbox, add, boxes } = fixture(t);
  const archive = add('Archive', 55n);
  add('Old', 56n);
  const initial = await run.sync({ allFolders: true }, io);
  assert.equal(initial.folders.length, 3);
  assert.deepEqual(initial.failedFolders, []);
  assert.equal((await run.search({ folder: 'Archive' }, io)).uidValidity, 55);
  archive.fail = true;
  boxes.delete('Old');
  inbox.rows = [row(499, '替换')];
  const partial = await run.sync({ allFolders: true }, io);
  assert.equal(partial.ok, false);
  assert.equal(partial.failedFolders[0].folder, 'Archive');
  assert.ok(!JSON.stringify(partial).includes('private failure'));
  assert.deepEqual(
    (await run.search({}, io)).items.map((item) => item.uid),
    [499],
  );
  const stale = await run.search({ folder: 'Archive' }, io);
  assert.equal(stale.freshness.refreshFailed, true);
  assert.equal(stale.freshness.syncedAt, initial.folders[1].syncedAt);
  assert.equal(stale.items[0].subject, 'Archive');
  await assert.rejects(run.search({ folder: 'Old' }, io), /文件夹/);
  archive.uidValidity = 66n;
  await run.sync({ folder: 'Archive' }, io);
  assert.equal((await run.search({ folder: 'Archive' }, io)).freshness.kind, 'realtime');
  inbox.exists = 0;
  await run.sync({}, io);
  const empty = await run.search({}, io);
  assert.equal(empty.freshness.kind, 'cached');
  assert.equal(empty.total, 0);
});

test('refreshes at most 30 previews; retains immutable snippets until a mailbox is replaced', async (t) => {
  const { inbox, io, mock, download } = fixture(t);
  const text = (uid) => ({ ...row(uid, '通知'), bodyStructure: { type: 'text/plain' } });
  inbox.rows = Array.from({ length: 31 }, (_, i) => text(470 + i));
  download.mock.mockImplementation(async () => ({ content: Readable.from([Buffer.from('预览')]) }));
  await run.sync({}, io);
  await run.sync({}, io);
  assert.equal(download.mock.callCount(), 30);
  assert.equal((await run.search({ query: '预览' }, io)).total, 30);
  mock('fetchOne', async (uid) => text(uid));
  await run.read({ uid: 470 }, io);
  assert.equal((await run.search({ query: '预览' }, io)).total, 31);
  inbox.uidValidity = 2n;
  await assert.rejects(run.read({ uid: 470, uidValidity: 1 }, io), /失效/);
  assert.equal((await run.search({}, io)).freshness.kind, 'realtime');
  download.mock.mockImplementation(async () => {
    throw new Error('bad preview');
  });
  await run.sync({}, io);
  const updated = await run.search({}, io);
  assert.equal(updated.uidValidity, 2);
  assert.equal(updated.total, 31);
  assert.equal(updated.coverage.previews, 0);
});

test('login failure marks stale snapshots; successful refresh clears the warning and missing messages are evicted', async (t) => {
  const { io, mock, connect } = fixture(t);
  await run.sync({}, io);
  assert.equal(await verifyMail(io), true);
  connect.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error('private detail'), { authenticationFailed: true });
  });
  await assert.rejects(run.sync({}, io), /登录失败/);
  assert.equal((await run.search({}, io)).freshness.refreshFailed, true);
  await run.sync({}, io);
  assert.equal((await run.search({}, io)).freshness.refreshFailed, false);
  mock('fetchOne', async () => false);
  await assert.rejects(run.read({ uid: 500 }, io), /移动/);
  assert.equal((await run.search({}, io)).total, 0);
});

test('isolates per-instance and per-user state, invalidates in-flight sync on clear and keeps legacy live lookup', async (t) => {
  const { io, switchUser, fetch } = fixture(t);
  await run.sync({}, io);
  for (const mailCache of [undefined, createMailCache()]) {
    assert.equal((await run.search({}, { ...io, mailCache })).freshness.kind, 'realtime');
  }
  switchUser();
  assert.equal((await run.search({}, io)).freshness.kind, 'realtime');
  const started = Promise.withResolvers(),
    pending = Promise.withResolvers();
  fetch.mock.mockImplementation(async () => {
    started.resolve();
    return pending.promise;
  });
  const syncing = run.sync({}, io);
  await started.promise;
  await assert.rejects(run.sync({}, io), /正在同步/);
  io.mailCache.clear();
  pending.resolve([row(500, 'old mail')]);
  await assert.rejects(syncing, { name: 'AbortError' });
  assert.equal((await run.search({}, io)).freshness.kind, 'realtime');
});

test('two-phase IMAP sync publishes headers before slow previews so concurrent search uses cache without new connection', async (t) => {
  const { io, inbox, download, connect } = fixture(t);
  inbox.rows = [
    { ...row(500, 'mail one'), bodyStructure: { part: '1', type: 'text/plain' } },
    { ...row(499, 'mail two'), bodyStructure: { part: '1', type: 'text/plain' } },
  ];
  inbox.exists = 2;
  const previewStarted = Promise.withResolvers();
  const finishPreview = Promise.withResolvers();
  let calls = 0;
  download.mock.mockImplementation(async () => {
    calls += 1;
    if (calls === 1) {
      previewStarted.resolve();
      await finishPreview.promise;
    }
    return { content: (async function* () { yield Buffer.from('slow preview text'); })() };
  });

  const syncPromise = run.sync({}, { ...io, mailPreviewBudgetMs: 5000 });
  let timeoutId;
  try {
    await Promise.race([
      previewStarted.promise,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('preview download never started')), 3000);
      }),
    ]);
    clearTimeout(timeoutId);

    // Concurrent mail_search hits headers immediately with NO second IMAP connection!
    const mid = await run.search({ query: 'mail' }, io);
    assert.equal(mid.freshness.kind, 'cached');
    assert.equal(mid.items.length, 2);
    assert.equal(connect.mock.callCount(), 1);
  } finally {
    clearTimeout(timeoutId);
    finishPreview.resolve();
  }
  const done = await syncPromise;
  assert.equal(done.ok, true);
  assert(done.folders[0].coverage.previews >= 1);
});

test('two-phase IMAP sync respects mailPreviewBudgetMs cutoff and keeps headers searchable', async (t) => {
  const { io, inbox, download, connect } = fixture(t);
  inbox.rows = [
    { ...row(500, 'budget one'), bodyStructure: { part: '1', type: 'text/plain' } },
    { ...row(499, 'budget two'), bodyStructure: { part: '1', type: 'text/plain' } },
  ];
  inbox.exists = 2;
  download.mock.mockImplementation(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    return { content: (async function* () { yield Buffer.from('preview body'); })() };
  });
  const done = await run.sync({}, { ...io, mailPreviewBudgetMs: 1 });
  assert.equal(done.ok, true);
  assert.equal(connect.mock.callCount(), 1);
  const found = await run.search({ query: 'budget' }, io);
  assert.equal(found.freshness.kind, 'cached');
  assert.equal(found.items.length, 2);
});
