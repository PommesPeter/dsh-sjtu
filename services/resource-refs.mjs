import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { startSharedTask, ServiceError } from '../runtime.mjs';
import { changedStamp, olderStamp } from './canvas-version.mjs';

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
  const pending = new Map();

  function drop(id, reason = invalid) {
    const entry = refs.get(id);
    if (entry) {
      pages.delete(entry.ref.key);
      pending
        .get(entry.ref.key)
        ?.abort(
          new ServiceError(reason, reason === invalid ? 'SJTU_REFERENCE_EXPIRED' : 'SJTU_RESOURCE_CHANGED'),
        );
      pending.delete(entry.ref.key);
    }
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
      if (!schema.safeParse(ref).success) io.fail(invalid, 'SJTU_REFERENCE_EXPIRED');
      const entry = refs.get(JSON.stringify([ref.type, ref.id]));
      if (!entry || entry.ref.key !== ref.key || current(entry.service) !== entry.owner)
        io.fail(invalid, 'SJTU_REFERENCE_EXPIRED');
      if (fileOnly && !entry.isFile)
        io.fail('该引用是正文，请用 read_resource。文档和草稿附件只接受文件引用。');
      return entry;
    }
    function sharedIO(signal) {
      const request = io.withSignal?.(signal) ?? { ...io, signal };
      request.checkBinding = (active = signal) => io.checkBinding?.(active);
      request.refs = bind(request, services);
      return request;
    }
    return {
      resolve,
      owner: current,
      sharedIO,
      confirmFile(ref, stamp, digest) {
        const entry = resolve(ref, true);
        if (changedStamp(entry.stamp, stamp) || (digest && entry.digest && digest !== entry.digest)) {
          const reason = '文件已更新或内容发生变化，请重新列出资料并核对新版。';
          drop(JSON.stringify([ref.type, ref.id]), reason);
          io.fail(reason, 'SJTU_RESOURCE_CHANGED');
        }
        if (stamp) entry.stamp = { ...entry.stamp, ...stamp };
        if (digest) entry.digest = digest;
      },
      issue(source) {
        const owner = current(source.service);
        if (!owner) io.fail(invalid);
        const id = JSON.stringify([source.type, source.id]);
        const prev = refs.get(id);
        if (prev?.owner === owner && source.type === 'canvas' && olderStamp(source.stamp, prev.stamp))
          io.fail('列表中的文件版本早于已读取的版本，请刷新课程资料。', 'SJTU_STALE_REQUEST');
        const reusable =
          prev &&
          prev.owner === owner &&
          prev.service === source.service &&
          (!source.courseScope || (source.courseScope === prev.source?.courseId &&
            (prev.courseScope || !pending.has(prev.ref.key)))) &&
          (!prev.courseScope || prev.courseScope === source.source?.courseId) &&
          prev.revision === source.revision &&
          (!source.digest || !prev.digest || source.digest === prev.digest) &&
          !changedStamp(prev.stamp, source.stamp) &&
          prev.isFile === source.isFile;
        if (!reusable) drop(id);
        const ref = reusable
          ? prev.ref
          : Object.freeze({ type: source.type, id: source.id, key: randomUUID() });
        // Updating a ref must not reorder paginated searches.
        const record = { ...source, owner, ref };
        if (reusable) {
          if (prev.courseScope) record.courseScope = prev.courseScope;
          if (source.courseScope && !prev.courseScope) pages.delete(ref.key);
          record.digest = prev.digest ?? source.digest;
          record.stamp = { ...prev.stamp, ...source.stamp };
          if (prev.courseName && !record.courseName) record.courseName = prev.courseName;
        }
        refs.set(id, record);
        if (refs.size > maxRefs) drop(refs.keys().next().value);
        return ref;
      },
      invalidate(predicate, reason) {
        for (const [id, row] of refs) {
          if (predicate(row) && row.owner === current(row.service)) drop(id, reason);
        }
      },
      recent(service) {
        const owner = current(service);
        return [...refs.values()].filter((r) => r.service === service && r.owner === owner);
      },
      async read(ref, reuse, load) {
        resolve(ref);
        const now = Date.now();
        for (const [key, value] of pages) if (value.expires <= now) pages.delete(key);
        const cached = pages.get(ref.key);
        if (reuse && cached) {
          pages.delete(ref.key);
          pages.set(ref.key, cached);
          return cached.data;
        }
        let task = pending.get(ref.key);
        if (!task || task.controller.signal.aborted) {
          pages.delete(ref.key);
          task = startSharedTask(async (signal) => {
            // The first caller can leave while another reader still needs this document.
            signal.throwIfAborted();
            const request = sharedIO(signal);
            const data = await load(request);
            signal.throwIfAborted();
            request.checkBinding();
            request.refs.resolve(ref);
            if (data.text.length <= 2_000_000 && pending.get(ref.key) === task) {
              pages.set(ref.key, { data, expires: Date.now() + ttl });
              if (pages.size > maxPages) pages.delete(pages.keys().next().value);
            }
            return data;
          });
          pending.set(ref.key, task);
          task.onSettled(() => {
            if (pending.get(ref.key) === task) pending.delete(ref.key);
          });
        }
        const result = await task.join(io.signal);
        resolve(ref);
        return result;
      },
    };
  }
  return { bind, clear };
}
