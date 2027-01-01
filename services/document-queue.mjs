// Queue before loading bytes, not just before starting a worker. Waiting jobs
// must not retain buffers for another 32 MiB each.
export function createDocumentQueue(limit = 2, backlog = 16) {
  let active = 0;
  const waiting = new Set();
  return async function run(io, action) {
    io.signal?.throwIfAborted();
    if (active >= limit) {
      if (waiting.size >= backlog) io.fail('待处理文档较多，请稍后再试。', 'SJTU_DOCUMENT_BUSY');
      await new Promise((resolve, reject) => {
        const abort = () => {
          waiting.delete(resume);
          reject(io.signal.reason);
        };
        const resume = () => {
          waiting.delete(resume);
          io.signal?.removeEventListener('abort', abort);
          resolve();
        };
        waiting.add(resume);
        io.signal?.addEventListener('abort', abort, { once: true });
      });
    } else active++;
    try {
      io.signal?.throwIfAborted();
      return await action();
    } finally {
      const next = waiting.values().next().value;
      if (next) next();
      else active--;
    }
  };
}

export const documentJob = createDocumentQueue();
