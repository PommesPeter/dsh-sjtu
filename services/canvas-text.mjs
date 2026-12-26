// 下载链接有时也直接显示在正文或锚文本里。
export function hideCredentials(text) {
  return text.replace(
    /https?:\/\/[^\s<>]+[?&](?:verifier|access_token|token|signature|x-amz-signature)=[^\s<>]*/gi,
    '[临时链接已隐藏]',
  );
}

// 保留段落和表格单元格之间的分隔。
export function plainText($, body) {
  body.find('script,style,noscript,template').remove();
  body.find('br').replaceWith('\n');
  body.find('p,div,li,tr,h1,h2,h3,h4,h5,h6').after('\n');
  body.find('th,td').after(' ');
  body.find('img[alt]').each((_, img) => $(img).after($('<span>').text($(img).attr('alt'))));
  const text = body
    .text()
    .split('\n')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return hideCredentials(text);
}
