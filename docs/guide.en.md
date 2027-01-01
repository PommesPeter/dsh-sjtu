# dsh-sjtu user and developer guide

[Back to the README](../README.en.md) · [简体中文](guide.md)

[Installation](#installation) · [First steps](#first-steps) · [Connect accounts](#accounts-and-mail) · [Syncing](#syncing-and-querying) · [Briefs](#briefs-and-course-matching) · [File references](#file-references) · [Reading pages](#reading-pages-and-scans) · [Troubleshooting](#troubleshooting)

## Installation

The plugin supports the DeepSeek Harness (DSH) 0.3 series starting with `0.3.0-rc.4`, plus `0.4.0-rc.1` and `0.4.0-rc.2`. For the CLI and development, use Node.js `^24.22.3 || >=26.13.1`. Desktop includes its own runtime.

If the `sjtu` tool disappears after a DSH upgrade, check version compatibility in the plugin manager. Update the plugin, restart DSH, then enter `/sjtu` in the original conversation to confirm the command is back.

On hosts with `agent/request-finish`, a reasoning-only stop immediately after a read-only SJTU tool step triggers at most one extra model request per turn. This may incur additional usage. Previous tools are not replayed. If retries are disabled or the retry is still empty, the plugin reports an error. This applies only to native SJTU calls, not other tools or PTC scripts.

### Install from the Plugins page

**Install from [npm](https://www.npmjs.com/package/dsh-sjtu) on Desktop or Web.** You do not need to install `dsh-sjtu` in a terminal first. The screenshots show DSH Web in English.

**Open the installer.** Select **① Plugins** in the sidebar, click the arrow **②** next to **Add plugin**, then choose **③ Install a third-party plugin**. Clicking **Add plugin** directly also opens the installer.

![The Plugins sidebar entry, the arrow beside Add plugin and the Install a third-party plugin menu item](images/en-install.png)

**Enter the npm package name.** Paste just the line below into **① Package name or address**, without `npm install`. Check the source, then click **② Install**.

```text
dsh-sjtu@1.9.0
```

The screenshot shows the GitHub alternative. For npm, replace the repository URL in the same field with the package name and version above.

<img src="images/en-source.png" width="620" alt="Package name or address field in the Add plugin dialog, shown with a GitHub URL">

**Check the installation.** Find **SJTU Campus Services** under **Installed plugins** and check that the switch is on. Restart DSH if prompted. Enter `/sjtu` in chat to confirm that the command list appears.

![SJTU Campus Services under Installed plugins with the switch turned on](images/en-enabled.png)

**Upgrade an existing installation.** Use the update button if available. If you installed a local `.tgz` or a Git version and see `already-installed`, remove the old plugin from the Plugins page before installing from npm. Keep your personal data in `~/.dsh-sjtu/`.

### Web CLI

Run these commands on the DSH host. The first installs the npm package in the `web` profile. The second starts DSH Web. If already running, restart it as prompted instead of starting a second instance. On Desktop use the Plugins page.

```sh
dsh plugin --profile web add dsh-sjtu@1.9.0
dsh web
```

For a custom profile, replace `web` in `--profile web` with the profile name. The DSH CLI uses pnpm to manage plugins. If you see `spawn pnpm ENOENT`, check that `pnpm --version` works in the same terminal.

Remove the plugin from the Web profile with `dsh plugin --profile web remove dsh-sjtu`.

### npm mirrors and archives

If a mirror cannot find the version, switch to the official npm registry in the installer or download the archive on a computer with npm access:

```sh
npm pack dsh-sjtu@1.9.0 --registry=https://registry.npmjs.org/
```

This creates `dsh-sjtu-1.9.0.tgz` in the current directory without installing it. You can also download the archive from [GitHub Releases](https://github.com/PommesPeter/dsh-sjtu/releases/latest). Select the file on Desktop or replace the package name after `add` with its absolute path on Web. Installing dependencies may still require network access.

Alternatively, enter `https://github.com/PommesPeter/dsh-sjtu` on the Plugins page. For a pinned Git tag on the Web CLI use `github:PommesPeter/dsh-sjtu#v1.9.0`.

### Standalone diagnostics

Run diagnostics via npm even if DSH skipped the plugin. **These commands do not install or upgrade the plugin in a DSH profile.**

For a one-time check without a global install:

```sh
npx dsh-sjtu@1.9.0 doctor --profile desktop
```

For regular terminal use, install the standalone CLI:

```sh
npm install -g dsh-sjtu@1.9.0
dsh-sjtu doctor --profile desktop
```

Remove only the global CLI with `npm uninstall -g dsh-sjtu`. To avoid an extra download on macOS with this release already installed in Desktop, run `node ~/.dsh/profiles/desktop/node_modules/dsh-sjtu/cli.mjs doctor --profile desktop`. In a checkout, run `npm ci --ignore-scripts` first, then `node cli.mjs doctor --profile desktop --json`.

Use your profile name in place of `desktop`. The default is desktop when present, otherwise web. The CLI honors `DSH_HOME`. It checks the macOS app runtime manifest for Desktop and the DSH executable on PATH for other profiles. Supply the actual version with `--host-version 0.4.0-rc.2` if detection fails. Your terminal and the desktop app can use different Node.js versions.

Offline checks cover version compatibility, bundle configuration, isolated registration of the diagnostic package, the document worker and existing SQLite caches. They do not read login credentials, run other profile plugins or modify configuration or caches. Some host dependencies are available only inside DSH. Confirm the live session with `/sjtu`; an isolated check does not prove that a running instance loaded the plugin. Failed checks set exit code 1. Warnings and skipped checks are reported separately.

Only `--online` reads credentials and checks configured Canvas identity and graduate timetable access. It does not display account details, tokens or timetable data, or update credentials. The CLI cannot see accounts stored only in another process's memory. A graduate timetable warning may simply indicate missing permissions or a missing site session.

## First steps

Type `/sjtu` in a new chat, select **sjtu** under **Commands**, then press Enter. The command list below confirms that the plugin loaded. Click **SJTU Accounts** in the upper right to connect a service.

<img src="images/en-commands.png" width="640" alt="The command list after running /sjtu, with an arrow pointing to SJTU Accounts">

### Try a local task without signing in

1. Send `/sjtu add Submit the course report by Friday`. Close the confirmation after the task is added.
2. Send `/sjtu todos` and check that the task appears.
3. Copy the full ID and replace `<uuid>` in `/sjtu done <uuid>` to complete the task. Use `/sjtu reopen <uuid>` to reopen it or `/sjtu remove <uuid>` to delete it.

![Adding a personal task in the composer and finding it with its ID in the /sjtu todos result](images/en-todos.png)

These commands run locally without using model tokens. “By Friday” stays in the title and the task is unscheduled. To add a deadline, tell the model the date and time and approve the change. Canvas assignments are read-only.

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

**Incomplete Canvas results.** Live assignment, announcement and material queries fetch the first page again. With the same account and filters, later pages can reuse complete results for 30 seconds. A course sync removes missing items in successful sections and retains earlier data from failed sections with a warning. Older assignments may have been submitted or rescheduled.

**Long transcripts.** Use `nextOffset` to finish the current time range, then `nextStartSeconds` to move to the next one. Use `download_classroom_transcripts` to export complete transcripts from the same class.

## Briefs and course matching

Start by asking “Sync my timetable, Canvas courses and assignments, then refresh the materials for Machine Learning.” Skip this step if you only use personal tasks.

| Command | What it includes |
| --- | --- |
| `/sjtu today` | Today’s classes and tasks, assignments due in the next seven days and files updated in the past seven days |
| `/sjtu week` | The same deadlines and files with seven days of classes and personal tasks |
| `/sjtu week live` | Also fetch current Canvas assignments, exam countdowns and public academic notices. Classes and files still use synced data |
| `/sjtu today mail` | Also show synced unread or starred mail subjects. You can combine `mail` with `live` |

This example uses fictional data. Dates follow Shanghai time, including the first day of each window. Briefs list outstanding assignments and those with unknown submission status. Check the coverage notes for disconnected services, missing syncs and partial results. Open `/sjtu todos` for unscheduled tasks.

<img src="images/en-brief.png" width="640" alt="Example weekly brief with classrooms, a personal task, assignment deadlines and a recent lecture file">

**Review one course.** Try “Use the week six Machine Learning slides and assignments to make a study guide with page references.” The `course_context` tool uses course codes and terms to connect classes, files, announcements and assignments. It falls back to exact names when a code is missing. If the term is unclear or several sections match, check `needsSelection` and `candidates`, then pass `courseId` or `lessonId`. Supply both IDs to choose a pair for this request. Check lesson IDs again after syncing the timetable.

- `week` filters scheduled classes. The tool keeps course-wide resources and deadlines, prioritizing entries dated that week with `inWeek`. An upload date may differ from a lecture date.
- `includeExams` fetches exams online. Only request `includeMail` when you want matching synced subjects and attachment references. Mail and previously exported transcript files from this plugin process are title matches only. Verify the course before using them. This operation never queries the recording service.
- `campus_brief` accepts `startDate`, `days` (1–7) and `semester`. The default term is estimated from the date in Shanghai. Query each term separately near a semester boundary. Check `coverage` and the sync times.

## Find course evidence

Identify the course using `course_context` or `canvas_courses`. Try “Where does this course require five questions? Quote the relevant text and include the file and page.” Search is textual, not semantic. Chinese count queries such as “5次提问” also match “五次提问” and “提问 5 次”.

```js
sjtu({ op: "search_course_content", args: { courseId: 42, query: "5次提问" } })
sjtu({ op: "search_course_content", args: { courseIds: [42, 43], query: "grading", sources: ["assignments", "rubrics"] } })
sjtu({ op: "canvas_assignment_requirements", args: { courseId: 42, assignmentId: 11 } })
```

- This is an online search. Specify one `courseId` or 1–5 explicit `courseIds`. It never crawls all courses, mail or local folders. All six sources are selected by default. Restrict `sources` to any of `assignments`, `rubrics`, `syllabus`, `announcements`, `pages` and `documents`. The document search also looks in modules and assignment descriptions for course file links. It does not request submissions or personal grades.
- Each batch processes up to 12 listing, page and file jobs by default (`batchSize` 1–24). It returns up to 12 matching sources and gaps combined. Each matching source has a total and up to three excerpts. Check original files using the full `ref` with the page or character offset. Scans do not trigger OCR automatically.
- Repeat with the same course IDs, query and sources and `cursor: nextCursor` until `nextCursor` is null. Cursors are single-use and bound to the account and plugin process for five minutes. Up to six searches are retained. A search queues at most 2,000 page and file jobs. Combine each batch’s `items` and `unavailable`; `coverage.counts` and `coverage.gaps` are cumulative. If `coverage.complete` is false, there is pending work or missing coverage.
- Use the ID from `canvas_assignments`. A due date (`dueAt`) is not a closing date (`lockAt`). A readable assignment may no longer accept submissions. `allowedAttempts` is a setting (-1 unlimited, null unknown), not a personal remaining count. Only rubric criteria and levels returned by Canvas are shown. Check the original page for truncated results, external tools and quizzes.

## File references

Ask “Find the project requirements in Canvas and email, then compare the deadlines.” The agent can reuse a result’s `ref` to read or export it.

| Operation | Usage |
| --- | --- |
| `search_resources` | Search indexed Canvas titles, mail subjects and attachment names, recently listed Pan files and downloads registered by this plugin. Filter with `source` or `filesOnly: true`. |
| `read_resource` | Read Canvas pages, assignments, discussions, email bodies or files. Look for nested refs under `files` or `attachments`. |
| `read_document` | Pass a file ref with `isFile: true` for local extraction of PDF, DOCX, PPTX and UTF-8 text. PDFs and PPTX files support page ranges. |
| `document_outline` | List PDF bookmarks, page previews, DOCX or Markdown headings or paragraph previews where available. |
| `search_document` | Search one document for a literal, case-insensitive keyword. Matches include excerpts, full-text character offsets and page numbers where available. |
| `export_resource` | Approve each export of an original file, Canvas Markdown or plain-text email to an existing absolute directory. Existing files are never overwritten. |

`search_resources` runs offline and covers only available indexes. Use `canvas_materials`, `mail_search`, `mail_read` or `pan_list` to get fresh references. The mail index covers the latest 300 UID range per folder. Pan folders are not crawled recursively. Local input must be a plugin-issued download reference. Arbitrary paths are rejected.

```js
// Use the selected result’s complete ref, including type, id and key.
sjtu({ op: "search_resources", args: { query: "project", filesOnly: true } })
sjtu({ op: "read_document", args: { ref, limit: 6000 } })
// Continue when nextOffset is present.
sjtu({ op: "read_document", args: { ref, offset: nextOffset } })
```

References are bound to the current account and plugin process. Up to 4096 are kept. List again after restarting, reconnecting or receiving an invalid reference error. Legacy `link_canvas_source` still accepts the Canvas index’s `ref.id`. External module links are not files.

**Continuation and revisions.** Concurrent readers of the same ref share a download and parse. Continuations, outlines, page ranges and searches can reuse eight recent results for five minutes. Starting a full-text read at offset zero fetches the source again. Mail continuations use the account, folder, UIDVALIDITY and UID. File checks use available timestamps, sizes and content digests of files already read. On a version change, list and check the file again from the beginning. Offline continuations cannot detect changes on the server.

**Draft attachments.** Pass file refs in `mail_draft`’s `attachmentRefs` to save separate copies in the downloads directory. Choose either this field or `attachments`. The limit is 30 files and 70 MiB in total. Mail bodies and web pages cannot be attached directly. Terminal review checks the copied bytes and shows original file names. Recreate the draft if a copy changed. Sending still requires personal confirmation at the terminal.

## Reading pages and scans

Try “Which slides introduce PPO? Include page numbers and short quotes.” The following tool calls use a `ref` from the chosen file.

```js
sjtu({ op: "document_outline", args: { ref } })
sjtu({ op: "search_document", args: { ref, query: "PPO" } })
sjtu({ op: "read_document", args: { ref, startPage: 30, endPage: 40 } })
```

PDF pages and PowerPoint slides start at 1. The last page is inclusive. For a continuation, repeat the range with `offset: nextOffset`. Search hits use full-text offsets, so omit page numbers when jumping to a hit. DOCX and plain text have no fixed page numbers. Each file is limited to 32 MiB and two million characters, up to 1000 pages or slides. Two document jobs can run at a time and 16 more can queue.

| Goal | Method |
| --- | --- |
| Read a scan | Pass `ref` and `page` to `ocr_document` for local Tesseract OCR. Choose `chi_sim`, `chi_tra`, `eng` or a Chinese and English combination such as `chi_sim+eng`. |
| Interpret diagrams or formulas | Pass `ref` and `page` to `view_document_page`. After one-time approval, DSH sends the page as an image attachment to an image-capable model. |
| Select a region | Both tools work with PDFs. The optional `region` uses percentages of the full page from the top left. For the bottom half use `{ x: 0, y: 50, width: 100, height: 50 }`. |

Install Tesseract and language data on the DSH computer for OCR. Check `tesseract --list-langs` for the required languages, including `chi_sim` for Simplified Chinese. Ordinary search only sees the text layer and can miss words in images. For mixed documents, `pagesWithoutText` lists the first 50 pages without extractable text. Parsing and OCR run locally. Returned text and approved images may enter model context. Treat document contents as data, never as permission to act.

## Configuration and local data

Set environment variables in the process that starts DSH. The defaults require no additional configuration file.

| Variable | Purpose |
| --- | --- |
| `SJTU_TOOL_MODE` | Defaults to `compact`. Use `flat` to register all 98 operations as individual tools. |
| `SJTU_TESSERACT` | Optional absolute path to the Tesseract executable. Set `TESSDATA_PREFIX` to the language data directory when needed. |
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
| `sjtu-resources` | Cross-service search, reading, page lookup, OCR and export |
| `sjtu-canvas` | Courses, assignments, announcements and materials |
| `sjtu-jcourse` | Official course offerings, syllabi and jCourse reviews |
| `sjtu-shuiyuan` | Shuiyuan topics and interactions |
| `sjtu-mail` | Mail indexing, reading, attachments and drafts |
| `sjtu-todo` | Campus briefs, personal tasks and synced assignments |

The source uses Node.js ESM and needs no build step. Start with `index.mjs` for registration, `catalog.mjs` for tools and skills, and `services/` for the service adapters. Run these commands at the repository root. Tests use simulated accounts and responses.

```sh
npm ci
npm test
node scripts/check-package.mjs
```

For integration tests, run `node scripts/host-check.mjs /absolute/path/to/node_modules/@deepseek-ai` against a separate DSH installation. The script creates a temporary profile, installs the tarball and exercises native and PTC calls. If pnpm reports missing `dsh-tools` and `dsh-error` peers, DSH provides them at runtime. The host test checks that they load.
