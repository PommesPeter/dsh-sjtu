import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.mjs';
import { changes as community } from '../services/community.mjs';
import { changes as pan } from '../services/pan.mjs';

function registry({ approval, mode, localePreference, envLocale } = {}) {
  const previousMode = process.env.SJTU_TOOL_MODE;
  const previousStore = process.env.SJTU_WEB_STORE;
  const previousLocale = process.env.SJTU_LOCALE;
  if (mode === undefined) delete process.env.SJTU_TOOL_MODE;
  else process.env.SJTU_TOOL_MODE = mode;
  if (envLocale === undefined) delete process.env.SJTU_LOCALE;
  else process.env.SJTU_LOCALE = envLocale;
  process.env.SJTU_WEB_STORE = 'memory';

  const tools = new Map();
  const providers = [];
  const sections = [];
  const commands = [];
  const listeners = new Map();
  const emitted = [];
  let skillInvalidations = 0;
  let currentPref = localePreference;

  const on = (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event)?.delete(fn);
  };
  const emit = (event, ...args) => {
    emitted.push(event);
    for (const fn of listeners.get(event) ?? []) fn(...args);
  };

  try {
    apply({
      on,
      tools: {
        register(tool) {
          assert(!tools.has(tool.name), `duplicate tool ${tool.name}`);
          tools.set(tool.name, tool);
          return () => {
            if (tools.get(tool.name) === tool) tools.delete(tool.name);
          };
        },
      },
      get: (key) => (key === 'approval' ? approval : undefined),
      emit,
      inject(deps, fn) {
        if (deps.includes('skills')) {
          fn({
            skills: {
              registerProvider: (create) =>
                providers.push(
                  create({
                    signal: new AbortController().signal,
                    invalidate() {
                      skillInvalidations++;
                    },
                  }),
                ),
            },
          });
        }
        if (deps.includes('systemPrompt')) {
          fn({ systemPrompt: { section: (s) => sections.push(s) } });
        }
        if (deps.includes('commands')) {
          fn({
            commands: {
              register: (cmd) => {
                commands.push(cmd);
                return () => {};
              },
            },
          });
        }
        if (deps.includes('settings') && localePreference !== undefined) {
          fn({
            settings: {
              describe: () => [{ ns: 'locale', value: { preference: currentPref } }],
            },
            on,
          });
        }
      },
    });
  } finally {
    if (previousMode === undefined) delete process.env.SJTU_TOOL_MODE;
    else process.env.SJTU_TOOL_MODE = previousMode;
    if (previousStore === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = previousStore;
    if (previousLocale === undefined) delete process.env.SJTU_LOCALE;
    else process.env.SJTU_LOCALE = previousLocale;
  }
  return {
    tools,
    providers,
    sections,
    commands,
    emitted,
    emit,
    finish(payload) {
      const [handler] = listeners.get('agent/request-finish');
      return handler(payload, () => 'delegate');
    },
    get skillInvalidations() {
      return skillInvalidations;
    },
    setLocale(next) {
      currentPref = next;
      emit('settings/document-updated', 'locale');
    },
  };
}

const exec = { agent: {}, callId: 'plugin-check', signal: new AbortController().signal };

test('only a reasoning-only stop after an SJTU read retries once per turn, without replaying tools', async () => {
  for (const mode of ['compact', 'flat']) {
    const host = registry({ mode, localePreference: 'zh' });
    const session = {};
    const agent = { session, inbox: { nextStep: [] } };
    const call = (op, step = 1) => host.emit('session/event', session, {
      type: 'tool/call',
      data: {
        turn: 1, step, name: mode === 'flat' ? 'sjtu_' + op : 'sjtu',
        arguments: JSON.stringify(mode === 'flat' ? {} : { op, args: {} }),
      },
    });
    let id = 0;
    const attempt = (options = {}, extra, step = 2) => {
      const attemptId = String(++id);
      const send = (frame) => host.emit('agent/assistant-stream', { agent, frame: { ...frame, attemptId } });
      send({ type: 'start', turn: 1, step });
      send({ type: 'chunk', chunk: { type: 'block-end', block: { type: 'reasoning' } } });
      if (extra) send({ type: 'chunk', chunk: extra });
      return host.finish({ agent, attemptId, signal: exec.signal, reason: { kind: 'stop' }, ...options });
    };

    assert.equal(await attempt(), 'delegate');
    call('save_todo');
    assert.equal(await attempt(), 'delegate');
    call('search_document');
    assert.equal(await attempt(), 'delegate'); // mixed step includes a write
    call('search_document', 2);
    assert.equal(await attempt(), 'delegate'); // not the following step
    assert.equal(await attempt({ signal: AbortSignal.abort() }, null, 3), 'delegate');
    assert.equal(await attempt({ reason: { kind: 'error' } }, null, 3), 'delegate');
    assert.equal(await attempt({}, { type: 'text-delta', text: '第 5 页' }, 3), 'delegate');
    assert.equal(await attempt({}, { type: 'tool-call-delta' }, 3), 'delegate');
    assert.equal(await attempt({ agent: { session: {} } }, null, 3), 'delegate');
    agent.inbox.nextStep.push({});
    assert.equal(await attempt({}, null, 3), 'delegate');
    agent.inbox.nextStep.pop();
    await assert.rejects(attempt({ retryPolicy: { maxRetries: 0 } }, null, 3), /没有返回正文/);
    assert.deepEqual(await attempt({}, null, 3), { kind: 'retry' });
    await assert.rejects(attempt({}, null, 3), /没有返回正文/);
    host.emit('session/event', session, { type: 'turn/end', data: { turn: 1 } });
    assert.equal(await attempt({}, null, 3), 'delegate');
  }
});

