// Register this package in a disposable registry. Never execute code from the inspected profile.
import { parentPort } from 'node:worker_threads';

try {
  const { apply } = await import('../index.mjs');
  const tools = new Map();
  const cleanup = [];
  apply({
    tools: {
      register(tool) {
        if (tools.has(tool.name)) throw new Error('duplicate');
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    effect: (fn) => cleanup.push(fn()),
  });
  const compact = tools.get('sjtu');
  for (const op of ['search_course_content', 'canvas_assignment_requirements']) {
    if (compact) {
      const result = await compact.execute(
        { op: 'help', args: { op } },
        { signal: AbortSignal.timeout(3000) },
      );
      if (result.op !== op) throw new Error('operation');
    } else if (!tools.has('sjtu_' + op)) throw new Error('operation');
  }
  const count = tools.size;
  for (const dispose of cleanup.reverse()) await dispose?.();
  parentPort.postMessage({ count });
} catch (error) {
  const hostPeer =
    error.code === 'ERR_MODULE_NOT_FOUND' && /@deepseek-ai\/dsh-(error|tools)'/.test(error.message);
  parentPort.postMessage({ hostPeer });
}
