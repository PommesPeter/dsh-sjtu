# dsh-sjtu 配置与开发指南

[返回首页](../README.md) · [English](guide.en.md)

## 安装

插件支持 DeepSeek Harness（DSH）`>=0.3.0-rc.4 <0.4.0`。命令行和开发环境需要 Node.js `^24.22.3 || >=26.13.1`。桌面版使用自带的运行时。

### Desktop 与 Web 插件页

打开 **插件 → 添加插件 → 安装第三方插件**。选择一种安装来源即可。

- [下载发布包](https://github.com/PommesPeter/dsh-sjtu/releases/latest)，选择本机的 `.tgz` 文件。
- 输入 `https://github.com/PommesPeter/dsh-sjtu`，或选择本地仓库目录。
- 如果仓库需要访问权限，运行 DSH 的电脑必须能够读取它。也可以在有权限的设备上下载发布包，再传到运行 DSH 的电脑。

在 **插件 → 上海交大校园服务** 确认组件正在运行。升级时，如果插件页没有更新按钮，可先卸载旧插件再安装新包。保留 `~/.dsh-sjtu/` 下的个人数据。

### Web 命令行

如果使用 Web 配置，以下命令从仓库安装并启动 DSH。桌面版请使用插件页。

```sh
dsh plugin --profile web add github:PommesPeter/dsh-sjtu
dsh web
```

如需复现特定版本，可在仓库名后加 `#` 和发布标签。也可以把安装来源换成下载包或本地仓库的绝对路径。使用自定义配置时，将命令中的 `web` 换成对应名称。

在 DSH 中输入 `/sjtu` 检查命令是否加载。卸载 Web 配置中的插件时运行 `dsh plugin --profile web remove dsh-sjtu`。

## 账号与邮件

`/sjtu status` 反映本机是否配置了凭据。要确认授权仍有效，请在 **设置 → 交大账号** 验证对应服务，或重新进行校园统一登录。

在 Web 配置中，可以通过本机交互终端管理账号。

```sh
dsh plugin --profile web exec dsh-sjtu status
dsh plugin --profile web exec dsh-sjtu login
```

- 在 `login` 后指定 `campus`、`canvas`、`jcourse`、`shuiyuan` 或 `mail` 可直接进入对应流程。水源默认为只读。需要回复、私信或点赞时，使用 `login shuiyuan --write` 重新授权。
- `logout canvas` 仅清除本机保存的 Canvas 凭据和关联课堂会话。省略服务名会清除当前凭据库中的全部绑定。要撤销站点授权，请到对应网站操作。

### 发送邮件

在对话中要求准备邮件草稿。检查正文后，在已安装插件的 Web 配置所在电脑上运行下面的命令，将 `DRAFT_ID` 换成返回的草稿编号。

```sh
dsh plugin --profile web exec dsh-sjtu send DRAFT_ID
```

核对终端显示的发件人、收件人、主题、正文和附件，再按提示输入本次确认码。使用另一个发件人时，请重新创建草稿。如果发送结果不明，先登录邮箱核实投递情况，避免重复发送。

附件和云盘上传只接受插件下载目录中的普通文件。邮件附件最多 30 个，合计不超过 70 MiB。云盘单文件上传上限为 512 MiB。

## 同步与查询

| 数据 | 何时需要刷新 |
| --- | --- |
| 课表 | 调课后运行 `sync_schedule`。按上海日期查询用 `query_schedule`，查实时数据用 `online_schedule` 或 `graduate_schedule`。 |
| Canvas | 课程变动后用 `refresh_canvas_courses`，按课更新资料用 `refresh_canvas_course`。更新作业和待办只需 `refresh_assignments`。 |
| 课堂回放 | 先查 `classroom_courses` 和 `classroom_videos`。按时段读文稿用 `classroom_transcript`。 |
| 邮件 | `mail_sync` 缓存每个文件夹最近 300 个 UID 范围内的标题，再补充最多 30 封预览。搜索历史、全文或最新邮件时用 `mail_search` 并传 `online: true`。 |

**课表偏移或漏课**　同步时可用 `semesterStart` 手动指定第一周内的日期，插件会换算到该周周一。校正值按账号、学期和课表来源保留。传 `resetSemesterStart: true` 可恢复自动推断。若 `coverage.complete` 为 `false`，检查 `coverage.warnings`，并到实时课表核对实践课和不规则周次。

**Canvas 数据不全**　跨课程查作业和公告时，第一页实时获取。相同账号和条件下，后续页可在 30 秒内复用结果。部分课程请求失败时，先核对同步提示。待办里保留的旧作业可能已经提交或改期。

**文稿太长**　先用 `nextOffset` 读完当前时间段，再用 `nextStartSeconds` 进入下一段。要导出同一教学班的完整文稿，可用 `download_classroom_transcripts`。

## 配置与本地数据

在启动 DSH 的环境里设置变量。只使用默认设置时，无需添加配置文件。

| 变量 | 用途 |
| --- | --- |
| `SJTU_TOOL_MODE` | 默认 `compact`。设为 `flat` 时，分别注册 85 个工具。 |
| `SJTU_LOCALE` | 默认跟随 DSH 语言。可指定 `zh` 或 `en`。 |
| `SJTU_BROWSER` | 默认自动检测登录浏览器，可指定 `chrome` 或 `msedge`。 |
| `SJTU_WEB_STORE` | 凭据存储方式，默认 `keyring`，另有 `memory` 和 `server`。 |
| `SJTU_VAULT_KEY` | `server` 模式必需，使用 32 字节随机密钥的 Base64 编码。请用安全的方式注入。 |

### 凭据存储

- **keyring**　系统钥匙串保存主密钥，凭据以 AES-256-GCM 加密存入 `~/.dsh-sjtu/accounts.bin`。需可用的 macOS 钥匙串、Windows 凭据管理器或 Linux Secret Service。
- **memory**　凭据仅保存在当前进程，重启后需要重新连接。独立 CLI 进程无法读取，使用终端发信时请选择持久化存储。
- **server**　凭据加密存入 `~/.dsh-sjtu/web/accounts.bin`。要让 Web 与 CLI 共享账号，两者必须使用同一系统用户、数据目录和密钥。

部署端可按服务提供 `SJTU_CANVAS_TOKEN`、`SJTU_JCOURSE_KEY` 或 `SJTU_CAMPUS_JAR`。邮箱需同时提供 `SJTU_MAIL_USER` 和 `SJTU_MAIL_PASSWORD`，水源需同时提供 `SJTU_SHUIYUAN_CLIENT_ID` 和 `SJTU_SHUIYUAN_KEY`。只设置其中一项时，插件不会从旧凭据库中补齐另一项。

### 数据目录

`~/.dsh-sjtu/` 下的业务数据以明文保存。共享电脑时请使用独立系统用户。

| 路径 | 内容与范围 |
| --- | --- |
| `canvas.sqlite`、`timetable.sqlite` | 按账号区分的课程、作业和课表缓存 |
| `todos.sqlite` | 本机个人待办 |
| `downloads/` | 下载文件及默认导出目录 |
| `drafts/` | 邮件草稿。已绑定邮箱时会记录创建邮箱，换号后无法直接发送原草稿。 |

断开账号不会清理这些文件。邮件索引、课堂缓存和短期分页快照保存在进程内存中。

## 常见问题

**登录窗口没有出现。** 请检查运行 DSH 的电脑是否装有 Chrome 或 Edge。Linux 也支持系统 Chromium，并需要 X11 或 Wayland 桌面。远程无桌面服务器无法在访问者电脑上弹出登录窗口。

**网页已经登录，面板还在等待。** 完成二次验证后保持窗口打开，等待跳回 `i.sjtu.edu.cn`。超过五分钟仍未完成，可取消后重新登录。

**课程列表为空或缺课。** `classroom_courses` 只列出本学期课程。插件优先使用交大视频标记的当前学期。没有标记时，按上海日期匹配学期，含首尾两天。没有匹配学期时列表为空，多个学期同时匹配时会提示核对。

**没有看到某门课的回放。** 先在 [交大视频](https://v.sjtu.edu.cn/) 确认权限。绑定 Canvas 后，插件可通过 Canvas 续接课堂会话。切换或断开 Canvas 会清除关联会话。

## 开发

默认模式只注册一个 `sjtu` 工具，通过 9 个领域技能按需提供说明。以下是模型工具的调用示例，聊天框中直接输入自然语言或 `/sjtu` 命令即可。

```js
sjtu({ op: "help", args: { domain: "canvas" } })
sjtu({ op: "help", args: { op: "query_assignments" } })
sjtu({ op: "query_assignments", args: { completed: false, limit: 10 } })
```

| 技能 | 职责 |
| --- | --- |
| `sjtu-curriculum` | 教务通知、课表和考试 |
| `sjtu-academics` | 成绩、GPA、排名、修业进度与培养方案 |
| `sjtu-classroom` | 课堂录像与文稿 |
| `sjtu-pan` | 云盘目录和文件传输 |
| `sjtu-canvas` | 课程、作业、公告和资料 |
| `sjtu-jcourse` | 官方开课、大纲与 jCourse 评价 |
| `sjtu-shuiyuan` | 水源社区主题与互动 |
| `sjtu-mail` | 邮件索引、阅读、附件与草稿 |
| `sjtu-todo` | 个人待办与缓存作业 |

仓库使用 Node.js ESM，无需构建。入口为 `index.mjs`，工具和技能目录在 `catalog.mjs`，服务适配器放在 `services/`。修改后在仓库根目录运行以下命令。测试使用模拟账号和响应。

```sh
npm ci
npm test
npm pack --dry-run
```
