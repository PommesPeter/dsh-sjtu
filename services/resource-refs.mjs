import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const types = ['canvas', 'mail', 'attachment', 'pan', 'download'];
const schema = z.strictObject({ type: z.enum(types), id: z.string().min(1), key: z.uuid() });
export const refField = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: types, required: true },
    id: { type: 'string', required: true },
    key: { type: 'string', required: true },
  },
  additionalProperties: false,
};

const maxRefs = 4096;
const maxPages = 8;
const ttl = 5 * 60_000;
const invalid = '引用已失效或不属于当前账号，请重新搜索或列出资料，原样传回完整 ref。';

// IDs remain useful to legacy callers. Only this per-manager registry can turn a
// reference into a trusted source descriptor. Never resolve a user-supplied path or URL.
export function createResourceStore() {
  const refs = new Map();
  const pages = new Map();
  const generations = new Map();

  function drop(id) {
    const entry = refs.get(id);
    if (entry) pages.delete(entry.ref.key);
    refs.delete(id);
  }
  function clear(service) {
    generations.set(service, (generations.get(service) ?? 0) + 1);
    for (const [id, entry] of refs) if (entry.service === service) drop(id);
  }
  function bind(io, services = []) {
    const owners = new Map(
      services.map(({ service, configured, generation, fingerprint }) => [
        service,
        configured ? JSON.stringify([generation, fingerprint]) : null,
      ]),
    );
    const started = new Map(generations);
    function current(service) {
      io.signal?.throwIfAborted();
      if (started.get(service) !== generations.get(service)) io.fail(invalid);
      return owners.has(service) ? owners.get(service) : io.account(service);
    }
    function resolve(ref, fileOnly = false) {
      if (!schema.safeParse(ref).success) io.fail(invalid);
      const entry = refs.get(JSON.stringify([ref.type, ref.id]));
      if (!entry || entry.ref.key !== ref.key || current(entry.service) !== entry.owner) io.fail(invalid);
      if (fileOnly && !entry.isFile)
        io.fail('该引用是正文，请用 read_resource。文档和草稿附件只接受文件引用。');
      return entry;
    }
    return {
      resolve,
      issue(source) {
        const owner = current(source.service);
        if (!owner) io.fail(invalid);
        const id = JSON.stringify([source.type, source.id]);
        const prev = refs.get(id);
        const reusable =
          prev &&
          prev.owner === owner &&
          prev.service === source.service &&
          prev.revision === source.revision &&
          prev.isFile === source.isFile;
        if (!reusable) drop(id);
        const ref = reusable
          ? prev.ref
          : Object.freeze({ type: source.type, id: source.id, key: randomUUID() });
        // Updating a ref must not reorder paginated searches.
        refs.set(id, { ...source, owner, ref });
        if (refs.size > maxRefs) drop(refs.keys().next().value);
        return ref;
      },
      invalidate(predicate) {
        for (const [id, row] of refs) {
          if (predicate(row) && row.owner === current(row.service)) drop(id);
        }
      },
      recent(service) {
        const owner = current(service);
        return [...refs.values()].filter((r) => r.service === service && r.owner === owner);
      },
      async read(ref, offset, load) {
        resolve(ref);
        const now = Date.now();
        for (const [key, value] of pages) if (value.expires <= now) pages.delete(key);
        const cached = pages.get(ref.key);
        if (offset > 0 && cached) return cached.data;
        pages.delete(ref.key);
        const data = await load();
        io.checkBinding?.();
        resolve(ref);
        if (data.text.length <= 2_000_000) {
          pages.set(ref.key, { data, expires: Date.now() + ttl });
          if (pages.size > maxPages) pages.delete(pages.keys().next().value);
        }
        return data;
      },
    };
  }
  return { bind, clear };
}
