import { mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { load } from 'cheerio/slim';
import TurndownService from 'turndown';
import { fetchPosts, origin, shuiyuan, shuiyuanHeaders } from './community-common.mjs';

const storage = 'https://shuiyuan.s3.jcloud.sjtu.edu.cn';
const images = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/avif', 'avif'],
  ['image/bmp', 'bmp'],
]);

async function fullTopic(io, topicId) {
  const data = await shuiyuan(io, `/t/${topicId}.json`);
  const { posts = [], stream = [] } = data.post_stream ?? {};
  const byId = new Map(posts.map((post) => [post.id, post]));
  const missing = stream.filter((id) => !byId.has(id));
  // Discourse may return a window in the middle of the topic. Only fetch unloaded IDs.
  for (let i = 0; i < missing.length; i += 100) {
    io.signal?.throwIfAborted();
    const ids = missing.slice(i, i + 100);
    const batch = await fetchPosts(io, topicId, ids);
    for (const id of ids) {
      if (!batch.has(id)) io.fail('部分楼层无法读取，已停止导出，请稍后重试。');
      byId.set(id, batch.get(id));
    }
  }
  if (!byId.size) io.fail('水源未返回可导出的楼层。');
  if (!stream.length && data.posts_count > byId.size) io.fail('缺少完整的楼层索引，已停止导出。');
  return {
    title: data.title ?? data.fancy_title ?? `水源主题 ${topicId}`,
    posts: [...byId.values()].sort((a, b) => a.post_number - b.post_number),
  };
}

async function assetResponse(io, url) {
  for (let i = 0; url && i < 5; i++) {
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (url.origin !== origin && url.origin !== storage) return;
    // Forum HTML must not turn a media request into an authenticated API query.
    if (url.origin === origin && !/^\/(secure-uploads|uploads|images|assets)\//.test(url.pathname)) return;
    // Recompute headers for every hop. Storage uses its own signed URLs.
    const keyed = url.origin === origin && !url.pathname.startsWith('/images/emoji/');
    const res = await io.fetch(url.href, {
      headers: keyed ? shuiyuanHeaders(io) : {},
      redirect: 'manual',
    });
    if (res.ok) return res;
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) return;
    url = URL.parse(location, url);
  }
}

function extension(response, url, attachment) {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (images.has(mime)) return images.get(mime);
  if (!attachment || !mime || /html|xml|script|json/.test(mime)) return;
  if (mime === 'application/pdf') return 'pdf';
  const suffix = url.pathname.match(/\.(zip|7z|rar|pdf|docx?|xlsx?|pptx?|txt|csv|mp3|mp4)$/i);
  return suffix?.[1].toLowerCase() ?? 'bin';
}

function assetStore(io, directory) {
  const saved = new Map();
  let total = 0;
  async function download(url, attachment) {
    const response = await assetResponse(io, url);
    if (!response?.body) return;
    const ext = extension(response, url, attachment);
    if (!ext || response.status !== 200) {
      await response.body.cancel();
      return;
    }
    const name = `asset-${saved.size}.${ext}`;
    const path = join(directory, name);
    const file = await open(path, 'wx', 0o600);
    let bytes = 0;
    try {
      for await (const chunk of response.body) {
        io.signal?.throwIfAborted();
        total += chunk.length;
        bytes += chunk.length;
        if (bytes > 100 * 1024 ** 2 || total > 512 * 1024 ** 2) throw new Error('资源超过下载限制');
        await file.writeFile(chunk);
      }
      if (!bytes) throw new Error('空资源');
    } catch (error) {
      await file.close();
      await rm(path, { force: true });
      throw error;
    }
    await file.close();
    return name;
  }
  return {
    async save(raw, attachment) {
      const url = raw && URL.parse(raw, origin);
      const key = url?.href ?? raw;
      if (!saved.has(key)) {
        saved.set(key, undefined);
        if (url && total < 512 * 1024 ** 2) {
          try {
            saved.set(key, await download(url, attachment));
          } catch {
            io.signal?.throwIfAborted();
          }
        }
      }
      return saved.get(key);
    },
    counts() {
      const assetCount = [...saved.values()].filter(Boolean).length;
      return { assetCount, failedAssetCount: saved.size - assetCount };
    },
  };
}

