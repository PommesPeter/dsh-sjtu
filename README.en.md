<div align="center">

# dsh-sjtu

<p><a href="README.md">简体中文</a> · <a href="README.en.md"><b>English</b></a></p>

<p>
  <img alt="Version" src="https://img.shields.io/badge/version-1.7.4-4f8cff?style=flat-square">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.4%20%3C0.4.0-1f6feb?style=flat-square">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/License-GPL--3.0--or--later-2ea44f?style=flat-square"></a>
  <img alt="Runtime" src="https://img.shields.io/badge/Node.js-ESM-f7df1e?style=flat-square">
</p>

<p><b>Shanghai Jiao Tong University campus services plugin for DeepSeek Harness — one jAccount sign-in for timetables, grades, classroom recordings, Canvas, Pan, mail, and forums.</b></p>

</div>

| Field | Details |
| --- | --- |
| Repository | <https://github.com/PommesPeter/dsh-sjtu> |
| DSH Entry | `Settings → SJTU Accounts`, `/sjtu` command, `sjtu` tool |
| Current Version | `1.7.4` |
| Compatibility | `DeepSeek Harness >=0.3.0-rc.4 <0.4.0` · `Node.js ^24.22.3 \|\| >=26.13.1` |
| License | GPL-3.0-or-later |

## ✨ Core Features

1. **Single jAccount sign-in across campus portals**: Complete unified authentication once on the machine running DSH; the teaching site, graduate portal, classroom recordings, and SJTU Pan share that session with no browser extension or extra daemon.
2. **Progressive disclosure: 1 tool + 9 domain skills**: Default `compact` mode registers 1 lightweight `sjtu` tool (~716 B schema vs ~39 KB for 85 flat tools, −98%) and 9 on-demand `sjtu-*` skills covering all 85 operations plus `op="help"`. Read-only calls run concurrently (`isConcurrencySafe`), tool declarations stay KV-cache friendly, and `SJTU_TOOL_MODE=flat` restores flat tools if needed.
3. **Automatic DSH localization + zero-token commands**: Tracks `locale.preference` live across system guidance, tool and skill descriptions, command output, Settings UI, and Plugin Detail docs; `/sjtu` slash commands execute locally with zero LLM calls.
4. **Local encrypted storage & safety boundaries**: Stores a random 32-byte wrapping key in the OS keychain and encrypts credentials with AES-256-GCM at `~/.dsh-sjtu/accounts.bin` (`0600`). Online writes, todo mutations, and custom-directory exports require one-time DSH approval; email sending is strictly draft-only.

## 🚀 Quick Install

> **Requirements**: `Node.js ^24.22.3 || >=26.13.1`, `@deepseek-ai/dsh >=0.3.0-rc.4 <0.4.0`, Chrome / Edge (or Chromium on Linux), and an unlocked OS keychain (macOS Keychain, Windows Credential Manager, or Linux Secret Service).

### Option 1: DSH Plugins UI (Recommended — Desktop & Web)

1. Open DeepSeek Harness and navigate to **Plugins** in the sidebar.
2. Click **Add plugin** → **Install a third-party plugin**.
3. Enter any officially supported install spec and confirm:
   - **GitHub repository**: `https://github.com/PommesPeter/dsh-sjtu` or `github:PommesPeter/dsh-sjtu#v1.7.4` (pure Node.js ESM, no build script needed)
   - **Local `.tgz` archive**: `/path/to/dsh-sjtu-1.7.4.tgz`
   - **Local clone directory**: `/path/to/dsh-sjtu`

> Private GitHub repositories require local Git/SSH access; otherwise install from a local `.tgz` archive or cloned directory. To upgrade a third-party plugin in the UI, **uninstall** the old version before installing the new one.

### Option 2: DSH CLI (Web / Custom Profiles)

```bash
# Install from a GitHub tag (recommended to pin version)
dsh plugin --profile web add github:PommesPeter/dsh-sjtu#v1.7.4

# Or install from a local .tgz archive
dsh plugin --profile web add ./dsh-sjtu-1.7.4.tgz

# Or install from a local clone directory
dsh plugin --profile web add ./dsh-sjtu

# Verify and launch Web
dsh plugin --profile web exec dsh-sjtu status
dsh web

# Uninstall
dsh plugin --profile web remove dsh-sjtu
```

