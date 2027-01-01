# dsh-sjtu

[简体中文](README.md) · [npm](https://www.npmjs.com/package/dsh-sjtu) · [Download](https://github.com/PommesPeter/dsh-sjtu/releases/latest) · [Illustrated guide](docs/guide.en.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin for Shanghai Jiao Tong University. Check your timetable, track Canvas assignments and find lecture recordings in chat.

> Check next week’s timetable and Canvas assignments. Group my classrooms and deadlines by day, and flag anything I need to submit before class.

Public notices and personal tasks work without signing in. Connect only the services you need for personal data.

## Quick start

### Install the plugin from npm

**Desktop:** Open **Plugins → Add plugin → Install a third-party plugin**. Paste the [npm package name and version](https://www.npmjs.com/package/dsh-sjtu) below into **Package name or address**, check the source, then click **Install**. No terminal command is required.

```text
dsh-sjtu@1.9.0
```

![Open Plugins in the sidebar and choose Install a third-party plugin from the Add plugin menu](docs/images/en-install.png)

**Web:** Run this command on the computer hosting DSH. Replace `web` with your profile name if needed.

```sh
dsh plugin --profile web add dsh-sjtu@1.9.0
```

Check that **SJTU Campus Services** is enabled and restart DSH if prompted. Enter `/sjtu` in chat. The command list confirms the plugin loaded. Try `/sjtu news 考试` without signing in. See [installation and upgrades](docs/guide.en.md#installation).

### Standalone CLI (optional)

For a one-time check, run `npx dsh-sjtu@1.9.0 doctor --profile desktop`. For regular terminal use, install the CLI globally:

```sh
npm install -g dsh-sjtu@1.9.0
dsh-sjtu doctor --profile desktop
```

A global install only adds the `dsh-sjtu` command. It does not install or upgrade the plugin in a DSH profile. See [standalone diagnostics](docs/guide.en.md#standalone-diagnostics).

### Other installation sources

If your npm mirror has not synced yet, enter `https://github.com/PommesPeter/dsh-sjtu` in **Package name or address** or select a [downloaded release archive](https://github.com/PommesPeter/dsh-sjtu/releases/latest) (`.tgz`).

If you enabled the optional [DSH plugin index](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md), open **Plugins → Discover → Add index source** and paste the address below. This project-maintained index pins installations to released Git commits.

```text
https://raw.githubusercontent.com/PommesPeter/dsh-sjtu/main/market.json
```

## Connect accounts

Enter `/sjtu login` or open **Settings → SJTU Accounts** and follow the [illustrated account setup](docs/guide.en.md#accounts-and-mail). Enter credentials in the account panel or the university sign-in page. Keep passwords, tokens and cookies out of chat.

| What you want to do | What to connect |
| --- | --- |
| Check classes, exams, grades, degree requirements and official syllabi | Campus Sign-In (jAccount) |
| Watch recordings, read transcripts or use SJTU Pan | The same jAccount |
| Check assignments and announcements, search or download course materials | [Canvas personal access token](https://oc.sjtu.edu.cn/profile/settings) |
| Find course reviews, instructors and enrollment records | [jCourse API key](https://course.sjtu.plus/api-key) |
| Search, read or export forum posts | Shuiyuan authorization, read-only by default |
| Read mail, save attachments or draft a reply | SJTU email address and password |

Campus Sign-In opens a browser on the computer running DeepSeek Harness. The window closes automatically after university verification. Some university pages require the campus network or VPN.

## Example prompts

- **Trace a requirement.** Where does this course mention “five questions”? Search assignments, rubrics, announcements and slides. Quote the source, cite pages and list unread files.
- **Check submission rules.** What formats can I submit? Show the grading rubric and distinguish the due date from the closing date.
- **Compare documents.** Find the project requirements in Canvas and email attachments and compare their deadlines.
- **Find the right slides.** Which pages explain PPO? Cite the page for each formula and explain it in plain language.
- **Prepare for class.** Collect my week six Machine Learning schedule, files, announcements and outstanding assignments. Let me choose if multiple sections match.
- **Timetable.** Which classes next Tuesday are only ten minutes apart? Show me both classrooms side by side.
- **Review a lecture.** Find last week’s Data Structures recording. Summarize minutes 15–30 and include a timestamp for each point.
- **Choose a course.** Compare the Data Structures syllabus with the last two years of jCourse reviews. Separate grading requirements from student feedback.
- **Catch up on email.** Find this week’s emails from Academic Affairs, list the items that need a response and draft a reply.

## Commands

Commands you enter directly in chat run without a model call.

| Command | Purpose |
| --- | --- |
| `/sjtu` | Show help |
| `/sjtu login` | Open account settings |
| `/sjtu status` | List configured services |
| `/sjtu today` | Show today’s classes and tasks, assignments due within seven days and recent files |
| `/sjtu week` | Show the seven days starting today |
| `/sjtu news` | Show recent academic notices, optionally filtered by keyword |
| `/sjtu add Return library books` | Create a personal task |
| `/sjtu todos` | List personal tasks and synced Canvas assignments, optionally filtered by keyword |
| `/sjtu done <UUID>` | Complete a personal task. Use `/sjtu reopen <UUID>` to reopen it |
| `/sjtu remove <UUID>` | Delete a personal task using its full ID |

Briefs use Shanghai time and synced data by default. Enter `/sjtu week live` for current Canvas deadlines, exams and academic notices. Append `mail` to include synced unread or starred subjects. See [Briefs and course matching](docs/guide.en.md#briefs-and-course-matching).

## Data and permissions

- DeepSeek Harness **requests approval each time** the model writes to an online service, changes personal tasks or exports to a directory you specify. Changes on jCourse do not affect official university enrollment.
- The model **can only save email drafts**. Before sending, review the recipients, message and attachments in your [local terminal](docs/guide.en.md#sending-mail) and confirm.
- Documents are parsed locally. Scanned PDFs can use a local Tesseract installation. Sharing a page or crop with a vision model requires your approval each time. See [Reading pages and scans](docs/guide.en.md#reading-pages-and-scans).
- Credentials are encrypted by default. Timetable and Canvas caches are separate per account. **Personal tasks, downloads and drafts** are shared within the same OS user account. Disconnecting a service leaves those files in place.
- Your model provider may receive course material, email and other tool results. Use a trusted personal instance.

## Acknowledgments

Thanks to the [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) team for the open-source plugin framework that handles tool calls, skill loading and user approvals.

Special thanks to the authors and contributors of [Dela](https://github.com/Chang-Yo/Dela) for open-sourcing their SJTU integrations. We adapted their code for campus sign-in, timetable queries, lecture recordings and other campus services.

---

[Repository](https://github.com/PommesPeter/dsh-sjtu) · [GPL-3.0-or-later](https://github.com/PommesPeter/dsh-sjtu/blob/main/LICENSE)

Community maintained. This project is not affiliated with Shanghai Jiao Tong University or DeepSeek.
