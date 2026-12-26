// The Web hero hides command-only history. Present the command receipt locally even before the first chat turn.
window.__ModuleLoader__.load({
  id: 'dsh-sjtu',
  factory: () => ({
    apply(ctx) {
      let dialog;
      function close() {
        dialog?.remove();
        dialog = undefined;
      }
      ctx.effect(() => close, 'sjtu: result panel');
      ctx.on('command/executed', (_session, name, result) => {
        if (name !== 'sjtu' || !result.text) return;
        close();
        const panel = document.createElement('dialog');
        dialog = panel;
        panel.setAttribute('aria-label', '上海交大校园服务');
        panel.style.cssText =
          'box-sizing:border-box;position:fixed;inset:0;margin:auto;border:1px solid #8993a544;border-radius:18px;background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,CanvasText);box-shadow:0 20px 80px #0915343b;width:min(600px,93vw);max-height:80dvh;padding:0;overflow:auto;font:14px/1.65 system-ui,sans-serif;';
        const header = document.createElement('div');
        header.style.cssText =
          'display:flex;align-items:center;gap:12px;padding:18px 22px;border-bottom:1px solid #8993a532;';
        const badge = document.createElement('strong');
        badge.style.cssText =
          'background:#a52837;color:white;padding:3px 9px;letter-spacing:1px;border-radius:6px;font-size:12px';
        badge.textContent = 'SJTU';
        const title = document.createElement('strong');
        title.textContent = result.kind === 'error' ? '操作未完成' : '上海交大校园服务';
        const exit = document.createElement('button');
        exit.textContent = '关闭';
        exit.type = 'button';
        exit.style.cssText =
          'margin-left:auto;cursor:pointer;color:inherit;background:none;border:1px solid #8993a55c;border-radius:8px;padding:5px 12px;';
        exit.onclick = () => panel.close();
        header.append(badge, title, exit);
        panel.append(header);
        const body = document.createElement('div');
        body.style.cssText =
          'padding:18px 22px 24px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;';
        for (const [i, text] of result.text.split('\n').entries()) {
          if (i) body.append('\n');
          const url = URL.parse(text);
          if (url?.origin === 'https://jwc.sjtu.edu.cn' && !url.username && !url.password) {
            const a = document.createElement('a');
            a.textContent = '查看教务处原文 ↗';
            a.href = url.href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.style.cssText = 'font-size:13px;color:#4778df;';
            body.append(a);
          } else body.append(text);
        }
        panel.append(body);
        panel.onclose = () => {
          panel.remove();
          if (dialog === panel) dialog = undefined;
        };
        document.body.append(panel);
        panel.showModal();
      });
    },
  }),
});