async function renderPost(markdown, cooked, assets, permalink) {
  const $ = load(cooked ?? '', null, false);
  $('script,style,noscript,iframe,svg,object,img.avatar,.lightbox .meta,.quote-controls').remove();
  for (const el of $('a.lightbox').toArray()) {
    const anchor = $(el);
    const img = anchor.find('img').first();
    if (img.length) {
      if (anchor.attr('href')) img.attr('src', anchor.attr('href'));
      anchor.replaceWith(img);
    }
  }
  for (const el of $('a:not(.attachment):not(.lightbox)').toArray()) {
    const href = $(el).attr('href');
    const url = href && URL.parse(href, origin);
    $(el).removeAttr('title');
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search) {
      $(el).removeAttr('href');
    } else {
      $(el).attr('href', url.href);
    }
  }
  for (const el of $('aside.quote').toArray()) {
    const quote = $(el);
    const floor = Number(quote.attr('data-post'));
    const topic = Number(quote.attr('data-topic'));
    if (![floor, topic].every((n) => Number.isSafeInteger(n) && n > 0)) continue;
    const header = quote.find('.title').first();
    const author = quote.attr('data-display-name') ?? header.text().trim();
    const link = $('<a>').attr('href', permalink(topic, floor)).text(`引用 ${author} · 第 ${floor} 楼`);
    header.replaceWith($('<p>').append(link));
  }
  for (const el of $('img,a.attachment,a.lightbox').toArray()) {
    const node = $(el);
    const image = el.tagName === 'img';
    const name = await assets.save(node.attr(image ? 'src' : 'href'), node.hasClass('attachment'));
    const text = (image ? node.attr('alt') : node.text())?.trim();
    const label = text && !text.includes('//') ? text : image ? '图片' : '附件';
    if (!name) node.replaceWith($('<span>').text(`【未下载：${label}】`));
    else if (image)
      node.replaceWith(
        $('<img>')
          .attr('src', name)
          .attr('alt', label.replace(/[\[\]<>\r\n\\]/g, '')),
      );
    else node.replaceWith($('<a>').attr('href', name).text(label));
  }
  return markdown.turndown($.html());
}

async function writeTopic(io, directory, topicId, { title, posts }) {
  const assets = assetStore(io, directory);
  const markdown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  const escape = markdown.escape.bind(markdown);
  markdown.escape = (value) => escape(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const url = `${origin}/t/${topicId}`;
  const sections = [`# ${markdown.escape(title)}`, `[水源原帖](${url})`];
  const floors = new Set(posts.map((post) => post.post_number));
  const permalink = (topic, n) =>
    topic === topicId && floors.has(n) ? `#第-${n}-楼` : `${origin}/t/${topic}/${n}`;
  for (const post of posts) {
    io.signal?.throwIfAborted();
    const floor = post.post_number;
    const reply = post.reply_to_post_number;
    sections.push(
      `## 第 ${floor} 楼`,
      [
        markdown.escape(post.username ?? ''),
        post.created_at,
        reply && `[回复第 ${reply} 楼](${permalink(topicId, reply)})`,
        `[原楼](${url}/${floor})`,
      ]
        .filter(Boolean)
        .join(' · '),
      await renderPost(markdown, post.cooked, assets, permalink),
    );
  }
  const counts = assets.counts();
  if (counts.failedAssetCount) {
    sections.splice(2, 0, `有 ${counts.failedAssetCount} 个资源未能保存，已在正文中标记。`);
  }
  const path = join(directory, 'topic.md');
  io.signal?.throwIfAborted();
  await writeFile(path, sections.join('\n\n') + '\n', { flag: 'wx', mode: 0o600, signal: io.signal });
  return { path, topicId, postCount: posts.length, ...counts };
}

export async function exportTopic({ topicId, directory }, io) {
  let parent = directory ?? join(io.home, 'downloads');
  if (!isAbsolute(parent) || /^[\\/]{2}/.test(parent)) io.fail('请使用已有本地目录的绝对路径。');
  try {
    if (!directory) await mkdir(parent, { recursive: true, mode: 0o700 });
    parent = await realpath(parent);
    if (!(await stat(parent)).isDirectory()) io.fail('指定路径不是目录。');
  } catch {
    io.fail('请指定已有且可访问的本地目录。');
  }
  const data = await fullTopic(io, topicId);
  const folder = await mkdtemp(join(parent, `shuiyuan-${topicId}-`)).catch(() =>
    io.fail('无法创建水源导出子目录，请检查写入权限。'),
  );
  try {
    return await writeTopic(io, folder, topicId, data);
  } catch {
    await rm(folder, { recursive: true, force: true });
    io.signal?.throwIfAborted();
    io.fail('水源导出失败，已清理未完成的文件，请检查磁盘空间和写入权限。');
  }
}
