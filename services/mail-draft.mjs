import { refField } from './resource-refs.mjs';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import readline from 'node:readline';
import nodemailer from 'nodemailer';

const address = /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const maxBytes = 70 * 1024 * 1024;

export function mailUser(io) {
  const user = io.secret('MAIL_USER').trim();
  if (!address.test(user) || !/@sjtu\.edu\.cn$/i.test(user))
    io.fail('请将邮箱账号设为完整的 @sjtu.edu.cn 地址。');
  return user;
}

function validate({ to, subject, text, attachments = '' }, io) {
  const recipients = to.split(',').map((item) => item.trim());
  if (recipients.length > 50 || recipients.some((item) => item.length > 254 || !address.test(item))) {
    io.fail('请输入 1–50 个邮箱地址，用英文逗号分隔，不含显示名。');
  }
  text = text.replace(/\r\n/g, '\n');
  if (
    !subject.trim() ||
    subject.length > 500 ||
    controls.test(subject) ||
    !text.trim() ||
    text.length > 1_000_000 ||
    controls.test(text.replace(/[\n\t]/g, ''))
  ) {
    io.fail('请填写主题和正文，避免控制字符。主题限单行 500 字，正文限 100 万字。');
  }
  const files = attachments
    ? attachments.split(/\r?\n/).map((file) => {
        if (isAbsolute(file) && dirname(file) === join(io.home, 'downloads')) file = basename(file);
        if (!file || file === '.' || file === '..' || /[\\/:]/.test(file) || controls.test(file)) {
          io.fail('附件仅限插件下载目录中的普通文件，每行填写一个文件名。');
        }
        return file;
      })
    : [];
  if (files.length > 30) io.fail('附件最多 30 个。');
  return { to: recipients.join(', '), subject: subject.trim(), text, attachments: files.join('\n') };
}

export const draftTool = {
  name: 'sjtu_mail_draft',
  description: '准备纯文本邮件，保存到本机供用户审阅。不会发送邮件。仅用户本人可在终端确认发送。',
  parameters: {
    to: { type: 'string', required: true, description: '收件人邮箱，多个用英文逗号分隔，不带姓名' },
    subject: { type: 'string', required: true, description: '单行邮件主题' },
    text: { type: 'string', required: true, description: '完整纯文本正文' },
    attachmentRefs: {
      type: 'array',
      items: refField,
      description: '文件 ref 数组，保存副本到下载目录，与 attachments 二选一',
    },
    attachments: {
      type: 'string',
      description: '插件下载目录中的文件名或绝对路径，每行一个；发送前由用户核对',
    },
  },
  async run(args, io) {
    const draft = validate(args, io);
    let from;
    try {
      from = mailUser(io).toLowerCase();
    } catch {
      // Allow unbound draft preparation for compatibility with legacy usage.
    }
    const draftId = randomUUID();
    const dir = join(io.home, 'drafts');
    const created = [];
    const copies = [];
    const path = join(dir, draftId + '.json');
    let ownDraft = false;
    let stored;
    try {
      if (args.attachmentRefs !== undefined) {
        if (
          args.attachments !== undefined ||
          !Array.isArray(args.attachmentRefs) ||
          !args.attachmentRefs.length ||
          args.attachmentRefs.length > 30
        )
          io.fail('请提供 1–30 个文件引用，不能同时使用 attachments。');
        const entries = args.attachmentRefs.map((ref) => io.refs.resolve(ref, true));
        const { fileBytes } = await import('./resource-files.mjs');
        let remaining = maxBytes;
        for (const entry of entries) {
          const { filename, bytes } = await fileBytes(entry, io, remaining);
          remaining -= bytes.length;
          io.checkBinding?.();
          const saved = await io.save(
            draftId + '-' + (created.length + 1) + '-' + filename,
            new Response(bytes),
          );
          created.push(saved.path);
          copies.push({ file: basename(saved.path), name: filename, digest: io.savedDigest(saved.path) });
        }
        draft.attachments = created.map((file) => basename(file)).join('\n');
        validate(draft, io);
      }
      stored = from ? { ...draft, from } : draft;
      await mkdir(dir, { recursive: true, mode: 0o700 });
      io.checkBinding?.();
      const handle = await open(path, 'wx', 0o600);
      ownDraft = true;
      try {
        await handle.writeFile(JSON.stringify(copies.length ? { ...stored, copies } : stored), {
          signal: io.signal,
        });
        io.checkBinding?.();
        for (const ref of args.attachmentRefs ?? []) io.refs.resolve(ref, true);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (ownDraft) created.push(path);
      await Promise.allSettled(created.map((path) => unlink(path)));
      throw error;
    }
    return {
      draftId,
      sent: false,
      next: `请用户本人在本机终端运行 dsh plugin --profile web exec dsh-sjtu send ${draftId} 并审阅。`,
      ...stored,
    };
  },
};

// Snapshot once so that SMTP uses exactly the files shown at review time.
async function loadFiles(names, io, copies) {
  const files = [];
  let remaining = maxBytes;
  const list = names ? names.split('\n') : [];
  if (copies !== undefined && (!Array.isArray(copies) || copies.length !== list.length))
    io.fail('草稿附件清单已更改，请重新创建草稿。');
  for (const [index, filename] of list.entries()) {
    const path = join(io.home, 'downloads', filename);
    if (!constants.O_NOFOLLOW && !(await lstat(path).catch(() => null))?.isFile()) {
      io.fail('无法打开附件，请检查下载目录中的文件。');
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
      () => io.fail('无法打开附件，请检查下载目录中的文件。'),
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > remaining) io.fail('附件须为普通文件，总计最多 70 MiB。');
      const content = await file.readFile({ signal: io.signal });
      if (content.length !== stat.size) io.fail('附件大小已更改，请重新核对。');
      remaining -= content.length;
      const copy = copies?.[index];
      if (
        copies &&
        (copy?.file !== filename ||
          !copy.name ||
          typeof copy.name !== 'string' ||
          /[\\/:]/.test(copy.name) ||
          controls.test(copy.name) ||
          createHash('sha256').update(content).digest('hex') !== copy.digest)
      )
        io.fail('草稿附件副本已更改，请重新核对并创建草稿。', 'SJTU_RESOURCE_CHANGED');
      files.push({ filename: copy?.name ?? filename, content });
    } finally {
      await file.close();
    }
  }
  return files;
}

