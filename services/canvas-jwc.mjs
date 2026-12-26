import { load } from 'cheerio/slim';
import { plainText } from './canvas-text.mjs';

const origin = 'https://jwc.sjtu.edu.cn';
const latest = `${origin}/index/mxxsdtz.htm`;

function publicUrl(value, base) {
  const url = value && URL.parse(value, base);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  if (url.hostname === 'jwc.sjtu.edu.cn') url.protocol = 'https:';
  url.hash = '';
  return url;
}

function listUrl(value, base, io) {
  const url = publicUrl(value, base);
  if (url?.origin !== origin || !/^\/index\/mxxsdtz(?:\/\d+)?\.htm$/.test(url.pathname)) {
    io.fail('请使用教务处通知列表返回的 nextPage 地址。');
  }
  return origin + url.pathname;
}

// 经典静态文章与动态转载页均在教务处域名下。保留动态页用于定位文章的参数。
function articleUrl(url) {
  if (url?.origin !== origin) return null;
  if (/^\/info\/\d+\/\d+\.htm$/.test(url.pathname)) return origin + url.pathname;
  if (url.pathname !== '/content.jsp' || !/^\d+$/.test(url.searchParams.get('wbnewsid'))) return null;
  const query = new URLSearchParams({ urltype: 'news.NewsContentUrl' });
  for (const key of ['wbtreeid', 'wbnewsid']) {
    const value = url.searchParams.get(key);
    if (/^\d+$/.test(value)) query.set(key, value);
  }
  return `${origin}/content.jsp?${query}`;
}

async function page(url, io) {
  const response = await io.fetch(url);
  if (!response.ok) io.fail(`教务处请求失败（HTTP ${response.status}）。`);
  return load(await response.text());
}

async function notices({ pageUrl = latest, query = '' }, io) {
  const url = listUrl(pageUrl, latest, io);
  const $ = await page(url, io);
  const rows = $('.ny_right_con .Newslist > ul > li');
  if (!rows.length) io.fail('未能读取教务处通知列表，请稍后重试或查看教务处官网。');
  const items = [];
  for (const li of rows) {
    const row = $(li);
    const link = row.find('.wz a').first();
    const target = publicUrl(link.attr('href'), url);
    const title = link.find('h2').text().trim();
    const summary = row.find('.wz p').text().trim();
    const date = `${row.find('.sj p').text().trim().replace('.', '-')}-${row.find('.sj h2').text().trim().padStart(2, '0')}`;
    if (!target || !title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) io.fail('教务处通知列表内容不完整。');
    if (!`${title} ${summary}`.toLowerCase().includes(query.trim().toLowerCase())) continue;
    const article = articleUrl(target);
    items.push({
      title,
      summary,
      date,
      onSite: !!article,
      url: article || target.origin + target.pathname,
      ...(article && target.pathname === '/content.jsp' ? { mayRequireCampusNetwork: true } : {}),
    });
  }
  const next = $('.p_next a').attr('href');
  return { items, nextPage: next ? listUrl(next, url, io) : null };
}

async function notice({ url }, io) {
  const address = articleUrl(publicUrl(url, origin));
  if (!address) io.fail('仅支持教务处通知列表中 onSite 为 true 的文章，其他通知请打开原文。');
  const $ = await page(address, io);
  const content = $('.v_news_content');
  if (!content.length) {
    // 受限文章的系统提示页同样返回 HTTP 200。
    if (/切换到校内IP访问/i.test(($('body').length ? $('body') : $.root()).text().replace(/\s+/g, ''))) {
      io.fail('教务处限制此通知仅限校内 IP 访问，请连接校内网络后重试。');
    }
    io.fail('未能读取教务处通知正文，请查看原文。');
  }
  const attachments = new Map();
  for (const el of $('.Newslist2 a[href], .v_news_content a[href]')) {
    const target = publicUrl($(el).attr('href'), address);
    if (target?.origin !== origin || target.pathname !== '/system/_content/download.jsp') continue;
    const id = target.searchParams.get('wbfileid');
    if (id && !attachments.has(id)) attachments.set(id, $(el).text().trim() || '附件');
  }
  return {
    title:
      $('.content-title h3').first().text().trim() ||
      $('h1').first().text().trim() ||
      $('title').text().trim(),
    date: $('.content-title i')
      .text()
      .match(/\d{4}-\d{2}-\d{2}/)?.[0],
    url: address,
    text: plainText($, content),
    attachments: [...attachments.values()],
  };
}

export default [
  {
    name: 'sjtu_jwc_notices',
    description:
      '查看交大教务处学生通知列表、日期、摘要及下一页。onSite 表示站内文章，部分正文需要校内网络。',
    parameters: {
      pageUrl: { type: 'string', description: '上次返回的 nextPage，默认最新一页' },
      query: { type: 'string', description: '在当前页标题和摘要中查找关键词' },
    },
    run: notices,
  },
  {
    name: 'sjtu_jwc_notice',
    description: '读取教务处站内通知正文及附件名称。需验证码的附件请在原文中下载。',
    parameters: { url: { type: 'string', required: true, description: '通知列表中 onSite 为 true 的 url' } },
    run: notice,
  },
];
