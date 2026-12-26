import { extname, isAbsolute } from 'node:path';
import TurndownService from 'turndown';
import { body, fileResponse, origin } from './canvas-api.mjs';
import { hideCredentials } from './canvas-text.mjs';

function markdown($, baseUrl) {
  $('script,style,iframe,noscript,template,object,embed').remove();
  for (const element of $('a, img')) {
    const attr = element.tagName === 'img' ? 'src' : 'href';
    const value = $(element).attr(attr);
    const url = value && URL.parse(value, baseUrl);
    $(element).removeAttr('title');
    if (
      url &&
      ['http:', 'https:', 'mailto:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      hideCredentials(url.href) === url.href
    ) {
      $(element).attr(attr, url.href);
    } else {
      $(element).removeAttr(attr);
    }
  }
  for (const node of $('*').add($.root()).contents()) {
    if (node.type === 'text') node.data = hideCredentials(node.data);
  }
  const converter = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  return hideCredentials(converter.turndown($.html()));
}

function withExtension(name, extension) {
  return name.toLowerCase().endsWith(extension.toLowerCase()) ? name : name + extension;
}

export async function exportSource(source, { directory, name }, io) {
  if (!isAbsolute(directory)) io.fail('请指定本地目录的绝对路径。');
  if (name !== undefined && (!name.trim() || name.length > 200 || /[\\/\x00-\x1f]/.test(name)))
    io.fail('请使用不含路径的文件名。');
  let result;
  if (source.kind === 'file') {
    const { filename, response, size } = await fileResponse(source.id, io);
    const original = hideCredentials(filename);
    const target = name ? withExtension(name.trim(), extname(original)) : original;
    result = await io.exportFile(directory, target, response, size);
  } else {
    let url = `${origin}/courses/${source.courseId}/modules/items/${source.id}`;
    let text = '';
    if (source.kind !== 'link') {
      const page = await body(source, io);
      url = page.url;
      text = markdown(page.$, url);
    }
    const title = source.title.replace(/\s+/g, ' ').trim();
    const filename = withExtension(name?.trim() || title.replace(/[\\/]/g, '_'), '.md');
    const content = [`# ${title}`, url, text].filter(Boolean).join('\n\n') + '\n';
    io.checkBinding?.();
    result = await io.exportFile(directory, filename, new Response(content));
  }
  return { ...result, ref: { type: 'workspace', id: result.path } };
}
