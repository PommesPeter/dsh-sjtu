import { formatBrief } from './services/brief-format.mjs';
import { todoTime } from './services/campus-brief.mjs';
import { ServiceError } from './runtime.mjs';
import { normalizeLang } from './catalog.mjs';

const helpText = {
  zh: `上海交大 · 直接在输入框执行，不消耗模型额度
/sjtu today  今日课表、个人待办、七天内截止的作业和近期课件
/sjtu week  从今天起七天的日程，按上海时间显示
简报可加 live 查实时作业、考试和通知，加 mail 看已同步邮件标题
/sjtu news  查看教务处最近 10 条通知
/sjtu news 关键词  筛选本页通知
/sjtu login  打开交大账号管理面板
/sjtu status  查看绑定状态
/sjtu add 标题  新建个人待办
/sjtu todos  查询待办与已同步作业
/sjtu done 编号  完成个人待办（完整 UUID）
/sjtu reopen 编号  重新打开个人待办
/sjtu remove 编号  删除指定个人待办（完整 UUID）`,
  en: `SJTU Campus Services · Runs directly without LLM tokens
/sjtu today  Today’s schedule, deadlines in the next 7 days and recent files
/sjtu week  The next 7 days in Shanghai time
Add live for deadlines, exams and notices, or mail for synced subjects
/sjtu news  View the latest 10 JWC notices
/sjtu news <keyword>  Filter notices on the latest page
/sjtu login  Open the SJTU Accounts panel
/sjtu status  Check local service binding status
/sjtu add <title>  Create a personal todo
/sjtu todos  List personal todos and synced Canvas assignments
/sjtu done <uuid>  Complete a personal todo
/sjtu reopen <uuid>  Reopen a personal todo
/sjtu remove <uuid>  Remove a personal todo (full UUID)`,
};

export function campusCommand(tools, makeIO, getLang = () => 'zh') {
  const lookup = new Map(tools.map((t) => [t.name, t]));
  const en = () => normalizeLang(getLang()) === 'en';
  return {
    name: 'sjtu',
    definitionId: 'dsh-sjtu:campus',
    description: en()
      ? 'SJTU · Daily brief, JWC notices and todos (no LLM)'
      : '上海交大 · 简报、教务通知和待办（无需模型）',
    input: { hint: 'today | week | login | status | news | add | todos | done | reopen | remove' },
    recordInput: false,
    async handler({ rawInput, signal }) {
      const isEn = en();
      const [action, ...args] = rawInput.trim().split(/\s+/);
      const input = args.join(' ');
      const options = { live: args.includes('live'), includeMail: args.includes('mail') };
      try {
        signal?.throwIfAborted();
        const io = makeIO(signal, action, options);
        const run = (name, args = {}) => lookup.get('sjtu_' + name).run(args, io);
        let text;
        switch (action) {
          case 'today':
          case 'week': {
            if (args.some((x) => x !== 'live' && x !== 'mail'))
              io.fail(
                isEn
                  ? 'Use today or week with optional live and mail.'
                  : 'today 和 week 仅支持追加 live 或 mail。',
              );
            const data = await run('campus_brief', { days: action === 'today' ? 1 : 7, ...options });
            text = formatBrief(data, isEn);
            break;
          }
          case 'login':
          case 'accounts':
            text = isEn ? 'Open SJTU Accounts' : '打开交大账号管理';
            break;
          case 'news': {
            const { items } = await run('jwc_notices', { query: input });
            text =
              items.map((n) => `${n.date} ｜ ${n.title}\n${n.url}`).join('\n\n') ||
              (isEn ? 'No matching notices found on the latest page.' : '最新一页未找到匹配通知。');
            break;
          }
          case 'status': {
            const s = io.status();
            text = [
              isEn
                ? 'SJTU · Public JWC notices are available without sign-in'
                : '上海交通大学 · 教务处公开通知可直接使用',
              ...Object.entries(s.configured).map(([key, enabled]) =>
                isEn
                  ? `${key}: ${enabled ? 'configured' : 'not configured'}`
                  : `${key}：${enabled ? '已配置' : '未配置'}`,
              ),
              isEn
                ? 'Campus sign-in is shared across four portals. Status reflects local configuration only.'
                : s.note,
            ].join('\n');
            break;
          }
          case 'todos': {
            const { items, total, canvas } = await run('query_todos', { query: input });
            const canvasNote = !canvas?.configured
              ? ''
              : !canvas.syncedAt
                ? isEn
                  ? '\nCanvas assignments: not synced yet (run sjtu_refresh_assignments first)'
                  : '\nCanvas 作业：尚未同步（请先运行 sjtu_refresh_assignments）'
                : canvas.error
                  ? isEn
                    ? canvas.failedCourses?.length
                      ? `\nCanvas assignments: partially failed (${canvas.syncedAt}) — courses ${canvas.failedCourses.join(', ')} failed; kept cached items.`
                      : `\nCanvas assignments: partially failed (${canvas.syncedAt}); kept cached items.`
                    : `\nCanvas 作业：部分同步失败（${canvas.syncedAt}）— ${canvas.error}`
                  : isEn
                    ? `\nCanvas assignments synced at: ${canvas.syncedAt}`
                    : `\nCanvas 作业同步时间：${canvas.syncedAt}`;
            text =
              (total
                ? (isEn
                    ? `${total} total, showing ${items.length}\n`
                    : `共 ${total} 条，显示 ${items.length} 条\n`) +
                  items
                    .map((t) => {
                      const when = todoTime(t.time) || (isEn ? 'Unscheduled' : '未排期');
                      const tag = t.status === 'done' ? '✓' : t.status === 'open' ? '○' : '?';
                      const title = t.title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
                      const hint =
                        t.source === 'canvas' ? (isEn ? 'Canvas · read only' : 'Canvas · 只读') : 'ID';
                      return tag + ' ' + title + ' · ' + when + '\n   ' + hint + '  ' + t.id;
                    })
                    .join('\n\n')
                : isEn
                  ? 'No todos yet. Use /sjtu add <title> to create one.'
                  : '暂无待办。使用 /sjtu add 标题 新建。') + canvasNote;
            break;
          }
          case 'add': {
            const { item } = await run('save_todo', { title: input });
            text = isEn ? `Added: ${item.title}\nID: ${item.id}` : `已添加：${item.title}\n编号：${item.id}`;
            break;
          }
          case 'done':
          case 'reopen': {
            const completed = action === 'done';
            const { item } = await run('set_todo_completed', { id: input, completed });
            text =
              (isEn ? (completed ? 'Completed: ' : 'Reopened: ') : completed ? '已完成：' : '已重新打开：') +
              item.title;
            break;
          }
          case 'remove': {
            if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input))
              io.fail(isEn ? 'Please provide a full personal todo UUID.' : '请提供完整个人待办 UUID。');
            const { removedId } = await run('remove_todo', { id: input });
            text = isEn ? `Removed: ${removedId}` : `已删除：${removedId}`;
            break;
          }
          default:
            text = isEn ? helpText.en : helpText.zh;
        }
        io.checkBinding?.();
        return { kind: 'success', text };
      } catch (error) {
        signal?.throwIfAborted();
        return {
          kind: 'error',
          text:
            error instanceof ServiceError
              ? error.message
              : isEn
                ? 'Operation failed. Check network and local service configuration.'
                : '操作失败，请检查网络与本机服务配置。',
        };
      }
    },
  };
}
