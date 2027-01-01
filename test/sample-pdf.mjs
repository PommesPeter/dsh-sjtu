// A tiny PDF writer for offline fixtures. ASCII text keeps byte offsets deterministic.
export function pdf(pages = ['Sample campus document'], bookmark) {
  const escape = (s) => s.replace(/[\\()]/g, '\\$&');
  const pageRef = (i) => String(4 + i * 2) + ' 0 R';
  const outlineId = 4 + pages.length * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R ' + (bookmark ? '/Outlines ' + outlineId + ' 0 R' : '') + ' >>',
    '<< /Type /Pages /Kids [' +
      pages.map((_, i) => pageRef(i)).join(' ') +
      '] /Count ' +
      pages.length +
      ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const [i, line] of pages.entries()) {
    const body = 'BT /F1 12 Tf 20 50 Td (' + escape(line) + ') Tj ET';
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (5 + i * 2) +
        ' 0 R >>',
      '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
    );
  }
  if (bookmark) {
    const entry = outlineId + 1 + ' 0 R';
    objects.push(
      '<< /Type /Outlines /First ' + entry + ' /Last ' + entry + ' /Count 1 >>',
      '<< /Title (' +
        escape(bookmark.title) +
        ') /Parent ' +
        outlineId +
        ' 0 R /Dest [' +
        pageRef(bookmark.page - 1) +
        ' /Fit] >>',
    );
  }
  let data = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objects) {
    offsets.push(data.length);
    data += offsets.length + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const xref = data.length;
  const size = objects.length + 1;
  data += 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (const offset of offsets) data += String(offset).padStart(10, '0') + ' 00000 n \n';
  return data + 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}
