import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import tools from '../services/community.mjs';

const link = tools.find((item) => item.name === 'sjtu_link_shuiyuan_topic');

async function fixture(t, fetch) {
  const home = await mkdtemp(join(tmpdir(), 'sjtu-export-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = new AbortController();
  return {
    home,
    controller,
    run(directory) {
      return link.run(
        { topicId: 9, directory },
        {
          home,
          signal: controller.signal,
          secret: (name) => `secret-${name}`,
          fail(message) {
            throw new Error(message);
          },
          fetch: (url, init) => fetch(new URL(url), init),
        },
      );
    },
  };
}

function floor(n, cooked = `<p>${n} 楼正文</p>`) {
  return { id: n, post_number: n, username: '作者', created_at: '2026-01-02', cooked };
}

function topic(posts, stream = posts.map((post) => post.id)) {
  return Response.json({ id: 9, title: '../../示例', post_stream: { posts, stream } });
}

test('水源导出按楼号合并完整楼层流，保留长文、Markdown 和回复关系', async (t) => {
  const stream = Array.from({ length: 105 }, (_, i) => i + 1);
  const long = '正文'.repeat(12000);
  const batches = [];
  const { home, run } = await fixture(t, (url) => {
    if (url.pathname === '/t/9.json') {
      return topic([{ ...floor(2, `<b>二楼</b><p>${long}</p>`), reply_to_post_number: 1 }], stream);
    }
    assert.equal(url.pathname, '/t/9/posts.json');
    const ids = url.searchParams.getAll('post_ids[]').map(Number);
    batches.push(ids);
    return Response.json({ post_stream: { posts: ids.reverse().map((n) => floor(n)) } });
  });
  const result = await run();
  assert.equal(result.postCount, 105);
  assert.equal(await realpath(dirname(dirname(result.path))), await realpath(join(home, 'downloads')));
  assert.deepEqual(
    batches.map((ids) => ids.length),
    [100, 4],
  );
  const markdown = await readFile(result.path, 'utf8');
  assert.ok(markdown.includes(long));
  assert.match(markdown, /\*\*二楼\*\*/);
  assert.ok(markdown.includes('[回复第 1 楼](#第-1-楼)'));
  assert.deepEqual(
    [...markdown.matchAll(/^## 第 (\d+) 楼$/gm)].map((m) => Number(m[1])),
    stream,
  );
});

test('本地化原图和附件，资源去重；存储跳转去凭据，外站和登录墙标记为失败', async (t) => {
  const html = `
    <a class="lightbox" href="/secure-uploads/pic.jpg"><img alt="原图" src="/thumb.jpg"></a>
    <img src="/secure-uploads/pic.jpg"><a class="attachment" href="/uploads/file.pdf">讲义</a>
    <img src="//outside.test/evil.png" alt="外站">
    <img src="/uploads/redirect"><img src="/uploads/login">
    <a class="attachment" href="/session/current.json">非附件</a>
    <aside class="quote" data-topic="9" data-post="1"><div class="title">作者</div></aside>
    <script>bad()</script><a href="javascript:bad()">文字</a>`;
  const calls = [];
  const { home, run } = await fixture(t, (url, init) => {
    calls.push({ url, init });
    if (url.pathname === '/t/9.json') return topic([floor(1, html)]);
    if (url.pathname === '/secure-uploads/pic.jpg') {
      return Response.redirect('https://shuiyuan.s3.jcloud.sjtu.edu.cn/image?signature=private');
    }
    if (url.pathname === '/image') return new Response('img', { headers: { 'Content-Type': 'image/jpeg' } });
    if (url.pathname === '/uploads/file.pdf') {
      return new Response('pdf', { headers: { 'Content-Type': 'application/pdf' } });
    }
    if (url.pathname === '/uploads/redirect') return Response.redirect('https://outside.test/evil');
    return new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } });
  });
  await writeFile(join(home, 'topic.md'), '已有文件');
  const result = await run(home);
  assert.equal(result.assetCount, 2);
  assert.equal(result.failedAssetCount, 4);
  assert.deepEqual(
    calls.map(({ url }) => url.pathname),
    [
      '/t/9.json',
      '/secure-uploads/pic.jpg',
      '/image',
      '/uploads/file.pdf',
      '/uploads/redirect',
      '/uploads/login',
    ],
  );
  assert.equal(calls[1].init.redirect, 'manual');
  assert.ok(new Headers(calls[1].init.headers).has('User-Api-Key'));
  assert.deepEqual(calls[2].init.headers, {});
  const markdown = await readFile(result.path, 'utf8');
  assert.equal(markdown.match(/asset-1\.jpg/g)?.length, 2);
  assert.match(markdown, /\[讲义\]\(asset-2\.pdf\)/);
  assert.match(markdown, /未下载：外站/);
  assert.ok(markdown.includes('[引用 作者 · 第 1 楼](#第-1-楼)'));
  assert.doesNotMatch(markdown, /javascript:|bad\(|outside\.test|signature|private|secret/);
  assert.equal(await readFile(join(dirname(result.path), 'asset-1.jpg'), 'utf8'), 'img');
  assert.equal(await readFile(join(dirname(result.path), 'asset-2.pdf'), 'utf8'), 'pdf');
  assert.notEqual((await run(home)).path, result.path);
  assert.equal(await readFile(join(home, 'topic.md'), 'utf8'), '已有文件');
});

test('导出拒绝相对路径和不存在的目录，缺少楼层不生成残缺副本', async (t) => {
  let requests = 0;
  const { home, run } = await fixture(t, (url) => {
    requests++;
    if (url.pathname === '/t/9.json') return topic([floor(1)], [1, 2]);
    return Response.json({ post_stream: { posts: [] } });
  });
  await assert.rejects(run('../folder'), /绝对路径/);
  await assert.rejects(run(join(home, 'missing')), /已有/);
  assert.equal(requests, 0);
  await assert.rejects(run(home), /部分楼层/);
  assert.deepEqual(await readdir(home), []);
});

test('取消资源导出时清理本次的临时目录', async (t) => {
  const { home, run, controller } = await fixture(t, (url) => {
    if (url.pathname === '/t/9.json') return topic([floor(1, '<img src="/uploads/photo.png">')]);
    controller.abort();
    throw controller.signal.reason;
  });
  await assert.rejects(run(home), { name: 'AbortError' });
  assert.deepEqual(await readdir(home), []);
});