test('compact mode registers only 1 tool (sjtu), 10 bundled skills and 1 systemPrompt section', async () => {
  const compact = registry({ localePreference: 'zh' });
  assert.deepEqual([...compact.tools.keys()], ['sjtu']);
  assert.equal(compact.providers.length, 1);
  assert.equal(compact.sections.length, 1);
  assert.equal(compact.sections[0].interpolate, false);
  assert.equal(compact.sections[0].name, 'dsh-sjtu:guidance');
  assert(compact.sections[0].text().includes('上海交通大学校园服务'));

  const skills = await compact.providers[0].list({ signal: exec.signal });
  assert.equal(skills.length, 10);
  for (const s of skills) {
    assert.match(s.name, /^sjtu-[a-z0-9]+$/);
    assert.equal(s.provider, 'dsh-sjtu');
    assert.equal(s.rank, 600);
    assert.equal(s.source, 'bundled');
    assert(s.description.length > 0);
  }

  const flat = registry({ mode: 'flat', localePreference: 'zh' });
  assert.equal(flat.tools.size, 98);
  assert(!flat.tools.has('sjtu_dela_doctor'));
  const compactBytes = Buffer.byteLength(
    JSON.stringify(
      [...compact.tools.values()].map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    ),
  );
  const flatBytes = Buffer.byteLength(
    JSON.stringify(
      [...flat.tools.values()].map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    ),
  );
  assert(compactBytes < 1000, `compact schema too large: ${compactBytes}`);
  assert(compactBytes < flatBytes * 0.05, `compact (${compactBytes}) should be <5% of flat (${flatBytes})`);
});

test('descriptions, skills, systemPrompt, presentCall and op=help follow DSH locale live (zh <-> en)', async () => {
  const host = registry({ localePreference: 'en' });
  const sjtuEn = host.tools.get('sjtu');
  assert(sjtuEn.description.includes('Unified entry for SJTU campus services'));
  assert.equal(sjtuEn.presentCall({ op: 'grades' }).title, 'SJTU · academics/grades');
  assert.equal(sjtuEn.presentCall({ op: 'help', args: { domain: 'canvas' } }).title, 'SJTU Help · canvas');
  assert(host.sections[0].text().includes('SJTU Campus Services'));
  assert(host.commands.at(-1).description.includes('SJTU'));

  const enOverview = await sjtuEn.execute({ op: 'help' }, exec);
  assert.equal(enOverview.domains.find((d) => d.id === 'academics').label, 'Academics & Programs');
  const enCanvas = await sjtuEn.execute({ op: 'help', args: { domain: 'canvas' } }, exec);
  assert(enCanvas.guide.includes('Distinguish live tools'));
  const enTodo = await sjtuEn.execute({ op: 'help', args: { op: 'save_todo' } }, exec);
  assert(enTodo.description.includes('personal task'));
  assert(enTodo.usage.includes('[approval required]'));

  const enSkills = await host.providers[0].list({ signal: exec.signal });
  const enCanvasCandidate = enSkills.find((s) => s.name === 'sjtu-canvas');
  assert(enCanvasCandidate.description.includes('Canvas'));
  const enCanvasSkill = await host.providers[0].get(enCanvasCandidate, { signal: exec.signal });
  assert(enCanvasSkill.content.includes('## Operations (Compact Signatures)'));

  // Cross-language search works in both zh and en regardless of active locale.
  const zhQuery = await sjtuEn.execute({ op: 'help', args: { query: '成绩' } }, exec);
  assert(zhQuery.operations.some((e) => e.op === 'grades'));
  const enQuery = await sjtuEn.execute({ op: 'help', args: { query: 'grades' } }, exec);
  assert(enQuery.operations.some((e) => e.op === 'grades'));

  // Live switch from en -> zh via settings/document-updated.
  host.setLocale('zh');
  assert.equal(host.skillInvalidations, 1);
  assert(host.emitted.includes('system-prompt/change'));
  const sjtuZh = host.tools.get('sjtu');
  assert(sjtuZh.description.includes('上海交通大学校园服务统一入口'));
  assert.equal(sjtuZh.presentCall({ op: 'grades' }).title, '交大 · academics/grades');
  assert(host.sections[0].text().includes('上海交通大学校园服务'));
  assert(host.commands.at(-1).description.includes('上海交大'));

  const zhSkills = await host.providers[0].list({ signal: exec.signal });
  const zhCanvasSkill = await host.providers[0].get(
    zhSkills.find((s) => s.name === 'sjtu-canvas'),
    { signal: exec.signal },
  );
  assert(zhCanvasSkill.content.includes('## 可用操作（紧凑签名）'));
  const zhTodo = await sjtuZh.execute({ op: 'help', args: { op: 'save_todo' } }, exec);
  assert(zhTodo.usage.includes('[需审批]'));
});

