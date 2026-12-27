# dsh-sjtu user and developer guide

[Back to the README](../README.en.md) · [简体中文](guide.md)

[Installation](#installation) · [First steps](#first-steps) · [Connect accounts](#accounts-and-mail) · [Syncing](#syncing-and-querying) · [File references](#file-references) · [Troubleshooting](#troubleshooting)

## Installation

The plugin supports DeepSeek Harness (DSH) `>=0.3.0-rc.4 <0.4.0`. For the CLI and development, use Node.js `^24.22.3 || >=26.13.1`. Desktop includes its own runtime.

### Install from the Plugins page

The screenshots show DSH Web in English. The file picker may look different on Desktop.

**Open the installer.** Select **① Plugins** in the sidebar, click the arrow **②** next to **Add plugin**, then choose **③ Install a third-party plugin**. Clicking **Add plugin** directly also opens the installer.

![The Plugins sidebar entry, the arrow beside Add plugin and the Install a third-party plugin menu item](images/en-install.png)

**Choose a source.** Paste the repository URL below into **① Package name or address**. Check that you trust the source, then click **② Install**.

```text
https://github.com/PommesPeter/dsh-sjtu
```

<img src="images/en-source.png" width="620" alt="The Add plugin dialog with the repository URL entered and the Install button highlighted">

If the DSH computer cannot access the repository, [download the release archive](https://github.com/PommesPeter/dsh-sjtu/releases/latest) on a device that has access and transfer the `.tgz` file to the DSH computer. Select the local archive on Desktop or use the Web CLI below.

**Check the installation.** Scroll down to **Installed plugins** and find **SJTU Campus Services**. The switch on the right should be on. Click the plugin name to check that the component is running.

![SJTU Campus Services under Installed plugins with the switch turned on](images/en-enabled.png)

When upgrading, if there is no update button, uninstall the old plugin and install the new package. Keep your personal data in `~/.dsh-sjtu/`.

### Web CLI

Use these commands to install from the repository and start a Web profile. For Desktop, use the plugin page.

```sh
dsh plugin --profile web add github:PommesPeter/dsh-sjtu
dsh web
```

To pin a release, append `#` and a release tag to the repository name. You can also supply an absolute path to an archive or local checkout. For a custom profile, replace `web` with its name.

To remove the plugin from the Web profile, run `dsh plugin --profile web remove dsh-sjtu`.

## First steps

Type `/sjtu` in a new chat, select **sjtu** under **Commands**, then press Enter. The command list below confirms that the plugin loaded. Click **SJTU Accounts** in the upper right to connect a service.

<img src="images/en-commands.png" width="640" alt="The command list after running /sjtu, with an arrow pointing to SJTU Accounts">

### Try a local task without signing in

1. Send `/sjtu add Submit the course report by Friday`. Close the confirmation after the task is added.
2. Send `/sjtu todos` and check that the task appears.
3. To remove the example, copy the full ID on the right and replace `<uuid>` in `/sjtu remove <uuid>` with it.

![Adding a personal task in the composer and finding it with its ID in the /sjtu todos result](images/en-todos.png)

These commands run locally without using model tokens. “By Friday” is part of the title and does not schedule a reminder.

## Accounts and mail

Enter `/sjtu login` or open **Settings → SJTU Accounts**. Connect only the services you need. Enter passwords and tokens on the sign-in page or in the account panel. Keep them out of chat.

![The SJTU Accounts settings panel with A marking Campus Sign-In and B marking Connect for Canvas](images/en-accounts.png)

### A · Campus Sign-In

For timetables, grades, lecture recordings or SJTU Pan, click **Sign in** next to **Campus Sign-In**. Complete jAccount sign-in and any second-factor verification in the university window. When the window closes automatically, check that the panel shows **Connected**.

### B · Connect Canvas

Assignments and course files require a separate Canvas connection. Click **Connect** beside **Canvas** to open the form.

1. Click **Open Canvas Settings** and create an access token under **Approved Integrations** in your profile.
2. Copy the token and paste it into **Access Token** in the SJTU Accounts panel.
3. Click **Verify & Connect**. Once connected, try asking “Find a PDF lecture on Canvas and tell me its filename and three key points.”

<img src="images/en-canvas.png" width="654" alt="The Canvas settings link, access token field and Verify & Connect button numbered in order">

`/sjtu status` reports whether credentials are configured locally. To check that authorization still works, verify the service in the panel or sign in to jAccount again.

### Manage accounts from the CLI

For a Web profile, run these commands in an interactive terminal on the host computer.

```sh
dsh plugin --profile web exec dsh-sjtu status
dsh plugin --profile web exec dsh-sjtu login
```

- Add `campus`, `canvas`, `jcourse`, `shuiyuan` or `mail` after `login` to connect a specific service. Shuiyuan defaults to read-only access. To reply, message or like posts, authorize again with `login shuiyuan --write`.
- `logout canvas` clears the stored Canvas token and associated classroom session. Omitting the service clears all bindings in the selected credential store. To revoke access at the source, visit the service’s website.

### Sending mail

Ask for an email draft in chat. After reviewing the text, run the following command on the computer where the Web profile has the plugin installed. Replace `DRAFT_ID` with the ID returned in chat.

```sh
dsh plugin --profile web exec dsh-sjtu send DRAFT_ID
```

Review the sender, recipients, subject, body and attachments in the terminal. Enter the one-time confirmation code only when you are ready to send. Create a new draft if you switch senders. If delivery is uncertain, check your mailbox before retrying.

Attachments and Pan uploads must be regular files in the plugin’s download directory. A draft can include up to 30 files totaling 70 MiB. A single Pan upload can be up to 512 MiB.

## Syncing and querying

| Data | When to refresh |
| --- | --- |
| Timetable | Run `sync_schedule` after schedule changes. Use `query_schedule` for dates in Shanghai time. For live data, use `online_schedule` or `graduate_schedule`. |
| Canvas | Use `refresh_canvas_courses` when enrollment changes and `refresh_canvas_course` for one course’s materials. To update assignments and tasks, use `refresh_assignments`. |
| Recordings | Find a class and a recording with `classroom_courses` and `classroom_videos`. Read a time range with `classroom_transcript`. |
| Mail | `mail_sync` indexes headers in each folder’s latest 300-UID window, then adds up to 30 previews. Pass `online: true` to `mail_search` for history, full text or current results. |

**Missing or shifted classes.** Set `semesterStart` to a date in the first teaching week. The plugin uses that week’s Monday and saves the correction per account, semester and source. Pass `resetSemesterStart: true` to restore automatic inference. If `coverage.complete` is `false`, read `coverage.warnings` and check the live timetable for practical classes and irregular weeks.

**Incomplete Canvas results.** Cross-course assignment and announcement queries fetch the first page live. With the same account and filters, later pages can reuse results for 30 seconds. Check sync warnings if some courses fail. Older assignments in your task list may have been submitted or rescheduled.

**Long transcripts.** Use `nextOffset` to finish the current time range, then `nextStartSeconds` to move to the next one. Use `download_classroom_transcripts` to export complete transcripts from the same class.

## File references

Ask “Find the project requirements in Canvas and email, then compare the deadlines.” The agent can reuse a result’s `ref` to read or export it.

| Operation | Usage |
| --- | --- |
| `search_resources` | Search indexed Canvas titles, mail subjects and attachment names, recently listed Pan files and downloads registered by this plugin. Filter with `source` or `filesOnly: true`. |
| `read_resource` | Read Canvas pages, assignments, discussions, email bodies or files. Look for nested refs under `files` or `attachments`. |
| `read_document` | Pass a file ref with `isFile: true` for local extraction of PDF, DOCX, PPTX and UTF-8 text. |
| `export_resource` | Approve each export of an original file, Canvas Markdown or plain-text email to an existing absolute directory. Existing files are never overwritten. |

Search runs offline and covers only available indexes. Use `canvas_materials`, `mail_search`, `mail_read` or `pan_list` to get fresh references. The mail index covers the latest 300 UID range per folder. Pan folders are not crawled recursively. Local input must be a plugin-issued download reference. Arbitrary paths are rejected.

```js
// Use the selected result’s complete ref, including type, id and key.
sjtu({ op: "search_resources", args: { query: "project", filesOnly: true } })
sjtu({ op: "read_document", args: { ref, limit: 6000 } })
// Continue when nextOffset is present.
sjtu({ op: "read_document", args: { ref, offset: nextOffset } })
```

References are bound to the current account and plugin process. Up to 4096 are kept. List again after restarting, reconnecting or receiving an invalid reference error. Legacy `link_canvas_source` still accepts the Canvas index’s `ref.id`. External module links are not files.

**Continuation and privacy.** Up to eight parsed results are reused for five minutes. Starting at offset zero fetches the source again. Limits are 32 MiB and two million characters per document, with up to 1000 PDF pages or slides. Only text is extracted. There is no OCR or external document upload. The model may receive extracted text.

**Draft attachments.** Pass file refs in `mail_draft`’s `attachmentRefs` to save separate copies in the downloads directory. Choose either this field or `attachments`. The limit is 30 files and 70 MiB in total. Mail bodies and web pages cannot be attached directly. Drafts and copies remain on disk. Sending still requires your personal confirmation at the terminal.

## Configuration and local data

Set environment variables in the process that starts DSH. The defaults require no additional configuration file.

| Variable | Purpose |
| --- | --- |
| `SJTU_TOOL_MODE` | Defaults to `compact`. Use `flat` to register all 89 operations as individual tools. |
| `SJTU_LOCALE` | Follows the DSH language by default. Override with `zh` or `en`. |
| `SJTU_BROWSER` | Automatically detects a sign-in browser. Set a channel such as `chrome` or `msedge`. |
| `SJTU_WEB_STORE` | Credential backend. Defaults to `keyring`. Other options are `memory` and `server`. |
| `SJTU_VAULT_KEY` | Required for `server`. Supply a Base64-encoded 32-byte random key through a secure channel. |

### Credential storage

- **keyring** stores the master key in the OS keychain and encrypts `~/.dsh-sjtu/accounts.bin` with AES-256-GCM. It requires macOS Keychain, Windows Credential Manager or Linux Secret Service.
- **memory** keeps credentials in the current process. Reconnect after a restart. A separate CLI cannot read this store, so choose a persistent backend to send drafts from a terminal.
- **server** stores encrypted credentials in `~/.dsh-sjtu/web/accounts.bin`. To share credentials, the Web host and CLI need the same OS user, data directory and key.

A deployment can supply `SJTU_CANVAS_TOKEN`, `SJTU_JCOURSE_KEY` or `SJTU_CAMPUS_JAR` per service. Set `SJTU_MAIL_USER` and `SJTU_MAIL_PASSWORD` together. Shuiyuan needs both `SJTU_SHUIYUAN_CLIENT_ID` and `SJTU_SHUIYUAN_KEY`. If only one variable in a pair is set, the plugin will not fill the missing value from the vault.

### Data directory

The files below are stored in plaintext under `~/.dsh-sjtu/`. Use separate OS accounts on shared computers.

| Path | Contents and scope |
| --- | --- |
| `canvas.sqlite`, `timetable.sqlite` | Course, assignment and timetable caches, separated by account |
| `todos.sqlite` | Personal tasks for the local OS user |
| `downloads/` | Downloaded files and default exports |
| `drafts/` | Email drafts. Drafts created with a connected mailbox record the sender and cannot be sent from a different account. |

Disconnecting a service leaves these files in place. The mail index, classroom cache and short-lived pagination snapshots live in memory.

## Troubleshooting

**No sign-in window appears.** Check for Chrome or Edge on the computer running DSH. Linux also supports system Chromium and requires an X11 or Wayland desktop. A headless remote server cannot open a window on a visitor’s computer.

**The panel is still waiting after sign-in.** Finish any second-factor challenge and keep the window open until it returns to `i.sjtu.edu.cn`. If it takes more than five minutes, cancel and sign in again.

**A course is missing or the list is empty.** `classroom_courses` lists only courses for the term marked as current by SJTU Video. If no term is marked, the plugin matches today’s date in Shanghai against each term’s start and end dates, inclusive. It returns an empty list if no term matches and reports an error if several match.

**A course has no recordings.** Check your access on [SJTU Video](https://v.sjtu.edu.cn/). With Canvas connected, the plugin can use it to renew the classroom session. Switching or disconnecting Canvas clears the linked session.

## Development

The default mode registers one `sjtu` tool and supplies instructions through ten domain skills. These examples show tool calls for an agent. In chat, use natural language or `/sjtu` commands.

```js
sjtu({ op: "help", args: { domain: "canvas" } })
sjtu({ op: "help", args: { op: "query_assignments" } })
sjtu({ op: "query_assignments", args: { completed: false, limit: 10 } })
```

| Skill | Scope |
| --- | --- |
| `sjtu-curriculum` | Academic notices, timetables and exams |
| `sjtu-academics` | Grades, GPA, rankings, degree progress and programs |
| `sjtu-classroom` | Recordings and transcripts |
| `sjtu-pan` | Pan directories and file transfers |
| `sjtu-resources` | Cross-service search, reading and export |
| `sjtu-canvas` | Courses, assignments, announcements and materials |
| `sjtu-jcourse` | Official course offerings, syllabi and jCourse reviews |
| `sjtu-shuiyuan` | Shuiyuan topics and interactions |
| `sjtu-mail` | Mail indexing, reading, attachments and drafts |
| `sjtu-todo` | Personal tasks and cached assignments |

The source uses Node.js ESM and needs no build step. Start with `index.mjs` for registration, `catalog.mjs` for tools and skills, and `services/` for the service adapters. Run these commands at the repository root. Tests use simulated accounts and responses.

```sh
npm ci
npm test
npm pack --dry-run
```
