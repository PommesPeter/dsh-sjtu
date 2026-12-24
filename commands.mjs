import { ServiceError } from './runtime.mjs';
import { doctor } from './services/dela.mjs';

const help = `上海交大 · 直接在输入框执行，不消耗模型额度
/sjtu news  查看教务处最近 10 条通知
/sjtu news 关键词  筛选本页通知
/sjtu login  打开交大账号管理面板\n/sjtu status  查看绑定状态
/sjtu doctor  探测 Dela 八个技能的启动情况
/sjtu add 标题  新建个人待办
/sjtu todos  查询待办与已同步作业
/sjtu remove 编号  删除指定个人待办（完整 UUID）`;

export function campusCommand(tools, makeIO) {
  const lookup = new Map(tools.map((t) => [t.name, t]));
  return {
    name: 'sjtu',
    definitionId: 'dsh-sjtu:campus',
    description: '上海交大 · 教务通知、待办和诊断（无需模型）',
    input: { hint: 'login | status | news | doctor | add | todos | remove' },
    recordInput: false,
    async handler({ rawInput, signal }) {
      const [action, ...args] = rawInput.trim().split(/\s+/);
      const input = args.join(' ');
      const io = makeIO(signal);
      const run = (name, args = {}) => lookup.get('sjtu_' + name).run(args, io);
      try {
        let text;
        switch (action) {
          case 'login':
          case 'accounts':
            text = '打开交大账号管理';
            break;
          case 'news': {
            const { items } = await run('jwc_notices', { query: input });
            text =
              items.map((n) => `${n.date} ｜ ${n.title}\n${n.url}`).join('\n\n') ||
              '最新一页未找到匹配通知。';
            break;
          }
          case 'status': {
            const s = io.status();
            text = [
              '上海交通大学 · 教务处公开通知可直接使用',
              ...Object.entries(s.configured).map(
                ([key, enabled]) => `${key}：${enabled ? '已配置' : '未配置'}`,
              ),
              s.note,
            ].join('\n');
            break;
          }
          case 'doctor': {
            const d = await doctor({ probe: true }, signal);
            text =
              `Dela 技能启动 ${d.started}/8 · 命令 ${d.available}/62\n` +
              d.skills
                .map((s) => `${s.domain}：${s.started ? `${s.available}/${s.expected}` : s.reason}`)
                .join('\n') +
              '\n' +
              d.note;
            break;
          }
          case 'todos': {
            const { items, total } = await run('query_todos', { query: input });
            text = total
              ? `共 ${total} 条，显示 ${items.length} 条\n` +
                items.map((t) => `${t.status === 'done' ? '✓' : '○'} ${t.title} ｜ ${t.id}`).join('\n')
              : '暂无待办。使用 /sjtu add 标题 新建。';
            break;
          }
          case 'add': {
            const { item } = await run('save_todo', { title: input });
            text = `已添加：${item.title}\n编号：${item.id}`;
            break;
          }
          case 'remove': {
            if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input))
              io.fail('请提供完整个人待办 UUID。');
            const { removedId } = await run('remove_todo', { id: input });
            text = `已删除：${removedId}`;
            break;
          }
          default:
            text = help;
        }
        return { kind: 'success', text };
      } catch (error) {
        signal.throwIfAborted();
        return {
          kind: 'error',
          text: error instanceof ServiceError ? error.message : '操作失败，请检查网络与本机服务配置。',
        };
      }
    },
  };
}
