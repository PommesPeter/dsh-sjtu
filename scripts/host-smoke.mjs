// Run only from the isolated profile built by host-check.mjs. No API keys or real accounts.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
import { pdf } from '../test/sample-pdf.mjs';

const root = process.env.SJTU_TEST_HOST;
const profile = process.argv[2];
const ptc = process.argv[3] === 'ptc';
const flat = process.env.SJTU_TOOL_MODE === 'flat';
assert.equal(process.env.SJTU_WEB_STORE, 'memory');
assert.equal(homedir(), process.env.SJTU_TEST_HOME);
assert.equal(process.env.DSH_HOME, process.env.SJTU_TEST_PROFILES);
const plugin = realpathSync(join(process.env.DSH_HOME, 'profiles', profile, 'node_modules/dsh-sjtu'));
const metadata = (p) => JSON.parse(readFileSync(join(p, 'package.json'), 'utf8'));
assert.equal(metadata(plugin).version, process.env.SJTU_TEST_VERSION);
const hostVersion = metadata(join(root, 'dsh')).version;
console.log(
  'Testing DSH',
  hostVersion,
  'plugin',
  metadata(plugin).version,
  process.version,
  flat ? 'flat' : 'compact',
  ptc ? 'ptc' : 'native',
);
const load = (file) => import(pathToFileURL(join(root, file)));
const { runProfile } = await load('dsh/lib/profile-boot.js');
const { createLaunchEnvironmentSnapshot } = await load('dsh-launch-environment/lib/index.js');
const { ctx, shutdown } = await runProfile({
  profile,
  patchFiles: [],
  args: [],
  environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
});
let code = 1;
try {
  const signal = AbortSignal.timeout(45000);
  const commandAgent = { session: { append() {} } };
  const cmd = async (line) => {
    const result = await ctx.commands.execute(commandAgent, '/sjtu ' + line, [], signal);
    assert.equal(result?.result.kind, 'success', result?.result.message);
    return result.result.text;
  };
  assert.match(await cmd('today'), /上海时间|Shanghai time/);
  assert.match(await cmd('week'), /上海时间|Shanghai time/);
  const id = (await cmd('add Offline demo')).match(/[\da-f-]{36}/i)[0];
  await cmd('done ' + id);
  assert.match(await cmd('todos'), /✓ Offline demo/);
  await cmd('reopen ' + id);
  await cmd('remove ' + id);
  console.log('PASS slash commands');
  const request = (op, args = {}) =>
    flat ? { name: 'sjtu_' + op, args } : { name: 'sjtu', args: { op, args } };
  const invoke = async (op, params, program) => {
    const { name, args } = request(op, params);
    const raw = ptc
      ? {
          name: 'run_code',
          args: {
            code: program ?? 'inspect(await tools.' + name + '(' + JSON.stringify(args) + '))',
            description: 'Check SJTU in an isolated profile',
          },
        }
      : { name, args };
    const call = { type: 'tool-call', id: 'demo-' + op, name: raw.name, arguments: JSON.stringify(raw.args) };
    const result = await ctx.tools.execute({ calls: [call], signal });
    const response = result.results[0].result;
    if (response.isError || response.error) throw Error(JSON.stringify(response).slice(0, 700));
    return response.content.map((block) => block.text).join('\n');
  };
  assert.match(await invoke('status'), /configured/);
  assert.match(await invoke('campus_brief'), /Asia\/Shanghai/);
  assert.match(await invoke('course_context', { query: 'CS0000' }), /found/);
  console.log('PASS registry dispatch');
  {
    const run = (op, params, agent) => {
      const { name, args } = request(op, params);
      return ctx.tools.get(name).execute(args, { signal, callId: 'isolated-sjtu', agent });
    };
    if (!ptc) {
      if (!flat) assert.equal((await run('help', { op: 'search_document' })).op, 'search_document');
      assert(Object.values((await run('status')).configured).every((v) => !v));
      await assert.rejects(run('set_todo_completed', { id, completed: true }), {
        code: 'APPROVAL_UNAVAILABLE',
      });
      await assert.rejects(run('canvas_materials', { courseId: 4 }), /Canvas|canvas|未配置/);
      console.log('PASS unconfigured startup and approval checks');
    }
    process.env.SJTU_CANVAS_TOKEN = 'test-canvas';
    const transport = globalThis.fetch;
    let swap = false;
    globalThis.fetch = async (raw) => {
      const url = new URL(raw.url ?? raw);
      if (url.hostname === 'jwc.sjtu.edu.cn') {
        if (swap) process.env.SJTU_CANVAS_TOKEN = 'changed-account';
        return new Response('', { status: 503 });
      }
      assert.equal(url.hostname, 'oc.sjtu.edu.cn');
      const text = 'PPO notes: 5次提问';
      const file = { id: 7, filename: 'example.txt', size: Buffer.byteLength(text), updated_at: '2026-12-10T09:00:00Z' };
      const sample = { id: 8, filename: 'sample.pdf', size: pdf().length };
      if (url.pathname.endsWith('/assignments'))
        return Response.json([{
          id: 21, course_id: 4, published: true, locked_for_user: false, name: 'Discussion',
          description: 'See lecture notes', rubric: [{ description: 'Participation: 提问五次' }],
        }]);
      if (url.pathname.endsWith('/files')) return Response.json([file, sample]);
      if (url.pathname.endsWith('/files/7')) return Response.json({ ...file, url: '/example' });
      if (url.pathname.endsWith('/files/8')) return Response.json({ ...sample, url: '/sample' });
      if (url.pathname === '/example') return new Response(text);
      if (url.pathname === '/sample') return new Response(pdf());
      return Response.json([]);
    };
    try {
      const requirements = await invoke('canvas_assignment_requirements', { courseId: 4, assignmentId: 21 });
      assert.match(requirements, /Participation/);
      const evidence = await invoke('search_course_content', {
        courseId: 4, query: '5次提问', sources: ['rubrics', 'documents'],
      });
      assert.match(evidence, /Participation/);
      assert.match(evidence, /PPO notes/);
      console.log('PASS assignment rubric and cross-document evidence');
      if (ptc) {
        const program = flat
          ? 'const files=await tools.sjtu_canvas_materials({courseId:4,kind:"file"});inspect((await tools.sjtu_read_document({ref:files.items[0].ref})).text)'
          : 'const files=await tools.sjtu({op:"canvas_materials",args:{courseId:4,kind:"file"}});inspect((await tools.sjtu({op:"read_document",args:{ref:files.items[0].ref}})).text)';
        assert.match(await invoke('read_document', {}, program), /PPO notes: 5次提问/);
        console.log('PASS nested PTC file reference');
      } else {
        const [{ ref }, sample] = (await run('canvas_materials', { courseId: 4, kind: 'file' })).items;
        assert.equal((await run('read_document', { ref })).text, 'PPO notes: 5次提问');
        assert.equal((await run('search_document', { ref, query: 'ppo' })).total, 1);
        const hit = await run('search_document', { ref, query: '5次提问' });
        assert.equal(hit.total, 1);
        assert.match(hit.items[0].excerpt, /5次提问/);
        assert.equal((await run('document_outline', { ref })).total, 1);
        await assert.rejects(run('view_document_page', { ref, page: 1 }), { code: 'APPROVAL_UNAVAILABLE' });
        // Stub user consent and model metadata only. The real attachment store must accept the rendered PDF.
        const agent = {
          session: { requestHeader: () => ({ config: { provider: 'test', model: 'sample' } }) },
        };
        const page = { ref: sample.ref, page: 1 };
        let consent = 'rejected',
          canSee = false;
        mock.method(ctx.get('approval'), 'request', async () => consent);
        mock.method(ctx.get('llm'), 'resolveModelInfo', async () => ({
          inputModalities: canSee ? ['image', 'text'] : ['text'],
        }));
        await assert.rejects(run('view_document_page', page, agent), { code: 'APPROVAL_REJECTED' });
        consent = 'allowed-once';
        await assert.rejects(run('view_document_page', page, agent), { code: 'SJTU_IMAGE_UNAVAILABLE' });
        canSee = true;
        const image = await run('view_document_page', page, agent);
        assert.equal(image.image.mediaType, 'image/png');
        assert(image.image.attachmentId);
        const { name, args } = request('view_document_page', page);
        const blocks = ctx.tools.get(name).output.render(args, image);
        assert.equal(blocks[1].attachment.attachmentId, image.image.attachmentId);
        assert.equal(blocks[1].type, 'image');
        console.log('PASS rendered PDF stored by DSH with simulated approval and image route');
        mock.restoreAll();
        const draft = await run('mail_draft', {
          to: 'example@example.org',
          subject: 'Offline',
          text: 'Demo',
          attachmentRefs: [ref],
        });
        assert.equal(draft.sent, false);
        swap = true;
        const stale = await ctx.commands.execute(commandAgent, '/sjtu today live', [], signal);
        assert.equal(stale.result.kind, 'error');
        assert.match(stale.result.text, /账号绑定已变更/);
        await assert.rejects(run('read_document', { ref }), { code: 'SJTU_REFERENCE_EXPIRED' });
        console.log('PASS file, search, outline, offline draft and changed credentials');
      }
    } finally {
      globalThis.fetch = transport;
      delete process.env.SJTU_CANVAS_TOKEN;
    }
  }
  code = 0;
  console.log('PASS host smoke');
} catch (error) {
  console.error('Host smoke failed', error.code, error.stack?.slice(0, 1500));
} finally {
  mock.restoreAll();
  process.exitCode = code;
  await shutdown.shutdown(code);
}
