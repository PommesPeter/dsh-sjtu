import { textIndex } from './text-index.mjs';

// The parser records page starts while it assembles the text. A literal "[2]" in
// a lecture must never be mistaken for a page boundary.
function pageAt(starts, pos) {
  let low = 0,
    high = starts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid] > pos) high = mid;
    else low = mid + 1;
  }
  return Math.max(1, low);
}

function textCoverage(data, first = 1, last = data.pages) {
  const missing = data.emptyPages?.filter((page) => page >= first && page <= last);
  if (!missing?.length) return {};
  return {
    pagesWithoutText: missing.slice(0, 50),
    pagesWithoutTextCount: missing.length,
    warning:
      data.format === 'pdf'
        ? '部分页面没有可提取的文字，请用 ocr_document 或查看页面核对。'
        : '部分幻灯片没有可提取的文字，搜索仅覆盖可读取的文本。',
  };
}

export function readSection(data, args, io) {
  const { text, pageStarts, headings, emptyPages, ...meta } = data;
  const { startPage, endPage, offset = 0, limit = 6000 } = args;
  const index = textIndex(data);
  let start = 0,
    stop = index.count;
  if (startPage !== undefined || endPage !== undefined) {
    if (!pageStarts) io.fail('此文档没有固定页码，请使用 offset 读取。', 'SJTU_PAGE_RANGE');
    const last = endPage ?? startPage;
    if (
      !Number.isSafeInteger(startPage) ||
      startPage < 1 ||
      !Number.isSafeInteger(last) ||
      last < startPage ||
      last > pageStarts.length
    )
      io.fail('请指定有效页码，页码从 1 开始，结束页包含在内。', 'SJTU_PAGE_RANGE');
    start = index.offsetFor(pageStarts[startPage - 1]);
    if (last < pageStarts.length) stop = index.offsetFor(pageStarts[last] - 2);
  }
  const length = stop - start;
  const from = index.position(start + Math.min(offset, length));
  const to = index.position(start + Math.min(offset + limit, length));
  const firstPage = pageStarts && from < to ? pageAt(pageStarts, from) : null;
  const lastPage = firstPage && pageAt(pageStarts, to - 1);
  return {
    ...meta,
    ...(firstPage && { firstPage, lastPage, ...textCoverage(data, firstPage, lastPage) }),
    offset,
    text: text.slice(from, to),
    totalCharacters: length,
    nextOffset: offset + limit < length ? offset + limit : null,
  };
}

function range(data, i) {
  const start = data.pageStarts[i];
  const end = data.pageStarts[i + 1] ?? data.text.length;
  const prefix = '[' + (i + 1) + ']\n';
  return [start + prefix.length, end];
}

function short(value, n = 140) {
  const text = value.replace(/\s+/gu, ' ').trim();
  const chars = Array.from(text.slice(0, n * 2));
  return chars.slice(0, n).join('') + (chars.length > n ? '…' : '');
}

export function outline(data, paginate) {
  const { title, format, pages, headings, pageStarts, text } = data;
  if (format === 'docx' && headings?.length) {
    const index = textIndex(data);
    const page = paginate(headings.slice(0, 2000));
    return {
      title,
      format,
      kind: 'headings',
      ...page,
      ...(headings.length > 2000 && { truncated: true }),
      items: page.items.map((h) => ({
        title: short(h.title),
        level: h.level,
        offset: index.offsetFor(h.position),
      })),
    };
  }
  if (headings?.length)
    return { title, format, pages, kind: 'bookmarks', ...textCoverage(data), ...paginate(headings) };
  if (pageStarts) {
    const items = pageStarts.map((_, i) => {
      const [a, b] = range(data, i);
      const first = text.slice(a, b).trim().split(/\r?\n/, 1)[0];
      return { page: i + 1, title: short(first) || null };
    });
    return { title, format, pages, kind: 'page_previews', ...textCoverage(data), ...paginate(items) };
  }
  const items = [];
  const index = textIndex(data);
  const pattern = format === 'docx' ? /[^\r\n]+/gu : /^#{1,6}[\t ]+(.+)$/gmu;
  for (const match of text.matchAll(pattern)) {
    if (items.length === 2000) break;
    items.push({ title: short(match[1] ?? match[0]), offset: index.offsetFor(match.index) });
  }
  const paragraphs = format === 'docx' || !items.length;
  if (!items.length) {
    for (const match of text.matchAll(/[^\r\n]+/gu)) {
      if (items.length === 2000) break;
      items.push({ title: short(match[0]), offset: index.offsetFor(match.index) });
    }
  }
  return {
    title,
    format,
    kind: paragraphs ? 'paragraph_previews' : 'headings',
    ...(items.length === 2000 && { truncated: true }),
    ...paginate(items),
  };
}

export function searchText(data, { query, offset = 0, limit = 20 }, io, pattern) {
  const needle = query?.trim();
  if (!needle || needle.length > 256) io.fail('请填写 1–256 个字符的文档关键词。');
  const { text, title, pages, format, pageStarts } = data;
  const index = textIndex(data);
  pattern ??= new RegExp(RegExp.escape(needle), 'giu');
  const items = [];
  let total = 0;
  for (let i = 0; i < (pages ?? 1); i++) {
    const [begin, end] = pageStarts ? range(data, i) : [0, text.length];
    for (const hit of text.slice(begin, end).matchAll(pattern)) {
      if (total++ < offset || items.length >= limit) continue;
      const position = index.offsetFor(begin + hit.index);
      const start = Math.max(index.offsetFor(begin), position - 60);
      const stop = Math.min(index.offsetFor(end), position + Array.from(hit[0]).length + 80);
      items.push({
        ...(pageStarts && { page: i + 1 }),
        offset: position,
        excerpt: text.slice(index.position(start), index.position(stop)).trim(),
      });
    }
  }
  return {
    title,
    format,
    pages,
    items,
    total,
    ...textCoverage(data),
    nextOffset: offset + limit < total ? offset + limit : null,
  };
}
