import { ServiceError } from './runtime.mjs';
import { normalizeLang } from './catalog.mjs';

const helpText = {
  zh: `上海交大 · 直接在输入框执行，不消耗模型额度
/sjtu news  查看教务处最近 10 条通知
/sjtu news 关键词  筛选本页通知
/sjtu login  打开交大账号管理面板
/sjtu status  查看绑定状态
/sjtu add 标题  新建个人待办
/sjtu todos  查询待办与已同步作业
/sjtu remove 编号  删除指定个人待办（完整 UUID）`,
  en: `SJTU Campus Services · Runs directly without LLM tokens
/sjtu news  View the latest 10 JWC notices
/sjtu news <keyword>  Filter notices on the latest page
/sjtu login  Open the SJTU Accounts panel
/sjtu status  Check local service binding status
/sjtu add <title>  Create a personal todo
/sjtu todos  List personal todos and synced Canvas assignments
/sjtu remove <uuid>  Remove a personal todo (full UUID)`,
};

export function campusCommand(tools, makeIO, getLang = () => 'zh') {
  const lookup = new Map(tools.map((t) => [t.name, t]));
  const en = () => normalizeLang(getLang()) === 'en';
  return {
    name: 'sjtu',
    definitionId: 'dsh-sjtu:campus',
    description: en() ? 'SJTU · JWC notices and todos (no LLM)' : '上海交大 · 教务通知和待办（无需模型）',
    input: { hint: 'login | status | news | add | todos | remove' },
    recordInput: false,
    async handler({ rawInput, signal }) {
      const isEn = en();
      const [action, ...args] = rawInput.trim().split(/\s+/);
      const input = args.join(' ');
      const io = makeIO(signal);
      const run = (name, args = {}) => lookup.get('sjtu_' + name).run(args, io);
      try {
        let text;
        switch (action) {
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
                  items.map((t) => `${t.status === 'done' ? '✓' : '○'} ${t.title} ｜ ${t.id}`).join('\n')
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
        return { kind: 'success', text };
      } catch (error) {
        signal.throwIfAborted();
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
