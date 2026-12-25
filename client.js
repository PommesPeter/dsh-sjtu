// A command-only session stays on the dsh welcome screen; show its receipt there as well.
window.__ModuleLoader__.load({
  id: 'dsh-sjtu',
  factory: (require) => ({
    apply(ctx) {
      const isZh = () => {
        const raw =
          ctx.get?.('locale')?.getLocale?.().active ||
          document.documentElement.lang ||
          navigator.language ||
          'en';
        return /^zh(?:$|[-_.@])/i.test(String(raw).trim());
      };
      const t = (zh, en) => (isZh() ? zh : en);

      const frameProps = () => ({
        src: new URL('./api/sjtu/accounts', document.baseURI).href,
        title: t('交大账号管理', 'SJTU Accounts'),
        referrerPolicy: 'no-referrer',
      });
      ctx.inject(['slots'], (scope) => {
        const h = require('react').createElement;
        const id = 'sjtu-accounts';
        scope.slots.inject('settings.section', () =>
          scope.slots.register(
            { name: 'settings.section', id, order: 12, label: () => t('交大账号', 'SJTU Accounts') },
            () =>
              h('iframe', {
                ...frameProps(),
                style: { display: 'block', border: 0, width: '100%', height: '120px' },
              }),
          ),
        );
        scope.slots.inject('settings.section.icon', () =>
          scope.slots.register({ name: 'settings.section.icon', id }, ({ size }) =>
            h(
              'svg',
              {
                width: size,
                height: size,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.7,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
              },
              h('path', { d: 'M2 8.5 12 3l10 5.5V10H2zM5 13v5m4.7-5v5m4.6-5v5m4.7-5v5M2.5 21h19' }),
            ),
          ),
        );
      });

      let dialog;
      const style = document.createElement('style');
      style.textContent = `
        .sjtu-dialog {box-sizing:border-box;position:fixed;inset:0;margin:auto;border:0;padding:0;width:min(612px,calc(100vw - 36px));max-height:calc(100dvh - 48px);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border-radius:var(--dsw-radius-panel);box-shadow:var(--dsw-elevation-prominent);font:14px/22px var(--dsw-font-family);overflow:auto;overscroll-behavior:contain}
        .sjtu-dialog::backdrop {background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur)}
        .sjtu-dialog:focus {outline:0}
        .sjtu-dialog header {display:flex;align-items:center;gap:10px;padding:22px 24px 12px}
        .sjtu-dialog header strong {font-size:16px;font-weight:500;line-height:24px;flex:1}
        .sjtu-dialog button {display:inline-flex;align-items:center;justify-content:center;background:none;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);height:28px;padding:0 10px;font:13px/20px var(--dsw-font-family);cursor:pointer;color:inherit}
        .sjtu-dialog .dismiss {border:none;width:28px;padding:0;color:var(--dsw-alias-label-secondary)}
        .sjtu-dialog button:hover {background:var(--dsw-alias-interactive-bg-hover)}
        .sjtu-dialog button:focus-visible {outline:2px solid var(--dsw-alias-state-business-primary)}
        .sjtu-dialog .receipt {white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;padding:0 24px 24px;color:var(--dsw-alias-label-secondary)}
        .sjtu-dialog .receipt a {color:var(--dsw-alias-state-business-primary);font-size:13px;text-decoration:none}
        .sjtu-dialog .receipt a:hover {text-decoration:underline}
        .sjtu-dialog .account-body {position:relative;padding:22px 24px 24px}
        .sjtu-dialog .account-body iframe {display:block;border:0;width:100%;height:120px}
        .sjtu-dialog .account-body .dismiss {position:absolute;right:24px;top:22px}
        @media(max-width:480px){.sjtu-dialog{width:calc(100vw - 16px);max-height:calc(100dvh - 16px);border-radius:var(--dsw-radius-xl)}.sjtu-dialog .account-body{padding:16px}.sjtu-dialog .account-body .dismiss{right:16px;top:16px}.sjtu-dialog header{padding:16px 16px 10px}.sjtu-dialog .receipt{padding:0 16px 16px}}
      `;
      ctx.effect(() => {
        document.head.append(style);
        return () => {
          style.remove();
          dialog?.remove();
        };
      }, 'sjtu: command receipt');
      ctx.on('command/executed', (_session, name, result) => {
        if (name !== 'sjtu' || !result.text) return;
        dialog?.remove();
        const panel = document.createElement('dialog');
        dialog = panel;
        panel.className = 'sjtu-dialog';
        panel.setAttribute('aria-label', t('上海交大校园服务', 'SJTU Campus Services'));
        const exit = document.createElement('button');
        exit.className = 'dismiss';
        exit.type = 'button';
        exit.setAttribute('aria-label', t('关闭', 'Close'));
        exit.innerHTML =
          '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 3 10 10M3 13 13 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
        exit.onclick = () => panel.close();
        function showAccounts() {
          panel.setAttribute('aria-label', t('交大账号管理', 'SJTU Accounts'));
          const body = document.createElement('div');
          body.className = 'account-body';
          const frame = Object.assign(document.createElement('iframe'), frameProps());
          frame.dataset.sjtuDialog = '';
          body.append(exit, frame);
          panel.replaceChildren(body);
          panel.scrollTop = 0;
        }
        if (result.text === '打开交大账号管理' || result.text === 'Open SJTU Accounts') showAccounts();
        else {
          const header = document.createElement('header');
          const title = document.createElement('strong');
          title.textContent =
            result.kind === 'error'
              ? t('操作未完成', 'Action Failed')
              : t('校园服务', 'Campus Services');
          const accounts = document.createElement('button');
          accounts.type = 'button';
          accounts.textContent = t('交大账号', 'SJTU Accounts');
          accounts.onclick = showAccounts;
          header.append(title, accounts, exit);
          const body = document.createElement('div');
          body.className = 'receipt';
          for (const [i, text] of result.text.split('\n').entries()) {
            if (i) body.append('\n');
            const url = URL.parse(text);
            if (url?.origin === 'https://jwc.sjtu.edu.cn' && !url.username && !url.password) {
              const a = document.createElement('a');
              a.textContent = t('查看教务处原文 ↗', 'Open JWC Notice ↗');
              a.href = url.href;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              body.append(a);
            } else body.append(text);
          }
          panel.append(header, body);
        }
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
