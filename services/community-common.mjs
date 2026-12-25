import { load } from 'cheerio/slim';
import { z } from 'zod';

export const id = z.int().min(1);
export const text = z.string().trim().min(1).max(200);

const HELP_SCHEMA_KEYS = [
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'default',
];

// Keep the tool signature and the restrictions on URL/query arguments in sync.
export function tool(name, description, fields, execute) {
  const schema = z.strictObject(fields);
  const input = z.toJSONSchema(schema, { io: 'input' });
  const parameters = {};
  const helpParameters = {};
  for (const [key, field] of Object.entries(fields)) {
    const required = !field.isOptional();
    const value = required ? field : field.unwrap();
    parameters[key] = {
      type: value.type === 'enum' ? 'string' : value.type,
      description: field.description,
      ...(required ? { required: true } : {}),
    };
    const jsonField = input.properties?.[key] ?? {};
    const rich = {
      type: jsonField.type ?? (value.type === 'enum' ? 'string' : value.type),
      description: field.description,
      ...(required ? { required: true } : {}),
    };
    for (const k of HELP_SCHEMA_KEYS) {
      if (jsonField[k] !== undefined) rich[k] = jsonField[k];
    }
    helpParameters[key] = rich;
  }
  return {
    name: `sjtu_${name}`,
    description,
    parameters,
    helpParameters,
    async run(args, io) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const key = parsed.error.issues[0].path[0];
        io.fail(key ? `请检查 ${key}：${parameters[key].description}` : '请检查查询参数。');
      }
      return execute(parsed.data, io);
    },
  };
}

export async function request(io, site, url, headers, method = 'GET', body) {
  const writing = method !== 'GET';
  const uncertain = `${site}提交结果不明，请先在原站核对，避免重复提交。`;
  let response;
  try {
    response = await io.fetch(url.href, {
      method,
      headers: {
        Accept: 'application/json',
        ...headers,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });
  } catch (error) {
    if (writing) io.fail(uncertain);
    throw error;
  }
  if (response.status === 401 || response.status === 403)
    io.fail(`${site}拒绝访问，请检查本机授权及账号权限。`);
  if (response.status === 429) io.fail(`${site}请求过于频繁，请稍后再试。`);
  if (method === 'POST' && url.pathname.endsWith('/enrollment') && [404, 405].includes(response.status)) {
    io.fail('选课社区不支持手动登记，请在社区「我的课程」页面同步选课记录。');
  }
  if (writing && response.status >= 500) io.fail(uncertain);
  if (!response.ok) io.fail(`${site}请求失败（HTTP ${response.status}）。`);
  if (writing && response.status === 204) return {};
  const result = await response.json().catch(() => null);
  if (!result || typeof result !== 'object' || result.success === false || result.errors?.length) {
    io.fail(writing ? uncertain : `${site}未返回有效数据，请稍后重试。`);
  }
  return result;
}

export const origin = 'https://shuiyuan.sjtu.edu.cn';

export function shuiyuanHeaders(io) {
  return {
    'User-Api-Key': io.secret('SHUIYUAN_KEY'),
    'User-Api-Client-Id': io.secret('SHUIYUAN_CLIENT_ID'),
  };
}

export function shuiyuan(io, path, body) {
  return request(io, '水源社区', new URL(path, origin), shuiyuanHeaders(io), body ? 'POST' : 'GET', body);
}

export async function fetchPosts(io, topicId, ids) {
  const query = new URLSearchParams();
  for (const value of ids) query.append('post_ids[]', value);
  const data = await shuiyuan(io, `/t/${topicId}/posts.json?${query}`);
  return new Map(data.post_stream.posts.map((item) => [item.id, item]));
}

// Only return readable text, without embeds, signed links or HTML attributes.
export function readable(value, limit = 4000) {
  if (!value || typeof value !== 'string') return '';
  if (/<[a-z!/]|&(?:#\d+|\w+);/i.test(value)) {
    const $ = load(value, null, false);
    $('script,style,noscript,iframe,object,svg').remove();
    $('br').replaceWith('\n');
    $('p,li,div,blockquote,pre,tr').append('\n');
    value = $.root().text();
  }
  const clean = value
    .replace(/(?:https?:|upload:)?\/\/[^\s<>"']+/gi, '[链接]')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…（已截断）` : clean;
}