test('sjtu op=help discovers every domain, op schema, query match and skill content', async () => {
  const { tools, providers } = registry({ localePreference: 'zh' });
  const sjtu = tools.get('sjtu');
  const overview = await sjtu.execute({ op: 'help' }, exec);
  assert.equal(overview.domains.length, 10);
  assert(overview.system.some((e) => e.op === 'status'));
  assert(!overview.system.some((e) => e.op === 'dela_doctor'));

  const canvasHelp = await sjtu.execute({ op: 'help', args: { domain: 'canvas' } }, exec);
  assert.equal(canvasHelp.skill, 'sjtu-canvas');
  assert(canvasHelp.guide.includes('get_canvas_status'));
  assert(canvasHelp.operations.some((e) => e.op === 'canvas_courses'));

  const todoSchema = await sjtu.execute({ op: 'help', args: { op: 'save_todo' } }, exec);
  assert.equal(todoSchema.op, 'save_todo');
  assert.equal(todoSchema.approval, true);
  assert(todoSchema.parameters.title?.required);

  const queryRes = await sjtu.execute({ op: 'help', args: { query: '成绩' } }, exec);
  const matched = queryRes.operations.map((e) => e.op);
  assert(matched.includes('grades'));
  assert(matched.includes('grade_details'));
  const gpaRes = await sjtu.execute({ op: 'help', args: { query: 'GPA' } }, exec);
  assert(gpaRes.operations.some((e) => e.op === 'gpa'));

  await assert.rejects(sjtu.execute({ op: 'help', args: { extra: 1 } }, exec), {
    code: 'INVALID_ARGS',
  });
  await assert.rejects(sjtu.execute({ op: 'help', args: { domain: 'unknown' } }, exec), {
    code: 'INVALID_ARGS',
  });

  const list = await providers[0].list({ signal: exec.signal });
  const canvasSkill = await providers[0].get(
    list.find((s) => s.name === 'sjtu-canvas'),
    { signal: exec.signal },
  );
  assert(canvasSkill.content.includes('canvas_courses('));
  assert(canvasSkill.content.includes('link_canvas_source('));
  assert(canvasSkill.content.includes('sjtu({ op: "help", args: { op: "<操作名>" } })'));
});

test('sjtu validates arguments, resolves aliases, suggests unknown ops and propagates abort', async () => {
  const { tools } = registry({ localePreference: 'zh' });
  const sjtu = tools.get('sjtu');

  await assert.rejects(sjtu.execute({ op: 'canvas_download', args: { fileId: '1' } }, exec), {
    code: 'INVALID_ARGS',
  });
  await assert.rejects(
    sjtu.execute({ op: 'sjtu_canvas_download', args: { fileId: 1, credential: 'forbidden' } }, exec),
    { code: 'INVALID_ARGS' },
  );
  await assert.rejects(sjtu.execute({ op: 'canvas/download', args: { fileId: 1 }, extra: 1 }, exec), {
    code: 'INVALID_ARGS',
  });
  await assert.rejects(sjtu.execute({ op: 'grad' }, exec), (err) => {
    assert.equal(err.code, 'INVALID_ARGS');
    assert(err.message.includes('grades'));
    return true;
  });
  await assert.rejects(
    sjtu.execute({ op: 'canvas_download', args: { fileId: 1 } }, { ...exec, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  );
  await assert.rejects(sjtu.execute({ op: 'mail_send' }, exec), { code: 'INVALID_ARGS' });
  await assert.rejects(sjtu.execute({ op: 'dela_doctor' }, exec), { code: 'INVALID_ARGS' });
});

test('isConcurrencySafe and presentCall classify help, reads, writes, local mutations and directory exports', () => {
  const { tools } = registry({ localePreference: 'zh' });
  const sjtu = tools.get('sjtu');
  assert.equal(sjtu.isConcurrencySafe({ op: 'help' }), true);
  assert.equal(sjtu.presentCall({ op: 'help', args: { domain: 'canvas' } }).kind, 'read');

  for (const op of ['grades', 'online_schedule', 'canvas_courses', 'query_todos', 'status']) {
    assert.equal(sjtu.isConcurrencySafe({ op }), true, `${op} should be concurrency-safe`);
  }
  for (const op of [
    'jcourse_vote',
    'save_todo',
    'sync_schedule',
    'refresh_assignments',
    'mail_sync',
    'canvas_download',
    'mail_draft',
  ]) {
    assert.equal(sjtu.isConcurrencySafe({ op }), false, `${op} should not be concurrency-safe`);
  }
  assert.equal(sjtu.isConcurrencySafe({ op: 'download_plan', args: { directory: '/tmp' } }), false);
  assert.equal(sjtu.presentCall({ op: 'jcourse_vote', args: { review_id: 1, vote_type: 1 } }).kind, 'edit');
  assert.equal(sjtu.presentCall({ op: 'grades', args: { semester: '2025-2026-1' } }).kind, 'read');
});

test('each write requires a fresh grant in compact and flat modes, and missing approver fails closed', async () => {
  const deny = registry({
    localePreference: 'zh',
    approval: {
      async request() {
        return 'rejected';
      },
    },
  });
  const missing = registry({ localePreference: 'zh' });
  const sjtuDeny = deny.tools.get('sjtu');
  const sjtuMissing = missing.tools.get('sjtu');
  const flatDeny = registry({
    mode: 'flat',
    localePreference: 'zh',
    approval: {
      async request() {
        return 'rejected';
      },
    },
  });
  for (const item of [...community, ...pan]) {
    const args = Object.fromEntries(
      Object.entries(item.parameters)
        .filter(([, p]) => p.required)
        .map(([k, p]) => [k, p.type === 'number' ? 2 : 'review']),
    );
    await assert.rejects(sjtuDeny.execute({ op: item.name, args }, exec), { code: 'APPROVAL_REJECTED' });
    await assert.rejects(sjtuMissing.execute({ op: item.name, args }, exec), {
      code: 'APPROVAL_UNAVAILABLE',
    });
    await assert.rejects(flatDeny.tools.get(item.name).execute(args, exec), { code: 'APPROVAL_REJECTED' });
  }
});

test('approved operation runs once, request details match preview; rejection cannot reuse prior approval', async (t) => {
  const old = process.env.SJTU_JCOURSE_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.SJTU_JCOURSE_KEY;
    else process.env.SJTU_JCOURSE_KEY = old;
  });
  process.env.SJTU_JCOURSE_KEY = 'test-only';
  const prompts = [];
  const { tools } = registry({
    localePreference: 'zh',
    approval: {
      request: async (p) => {
        prompts.push(p);
        return prompts.length === 1 ? 'allowed-once' : 'rejected';
      },
    },
  });
  const http = t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 9 }));
  const sjtu = tools.get('sjtu');
  const args = { review_id: 123, vote_type: 1 };
  assert.deepEqual(await sjtu.execute({ op: 'jcourse_vote', args }, exec), { ok: true, id: 9 });
  await assert.rejects(sjtu.execute({ op: 'jcourse_vote', args }, exec), { code: 'APPROVAL_REJECTED' });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].toolName, 'sjtu_jcourse_vote');
  assert(prompts[0].reason.includes(JSON.stringify(args, null, 2)));
  assert.equal(http.mock.callCount(), 1);
  const [url, init] = http.mock.calls[0].arguments;
  assert.equal(url.pathname, '/api/review/123/vote');
  assert.deepEqual(JSON.parse(init.body), { vote_type: 1 });
});

