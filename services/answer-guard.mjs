// DSH 0.4 accepts a reasoning-only "stop" as a completed answer. Only retry
// the model request immediately following a native, read-only SJTU tool step.
function isCampusRead(call, catalog) {
  if (call.name !== 'sjtu' && !call.name?.startsWith('sjtu_')) return false;
  let input;
  try {
    input = JSON.parse(call.arguments);
  } catch {
    return false;
  }
  const compact = call.name === 'sjtu';
  const entry = catalog.resolve(compact ? input?.op : call.name);
  return entry?.concurrencySafe === true && (compact ? input?.args : input)?.directory === undefined;
}

export function installAnswerGuard(ctx, catalog, getLang) {
  if (!ctx.on) return;
  const turns = new WeakMap();
  ctx.on('session/event', (session, { type, data }) => {
    if (type === 'turn/end') turns.delete(session);
    if (type !== 'tool/call') return;
    const prev = turns.get(session);
    const read = isCampusRead(data, catalog);
    if (prev?.turn === data.turn && prev.step === data.step) {
      prev.read &&= read;
    } else {
      turns.set(session, {
        turn: data.turn,
        step: data.step,
        read,
        retried: prev?.turn === data.turn && prev.retried,
      });
    }
  });

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const state = turns.get(agent.session);
    if (!state?.read) return;
    if (frame.type === 'start') {
      state.attempt = frame.turn === state.turn && frame.step === state.step + 1 ? frame.attemptId : undefined;
      state.reasoning = false;
      state.output = false;
    } else if (frame.type === 'chunk' && state.attempt === frame.attemptId) {
      const c = frame.chunk;
      const type = c.type === 'block-end' ? c.block.type : c.blockType;
      if (type === 'reasoning' || c.type === 'reasoning-delta') state.reasoning = true;
      else if (type || c.type === 'text-delta' || c.type === 'tool-call-delta') state.output = true;
    }
  });

  ctx.on('agent/request-finish', async ({ agent, attemptId, reason, signal, retryPolicy }, next) => {
    const state = turns.get(agent.session);
    if (
      !state?.read || !state.attempt || state.attempt !== attemptId || reason.kind !== 'stop' ||
      !state.reasoning || state.output || signal.aborted || agent.inbox.nextStep.length
    ) return next();
    if (state.retried || retryPolicy?.maxRetries === 0) {
      throw new Error(getLang() === 'en'
        ? 'SJTU: the model returned no answer after the query. Retry or switch models.'
        : '交大查询后模型没有返回正文或工具调用，请重试或切换模型。');
    }
    state.retried = true;
    return { kind: 'retry' };
  });
}
