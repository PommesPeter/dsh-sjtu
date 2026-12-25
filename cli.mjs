#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { login } from './auth.mjs';
import { stripClassroomCookies, stripClassroomCookiesFromStore } from './campus.mjs';
import {
  createIO,
  fail,
  groups,
  home,
  resolveStore,
  serviceEnvState,
  ServiceError,
  settings,
} from './runtime.mjs';

const usage = `上海交大校园服务 · dsh-sjtu
用法：dsh plugin --profile web exec dsh-sjtu <命令>
  status                                  查看本机配置状态
  login                                   交互选择要配置的服务
  login campus                            一次 jAccount 登录，四个校园站点共用
  login canvas                            绑定 Canvas 令牌
  login jcourse                           绑定选课社区 API Key
  login shuiyuan [--write]                水源授权（默认只读）
  login mail                              配置交大邮箱
  send <草稿编号>                          审阅并确认发送
  logout [campus|canvas|jcourse|shuiyuan|mail]    清除本机保存的凭据（省略服务名清除全部）
存储模式（SJTU_WEB_STORE）：
  keyring（默认）                         使用系统钥匙串与 ~/.dsh-sjtu/accounts.bin
  server                                  使用 SJTU_VAULT_KEY 与 ~/.dsh-sjtu/web/accounts.bin
  memory                                  仅进程内存，跨进程不可见（CLI 不支持）`;

export async function runCli(
  [action, service, option, ...rest],
  { env = process.env, dir = home, entry, sendDraftImpl, loginImpl = login } = {},
) {
  if (rest.length) fail(usage);
  if (action === undefined || action === '--help' || action === 'help') {
    console.log(usage);
    return;
  }
  switch (action) {
    case 'status': {
      const { store } = resolveStore(env, { allowMemory: false, dir, entry });
      console.log(JSON.stringify(settings(store, env).status(), null, 2));
      return;
    }
    case 'login': {
      if (option && !(service === 'shuiyuan' && option === '--write')) fail(usage);
      if (service && Object.hasOwn(groups, service) && serviceEnvState(service, env).managed) {
        fail('此项由服务器环境变量管理，请在部署端更新。');
      }
      const { store } = resolveStore(env, { allowMemory: false, dir, entry });
      const before =
        (!service || service === 'canvas') && !serviceEnvState('campus', env).managed ? store.read() : null;
      await loginImpl(service, option, store, env);
      if (
        !serviceEnvState('campus', env).managed &&
        (service === 'canvas' || (!service && store.read().CANVAS_TOKEN !== before?.CANVAS_TOKEN))
      ) {
        stripClassroomCookiesFromStore(store, before?.CAMPUS_BINDING);
      }
      return;
    }
    case 'logout': {
      if (service && !Object.hasOwn(groups, service)) fail(usage);
      const { store } = resolveStore(env, { allowMemory: false, dir, entry });
      if (!service) store.clear();
      else if (service === 'canvas') {
        store.update((saved) => {
          const next = { CANVAS_TOKEN: undefined };
          if (!serviceEnvState('campus', env).managed && saved?.CAMPUS_JAR) {
            const cleaned = stripClassroomCookies(saved.CAMPUS_JAR);
            if (cleaned) {
              next.CAMPUS_JAR = cleaned;
              if (saved.CAMPUS_BINDING) next.CAMPUS_BINDING = saved.CAMPUS_BINDING;
            }
          }
          return next;
        });
      } else store.update(Object.fromEntries(groups[service].map((k) => [k, undefined])));
      console.log('本机保存的相应凭据已清除。环境变量和站点端授权须单独移除。');
      return;
    }
    case 'send': {
      const { store } = resolveStore(env, { allowMemory: false, dir, entry });
      const sendDraft = sendDraftImpl ?? (await import('./services/mail.mjs')).sendDraft;
      const result = await sendDraft(service, createIO(new AbortController().signal, settings(store, env), dir));
      console.log(JSON.stringify(result));
      return;
    }
    default:
      fail(usage);
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof ServiceError
        ? error.message
        : error.name === 'ExitPromptError'
          ? '已取消。'
          : '操作失败，请检查网络、凭据与本机环境。',
    );
    process.exitCode = 1;
  });
}