test('approval binds to pre-approval account snapshot and invalidates on switch, disconnect, reconnect, or env change without leaking secrets', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const execFileAsync = promisify(execFile);

  const prevStore = process.env.SJTU_WEB_STORE;
  const prevKey = process.env.SJTU_JCOURSE_KEY;
  t.after(() => {
    if (prevStore === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = prevStore;
    if (prevKey === undefined) delete process.env.SJTU_JCOURSE_KEY;
    else process.env.SJTU_JCOURSE_KEY = prevKey;
  });
  delete process.env.SJTU_JCOURSE_KEY;
  process.env.SJTU_WEB_STORE = 'memory';

  const tools = new Map();
  let handler;
  let approvalHook;
  let dispose;
  apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    get: (k) => (k === 'approval' ? { request: (req) => approvalHook(req) } : undefined),
    inject: ([dep], fn) => {
      if (dep === 'connection') fn({ connection: { fetch: { register: (r) => (handler = r.fetch) } } });
    },
    effect: (fn) => {
      dispose = fn();
    },
  });
  t.after(() => dispose?.());

  const panelPost = (body) =>
    handler(
      new Request('https://dsh.test/api/sjtu/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
        body: JSON.stringify(body),
      }),
    );

  const seenAuth = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const auth = new Headers(init.headers).get('Authorization');
    if (new URL(url).pathname === '/api/auth/me') return Response.json({ id: 1 });
    seenAuth.push(auth);
    return Response.json({ id: 9 });
  });

  const sjtu = tools.get('sjtu');
  const connect = async (token) => {
    const res = await panelPost({ action: 'connect', service: 'jcourse', token });
    assert.equal(res.status, 200);
  };
  const disconnect = async () => {
    const res = await panelPost({ action: 'disconnect', service: 'jcourse' });
    assert.equal(res.status, 200);
  };

  // 1) Switch account during approval wait
  await connect('jcourse-secret-A');
  approvalHook = async (req) => {
    assert(!req.reason.includes('jcourse-secret-A'));
    assert(!req.reason.includes('jcourse-secret-B'));
    await connect('jcourse-secret-B');
    return 'allowed-once';
  };
  await assert.rejects(
    sjtu.execute({ op: 'jcourse_vote', args: { review_id: 1, vote_type: 1 } }, exec),
    (err) => {
      assert.equal(err.code, 'APPROVAL_INVALIDATED');
      assert(!err.message.includes('jcourse-secret-A'));
      assert(!err.message.includes('jcourse-secret-B'));
      return true;
    },
  );
  assert.equal(seenAuth.length, 0);

  // 2) Disconnect during approval wait
  approvalHook = async () => {
    await disconnect();
    return 'allowed-once';
  };
  await assert.rejects(
    sjtu.execute({ op: 'jcourse_vote', args: { review_id: 1, vote_type: 1 } }, exec),
    { code: 'APPROVAL_INVALIDATED' },
  );
  assert.equal(seenAuth.length, 0);

  // 3) Reconnect with the EXACT same token during approval wait (version bump invalidates)
  await connect('jcourse-secret-same');
  approvalHook = async (req) => {
    assert(!req.reason.includes('jcourse-secret-same'));
    await connect('jcourse-secret-same');
    return 'allowed-once';
  };
  await assert.rejects(
    sjtu.execute({ op: 'jcourse_vote', args: { review_id: 1, vote_type: 1 } }, exec),
    { code: 'APPROVAL_INVALIDATED' },
  );
  assert.equal(seenAuth.length, 0);

  // 4) Env override change during approval wait invalidates
  approvalHook = async () => {
    process.env.SJTU_JCOURSE_KEY = 'jcourse-env-override';
    return 'allowed-once';
  };
  await assert.rejects(
    sjtu.execute({ op: 'jcourse_vote', args: { review_id: 1, vote_type: 1 } }, exec),
    (err) => {
      assert.equal(err.code, 'APPROVAL_INVALIDATED');
      assert(!err.message.includes('jcourse-env-override'));
      return true;
    },
  );
  assert.equal(seenAuth.length, 0);
  delete process.env.SJTU_JCOURSE_KEY;

  // 5) Valid approval succeeds using the bound account
  approvalHook = async () => 'allowed-once';
  const ok = await sjtu.execute({ op: 'jcourse_vote', args: { review_id: 2, vote_type: 1 } }, exec);
  assert.deepEqual(ok, { ok: true, id: 9 });
  assert.deepEqual(seenAuth, ['Bearer jcourse-secret-same']);

  // 6) Personal todos remain usable offline without any configured account (isolated temp HOME)
  const tempHome = await mkdtemp(join(tmpdir(), 'sjtu-offline-todo-'));
  t.after(() => rm(tempHome, { recursive: true, force: true }));
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { apply } from './index.mjs';
      const tools = new Map();
      let dispose;
      apply({
        tools: { register: (tool) => tools.set(tool.name, tool) },
        get: (k) => (k === 'approval' ? { request: async () => 'allowed-once' } : undefined),
        effect: (fn) => { dispose = fn(); },
      });
      const sjtu = tools.get('sjtu');
      const res = await sjtu.execute({ op: 'save_todo', args: { title: '离线待办' } }, { agent: {}, callId: 't1', signal: new AbortController().signal });
      assert.equal(res.item.title, '离线待办');
      const list = await sjtu.execute({ op: 'query_todos', args: {} }, { agent: {}, callId: 't2', signal: new AbortController().signal });
      assert.equal(list.items.length, 1);
      await sjtu.execute({ op: 'remove_todo', args: { id: res.item.id } }, { agent: {}, callId: 't3', signal: new AbortController().signal });
      await dispose?.();
      console.log('OK');
      `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, HOME: tempHome, USERPROFILE: tempHome, SJTU_WEB_STORE: 'keyring' },
    },
  );
  assert.equal(stdout.trim(), 'OK');
});

test('approval invalidates on canvas/campus binding change and freezes pre-approval snapshot', async (t) => {
  const { CookieJar } = await import('tough-cookie');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { randomBytes } = await import('node:crypto');
  const { serverVault } = await import('../runtime.mjs');

  const dir = await mkdtemp(join(tmpdir(), 'sjtu-approval-snap-'));
  const key = randomBytes(32).toString('base64');
  t.after(() => rm(dir, { recursive: true, force: true }));

  const prevHome = process.env.HOME;
  const prevStore = process.env.SJTU_WEB_STORE;
  const prevKey = process.env.SJTU_VAULT_KEY;
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevStore === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = prevStore;
    if (prevKey === undefined) delete process.env.SJTU_VAULT_KEY;
    else process.env.SJTU_VAULT_KEY = prevKey;
  });

  const { accountManager } = await import('../accounts.mjs');
  const testEnv = { SJTU_WEB_STORE: 'memory', SJTU_CANVAS_TOKEN: 'canvas-tok-1' };
  const mgr = accountManager(testEnv);
  t.after(() => mgr.dispose());

  // Canvas binding change via env during approval invalidates and snapshot stays frozen
  const snap1 = mgr.captureApproval(['canvas']);
  assert.equal(snap1.services[0].configured, true);
  assert.equal(mgr.verifyApproval(snap1), true);
  assert.equal(snap1.config.secret('CANVAS_TOKEN'), 'canvas-tok-1');
  testEnv.SJTU_CANVAS_TOKEN = 'canvas-tok-2';
  assert.equal(mgr.verifyApproval(snap1), false);
  assert.equal(snap1.config.secret('CANVAS_TOKEN'), 'canvas-tok-1');

  // Campus binding identity stays stable across cookie refreshes of the same CAMPUS_BINDING
  const sStore = serverVault(key, dir);
  const jar = new CookieJar();
  jar.setCookieSync('s=1; Path=/; Secure', 'https://i.sjtu.edu.cn/');
  sStore.update({ CAMPUS_JAR: jar.serializeSync(), CAMPUS_BINDING: 'bind-1' });
  const mgr2 = accountManager({ SJTU_WEB_STORE: 'memory' });
  t.after(() => mgr2.dispose());
  // verifyApproval detects cross-disconnect invalidation
  const campSnap = mgr2.captureApproval(['campus']);
  await mgr2.handle(
    new Request('https://dsh.test/api/sjtu/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
      body: JSON.stringify({ action: 'disconnect', service: 'campus' }),
    }),
  );
  assert.equal(mgr2.verifyApproval(campSnap), false);
});

test('approval freezes nested args against mutation and invalidates A -> B -> A account switches', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const execFileAsync = promisify(execFile);

  const prevStore = process.env.SJTU_WEB_STORE;
  const prevKey = process.env.SJTU_JCOURSE_KEY;
  t.after(() => {
    if (prevStore === undefined) delete process.env.SJTU_WEB_STORE;
    else process.env.SJTU_WEB_STORE = prevStore;
    if (prevKey === undefined) delete process.env.SJTU_JCOURSE_KEY;
    else process.env.SJTU_JCOURSE_KEY = prevKey;
  });
  delete process.env.SJTU_JCOURSE_KEY;
  process.env.SJTU_WEB_STORE = 'memory';

  const tools = new Map();
  let handler;
  let approvalHook;
  let dispose;
  apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    get: (k) => (k === 'approval' ? { request: (req) => approvalHook(req) } : undefined),
    inject: ([dep], fn) => {
      if (dep === 'connection') fn({ connection: { fetch: { register: (r) => (handler = r.fetch) } } });
    },
    effect: (fn) => {
      dispose = fn();
    },
  });
  t.after(() => dispose?.());

  const panelPost = (body) =>
    handler(
      new Request('https://dsh.test/api/sjtu/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
        body: JSON.stringify(body),
      }),
    );

  const voteCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).pathname === '/api/auth/me') return Response.json({ id: 1 });
    voteCalls.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    return Response.json({ id: 9 });
  });

  const connect = async (token) => {
    assert.equal((await panelPost({ action: 'connect', service: 'jcourse', token })).status, 200);
  };

  // A -> B -> A during approval wait must invalidate approval
  await connect('tok-A');
  approvalHook = async () => {
    await connect('tok-B');
    await connect('tok-A');
    return 'allowed-once';
  };
  await assert.rejects(
    tools.get('sjtu').execute({ op: 'jcourse_vote', args: { review_id: 10, vote_type: 1 } }, exec),
    { code: 'APPROVAL_INVALIDATED' },
  );
  assert.equal(voteCalls.length, 0);

  // Top-level arg mutation during approval must not affect executed request
  const voteArgs = { review_id: 10, vote_type: 1 };
  approvalHook = async () => {
    voteArgs.review_id = 999;
    voteArgs.vote_type = -1;
    return 'allowed-once';
  };
  await tools.get('sjtu').execute({ op: 'jcourse_vote', args: voteArgs }, exec);
  assert.deepEqual(voteCalls, [{ path: '/api/review/10/vote', body: { vote_type: 1 } }]);

  // Nested arg mutation during approval on offline save_todo must not affect persisted record
  const tempHome = await mkdtemp(join(tmpdir(), 'sjtu-nested-todo-'));
  t.after(() => rm(tempHome, { recursive: true, force: true }));
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { apply } from './index.mjs';
      const tools = new Map();
      const args = { title: '原待办', time: { kind: 'due', at: '2026-11-23T00:00:00+08:00' } };
      let dispose;
      apply({
        tools: { register: (tool) => tools.set(tool.name, tool) },
        get: (k) => (k === 'approval' ? {
          request: async () => {
            args.title = '被篡改';
            args.time.at = '2026-12-31T00:00:00+08:00';
            return 'allowed-once';
          }
        } : undefined),
        effect: (fn) => { dispose = fn(); },
      });
      const res = await tools.get('sjtu').execute(
        { op: 'save_todo', args },
        { agent: {}, callId: 'nested-1', signal: new AbortController().signal }
      );
      assert.equal(res.item.title, '原待办');
      assert.equal(res.item.time.at, '2026-11-23T00:00:00+08:00');
      await dispose?.();
      console.log('OK');
      `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, HOME: tempHome, USERPROFILE: tempHome, SJTU_WEB_STORE: 'memory' },
    },
  );
  assert.equal(stdout.trim(), 'OK');
});

