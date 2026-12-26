import { constants, generateKeyPairSync, privateDecrypt, randomBytes } from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { confirm, input, password, select } from '@inquirer/prompts';
import { browserJar, fail } from './runtime.mjs';
import { panLogin } from './services/pan.mjs';

const sites = {
  teaching: [
    '教学信息网（成绩、开课、培养方案、本科课表）',
    'https://i.sjtu.edu.cn/jaccountlogin',
    'i.sjtu.edu.cn',
  ],
  graduate: [
    '研究生课表',
    'https://yjs.sjtu.edu.cn/gsapp/sys/wdkbapp/*default/index.do?THEME=purple&EMAP_LANG=zh#/xskcb',
    'yjs.sjtu.edu.cn',
  ],
  classroom: [
    '课堂视频（在 Canvas 课程中点击「课堂视频」，进入回放列表）',
    'https://oc.sjtu.edu.cn/',
    'v.sjtu.edu.cn',
  ],
  pan: ['交大云盘', panLogin, 'pan.sjtu.edu.cn'],
};

async function campus(target, saved) {
  target ??= await select({
    message: '选择要登录的校园服务',
    choices: Object.entries(sites).map(([value, [name]]) => ({ value, name })),
  });
  const session = await startCampus(target, saved);
  const [name, , host] = sites[target];
  try {
    console.log(`请在独立浏览器中登录${name}。切换账号请先 logout，勿混用两个账号。`);
    if (
      !(await confirm({
        message: `已在 ${host} 看到自己的页面，同意将本窗口的交大站点会话保存在本机？`,
        default: false,
      }))
    )
      fail('已取消。');
    return await session.finish();
  } finally {
    await session.close();
  }
}

export async function startCampus(target, saved) {
  if (!Object.hasOwn(sites, target)) fail('请选择 teaching、graduate、classroom 或 pan。');
  const [, url, host] = sites[target];
  const { chromium } = await import('playwright-core');
  const browser = await chromium
    .launch({ headless: false, channel: process.env.SJTU_BROWSER || 'chrome' })
    .catch(() =>
      fail('无法打开本机 Chrome。请安装 Chrome，或设置 SJTU_BROWSER=msedge 使用 Edge。需要图形桌面。'),
    );
  try {
    const context = await browser.newContext();
    if (saved) {
      const jar = CookieJar.deserializeSync(saved);
      const cookies = (await jar.store.getAllCookies()).filter((c) => c.expiryTime() > Date.now());
      await context.addCookies(
        cookies.map((c) => ({
          name: c.key,
          value: c.value,
          domain: (c.hostOnly ? '' : '.') + c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          ...(Number.isFinite(c.expiryTime()) ? { expires: Math.floor(c.expiryTime() / 1000) } : {}),
        })),
      );
    }
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'commit', timeout: 60000 });
    return {
      close: () => browser.close(),
      async finish() {
        if (
          !context.pages().some((p) => {
            const u = new URL(p.url());
            return (
              u.origin === `https://${host}` || p.frames().some((f) => f.url().startsWith(`https://${host}/`))
            );
          })
        )
          fail('尚未进入目标站点，请重新登录并保留目标页面。');
        const jar = browserJar(await context.cookies());
        if (
          !(await jar.store.getAllCookies()).some(
            (c) => c.domain === host || (!c.hostOnly && host.endsWith(`.${c.domain}`)),
          )
        )
          fail('未检测到目标站点会话。');
        return { CAMPUS_JAR: jar.serializeSync() };
      },
    };
  } catch (error) {
    await browser.close();
    throw error;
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
export async function login(service, option, store) {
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
  let fields;
  switch (service) {
    case 'campus':
      fields = await campus(option, store.read().CAMPUS_JAR);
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
        MAIL_PASSWORD: await promptSecret('交大邮箱密码（仅在首次访问邮箱时验证）'),
      };
      break;
    }
    default:
      fail('请选择 campus、canvas、jcourse、shuiyuan 或 mail。');
  }
  if (['canvas', 'shuiyuan', 'jcourse'].includes(service)) await verifyAccess(service, fields);
  store.update(fields);
  console.log(`${service} 已在本机配置。`);
}
