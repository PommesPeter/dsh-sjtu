import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import tools, { sendDraft } from '../services/mail.mjs';
import { createIO } from '../runtime.mjs';
import { createResourceStore } from '../services/resource-refs.mjs';
import { downloadSource } from '../services/resource-files.mjs';

const calls = Object.fromEntries(tools.map((tool) => [tool.name.slice('sjtu_mail_'.length), tool.run]));
const draft = { to: 'one@example.org,two@example.net', subject: '主题', text: '第一行\n第二行' };
const account = 'student@sjtu.edu.cn';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-mail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auth = { secret: (key) => ({ MAIL_USER: account, MAIL_PASSWORD: 'dummy' })[key] };
  return createIO(new AbortController().signal, auth, dir);
}

function imap(t) {
  const mock = (key, fn) => t.mock.method(ImapFlow.prototype, key, fn);
  const connect = mock('connect', async function () {
    assert.equal(this.options.host, 'mail.sjtu.edu.cn');
    assert.equal(this.options.port, 993);
    assert.equal(this.options.secure, true);
    assert.equal(this.options.auth.user, account);
  });
  const close = mock('close', () => {});
  mock('mailboxOpen', async (folder, options) => {
    assert.equal(options.readOnly, true);
    return { uidValidity: 456n };
  });
  return { mock, connect, close };
}

test('lists selectable folders and pages UID search results in descending order', async (t) => {
  const io = await setup(t);
  const { mock, close } = imap(t);
  mock('list', async () => [
    { path: 'INBOX', name: '收件箱', status: { messages: 40, unseen: 3 } },
    { path: 'virtual', flags: new Set(['\\Noselect']) },
  ]);
  const { folders } = await calls.folders({}, io);
  assert.deepEqual(folders, [{ path: 'INBOX', name: '收件箱', specialUse: null, total: 40, unread: 3 }]);
  mock('search', async (criteria, options) => {
    assert.ok(options.uid);
    assert.deepEqual(criteria, {
      text: '交大',
      from: '课程组',
      seen: false,
      deleted: false,
      since: '2026-09-01',
    });
    return [10, 24, 44, 70];
  });
  mock('fetchAll', async (page, fields, options) => {
    assert.ok(options.uid && fields.envelope && !fields.source);
    assert.deepEqual(page, [44, 24]);
    return [{ uid: 24 }, { uid: 44, flags: new Set(['\\Flagged']) }];
  });
  const page = await calls.search(
    { query: '交大', from: '课程组', unread: true, since: '2026-09-01', limit: 2, offset: 1 },
    io,
  );
  assert.equal(page.folder, 'INBOX');
  assert.equal(page.uidValidity, 456);
  assert.equal(page.nextOffset, 3);
  assert.deepEqual(
    page.items.map((item) => item.uid),
    [44, 24],
  );
  assert.equal(page.items[0].flagged, true);
  assert.equal(close.mock.callCount(), 2);
});

test('rejects invalid arguments before login and stale references before fetching', async (t) => {
  const io = await setup(t);
  const { mock, connect, close } = imap(t);
  const fetch = mock('fetchOne', () => assert.fail('stale UID'));
  await assert.rejects(async () => calls.search({ since: '2025-02-29' }, io), /日期/);
  await assert.rejects(async () => calls.read({ uid: -1 }, io), /UID/);
  await assert.rejects(async () => calls.attachment({ uid: 5, part: '1:3' }, io), /part/);
  assert.equal(connect.mock.callCount(), 0);
  await assert.rejects(calls.read({ uid: 5, uidValidity: 123 }, io), /失效/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 1);
});

test('reads only the body part; downloads listed attachments byte-for-byte into the private directory', async (t) => {
  const io = await setup(t);
  const { mock } = imap(t);
  mock('fetchOne', async (uid, fields, options) => {
    assert.ok(options.uid && fields.bodyStructure && !fields.source);
    return {
      uid,
      bodyStructure: {
        childNodes: [
          { type: 'text/html', part: '1' },
          {
            type: 'text/plain',
            disposition: 'attachment',
            part: '2',
            dispositionParameters: { filename: '../文档.txt' },
          },
          { type: 'message/rfc822', part: '3', childNodes: [{ type: 'text/plain', part: '3.1' }] },
        ],
      },
    };
  });
  const bytes = Buffer.from([0, 128, 233, 255]);
  const download = mock('download', async (uid, part, options) => {
    assert.equal(uid, 7);
    assert.ok(options.uid);
    if (part === '1') {
      assert.equal(options.maxBytes, 2000001);
      return {
        content: Readable.from([
          Buffer.from('<script>bad()</script><p>查看<a href="https://example.org/">材料</a></p>'),
        ]),
      };
    }
    assert.equal(part, '2');
    assert.equal(options.decodeText, false);
    return { content: Readable.from([bytes]) };
  });
  const detail = await calls.read({ uid: 7 }, io);
  assert.equal(detail.bodyText, '查看材料 (https://example.org/)');
  assert.deepEqual(
    detail.attachments.map((file) => file.part),
    ['2', '3'],
  );
  await assert.rejects(calls.attachment({ uid: 7, part: '1' }, io), /附件/);
  const saved = await calls.attachment({ uid: 7, part: '2' }, io);
  assert.equal(saved.path, join(io.home, 'downloads', '文档.txt'));
  assert.deepEqual(await readFile(saved.path), bytes);
  assert.equal(download.mock.callCount(), 2);
});

