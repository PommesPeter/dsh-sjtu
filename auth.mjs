import { constants, generateKeyPairSync, privateDecrypt, randomBytes } from 'node:crypto';
import { input, password, select } from '@inquirer/prompts';
import { fail, serviceEnvState } from './runtime.mjs';
import { startCampus, stripClassroomCookies } from './campus.mjs';

async function campus(saved) {
  const session = await startCampus(saved);
  try {
    console.log('请在独立窗口中完成学校认证。验证成功后自动关闭，关闭窗口可取消。');
    return await session.wait(AbortSignal.timeout(300000));
  } finally {
    await session.close();
  }
}

// Discourse User API Key flow: the private key only exists for this invocation.
export function discourseGrant(write) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clientId = randomBytes(16).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  const url = new URL('https://shuiyuan.sjtu.edu.cn/user-api-key/new');
  url.search = new URLSearchParams({
    application_name: 'dsh-sjtu',
    scopes: write ? 'read,write' : 'read',
    client_id: clientId,
    nonce,
    public_key: publicKey.export({ format: 'pem', type: 'spki' }).trim(),
  });
  function finish(payload) {
    let data;
    try {
      const bytes = privateDecrypt(
        { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
        Buffer.from(payload, 'base64'),
      );
      data = JSON.parse(bytes.toString());
    } catch {
      fail('无法读取授权结果，请重新发起授权并复制完整密文。');
    }
    if (data?.nonce !== nonce || typeof data.key !== 'string' || !data.key)
      fail('授权结果与这次请求不匹配。');
    return { SHUIYUAN_CLIENT_ID: clientId, SHUIYUAN_KEY: data.key };
  }
  return { url, finish };
}

async function verify(url, headers, signal) {
  const r = await fetch(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.any([AbortSignal.timeout(20000), signal]),
  });
  if (!r.ok) fail(`授权校验失败（HTTP ${r.status}），请检查权限和有效期。`);
  return r.json();
}
export async function verifyAccess(service, fields, signal = new AbortController().signal) {
  if (service === 'canvas') {
    const me = await verify(
      'https://oc.sjtu.edu.cn/api/v1/users/self/profile',
      { Authorization: `Bearer ${fields.CANVAS_TOKEN}` },
      signal,
    );
    if (!me.id) fail('无法确认 Canvas 身份。');
  } else if (service === 'jcourse') {
    const me = await verify(
      'https://course.sjtu.plus/api/auth/me',
      { Authorization: `Bearer ${fields.JCOURSE_KEY}` },
      signal,
    );
    if (!me.id) fail('无法确认选课社区身份。');
  } else if (service === 'shuiyuan') {
    const me = await verify(
      'https://shuiyuan.sjtu.edu.cn/session/current.json',
      { 'User-Api-Key': fields.SHUIYUAN_KEY, 'User-Api-Client-Id': fields.SHUIYUAN_CLIENT_ID },
      signal,
    );
    if (!me.current_user?.username) fail('无法确认水源身份。');
  } else if (service === 'mail') {
    const { verifyMail } = await import('./services/mail.mjs');
    await verifyMail({ secret: (name) => fields[name], signal, fail });
  } else fail('不支持此项在线验证。');
}
const promptSecret = async (message) => await password({ message, validate: (v) => !!v.trim() });
export async function login(service, option, store, env = process.env) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('请在本机交互式终端登录。');
  service ??= await select({
    message: '选择要配置的服务',
    choices: [
      { value: 'campus', name: '校园登录 · 教务网、研究生、课堂回看、云盘' },
      { value: 'canvas', name: 'Canvas · 课程、作业、资料' },
      { value: 'jcourse', name: 'jCourse · 选课社区' },
      { value: 'shuiyuan', name: '水源社区 · 只读授权' },
      { value: 'mail', name: '交大邮箱' },
    ],
  });
  if (serviceEnvState(service, env).managed) fail('此项由服务器环境变量管理，请在部署端更新。');
  const priorCampusBinding =
    service === 'canvas' && !serviceEnvState('campus', env).managed ? store.read().CAMPUS_BINDING : undefined;
  let fields;
  switch (service) {
    case 'campus':
      fields = await campus(store.read().CAMPUS_JAR);
      break;
    case 'canvas': {
      const token = (
        await promptSecret('在 https://oc.sjtu.edu.cn/profile/settings 创建 Access Token，粘贴到这里')
      ).trim();

      fields = { CANVAS_TOKEN: token };
      break;
    }
    case 'jcourse': {
      const key = (await promptSecret('在 https://course.sjtu.plus/api-key 创建 API Key，粘贴到这里')).trim();

      fields = { JCOURSE_KEY: key };
      break;
    }
    case 'shuiyuan': {
      const auth = discourseGrant(option === '--write');
      console.log(`请在浏览器打开以下水源授权链接，同意后复制页面显示的加密结果：\n${auth.url.href}`);
      fields = auth.finish(await promptSecret('粘贴水源授权密文'));

      break;
    }
    case 'mail': {
      const user = (await input({ message: '交大邮箱完整地址' })).trim();
      if (!/^[^\s@]+@sjtu\.edu\.cn$/i.test(user)) fail('请输入完整的 @sjtu.edu.cn 地址。');
      fields = {
        MAIL_USER: user,
        MAIL_PASSWORD: await promptSecret('交大邮箱密码（Dela 预设为 jAccount 密码）'),
      };
      break;
    }
    default:
      fail('请选择 campus、canvas、jcourse、shuiyuan 或 mail。');
  }
  if (service !== 'campus') await verifyAccess(service, fields);
  if (service === 'canvas') {
    store.update((saved) => {
      const next = { ...fields };
      if (
        !serviceEnvState('campus', env).managed &&
        saved?.CAMPUS_JAR &&
        (!saved.CAMPUS_BINDING ||
          priorCampusBinding === undefined ||
          saved.CAMPUS_BINDING === priorCampusBinding)
      ) {
        const cleaned = stripClassroomCookies(saved.CAMPUS_JAR);
        if (cleaned) {
          next.CAMPUS_JAR = cleaned;
          if (saved.CAMPUS_BINDING) next.CAMPUS_BINDING = saved.CAMPUS_BINDING;
        }
      }
      return next;
    });
  } else {
    store.update(fields);
  }
  console.log(`${service} 已在本机配置。`);
}
