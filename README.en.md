# dsh-sjtu

[简体中文](https://github.com/PommesPeter/dsh-sjtu/blob/main/README.md) · [Download](https://github.com/PommesPeter/dsh-sjtu/releases/latest) · [Configuration and development](https://github.com/PommesPeter/dsh-sjtu/blob/main/docs/guide.en.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin for Shanghai Jiao Tong University. Check your timetable, track Canvas assignments and find lecture recordings in chat.

> Check next week’s timetable and Canvas assignments. Group my classrooms and deadlines by day, and flag anything I need to submit before class.

Public notices and personal tasks work without signing in. Connect only the services you need for personal data.

## Quick start

In DeepSeek Harness, open **Plugins → Add plugin → Install a third-party plugin** and paste this repository URL.

```text
https://github.com/PommesPeter/dsh-sjtu
```

You can also select a downloaded `.tgz` file. Web profiles support [CLI installation](https://github.com/PommesPeter/dsh-sjtu/blob/main/docs/guide.en.md#installation).

After installing, enter `/sjtu` in chat to list the commands. Try `/sjtu news 考试` to filter the latest page of academic notices for exams.

## Connect accounts

Enter `/sjtu login` or open **Settings → SJTU Accounts**. Enter credentials in the account panel or the university sign-in page. Keep passwords, tokens and cookies out of chat.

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

- **Compare documents.** Find the project requirements in Canvas and email attachments and compare their deadlines.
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
| `/sjtu news` | Show recent academic notices, optionally filtered by keyword |
| `/sjtu add Return library books` | Create a personal task |
| `/sjtu todos` | List personal tasks and synced Canvas assignments, optionally filtered by keyword |
| `/sjtu remove <UUID>` | Delete a personal task using its full ID |

`/sjtu todos` reads a local snapshot. For current deadlines, ask “Refresh Canvas assignments and list anything due in the next seven days that I haven’t submitted.”

## Data and permissions

- DeepSeek Harness **requests approval each time** the model writes to an online service, changes personal tasks or exports to a directory you specify. Changes on jCourse do not affect official university enrollment.
- The model **can only save email drafts**. Before sending, review the recipients, message and attachments in your [local terminal](https://github.com/PommesPeter/dsh-sjtu/blob/main/docs/guide.en.md#sending-mail) and confirm.
- Credentials are encrypted by default. Timetable and Canvas caches are separate per account. **Personal tasks, downloads and drafts** are shared within the same OS user account. Disconnecting a service leaves those files in place.
- Your model provider may receive course material, email and other tool results. Use a trusted personal instance.

## Acknowledgments

Thanks to the [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) team for the open-source plugin framework that handles tool calls, skill loading and user approvals.

Special thanks to the authors and contributors of [Dela](https://github.com/Chang-Yo/Dela) for open-sourcing their SJTU integrations. We adapted their code for campus sign-in, timetable queries, lecture recordings and other campus services.

---

[Repository](https://github.com/PommesPeter/dsh-sjtu) · [GPL-3.0-or-later](https://github.com/PommesPeter/dsh-sjtu/blob/main/LICENSE) · [Attribution](https://github.com/PommesPeter/dsh-sjtu/blob/main/NOTICE.md)

Community maintained. This project is not affiliated with Shanghai Jiao Tong University or DeepSeek.