> The official `dsh plugin` CLI only manages non-desktop profiles such as `web`; it does not manage the `desktop` profile. On DSH Desktop, use **Option 1** inside the **Plugins** page.

## 📖 Usage Guide

### First-Time Setup

1. Send `/sjtu news` in DSH chat to verify the plugin loads cleanly (public JWC notices require no login).
2. Open **Settings → SJTU Accounts**, or send `/sjtu login`.
3. Click **Campus Unified Sign-In**, complete jAccount login and 2FA in the browser window, and wait until the window closes automatically and the panel shows **Connected**.
4. Optionally connect **Canvas** (Personal Access Token), **jCourse** (API Key), **Shuiyuan Forum** (User API Key, read-only by default), and **SJTU Mail** (full `@sjtu.edu.cn` address and mailbox password, IMAP/TLS 993) in the same panel.

### Supported Services & Bundled Skills

| Service | Skill | Capabilities | Auth |
| --- | --- | --- | --- |
| Notices & Timetable | `sjtu-curriculum` (7) | Public JWC notices and bodies, live/cached undergrad & grad timetables, exam schedules | Public notices; jAccount for timetables & exams |
| Academics & Programs | `sjtu-academics` (8) | Grades, score breakdowns, official GPA & rankings, degree progress, training plans & downloads | jAccount |
| Classroom Recordings | `sjtu-classroom` (6) | Courses, replay lists, video streams, timestamped transcripts, video & full-transcript downloads | Same campus session (or Canvas token renewal) |
| SJTU Pan | `sjtu-pan` (4) | Directory listing, single-file download, folder creation, upload from plugin downloads directory | Same campus session |
| Canvas | `sjtu-canvas` (14) | Courses, assignments, announcements, material search, body reading, downloads & Markdown export | Canvas Personal Access Token |
| Offerings & jCourse | `sjtu-jcourse` (26) | Official offerings, syllabi, textbooks & progress; jCourse reviews, teachers, trends, records & votes | Campus session for official; API Key for community |
| Shuiyuan Forum | `sjtu-shuiyuan` (10) | Auth check, categories & topics, search, replies, export, reply, message & like | Shuiyuan User API Key (read-only by default) |
| SJTU Mail | `sjtu-mail` (6) | Folders, in-memory sync, search, read-only body & attachments, save attachments & drafts | `@sjtu.edu.cn` address & password |
| Todos & Schedule | `sjtu-todo` (3) | Local personal task CRUD merged with read-only cached Canvas assignments | Local (no login required) |

These 9 skills plus 1 global `status` operation total **85 operations**. The model can call `sjtu({ op: "help" })` at any time to inspect domain rules and full parameter schemas.

<details>
<summary>Expand example prompts & sync/cache details</summary>

- "Sync this semester's timetable and list next Monday through Friday with periods and rooms, highlighting any conflicts."
- "Refresh Canvas assignments and list everything due in the next 7 days with course names, due dates, and links."
- "Find last week's Data Structures recording and summarize key points from the transcript between 15:00 and 30:00."
- "Compare this course's official syllabus with jCourse reviews from the past two years, separating school requirements from student feedback."
- "Find emails from the Academic Affairs Office this month and prepare a reply draft for me to review."

- **Timetable cache**: `online_schedule` and `graduate_schedule` fetch live data; `sync_schedule` saves a term into local SQLite for `query_schedule` date queries in `Asia/Shanghai`. Non-contiguous periods like `1,3` stay separate; omitted practice courses (`sjkList`) or irregular weeks mark `coverage.warnings` incomplete; manual `semesterStart` persists per `(account, semester, source)` and can be cleared with `resetSemesterStart: true`.
- **Canvas concurrency & cache**: Cross-course live assignments/announcements use bounded concurrency (max 4), deterministic sorting, and short-lived pagination snapshots (page 1 is always live; later `offset` pages reuse the snapshot; invalidated on account change, reconnect, refresh, or dispose; failures are never cached). Offline sync (`refresh_canvas_courses`, `refresh_assignments`) recovers reactivated archived courses and surfaces sync status in `query_todos` and `/sjtu todos`.
- **Classroom speedup & safeguards**: When a Canvas token is bound, `v.sjtu.edu.cn` sessions renew via pure HTTP Canvas LTI first (disconnecting or switching Canvas clears linked classroom session and cache). In-flight requests and shared SSO tasks cancel independently per waiter; pagination enforces page/record caps and duplicate-page detection; transcript paging slices by Unicode code points so emoji are never split.
- **Mail two-phase sync & draft binding**: Sync publishes the latest 300 UID headers first (concurrent searches hit memory without opening extra connections), then fills up to 30 previews within a time budget; pass `online: true` for historical full-text or live queries. Preset uses `mail.sjtu.edu.cn` (IMAP/TLS 993, SMTP/TLS 465). Drafts record the creating mailbox and block sending after switching mailboxes (legacy unbound drafts still require human confirmation).

