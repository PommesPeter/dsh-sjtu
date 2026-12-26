# dsh-sjtu configuration and development

[Back to the README](../README.en.md) · [简体中文](guide.md)

## Installation

The plugin supports DeepSeek Harness (DSH) `>=0.3.0-rc.4 <0.4.0`. For the CLI and development, use Node.js `^24.22.3 || >=26.13.1`. Desktop includes its own runtime.

### Desktop and Web

Open **Plugins → Add plugin → Install a third-party plugin**. Choose one installation source.

- [Download the release archive](https://github.com/PommesPeter/dsh-sjtu/releases/latest) and select the local `.tgz` file.
- Enter `https://github.com/PommesPeter/dsh-sjtu` or select a local checkout.
- For private repositories, the computer running DSH needs read access. Alternatively, download the archive on a device with access and transfer it to the DSH computer.

Open **Plugins → SJTU Campus Services** and check that the component is running. If the plugin page has no update button, uninstall the old plugin and install the new package. Keep your personal data in `~/.dsh-sjtu/`.

### Web CLI

Use these commands to install from the repository and start a Web profile. For Desktop, use the plugin page.

```sh
dsh plugin --profile web add github:PommesPeter/dsh-sjtu
dsh web
```

To pin a release, append `#` and a release tag to the repository name. You can also supply an absolute path to an archive or local checkout. For a custom profile, replace `web` with its name.

Enter `/sjtu` in DSH to check that the command loaded. To remove the plugin from the Web profile, run `dsh plugin --profile web remove dsh-sjtu`.

## Accounts and mail

`/sjtu status` reports whether credentials are configured locally. To verify that authorization still works, use **Settings → SJTU Accounts** to verify the service or sign in to jAccount again.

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