test('prefers plain text and paginates across Unicode code points without splitting emoji', async (t) => {
  const io = await setup(t);
  const { mock } = imap(t);
  mock('fetchOne', async (uid) => ({
    uid,
    bodyStructure: {
      childNodes: [
        { type: 'text/html', part: '1.1' },
        { type: 'text/plain', part: '1.2' },
      ],
    },
  }));
  mock('download', async (_, part) => {
    assert.equal(part, '1.2');
    return { content: Readable.from([Buffer.from('甲✅🚇乙')]) };
  });
  const first = await calls.read({ uid: 30, limit: 3 }, io);
  assert.equal(first.bodyText, '甲✅🚇');
  assert.equal(first.nextOffset, 3);
  const last = await calls.read({ uid: 30, offset: first.nextOffset }, io);
  assert.equal(last.bodyText, '乙');
  assert.equal(last.nextOffset, null);
  assert.equal(last.truncated, false);
});

test('drafting is local, cannot inject terminal controls or reference arbitrary paths, and never exposes send', async (t) => {
  const io = await setup(t);
  io.secret = () => assert.fail('offline draft should not need credentials');
  assert.deepEqual(Object.keys(calls).sort(), ['attachment', 'draft', 'folders', 'read', 'search', 'sync']);
  const { sent, draftId } = await calls.draft(draft, io);
  assert.equal(sent, false);
  const info = await stat(join(io.home, 'drafts', `${draftId}.json`));
  if (process.platform !== 'win32') assert.equal(info.mode & 0o077, 0);
  await assert.rejects(calls.draft({ ...draft, text: '\x1b[2Jclear' }, io), /控制字符/);
  await assert.rejects(calls.draft({ ...draft, to: 'a@example.org\r\nBcc: b@example.org' }, io), /收件|邮箱/);
  await assert.rejects(calls.draft({ ...draft, attachments: '../accounts.bin' }, io), /下载目录/);
  t.mock.getter(process, 'stdin', () => ({ isTTY: false }));
  await assert.rejects(sendDraft(draftId, io), /交互终端/);
});

function tty(t, answer) {
  const input = new PassThrough(),
    output = new PassThrough();
  input.isTTY = output.isTTY = true;
  t.mock.getter(process, 'stdin', () => input);
  t.mock.getter(process, 'stdout', () => output);
  output.on('data', (data) => {
    const preview = data.toString();
    const code = preview.match(/SEND \d{6}/)?.[0];
    if (code) setImmediate(() => input.write(`${answer(code, preview)}\n`));
  });
}

test('terminal requires a fresh explicit confirmation, sends the reviewed snapshot once and rejects reuse', async (t) => {
  const io = await setup(t);
  const dir = join(io.home, 'downloads');
  await mkdir(dir);
  const file = join(dir, '报告.txt');
  await writeFile(file, '报告');
  const { draftId } = await calls.draft({ ...draft, attachments: file }, io);
  let consent = false;
  tty(t, (code, preview) => {
    for (const field of [
      '报告.txt',
      '6 字节',
      draft.subject,
      '第一行',
      '第二行',
      account,
      'one@example.org',
      'two@example.net',
    ]) {
      assert.ok(preview.includes(field), field);
    }
    return consent ? code : 'yes';
  });
  const smtp = t.mock.method(nodemailer, 'createTransport', (options) => {
    assert.equal(options.host, 'mail.sjtu.edu.cn');
    assert.equal(options.port, 465);
    assert.ok(options.secure && options.disableFileAccess && options.disableUrlAccess);
    return {
      close() {},
      async sendMail(message) {
        assert.equal(message.signal, io.signal);
        assert.deepEqual(message.to, draft.to.split(','));
        assert.equal(message.text, draft.text);
        assert.equal(message.attachments[0].content.toString(), '报告');
        return { accepted: message.to, rejected: [] };
      },
    };
  });
  assert.equal((await sendDraft(draftId, io)).cancelled, true);
  assert.equal(smtp.mock.callCount(), 0);
  consent = true;
  assert.equal((await sendDraft(draftId, io)).sent, true);
  await assert.rejects(sendDraft(draftId, io), /不存在|提交/);
  assert.equal(smtp.mock.callCount(), 1);
});