</details>

### Slash Commands & CLI

| Slash Command (Zero LLM Tokens) | Action |
| --- | --- |
| `/sjtu` | Show help |
| `/sjtu login` | Open the SJTU Accounts panel |
| `/sjtu status` | Show local binding status (never outputs credentials) |
| `/sjtu news [keyword]` | Show the latest 10 JWC notices, optionally filtered |
| `/sjtu add <title>` | Create a local personal task |
| `/sjtu todos [keyword]` | List local tasks and synced Canvas assignments |
| `/sjtu remove <full-uuid>` | Remove a personal task by its full UUID |

| CLI Command (`dsh plugin --profile web exec dsh-sjtu ...`) | Action |
| --- | --- |
| `status` | Print local configuration status (JSON, no credentials) |
| `login [campus\|canvas\|jcourse\|shuiyuan [--write]\|mail]` | Interactively configure a service |
| `send <draftId>` | Review draft recipients, body, and attachments, then send via SMTP after confirmation |
| `logout [service]` | Clear saved local credentials; omit service to clear all |

### Configuration, Storage & Safety

| Environment Variable | Default | Purpose |
| --- | --- | --- |
| `SJTU_TOOL_MODE` | `compact` | `compact` (1 `sjtu` tool + 9 skills) or `flat` (85 individual `sjtu_*` tools) |
| `SJTU_LOCALE` | Follow DSH `locale.preference` | Force plugin language (`zh` or `en`) |
| `SJTU_WEB_STORE` | `keyring` | Credential backend: `keyring` (OS keychain), `memory` (ephemeral), or `server` (external key) |
| `SJTU_VAULT_KEY` | *(unset)* | Required in `server` mode: 32-byte Base64 key, removed from `process.env` after read |
| `SJTU_BROWSER` | Auto-detect | Browser channel for jAccount login (e.g. `chrome`, `msedge`) |
| `SJTU_*` credential vars | *(unset)* | e.g. `SJTU_CANVAS_TOKEN`, manage each service as a group and override the vault (partial pairs for Mail/Shuiyuan never mix with vault values) |

- **Credential vault**: `keyring` stores a random 32-byte wrapping key in the OS keychain (`dsh-sjtu` / `vault-v1`) and encrypts credentials with cross-process binding generations at `~/.dsh-sjtu/accounts.bin` (`0600`), guarded by a file lock that preserves live-process locks; `memory` stays in process memory (invisible to CLI); `server` persists separately at `~/.dsh-sjtu/web/accounts.bin` (shared by CLI and Web). Paired env vars for Mail (`SJTU_MAIL_USER` + `SJTU_MAIL_PASSWORD`) and Shuiyuan (`SJTU_SHUIYUAN_KEY` + `SJTU_SHUIYUAN_CLIENT_ID`) are managed per service as a group; missing entries fail explicitly without mixing with vault values. Switching or disconnecting Canvas via Web or CLI also clears persisted `v.sjtu.edu.cn` classroom cookies.
- **Caches & files**: `canvas.sqlite` and `timetable.sqlite` under `~/.dsh-sjtu/` are account-scoped; `todos.sqlite`, `downloads/`, and `drafts/` are locally shared plaintext (drafts record the creating mailbox), preserved on disconnect; `mailCache`, `classroomCache`, and Canvas pagination snapshots are in-memory only and cleared on disconnect or exit.
- **Approvals & sending**: Online writes, personal todo mutations, and custom-directory exports require one-time DSH approval (secret-free prompts, frozen nested args, account & cross-process generation binding, Canvas dependency for classroom approvals, and pre/post-approval file checks for uploads). The model can only save plain-text drafts with `mail_draft`; sending requires local confirmation via `send <draftId>`. Pan uploads accept only regular files inside downloads, and downloads reject `206`, length mismatches, and login pages.
- **Boundaries**: Interactive jAccount windows open only on the desktop machine running DSH (headless remote servers cannot open them on a client browser); some JWC articles and campus APIs require campus network or VPN; jCourse enrollments do not modify official registration.
- **Privacy note**: Enable only on trusted personal DSH instances and never paste passwords, tokens, or cookies into chat. Tool outputs enter conversation context and may be sent to your configured model provider.