test('normalizeLang and system locale detection recognize zh_CN.UTF-8 and variants accurately', async () => {
  const { normalizeLang } = await import('../catalog.mjs');
  for (const tag of ['zh', 'zh-CN', 'zh-Hans-CN', 'zh_CN.UTF-8', 'zh_TW.utf8', 'zh_HK@euro', 'zh.UTF-8']) {
    assert.equal(normalizeLang(tag), 'zh', `expected zh for ${tag}`);
  }
  for (const tag of ['en', 'en_US.UTF-8', 'zhuang', 'fr_FR.UTF-8', '']) {
    assert.equal(normalizeLang(tag), 'en', `expected en for ${tag}`);
  }

  const prev = {
    SJTU_LOCALE: process.env.SJTU_LOCALE,
    LC_ALL: process.env.LC_ALL,
    LC_MESSAGES: process.env.LC_MESSAGES,
    LANG: process.env.LANG,
  };
  try {
    delete process.env.SJTU_LOCALE;
    delete process.env.LC_ALL;
    process.env.LC_MESSAGES = 'zh_CN.UTF-8';
    delete process.env.LANG;
    const viaMessages = registry({});
    assert(viaMessages.tools.get('sjtu').description.includes('上海交通大学校园服务统一入口'));

    delete process.env.LC_MESSAGES;
    process.env.LANG = 'zh_CN.UTF-8';
    const viaLang = registry({});
    assert(viaLang.tools.get('sjtu').description.includes('上海交通大学校园服务统一入口'));

    process.env.LANG = 'en_US.UTF-8';
    const viaEn = registry({});
    assert(viaEn.tools.get('sjtu').description.includes('Unified entry for SJTU campus services'));
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('cross-manager serverVault reconnect invalidates approval, prompt omits key digests, and classroom binds Canvas', async (t) => {
  const { randomBytes } = await import('node:crypto');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const tempHome = await mkdtemp(join(tmpdir(), 'sjtu-xproc-appr-'));
  t.after(() => rm(tempHome, { recursive: true, force: true }));
  const key = randomBytes(32).toString('base64');

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const { stdout } = await execFileAsync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { accountManager } from './accounts.mjs';
      import { serverVault } from './runtime.mjs';
      const key = ${JSON.stringify(key)};
      const mgrA = accountManager({ SJTU_WEB_STORE: 'server', SJTU_VAULT_KEY: key });
      const mgrB = accountManager({ SJTU_WEB_STORE: 'server', SJTU_VAULT_KEY: key });
      const store = serverVault(key);
      store.update({ JCOURSE_KEY: 'same-tok', CANVAS_TOKEN: 'cv-1', CAMPUS_JAR: { cookies: [] }, CAMPUS_BINDING: 'cb-1' });
      const snap = mgrA.captureApproval(['jcourse']);
      assert.equal(mgrA.verifyApproval(snap), true);
      // Separate manager disconnects and reconnects the EXACT same token via shared serverVault.
      await mgrB.handle(new Request('https://dsh.test/api/sjtu/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
        body: JSON.stringify({ action: 'disconnect', service: 'jcourse' }),
      }));
      store.update({ JCOURSE_KEY: 'same-tok' });
      assert.equal(mgrA.verifyApproval(snap), false);

      // Classroom approval snapshot must also invalidate when Canvas changes.
      const clsSnap = mgrA.captureApproval(['campus', 'canvas']);
      assert.equal(mgrA.verifyApproval(clsSnap), true);
      await mgrB.handle(new Request('https://dsh.test/api/sjtu/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sjtu-panel': '1' },
        body: JSON.stringify({ action: 'disconnect', service: 'canvas' }),
      }));
      assert.equal(mgrA.verifyApproval(clsSnap), false);

      await mgrA.dispose();
      await mgrB.dispose();
      console.log('OK');
      `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, HOME: tempHome, USERPROFILE: tempHome },
    },
  );
  assert.equal(stdout.trim(), 'OK');

  // Verify presentCall parity across compact & flat, conditional approval labels, and rich Zod help schema
  const compact = registry({ localePreference: 'zh' });
  const flat = registry({ mode: 'flat', localePreference: 'zh' });
  const sjtu = compact.tools.get('sjtu');
  assert.equal(
    sjtu.presentCall({ op: 'download_plan', args: { cohort: '2024', programId: '1', directory: '/tmp' } }).kind,
    flat.tools.get('sjtu_download_plan').presentCall({ cohort: '2024', programId: '1', directory: '/tmp' }).kind,
  );
  assert.equal(
    sjtu.presentCall({ op: 'download_plan', args: { cohort: '2024', programId: '1', directory: '/tmp' } }).kind,
    'edit',
  );
  assert.equal(sjtu.presentCall({ op: 'download_plan', args: { cohort: '2024', programId: '1' } }).kind, 'edit');
  assert.equal(flat.tools.get('sjtu_download_plan').presentCall({ cohort: '2024', programId: '1' }).kind, 'edit');
  assert.equal(sjtu.presentCall({ op: 'grades', args: {} }).kind, 'read');
  assert.equal(flat.tools.get('sjtu_grades').presentCall({}).kind, 'read');
  assert.match(flat.tools.get('sjtu_download_plan').description, /directory.*审批/);
  assert.equal(sjtu.presentCall({ op: 'sync_schedule', args: {} }).kind, 'edit');
  assert.equal(flat.tools.get('sjtu_sync_schedule').presentCall({}).kind, 'edit');

  const syncHelp = await sjtu.execute({ op: 'help', args: { op: 'sync_schedule' } }, exec);
  assert.equal(syncHelp.parameters.source.type, 'string');
  assert.deepEqual(syncHelp.parameters.source.enum, ['auto', 'undergraduate', 'graduate']);
  assert.equal(syncHelp.parameters.source.default, 'auto');
  const dlHelp = await sjtu.execute({ op: 'help', args: { op: 'download_plan' } }, exec);
  assert.equal(dlHelp.conditionalApproval, true);
  assert.equal(dlHelp.approvalWhen, 'directory');
  const clsHelp = await sjtu.execute({ op: 'help', args: { op: 'classroom_videos' } }, exec);
  assert.equal(clsHelp.parameters.limit.type, 'integer');
  assert.equal(clsHelp.parameters.limit.minimum, 1);
  assert.equal(clsHelp.parameters.limit.maximum, 100);
  assert.equal(clsHelp.parameters.limit.default, 30);

  // Verify approval reason contains NO hex digest and pan_upload rejects file changed during approval
  const panHome = await mkdtemp(join(tmpdir(), 'sjtu-pan-appr-'));
  t.after(() => rm(panHome, { recursive: true, force: true }));
  const { stdout: panOut } = await execFileAsync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { mkdir, writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      import { apply } from './index.mjs';
      const home = ${JSON.stringify(panHome)};
      const dl = join(home, '.dsh-sjtu', 'downloads');
      await mkdir(dl, { recursive: true });
      const file = join(dl, 'doc.txt');
      await writeFile(file, 'v1');
      let seenReason = '';
      let decision = 'rejected';
      let mutate = false;
      const tools = new Map();
      let dispose;
      apply({
        tools: { register: (t) => tools.set(t.name, t) },
        get: (k) => (k === 'approval' ? {
          request: async (req) => {
            seenReason = req.reason;
            if (mutate) await writeFile(file, 'v2-tampered');
            return decision;
          }
        } : undefined),
        effect: (fn) => { dispose = fn(); },
      });
      const sjtu = tools.get('sjtu');
      const ex = { agent: {}, callId: 'p1', signal: new AbortController().signal };
      // Rejection still returns APPROVAL_REJECTED
      await assert.rejects(sjtu.execute({ op: 'pan_upload', args: { filename: 'doc.txt', path: 'doc.txt' } }, ex), { code: 'APPROVAL_REJECTED' });
      // Reason must not contain any 8+ hex key-derived digest suffix like #v0:abcdef12
      assert.doesNotMatch(seenReason, /#v\\d+:[0-9a-f]{8}/);
      // Modified file during approval returns APPROVAL_INVALIDATED
      decision = 'allowed-once';
      mutate = true;
      await assert.rejects(sjtu.execute({ op: 'pan_upload', args: { filename: 'doc.txt', path: 'doc.txt' } }, ex), { code: 'APPROVAL_INVALIDATED' });
      // Preflight failure (missing file): rejection still returns APPROVAL_REJECTED
      decision = 'rejected';
      mutate = false;
      await assert.rejects(sjtu.execute({ op: 'pan_upload', args: { filename: 'missing.txt', path: 'missing.txt' } }, ex), { code: 'APPROVAL_REJECTED' });
      // Preflight failure approved while still missing returns SJTU_SERVICE
      decision = 'allowed-once';
      await assert.rejects(sjtu.execute({ op: 'pan_upload', args: { filename: 'missing.txt', path: 'missing.txt' } }, ex), { code: 'SJTU_SERVICE' });
      await dispose?.();
      console.log('OK');
      `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, HOME: panHome, USERPROFILE: panHome, SJTU_WEB_STORE: 'memory' },
    },
  );
  assert.equal(panOut.trim(), 'OK');
});

