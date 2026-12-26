#!/usr/bin/env node
import { login } from './auth.mjs';
import { companionVault, createIO, fail, groups, ServiceError, settings, vault } from './runtime.mjs';

const usage = `上海交大校园服务 · dsh-sjtu
用法：dsh plugin --profile web exec dsh-sjtu <命令>
  status                                  查看本机配置状态
  doctor [--probe]                        检查 Dela 路径或逐个探测技能
  companion                               启动远程 Web 的本机校园登录组件
  companion forget                        关闭组件后清除本机记住的校园登录
  login                                   交互选择要配置的服务
  login campus                            一次 jAccount 登录，四个校园站点共用
  login canvas                            绑定 Canvas 令牌
  login jcourse                           绑定选课社区 API Key
  login shuiyuan [--write]                水源授权（默认只读）
  login mail                              配置交大邮箱
  send <草稿编号>                          审阅并确认发送
  logout [campus|canvas|jcourse|shuiyuan|mail]    清除本机保存的凭据（省略服务名清除全部）`;

async function main([action, service, option, ...rest]) {
  const store = vault();
  if (rest.length) fail(usage);
  switch (action) {
    case undefined:
    case '--help':
    case 'help':
      return console.log(usage);
    case 'doctor': {
      if (option || (service && service !== '--probe')) fail(usage);
      const { doctor } = await import('./services/dela.mjs');
      return console.log(JSON.stringify(await doctor({ probe: service === '--probe' }), null, 2));
    }
    case 'companion': {
      if (service === 'forget' && !option) {
        companionVault().clear();
        return console.log('已清除本机助手保存的校园登录。');
      }
      if (service) fail(usage);
      const { companion } = await import('./companion.mjs');
      return companion();
    }
    case 'status':
      return console.log(JSON.stringify(settings(store).status(), null, 2));
    case 'login':
      if (
        option &&
        !(service === 'shuiyuan' && option === '--write') &&
        !(service === 'campus' && ['teaching', 'graduate', 'classroom', 'pan'].includes(option))
      )
        fail(usage);
      return login(service, option, store);
    case 'logout':
      if (!service) store.clear();
      else if (Object.hasOwn(groups, service))
        store.update(Object.fromEntries(groups[service].map((k) => [k, undefined])));
      else fail(usage);
      return console.log('本机保存的相应凭据已清除。环境变量和站点端授权须单独移除。');
    case 'send': {
      const { sendDraft } = await import('./services/mail.mjs');
      const result = await sendDraft(service, createIO(new AbortController().signal));
      return console.log(JSON.stringify(result));
    }
    default:
      fail(usage);
  }
}
main(process.argv.slice(2)).catch((error) => {
  console.error(
    error instanceof ServiceError
      ? error.message
      : error.name === 'ExitPromptError'
        ? '已取消。'
        : '操作失败，请检查网络、凭据与本机环境。',
  );
  process.exitCode = 1;
});