async function confirm({ from, to, subject, text, attachments }, signal) {
  const challenge = `SEND ${randomInt(100000, 1000000)}`;
  const files = attachments.map((file) => `${JSON.stringify(file.filename)} (${file.content.length} 字节)`);
  const preview = [
    '请审阅邮件，以下每行以 │ 开头的内容均为正文：',
    `│ ${text.replaceAll('\n', '\n│ ')}`,
    '──── 正文结束 ────',
    `主题：${subject}`,
    `发件人：${from}`,
    `收件人：${to.join(', ')}`,
    `附件（${files.length}）：${files.join('、') || '无'}`,
    `核对无误后输入 ${challenge} 发送，其他输入均取消：`,
  ].join('\n');
  const term = readline.createInterface({ input: process.stdin, output: process.stdout, signal });
  try {
    process.stdout.write(preview);
    for await (const line of term) return line === challenge;
    return false;
  } finally {
    term.close();
  }
}

// CLI only. Never register this operation in the tool array.
export async function sendDraft(id, io) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) io.fail('发送邮件须由用户在本机交互终端审阅并确认。');
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) io.fail('草稿编号无效。');
  const path = join(io.home, 'drafts', `${id}.json`);
  const data = await readFile(path, 'utf8').catch(() => io.fail('草稿不存在或已提交发送。'));
  const parsed = JSON.parse(data);
  const draft = validate(parsed, io);
  const currentUser = mailUser(io);
  if (typeof parsed.from === 'string' && parsed.from.trim()) {
    if (parsed.from.trim().toLowerCase() !== currentUser.toLowerCase()) {
      io.fail('当前配置的交大邮箱与创建该草稿时的邮箱不一致，已阻止发送，避免误发。');
    }
  }
  const message = {
    from: currentUser,
    to: draft.to.split(', '),
    subject: draft.subject,
    text: draft.text,
    attachments: await loadFiles(draft.attachments, io, parsed.copies),
  };
  io.signal?.throwIfAborted();
  if (!(await confirm(message, io.signal))) return { sent: false, cancelled: true };
  io.signal?.throwIfAborted();
  const pass = io.secret('MAIL_PASSWORD');
  // Claim only after consent; another CLI reviewing the same draft cannot send it twice.
  const claimed = `${path}.sending`;
  await rename(path, claimed).catch(() => io.fail('草稿已移除或正在提交，请勿重复发送。'));
  const smtp = nodemailer.createTransport({
    host: 'mail.sjtu.edu.cn',
    port: 465,
    secure: true,
    auth: { user: message.from, pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    const { accepted, rejected } = await smtp.sendMail({ ...message, signal: io.signal });
    await unlink(claimed).catch(() => {});
    return { sent: accepted.length > 0, accepted, rejected };
  } catch (error) {
    // A dropped connection may follow DATA acceptance. Only unlock definite failures.
    if (['EAUTH', 'EENVELOPE', 'EDNS'].includes(error.code)) {
      await rename(claimed, path);
      io.fail('发件服务器未接受邮件，请检查连接、账号和收件人，草稿已保留。');
    }
    io.fail('发送结果未知，请先核实投递情况，避免重复发送。草稿保留为 .json.sending。');
  } finally {
    smtp.close();
  }
}
