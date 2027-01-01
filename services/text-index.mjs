// Strings are sliced in UTF-16, while offsets in the tool protocol count code points.
// A checkpoint every 512 characters makes repeated seeks bounded without storing all characters.
const stride = 512;
const indices = new WeakMap();
export function textIndex(data) {
  const cached = indices.get(data);
  if (cached) return cached;
  const { text } = data;
  const points = [0];
  let count = 0;
  for (let i = 0; i < text.length;) {
    i += text.codePointAt(i) > 0xffff ? 2 : 1;
    if (++count % stride === 0) points.push(i);
  }
  function position(n) {
    if (n >= count) return text.length;
    const block = Math.floor(n / stride);
    let i = points[block];
    for (let c = block * stride; c < n; c++) i += text.codePointAt(i) > 0xffff ? 2 : 1;
    return i;
  }
  function slice(offset, limit) {
    return {
      offset,
      text: text.slice(position(offset), position(offset + limit)),
      totalCharacters: count,
      nextOffset: offset + limit < count ? offset + limit : null,
    };
  }
  function offsetFor(pos) {
    if (pos >= text.length) return count;
    let lo = 0,
      hi = points.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (points[mid] > pos) hi = mid;
      else lo = mid;
    }
    let result = lo * stride;
    for (let i = points[lo]; i < pos; result++) i += text.codePointAt(i) > 0xffff ? 2 : 1;
    return result;
  }
  const index = { slice, count, position, offsetFor };
  indices.set(data, index);
  return index;
}
