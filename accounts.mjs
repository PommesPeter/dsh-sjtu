import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { discourseGrant, verifyAccess } from './auth.mjs';
import { startCampus, campusAccess } from './campus.mjs';
import mailTools, { createMailCache } from './services/mail.mjs';
import { createClassroomCache } from './services/teaching-classroom.mjs';
import { groups, settings, vault, serverVault, fail, ServiceError } from './runtime.mjs';

export const accountPath = '/api/sjtu/accounts';
// Read the deployment key once; tools and shells must not inherit it.
const hostKey = process.env.SJTU_VAULT_KEY;
if (hostKey) delete process.env.SJTU_VAULT_KEY;
const headers = {
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
};
const service = z.enum(Object.keys(groups));
const secret = z.string().trim().min(1).max(8192).regex(/^\S+$/);
const flow = z.uuid();
const input = z.union([
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('sync'), service: z.literal('mail') }),

  z.strictObject({ action: z.enum(['verify', 'disconnect']), service }),
  z.strictObject({
    action: z.literal('start'),
    service: z.literal('shuiyuan'),
    write: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal('start'),
    service: z.literal('campus'),
  }),
  z.strictObject({ action: z.literal('cancel'), service: z.enum(['campus', 'shuiyuan']), flow }),
  z.strictObject({
    action: z.literal('connect'),
    service: z.literal('shuiyuan'),
    flow,
    payload: z.string().trim().min(1).max(4096),
  }),
  z.strictObject({ action: z.literal('connect'), service: z.literal('campus'), flow }),
  z.strictObject({ action: z.literal('connect'), service: z.enum(['canvas', 'jcourse']), token: secret }),
  z.strictObject({
    action: z.literal('connect'),
    service: z.literal('mail'),
    user: z
      .string()
      .trim()
      .max(254)
      .regex(/^[a-z0-9_+%.-]+@sjtu\.edu\.cn$/i),
    password: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[^\x00\r\n]+$/),
  }),
]);

function memoryStore() {
  let values = {};
  return {
    read: () => ({ ...values }),
    update: (fields) => {
      values = { ...values, ...fields };
    },
    clear: () => {
      values = {};
    },
  };
}

