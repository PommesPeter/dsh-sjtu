import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { runCli } from '../cli.mjs';
import { accountManager } from '../accounts.mjs';
import { sendDraft } from '../services/mail.mjs';
import { serverVault, vault } from '../runtime.mjs';

const execFileAsync = promisify(execFile);

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sjtu-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('CLI rejects SJTU_WEB_STORE=memory clearly without touching keyring, while --help still works', async (t) => {
  const dir = await temporary(t);
  let keyringTouched = 0;
  const mockEntry = () => {
    keyringTouched++;
    throw new Error('keyring must not be accessed');
  };
  const env = { SJTU_WEB_STORE: 'memory' };
  const logs = [];
  t.mock.method(console, 'log', (msg) => logs.push(msg));

  await runCli(['--help'], { env, dir, entry: mockEntry });
  assert(logs.join('\n').includes('SJTU_WEB_STORE'));
  assert.equal(keyringTouched, 0);

  for (const args of [['status'], ['login', 'canvas'], ['logout'], ['logout', 'canvas'], ['send', randomUUID()]]) {
    await assert.rejects(
      runCli(args, {
        env,
        dir,
        entry: mockEntry,
        loginImpl: async () => {
          throw new Error('login should not be called');
        },
        sendDraftImpl: async () => {
          throw new Error('sendDraft should not be called');
        },
      }),
      /memory.*跨进程不可见|不会读写系统钥匙串/,
    );
  }
  assert.equal(keyringTouched, 0);

  // Also verify via real subprocess with isolated HOME
  await assert.rejects(
    execFileAsync(process.execPath, ['cli.mjs', 'status'], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, HOME: dir, USERPROFILE: dir, SJTU_WEB_STORE: 'memory' },
    }),
    (err) => {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /memory/);
      return true;
    },
  );
});

test('CLI server mode shares serverVault with accountManager for status, send and logout without touching keyring', async (t) => {
  const dir = await temporary(t);
  const key = randomBytes(32).toString('base64');
  let keyringTouched = 0;
  const mockEntry = () => {
    keyringTouched++;
    throw new Error('keyring must not be accessed in server mode');
  };
  const env = { SJTU_WEB_STORE: 'server', SJTU_VAULT_KEY: key };

  // Seed vault through serverVault (same backend accountManager uses for SJTU_WEB_STORE=server)
  serverVault(key, dir).update({
    CANVAS_TOKEN: 'srv-canvas',
    MAIL_USER: 'tester@sjtu.edu.cn',
    MAIL_PASSWORD: 'srv-mail-password',
  });
  const mgr = accountManager({ SJTU_WEB_STORE: 'server', SJTU_VAULT_KEY: key });
  await mgr.dispose();

  const logs = [];
  t.mock.method(console, 'log', (msg) => logs.push(msg));

  await runCli(['status'], { env, dir, entry: mockEntry });
  const status = JSON.parse(logs.at(-1));
  assert.equal(status.configured.canvas, true);
  assert.equal(status.configured.mail, true);
  assert(!logs.at(-1).includes('srv-canvas'));
  assert(!logs.at(-1).includes('srv-mail-password'));

  // send receives IO wired to the same server vault and dir
  let seenUser;
  let seenHome;
  await runCli(['send', randomUUID()], {
    env,
    dir,
    entry: mockEntry,
    sendDraftImpl: async (_id, io) => {
      seenUser = io.secret('MAIL_USER');
      seenHome = io.home;
      return { sent: false, cancelled: true };
    },
  });
  assert.equal(seenUser, 'tester@sjtu.edu.cn');
  assert.equal(seenHome, dir);

  // Real sendDraft still enforces interactive TTY confirmation
  const draftId = randomUUID();
  await mkdir(join(dir, 'drafts'), { recursive: true });
  await writeFile(
    join(dir, 'drafts', `${draftId}.json`),
    JSON.stringify({ to: 'a@b.edu.cn', subject: 'hi', text: 'body', attachments: '' }),
  );
  await assert.rejects(
    runCli(['send', draftId], { env, dir, entry: mockEntry, sendDraftImpl: sendDraft }),
    /交互终端/,
  );
  // Draft untouched after non-TTY refusal
  assert.ok(JSON.parse(await readFile(join(dir, 'drafts', `${draftId}.json`), 'utf8')).subject === 'hi');

  // logout <service> removes only that service from serverVault
  await runCli(['logout', 'canvas'], { env, dir, entry: mockEntry });
  assert.equal(serverVault(key, dir).read().CANVAS_TOKEN, undefined);
  assert.equal(serverVault(key, dir).read().MAIL_USER, 'tester@sjtu.edu.cn');

  // logout clears entire serverVault
  await runCli(['logout'], { env, dir, entry: mockEntry });
  assert.deepEqual(serverVault(key, dir).read(), {});

  // Invalid / missing key in server mode fails without touching keyring
  await assert.rejects(
    runCli(['status'], { env: { SJTU_WEB_STORE: 'server' }, dir, entry: mockEntry }),
    /SJTU_VAULT_KEY/,
  );
  assert.equal(keyringTouched, 0);
});

