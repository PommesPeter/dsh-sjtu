# dsh-sjtu · SJTU Campus Services

Query Shanghai Jiao Tong University timetables, grades, classroom recordings, Canvas assignments, JWC notices, Shuiyuan forum, jCourse, Pan cloud storage, and campus mail directly inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

The plugin provides **Settings → SJTU Accounts**, the `/sjtu` slash command, and a progressive-disclosure surface with **1 lightweight `sjtu` tool (built-in `op="help"`) + 9 on-demand domain skills (`sjtu-*`)** covering all 85 standalone campus operations. It automatically follows DSH's active language (`zh` / `en`).

## 1. Installation

Install from a packed `.tgz` archive (Node.js 24.23+, `@deepseek-ai/dsh@0.3.0-rc.4+`):

```sh
dsh plugin --profile web add ./dsh-sjtu-1.7.2.tgz
dsh plugin --profile web exec dsh-sjtu status
dsh web
```

## 2. First-Time Setup

1. Run `/sjtu news` to verify the plugin loads cleanly (public JWC notices require no login).
2. Open **Settings → SJTU Accounts** or run `/sjtu login`.
3. Click **Campus Unified Sign-In** and complete jAccount authentication in the browser window. The session is shared across the teaching site, graduate portal, classroom recordings, and SJTU Pan.
4. Canvas, jCourse, Shuiyuan, and SJTU Mail use their own separate authorizations inside the same panel.

## 3. Capabilities & Commands

- **9 domain skills**: `sjtu-academics`, `sjtu-curriculum`, `sjtu-canvas`, `sjtu-classroom`, `sjtu-jcourse`, `sjtu-shuiyuan`, `sjtu-mail`, `sjtu-pan`, `sjtu-todo`.
- **Direct slash commands (zero LLM tokens)**:
  - `/sjtu` — help
  - `/sjtu login` — open SJTU Accounts panel
  - `/sjtu status` — show local binding status (no credentials revealed)
  - `/sjtu news [keyword]` — view or filter latest 10 JWC notices
  - `/sjtu add <title>` — create a local personal task
  - `/sjtu todos [keyword]` — list local tasks and synced Canvas assignments
  - `/sjtu remove <uuid>` — remove a personal task
- **Mail sending**: the model can only save plain-text drafts. Send drafts locally with `dsh plugin --profile web exec dsh-sjtu send <draftId>`.
- **Approvals**: online writes, personal todo mutations, and exports to arbitrary directories require one-time user approval via DSH.

## 4. Tool Modes

- Default (`compact`): registers 1 `sjtu` tool with built-in `op="help"` + 9 on-demand domain skills. Read-only calls run in parallel (`isConcurrencySafe`).
- Legacy (`flat`): set `SJTU_TOOL_MODE=flat` to register all 85 individual `sjtu_*` tools.
- Language override: defaults to DSH's active language setting (`locale.preference`). Set `SJTU_LOCALE=zh` or `SJTU_LOCALE=en` to override.

## 5. Privacy & Storage

- By default (`SJTU_WEB_STORE=keyring`), a random 32-byte wrapping key is stored in the OS keychain (`dsh-sjtu` / `vault-v1`), and credentials are encrypted with AES-256-GCM at `~/.dsh-sjtu/accounts.bin` (`0600`).
- Local caches and personal tasks (`canvas.sqlite`, `timetable.sqlite`, `todos.sqlite`, `downloads/`, `drafts/`) are stored in plaintext under `~/.dsh-sjtu/` and scoped by account binding.
- In-memory caches (`mailCache`, `classroomCache`) are cleared on disconnect or exit.
- Alternative modes: `SJTU_WEB_STORE=memory` (ephemeral) and `SJTU_WEB_STORE=server` (requires `SJTU_VAULT_KEY`, stored under `~/.dsh-sjtu/web/accounts.bin`).

## 6. License & Attribution

Released under [GPL-3.0-or-later](LICENSE). See [NOTICE.md](NOTICE.md) for source attribution and major changes.
