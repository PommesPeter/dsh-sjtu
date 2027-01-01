import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export function pack(directory) {
  const [pkg] = JSON.parse(
    execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', directory], {
      cwd: root,
      encoding: 'utf8',
    }),
  );
  const files = new Set(pkg.files.map((file) => file.path));
  const metadata = JSON.parse(readFileSync(join(root, 'package.json')));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json')));
  assert.equal(pkg.name, 'dsh-sjtu');
  assert.equal(pkg.version, lock.packages[''].version);
  assert.equal(pkg.version, metadata.version);
  for (const name of files) {
    assert.match(
      name,
      /^(?:LICENSE|README(?:\.en)?\.md|package\.json|accounts\.html|client\.js|cordis\.patch\.yml|locale\/(?:zh|en)\.json|docs\/guide(?:\.en)?\.md|docs\/images\/(?:zh|en)-[a-z-]+\.png|(?:(?:services|test)\/)?[\w-]+(?:\.test)?\.mjs)$/u,
      'unexpected package file: ' + name,
    );
  }
  for (const name of [
    'cli.mjs',
    'index.mjs',
    'client.js',
    'accounts.html',
    'cordis.patch.yml',
    'locale/zh.json',
    'locale/en.json',
    'LICENSE',
    'README.md',
    'README.en.md',
    'docs/guide.md',
    'docs/guide.en.md',
  ]) {
    assert.ok(files.has(name), name);
  }
  for (const dir of ['services', 'test']) {
    for (const file of readdirSync(join(root, dir)))
      if (file.endsWith('.mjs')) assert.ok(files.has(dir + '/' + file), file);
  }
  const images = new Set();
  for (const name of files) {
    if (!name.endsWith('.md')) continue;
    const markdown = readFileSync(join(root, name), 'utf8');
    const links = markdown.matchAll(/!?\[[^\]]*]\(([^)]+)\)|<img\s+[^>]*src="([^"]+)"/g);
    let count = 0;
    for (const [, md, html] of links) {
      const url = (md ?? html).split('#')[0];
      if (!url || url.startsWith('https://')) continue;
      const path = posix.normalize(posix.join(dirname(name), decodeURIComponent(url)));
      assert(files.has(path), name + ' missing ' + path);
      if (!path.endsWith('.png')) continue;
      const { width, height, data } = PNG.sync.read(readFileSync(join(root, path)));
      assert(width >= 400 && height > 100 && data.some((v, i) => i % 4 === 0 && v < 140), path);
      count++;
      images.add(path);
    }
    if (name.startsWith('docs/guide')) assert(count >= 7, 'missing screenshots in ' + name);
  }
  for (const name of files) if (name.endsWith('.png')) assert(images.has(name), 'unused screenshot: ' + name);
  console.log('Verified', pkg.filename, files.size, 'files and', images.size, 'screenshots');
  return { path: join(directory, pkg.filename), version: pkg.version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tmp = mkdtempSync(join(tmpdir(), 'sjtu-package-'));
  try {
    pack(tmp);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