test('CLI defaults to keyring mode and supports status, login, send and logout with mock entry', async (t) => {
  const dir = await temporary(t);
  let storedKey = null;
  const mockEntry = () => ({
    getPassword: () => storedKey,
    setPassword: (v) => {
      storedKey = v;
    },
    deletePassword: () => {
      storedKey = null;
    },
  });
  const logs = [];
  t.mock.method(console, 'log', (msg) => logs.push(msg));

  vault(dir, mockEntry).update({ JCOURSE_KEY: 'kr-jc' });
  await runCli(['status'], { env: {}, dir, entry: mockEntry });
  assert.equal(JSON.parse(logs.at(-1)).configured.jcourse, true);

  let passedStore;
  await runCli(['login', 'canvas'], {
    env: {},
    dir,
    entry: mockEntry,
    loginImpl: async (service, _opt, store) => {
      assert.equal(service, 'canvas');
      passedStore = store;
      store.update({ CANVAS_TOKEN: 'kr-canvas' });
    },
  });
  assert.ok(passedStore);
  assert.equal(vault(dir, mockEntry).read().CANVAS_TOKEN, 'kr-canvas');

  await runCli(['logout'], { env: {}, dir, entry: mockEntry });
  assert.equal(storedKey, null);
  assert.deepEqual(vault(dir, mockEntry).read(), {});
});

test('CLI blocks partial paired env mixing and strips v.sjtu cookies on canvas login/logout without clobbering switched campus binding', async (t) => {
  const dir = await temporary(t);
  const key = randomBytes(32).toString('base64');
  const env = { SJTU_WEB_STORE: 'server', SJTU_VAULT_KEY: key };
  const store = serverVault(key, dir);
  const makeJar = (tag) => ({
    version: 'tough-cookie@6.0.0',
    storeType: 'MemoryCookieStore',
    rejectPublicSuffixes: true,
    enableLooseMode: false,
    allowSpecialUseDomain: true,
    prefixSecurity: 'silent',
    cookies: [
      { key: 'i_sess', value: `i-${tag}`, domain: 'i.sjtu.edu.cn', path: '/' },
      { key: 'v_sess', value: `v-${tag}`, domain: 'v.sjtu.edu.cn', path: '/' },
    ],
  });

  // 1) Partial paired env vars do not mix with vault in CLI status/send/login
  store.update({
    MAIL_USER: 'vault@sjtu.edu.cn',
    MAIL_PASSWORD: 'vault-mail-password',
    CANVAS_TOKEN: 'canvas-old',
    CAMPUS_JAR: makeJar('old'),
    CAMPUS_BINDING: 'bind-old',
  });
  const logs = [];
  t.mock.method(console, 'log', (msg) => logs.push(msg));
  await runCli(['status'], {
    env: { ...env, SJTU_MAIL_USER: 'env@sjtu.edu.cn' },
    dir,
  });
  const st = JSON.parse(logs.at(-1));
  assert.equal(st.configured.mail, false);
  assert.deepEqual(st.incomplete.mail, ['SJTU_MAIL_PASSWORD']);
  await assert.rejects(
    runCli(['login', 'mail'], { env: { ...env, SJTU_MAIL_USER: 'env@sjtu.edu.cn' }, dir }),
    /环境变量管理/,
  );

  // 2) CLI logout canvas strips v.sjtu cookies while preserving i.sjtu cookies and CAMPUS_BINDING
  await runCli(['logout', 'canvas'], { env, dir });
  const afterLogout = store.read();
  assert.equal(afterLogout.CANVAS_TOKEN, undefined);
  assert.equal(afterLogout.CAMPUS_BINDING, 'bind-old');
  assert(!JSON.stringify(afterLogout.CAMPUS_JAR).includes('v_sess'));
  assert(JSON.stringify(afterLogout.CAMPUS_JAR).includes('i-old'));

  // 3) CLI login canvas strips v.sjtu cookies on same campus binding
  store.update({ CAMPUS_JAR: makeJar('same'), CAMPUS_BINDING: 'bind-same' });
  await runCli(['login', 'canvas'], {
    env,
    dir,
    loginImpl: async (_svc, _opt, s) => {
      s.update({ CANVAS_TOKEN: 'canvas-new' });
    },
  });
  const afterLoginSame = store.read();
  assert.equal(afterLoginSame.CANVAS_TOKEN, 'canvas-new');
  assert.equal(afterLoginSame.CAMPUS_BINDING, 'bind-same');
  assert(!JSON.stringify(afterLoginSame.CAMPUS_JAR).includes('v_sess'));
  assert(JSON.stringify(afterLoginSame.CAMPUS_JAR).includes('i-same'));

  // 4) Cross-instance campus switch during CLI login canvas MUST NOT strip the newly switched campus jar
  await runCli(['login', 'canvas'], {
    env,
    dir,
    loginImpl: async (_svc, _opt, s) => {
      // Simulate another process switching CAMPUS_BINDING & CAMPUS_JAR mid-login
      serverVault(key, dir).update({ CAMPUS_JAR: makeJar('switched'), CAMPUS_BINDING: 'bind-switched' });
      s.update({ CANVAS_TOKEN: 'canvas-cross' });
    },
  });
  const afterCross = store.read();
  assert.equal(afterCross.CANVAS_TOKEN, 'canvas-cross');
  assert.equal(afterCross.CAMPUS_BINDING, 'bind-switched');
  assert(JSON.stringify(afterCross.CAMPUS_JAR).includes('v-switched'));
});