// One private store per dsh owner deployment, shared with normal tool execution, not the chat log.
export function accountManager(env = process.env) {
  const storage = env.SJTU_WEB_STORE || 'keyring';
  if (!['memory', 'server', 'keyring'].includes(storage)) fail('不支持的凭据存储模式。');
  const store =
    storage === 'server'
      ? serverVault(env.SJTU_VAULT_KEY ?? (env === process.env ? hostKey : undefined))
      : storage === 'memory'
        ? memoryStore()
        : vault();
  const access = campusAccess(store, env);
  const desktop = process.platform !== 'linux' || !!(env.DISPLAY || env.WAYLAND_DISPLAY);
  const pending = new Map();
  const active = new Map();
  const mailCache = createMailCache();
  const classroomCache = createClassroomCache();
  const config = () => {
    const base = settings(store, env);
    return { ...base, campus: access.bind(base) };
  };
  const managed = (key) => groups[key].some((field) => !!env['SJTU_' + field]);
  const status = () => {
    const { configured } = config().status();
    const services = Object.fromEntries(
      Object.entries(configured).map(([key, configured]) => [key, { configured, managed: managed(key) }]),
    );
    return {
      ok: true,
      storage,
      desktop,
      services,
    };
  };
  async function release(key) {
    const state = pending.get(key);
    if (!state) return;
    pending.delete(key);
    clearTimeout(state.timer);
    state.controller?.abort();
    if (!state.finished) await state.grant.close?.().catch(() => {});
  }
  async function act(data, signal) {
    const { service: key, action } = data;
    if (action === 'status') return status();
    if (managed(key) && !['verify', 'sync'].includes(action))
      fail('此项由服务器环境变量管理，请在部署端更新。');
    const fields = groups[key];
    if (action === 'disconnect') {
      active.get(key)?.abort();
      if (key === 'mail') mailCache.clear();
      if (key === 'campus') {
        classroomCache.clear();
        access.invalidate();
      }
      await release(key);
      if (fields.some((k) => store.read()[k]))
        store.update(Object.fromEntries(fields.map((k) => [k, undefined])));
      return { ...status(), message: '已清除此实例的绑定。如需撤销站点授权，请在原站操作。' };
    }
    if (action === 'cancel') {
      if (pending.get(key)?.id === data.flow) {
        active.get(key)?.abort();
        await release(key);
      }
      return status();
    }
    if (active.has(key)) fail('上一项操作仍在进行，请稍后重试。');
    const ctrl = new AbortController();
    active.set(key, ctrl);
    const stop = AbortSignal.any([signal, ctrl.signal, AbortSignal.timeout(75000)]);
    try {
      stop.throwIfAborted();
      if (action === 'sync') {
        const result = await mailTools
          .find((t) => t.name === 'sjtu_mail_sync')
          .run({ folder: 'INBOX' }, { signal: stop, fail, mailCache, secret: config().secret });
        if (!result.ok || !result.folders[0]) fail('收件箱同步未完成，请检查邮箱连接后重试。');
        const { cached, previews } = result.folders[0].coverage;
        return { ...status(), message: `收件箱已同步 ${cached} 封邮件的标题，其中 ${previews} 封有预览。` };
      }
      if (action === 'start') {
        if (key === 'campus' && !desktop)
          fail('此实例没有图形桌面，请在个人电脑运行 dsh 并通过官方登录页授权。');
        await release(key);
        const grant =
          key === 'shuiyuan' ? discourseGrant(data.write) : await startCampus(config().get('CAMPUS_JAR'));
        if (stop.aborted) {
          await grant.close?.();
          stop.throwIfAborted();
        }
        const id = randomUUID();
        const timer = setTimeout(
          () => {
            void release(key);
          },
          5 * 60 * 1000,
        );
        timer.unref();
        const operation = { grant, id, timer };
        pending.set(key, operation);
        if (key === 'campus') {
          // The host owns login completion even if the settings tab is throttled in the background.
          operation.controller = new AbortController();
          const signal = operation.controller.signal;
          void grant
            .wait(signal)
            .then((fields) => {
              signal.throwIfAborted();
              store.update(fields);
              classroomCache.clear();
              access.invalidate();
            })
            .catch((error) => {
              operation.error = error instanceof ServiceError ? error.message : '校园认证中断，请重新登录。';
            })
            .finally(async () => {
              if (!signal.aborted) await grant.close().catch(() => {});
              operation.finished = true;
            });
        }
        return { ...status(), flow: id, ...(grant.url && { url: grant.url.href }) };
      }
      let values;
      if (action === 'verify') {
        if (key === 'campus') fail('请通过校园统一登录重新验证。');
        const conf = config();
        values = Object.fromEntries(fields.map((k) => [k, conf.secret(k)]));
      } else if (data.flow) {
        const state = pending.get(key);
        if (!state || state.id !== data.flow) fail('此授权已失效，请重新发起。');
        if (key === 'campus') {
          if (!state.finished) return { ok: true, waiting: true };
          await release(key);
          if (state.error) fail(state.error);
          return { ...status(), message: '校园统一登录成功。' };
        }
        values = await state.grant.finish(data.payload);
        await release(key);
      } else if (key === 'mail') values = { MAIL_USER: data.user, MAIL_PASSWORD: data.password };
      else values = { [fields[0]]: data.token };
      await verifyAccess(key, values, stop);
      stop.throwIfAborted();
      if (action === 'connect') {
        store.update(values);
        if (key === 'mail') mailCache.clear();
      }
      return {
        ...status(),
        message: action === 'verify' ? '在线验证通过。' : '验证通过，账号已连接。',
      };
    } finally {
      active.delete(key);
    }
  }
  async function handle(request) {
    const error = (message, status) => Response.json({ ok: false, message }, { status, headers });
    if (request.method === 'GET') {
      const page = readFileSync(new URL('./accounts.html', import.meta.url), 'utf8');
      const nonce = randomUUID();
      return new Response(page.replaceAll('<script>', `<script nonce="${nonce}">`), {
        headers: {
          ...headers,
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'`,
        },
      });
    }
    if (
      request.method !== 'POST' ||
      request.headers.get('x-sjtu-panel') !== '1' ||
      request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' ||
      new URL(request.url).search
    )
      return error('请从交大账号管理页面操作。', 403);
    const limit = 16384;
    if (Number(request.headers.get('content-length')) > limit) return error('请求超出大小限制。', 413);
    const raw = await request.text();
    if (raw.length > limit) return error('请求超出大小限制。', 413);
    let parsed;
    try {
      parsed = input.safeParse(JSON.parse(raw));
    } catch {
      return error('无效的请求。', 400);
    }
    if (!parsed.success) return error('请检查输入内容、账户格式及授权是否完整。', 400);
    try {
      return Response.json(await act(parsed.data, request.signal), { headers });
    } catch (e) {
      return error(
        e instanceof ServiceError ? e.message : '连接或验证失败，请检查网络和授权信息。',
        e instanceof ServiceError ? 400 : 502,
      );
    }
  }
  async function dispose() {
    for (const ctrl of active.values()) ctrl.abort();
    await Promise.all([...pending.keys()].map(release));
    access.invalidate();
    mailCache.clear();
    classroomCache.clear();
    if (storage === 'memory') store.clear();
  }
  return { config, handle, dispose, mailCache, classroomCache };
}