<details>
<summary>Expand FAQ & Troubleshooting</summary>

- **Cannot see SJTU Accounts or `/sjtu`?** Confirm the plugin is installed in the active profile, restart DSH, and refresh the browser; on Web, run `dsh plugin --profile web exec dsh-sjtu status`.
- **No browser window opens on sign-in?** Confirm you are on a desktop session with Chrome / Edge / Chromium installed (X11 or Wayland on Linux). Specify a channel explicitly, e.g. `SJTU_BROWSER=msedge dsh web` (PowerShell: `$env:SJTU_BROWSER = 'msedge'; dsh web`).
- **Signed in on the webpage, but the panel is still waiting?** Keep the window open until redirected back to `i.sjtu.edu.cn` and finish any 2FA prompt. Timeout is 5 minutes; close the window or click **Cancel** to retry.
- **Signed in, but a course has no recordings?** Verify access directly on `v.sjtu.edu.cn`; `/sjtu status` reflects local configuration only.

</details>

## 🛠️ Development & Layout

```text
dsh-sjtu/
├── package.json       Manifest and exports (./client, ./locale/*)
├── cordis.patch.yml   DSH bundle patch entry
├── index.mjs          Plugin entry: tool/skill registration, guidance, approvals & locale sync
├── catalog.mjs        9-domain catalog, compact signatures, bilingual descriptions & op="help"
├── commands.mjs       /sjtu zero-LLM slash commands
├── client.js          DSH Web / Desktop Settings UI integration
├── accounts.html      SJTU Accounts management panel
├── accounts.mjs       Encrypted credential vault (keyring / memory / server)
├── runtime.mjs        Settings facade and shared HTTP / IO / error helpers
├── campus.mjs         Playwright jAccount sign-in and shared campus session
├── auth.mjs           Interactive CLI login flow
├── cli.mjs            Standalone CLI entry (dsh-sjtu)
├── services/          Adapters for teaching, classroom, Canvas, jCourse, Shuiyuan, mail, Pan & todo
├── locale/            zh.json (README.md) and en.json (README.en.md)
└── test/              node --test mocked test suite
```

```bash
npm ci
npm test
npm run sjtu -- status
npm pack --dry-run
```

The source is plain Node.js ESM with no build step; automated tests use mocked accounts and responses and require no live campus credentials.

<details>
<summary>Expand changelog (1.6.0 – 1.7.4)</summary>

| Version | Highlights |
| --- | --- |
| `1.7.4` | Fixed account changes during approval, concurrent credential updates and timetable caching. Improved Canvas pagination, mail sync, bilingual parameter help and Pan upload checks |
| `1.7.3` | Fixed `accounts.html` startup freeze caused by a TDZ `ReferenceError` on `state`, and added startup & live locale-switch tests |
| `1.7.2` | Added automatic bilingual localization (`locale.preference` / `SJTU_LOCALE`) across host, skills, commands, Settings UI, and detail docs |
| `1.7.1` | Switched to `compact` progressive disclosure (1 `sjtu` tool + 9 `sjtu-*` skills), added HTTP Canvas LTI session renewal and in-memory `classroomCache` |
| `1.6.0` | Initial standalone release with native jAccount unified sign-in and nine campus services |

</details>

## 🤝 License & Notice

Released under [GPL-3.0-or-later](LICENSE). See [NOTICE.md](NOTICE.md) for source attribution and a summary of major changes. This plugin is community-maintained and is not officially affiliated with Shanghai Jiao Tong University or DeepSeek.
