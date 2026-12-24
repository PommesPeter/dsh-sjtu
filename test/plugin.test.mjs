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

test('compact mode registers only 1 tool (sjtu), 9 bundled skills and 1 systemPrompt section', async () => {
  const compact = registry({ localePreference: 'zh' });
  assert.deepEqual([...compact.tools.keys()], ['sjtu']);
  assert.equal(compact.providers.length, 1);
  assert.equal(compact.sections.length, 1);
  assert.equal(compact.sections[0].interpolate, false);
  assert.equal(compact.sections[0].name, 'dsh-sjtu:guidance');
  assert(compact.sections[0].text().includes('上海交通大学校园服务'));

  const skills = await compact.providers[0].list({ signal: exec.signal });
  assert.equal(skills.length, 9);
  for (const s of skills) {
    assert.match(s.name, /^sjtu-[a-z0-9]+$/);
    assert.equal(s.provider, 'dsh-sjtu');
    assert.equal(s.rank, 600);
    assert.equal(s.source, 'bundled');
    assert(s.description.length > 0);
  }

  const flat = registry({ mode: 'flat', localePreference: 'zh' });
  assert.equal(flat.tools.size, 85);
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
  assert.equal(overview.domains.length, 9);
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