test('all 98 operations localize parameter descriptions across en -> zh -> en and expose jCourse Zod help constraints', async () => {
  const cjk = /[\u4e00-\u9fff]/;
  const collectDescriptions = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (typeof node.description === 'string') out.push(node.description);
    if (node.properties && typeof node.properties === 'object') {
      for (const value of Object.values(node.properties)) collectDescriptions(value, out);
    }
    if (node.items) collectDescriptions(node.items, out);
    if (Array.isArray(node.oneOf)) for (const b of node.oneOf) collectDescriptions(b, out);
    if (Array.isArray(node.anyOf)) for (const b of node.anyOf) collectDescriptions(b, out);
    return out;
  };
  const makeLiveRegistry = (mode) => {
    let locale = 'en';
    const listeners = new Set();
    const tools = new Map();
    const prevMode = process.env.SJTU_TOOL_MODE;
    const prevLocale = process.env.SJTU_LOCALE;
    process.env.SJTU_TOOL_MODE = mode;
    delete process.env.SJTU_LOCALE;
    let dispose;
    try {
      apply({
        tools: {
          register: (tool) => {
            tools.set(tool.name, tool);
            return () => tools.delete(tool.name);
          },
        },
        inject: (deps, fn) => {
          if (deps.includes('settings')) {
            fn({
              settings: {
                describe: () => [{ ns: 'locale', value: { preference: locale } }],
              },
              on: (event, cb) => {
                if (event === 'settings/document-updated') {
                  listeners.add(cb);
                  return () => listeners.delete(cb);
                }
                return () => {};
              },
            });
          }
        },
        effect: (fn) => {
          dispose = fn();
        },
      });
    } finally {
      if (prevMode === undefined) delete process.env.SJTU_TOOL_MODE;
      else process.env.SJTU_TOOL_MODE = prevMode;
      if (prevLocale === undefined) delete process.env.SJTU_LOCALE;
      else process.env.SJTU_LOCALE = prevLocale;
    }
    return {
      tools,
      setLocale: (next) => {
        locale = next;
        for (const cb of listeners) cb('locale');
      },
      dispose: () => dispose?.(),
    };
  };

  const compact = makeLiveRegistry('compact');
  const flat = makeLiveRegistry('flat');
  try {
    const exec = { signal: new AbortController().signal };
    const compactSize = JSON.stringify(compact.tools.get('sjtu').parameters).length;
    assert(compactSize < 1000, `expected compact tool parameters < 1000 bytes, got ${compactSize}`);

    const checkCompact = async (lang) => {
      const sjtu = compact.tools.get('sjtu');
      const overview = await sjtu.execute({ op: 'help' }, exec);
      let count = 0;
      const leaks = [];
      let totalDescs = 0;
      for (const s of overview.system) {
        count++;
        const d = await sjtu.execute({ op: 'help', args: { op: s.op } }, exec);
        for (const desc of collectDescriptions({ properties: d.parameters })) {
          totalDescs++;
          if (lang === 'en' && cjk.test(desc)) leaks.push(`${s.op}: ${desc}`);
        }
      }
      for (const dom of overview.domains) {
        const res = await sjtu.execute({ op: 'help', args: { domain: dom.id, schema: true } }, exec);
        for (const op of res.operations) {
          count++;
          for (const desc of collectDescriptions({ properties: op.parameters })) {
            totalDescs++;
            if (lang === 'en' && cjk.test(desc)) leaks.push(`${op.op}: ${desc}`);
          }
        }
      }
      assert.equal(count, 98);
      assert.equal(totalDescs, 295);
      if (lang === 'en') assert.deepEqual(leaks, []);
    };

    const checkFlat = (lang) => {
      assert.equal(flat.tools.size, 98);
      const leaks = [];
      let totalDescs = 0;
      let zhCount = 0;
      for (const [name, tool] of flat.tools) {
        for (const desc of collectDescriptions(tool.parameters)) {
          totalDescs++;
          if (cjk.test(desc)) {
            zhCount++;
            if (lang === 'en') leaks.push(`${name}: ${desc}`);
          }
        }
      }
      assert.equal(totalDescs, 295);
      if (lang === 'en') assert.deepEqual(leaks, []);
      else assert.equal(zhCount, 295);
    };

    // en -> zh -> en
    await checkCompact('en');
    checkFlat('en');

    const reviewsHelp = await compact.tools
      .get('sjtu')
      .execute({ op: 'help', args: { op: 'jcourse_reviews' } }, exec);
    assert.equal(reviewsHelp.parameters.rating.type, 'integer');
    assert.equal(reviewsHelp.parameters.rating.minimum, 1);
    assert.equal(reviewsHelp.parameters.rating.maximum, 5);
    assert.deepEqual(reviewsHelp.parameters.list.enum, ['mine', 'followed']);
    assert.equal(reviewsHelp.parameters.page_size.type, 'integer');
    assert.equal(reviewsHelp.parameters.page_size.minimum, 1);
    assert.equal(reviewsHelp.parameters.page_size.maximum, 50);
    assert.deepEqual(reviewsHelp.parameters.order_by.enum, ['like_count', 'created_at', 'updated_at']);

    const coursesHelp = await compact.tools
      .get('sjtu')
      .execute({ op: 'help', args: { op: 'jcourse_courses' } }, exec);
    assert.deepEqual(coursesHelp.parameters.list.enum, ['followed', 'ignored']);
    assert.equal(coursesHelp.parameters.credit.minimum, 0);

    compact.setLocale('zh');
    flat.setLocale('zh');
    await checkCompact('zh');
    checkFlat('zh');

    compact.setLocale('en');
    flat.setLocale('en');
    await checkCompact('en');
    checkFlat('en');
  } finally {
    compact.dispose();
    flat.dispose();
  }
});
