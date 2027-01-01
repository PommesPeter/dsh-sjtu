// A module or inline link may only have an ID. Never downgrade a known revision to an unknown one.
export function fileStamp(row) {
  const updatedAt = row.updated_at ?? row.updatedAt;
  const bytes = row.size ?? row.bytes;
  return {
    ...(typeof updatedAt === 'string' && Number.isFinite(Date.parse(updatedAt)) && { updatedAt }),
    ...(Number.isSafeInteger(bytes) && bytes >= 0 && { bytes }),
  };
}

export function changedStamp(a, b) {
  return Boolean(
    (a?.updatedAt && b?.updatedAt && Date.parse(a.updatedAt) !== Date.parse(b.updatedAt)) ||
    (a?.bytes != null && b?.bytes != null && a.bytes !== b.bytes),
  );
}

// A stale listing can arrive after a live result, even for different filters.
export function olderStamp(incoming, known) {
  return Date.parse(incoming?.updatedAt) < Date.parse(known?.updatedAt);
}

const pending = new Map();

// Only the latest request for this account and SQLite snapshot may publish.
// Keep tickets just until those requests finish, including failures and aborts.
export async function refreshSnapshot(io, name, load) {
  const owner = io.account('canvas');
  const key = JSON.stringify([io.home, owner, name]);
  const ticket = Symbol();
  pending.set(key, ticket);
  const check = () => {
    io.signal?.throwIfAborted();
    io.checkBinding?.();
    if (pending.get(key) !== ticket || io.account('canvas') !== owner)
      io.fail('本次同步已被新的请求取代，请读取最新结果。', 'SJTU_STALE_REQUEST');
  };
  try {
    return await load(check);
  } finally {
    if (pending.get(key) === ticket) pending.delete(key);
  }
}