test('a referenced draft verifies the frozen copy and uses its original attachment name at review', async (t) => {
  const io = await setup(t);
  io.account = () => 'test';
  io.refs = createResourceStore().bind(io);
  const src = await io.save('资料.txt', new Response('old'));
  const ref = await downloadSource(src, 'canvas', io);
  const result = await calls.draft({ ...draft, attachmentRefs: [ref] }, io);
  assert.equal(result.sent, false);
  assert.equal(result.copies, undefined);
  const copy = join(io.home, 'downloads', result.attachments);
  await writeFile(copy, 'new');
  let reviewed = 0;
  tty(t, (code, preview) => {
    reviewed++;
    assert.match(preview, /资料\.txt/);
    assert.ok(!preview.includes(result.draftId));
    return code;
  });
  const smtp = t.mock.method(nodemailer, 'createTransport', () => ({
    close() {},
    async sendMail(message) {
      assert.equal(message.attachments[0].filename, '资料.txt');
      assert.equal(message.attachments[0].content.toString(), 'old');
      return { accepted: message.to, rejected: [] };
    },
  }));
  await assert.rejects(sendDraft(result.draftId, io), { code: 'SJTU_RESOURCE_CHANGED' });
  assert.equal(smtp.mock.callCount(), 0);
  assert.equal(reviewed, 0);
  await writeFile(copy, 'old');
  assert.equal((await sendDraft(result.draftId, io)).sent, true);
  assert.equal(reviewed, 1);
  assert.equal(smtp.mock.callCount(), 1);
});

test('a known login failure preserves the draft; uncertain SMTP delivery prevents automatic retry', async (t) => {
  const io = await setup(t);
  const { draftId } = await calls.draft(draft, io);
  tty(t, (code) => code);
  let code = 'EAUTH';
  const smtp = t.mock.method(nodemailer, 'createTransport', () => ({
    close() {},
    async sendMail() {
      throw Object.assign(new Error('private error'), { code });
    },
  }));
  await assert.rejects(sendDraft(draftId, io), /草稿已保留/);
  code = 'ECONNECTION';
  await assert.rejects(sendDraft(draftId, io), /结果未知/);
  await assert.rejects(sendDraft(draftId, io), /不存在|提交/);
  assert.equal(smtp.mock.callCount(), 2);
});

test(
  'a symlink inside downloads cannot attach a private file',
  { skip: process.platform === 'win32' },
  async (t) => {
    const io = await setup(t);
    const dir = join(io.home, 'downloads');
    await mkdir(dir);
    await writeFile(join(io.home, 'accounts.bin'), 'private');
    await symlink('../accounts.bin', join(dir, '报告.txt'));
    const { draftId } = await calls.draft({ ...draft, attachments: '报告.txt' }, io);
    tty(t, () => assert.fail('unsafe attachment reached confirmation'));
    await assert.rejects(sendDraft(draftId, io), /无法打开附件/);
  },
);

test('draft binds creator mailbox and blocks sending after switching mailbox, while legacy unbound drafts remain compatible', async (t) => {
  const io = await setup(t);
  const { draftId } = await calls.draft(draft, io);

  // Switching MAIL_USER blocks send BEFORE confirmation prompt
  const switched = {
    ...io,
    secret: (k) => (k === 'MAIL_USER' ? 'other@sjtu.edu.cn' : io.secret(k)),
  };
  tty(t, () => assert.fail('switched mailbox must not reach confirmation'));
  await assert.rejects(sendDraft(draftId, switched), /邮箱不一致/);

  // Legacy draft without `from` field remains compatible and proceeds to human confirmation
  const { randomUUID } = await import('node:crypto');
  const legacyId = randomUUID();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(
    join(io.home, 'drafts', `${legacyId}.json`),
    JSON.stringify({ to: draft.to, subject: draft.subject, text: draft.text, attachments: '' }),
  );
  let prompted = false;
  tty(t, () => {
    prompted = true;
    return 'NO';
  });
  const res = await sendDraft(legacyId, io);
  assert.equal(prompted, true);
  assert.equal(res.cancelled, true);
});
