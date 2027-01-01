import { campusTime, todoTime } from './campus-brief.mjs';

const labels = {
  timetable: ['课表', 'Classes'],
  exams: ['考试', 'Exams'],
  personal: ['个人待办', 'Personal tasks'],
  assignments: ['七天内截止的作业', 'Assignments due in 7 days'],
  materials: ['近期课件', 'Recent files'],
  notices: ['教务通知', 'JWC notices'],
  live_assignments: ['实时作业', 'Live assignments'],
  cached_assignments: ['作业缓存', 'Cached assignments'],
  mail: ['未读或星标邮件', 'Unread or starred mail'],
};
const reasons = {
  not_connected: ['未连接', 'not connected'],
  not_synced: ['尚未同步', 'not synced'],
  partial: ['部分结果，请核对来源', 'partial results, check the source'],
  unavailable: ['暂时不可用', 'unavailable'],
  undated: ['已略过没有更新时间的资料', 'files without update times omitted'],
  truncated: ['仅显示部分条目', 'more items available'],
};

const clean = (s) =>
  String(s ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .slice(0, 240);
export function formatBrief(data, en) {
  const t = (zh, english) => (en ? english : zh);
  const days = data.startDate === data.endDate ? data.startDate : data.startDate + ' – ' + data.endDate;
  const weeks =
    data.endWeek > data.week
      ? t(' · 第 ' + data.week + '–' + data.endWeek + ' 周', ' · Weeks ' + data.week + '–' + data.endWeek)
      : data.week
        ? t(' · 第 ' + data.week + ' 周', ' · Week ' + data.week)
        : '';
  const lines = [days + ' · ' + t('上海时间', 'Shanghai time') + weeks];
  function group(key, fn) {
    const section = data[key];
    if (!section) return;
    const rows = section.items;
    const incomplete = data.coverage.warnings.some(
      (w) => w.source === key || (key === 'assignments' && w.source === 'live_assignments'),
    );
    if (!rows.length && incomplete) return;
    const label = t(...labels[key]);
    const sync = section.syncedAt ? ' · ' + t('同步于 ', 'synced ') + campusTime(section.syncedAt) : '';
    const scope =
      section.kind === 'realtime'
        ? t(' · 实时', ' · live')
        : section.kind === 'indexed_only' || section.status === 'indexed_only'
          ? t(' · 已同步范围', ' · indexed')
          : '';
    lines.push('', label + ' (' + section.total + ')' + sync + scope);
    const shown = rows.slice(0, 15);
    for (const item of shown) lines.push('• ' + fn(item));
    if (section.total > shown.length)
      lines.push(t('仅显示前 ' + shown.length + ' 条', 'Showing the first ' + shown.length + ' items'));
  }
  group(
    'timetable',
    (x) =>
      campusTime(x.startAt).slice(5) +
      '–' +
      campusTime(x.endAt).slice(11) +
      '  ' +
      clean(x.title) +
      (x.location ? ' · ' + clean(x.location) : ''),
  );
  group('personal', (x) => todoTime(x.time) + '  ' + clean(x.title));
  if (data.personal?.unscheduled)
    lines.push(
      t('未排期 ', 'Unscheduled: ') +
        data.personal.unscheduled +
        t(' 条，详见 /sjtu todos', ' · /sjtu todos'),
    );
  group(
    'assignments',
    (x) =>
      campusTime(x.dueAt) +
      '  ' +
      clean(x.title) +
      ' · ' +
      clean(x.courseName) +
      (x.status !== 'open' ? t('（状态待确认）', ' (unconfirmed)') : '') +
      (x.cached ? t('（旧缓存）', ' (cached)') : ''),
  );
  group(
    'materials',
    (x) =>
      campusTime(x.updatedAt).slice(5, 10) +
      '  ' +
      clean(x.title) +
      ' · ' +
      clean(x.courseName) +
      (x.stale ? t('（上次同步）', ' (last sync)') : ''),
  );
  group(
    'exams',
    (x) =>
      clean(x.time) +
      '  ' +
      clean(x.courseName) +
      ' ' +
      clean(x.room) +
      (x.daysUntil == null ? '' : t(' · 还有 ' + x.daysUntil + ' 天', ' · ' + x.daysUntil + ' days left')),
  );
  group('notices', (x) => clean(x.date) + '  ' + clean(x.title) + '\n' + x.url);
  group('mail', (x) => clean(x.folder) + ' · ' + clean(x.subject));
  const issues = data.coverage.warnings.filter((w) => w.reason !== 'truncated');
  if (issues.length) {
    lines.push('', t('数据范围', 'Coverage'));
    const disconnected = issues
      .filter((w) => w.reason === 'not_connected')
      .map((w) => t(...labels[w.source]));
    if (disconnected.length)
      lines.push(disconnected.join(t('、', ', ')) + ' · ' + t(...reasons.not_connected) + ' · /sjtu login');
    for (const w of issues) {
      if (w.reason === 'not_connected') continue;
      lines.push(
        t(...labels[w.source]) +
          ' · ' +
          t(...(reasons[w.reason] ?? reasons.unavailable)) +
          (w.action ? ' · ' + w.action : ''),
      );
    }
  }
  return lines.join('\n');
}
