export const uidWindow = 300;

// Owned by one account manager. An in-flight request keeps its original state and cannot
// publish into the new account's map, even on reconnect with the same address.
export function createMailCache() {
  let current;
  function clear() {
    current?.controller.abort();
    current?.folders.clear();
    current?.bodies.clear();
    current?.pendingBodies.clear();
    current = undefined;
  }
  return {
    clear,
    forUser(user, owner) {
      if (current?.user !== user || (owner && current?.owner && current.owner !== owner)) {
        clear();
        current = {
          user,
          controller: new AbortController(),
          folders: new Map(),
          bodies: new Map(),
          pendingBodies: new Map(),
          syncing: false,
        };
      }
      if (owner) current.owner = owner;
      return current;
    },
  };
}

export function snippet(text) {
  const line = text.replace(/\s+/g, ' ').trim();
  const limit = 220;
  const prefix = Array.from(line.slice(0, 2 * limit))
    .slice(0, limit)
    .join('');
  return prefix.length < line.length ? `${prefix}…` : prefix || null;
}

// IMAP SINCE/BEFORE refer to the arrival day. Use the campus time zone, not the
// workstation's local time or a sender-controlled Date header.
const campusDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function arrivalDay(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? campusDay.format(date) : null;
}

export function coverage(snapshot) {
  const warnings = [
    '仅含同步时最近 300 个 UID 范围的标题和可用预览；查全文、历史或最新邮件请传 online=true。',
  ];
  if (snapshot.refreshFailed) warnings.push('最近一次同步失败，沿用上次成功的缓存。');
  return {
    scope: 'cached_subjects_and_snippets:uid300',
    complete: false,
    uidWindowPerFolder: uidWindow,
    firstUid: snapshot.firstUid,
    lastUid: snapshot.lastUid,
    cached: snapshot.items.size,
    previews: [...snapshot.items.values()].filter(({ snippet }) => snippet).length,
    warnings,
  };
}

export function searchSnapshot(snapshot, criteria, offset, limit) {
  const query = criteria.text?.toLowerCase();
  const sender = criteria.from?.toLowerCase();
  const items = [...snapshot.items.values()].filter((item) => {
    if (criteria.seen === false && item.seen) return false;
    if (criteria.since && (!item.arrivalDay || item.arrivalDay < criteria.since)) return false;
    if (criteria.before && (!item.arrivalDay || item.arrivalDay >= criteria.before)) return false;
    if (
      sender &&
      !item.from.some(({ name, address }) => `${name ?? ''} ${address ?? ''}`.toLowerCase().includes(sender))
    )
      return false;
    return !query || [item.subject, item.snippet].some((text) => text?.toLowerCase().includes(query));
  });
  return {
    folder: snapshot.folder,
    uidValidity: snapshot.uidValidity,
    freshness: { kind: 'cached', syncedAt: snapshot.syncedAt, refreshFailed: snapshot.refreshFailed },
    coverage: coverage(snapshot),
    total: items.length,
    nextOffset: offset + limit < items.length ? offset + limit : null,
    items: items.slice(offset, offset + limit).map(({ attachmentIndex, messageId, ...item }) => item),
  };
}
