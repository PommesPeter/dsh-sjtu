# dsh-sjtu · 上海交大校园服务

将 [Dela](https://github.com/Chang-Yo/Dela) 的校园接口接入 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。一个原生 `dsh.bundle`，默认提供 86 个 `sjtu_*` 工具，以及免模型的 `/sjtu` 命令；可切换为 62 个 Dela 原生操作和一个诊断工具的桥接模式。默认模式无需安装 Dela、Electron、MCP 服务或单独运行后台进程。插件使用独立授权，按需配置各站点即可。

## 安装与第一次使用

已验证环境：Node.js 24.23、pnpm 10、dsh 0.3.0-rc.4。宿主要求 Node.js `^24.22.3 || >=26.13.1`。若命令已安装可跳过第一行。在下载目录运行：

```sh
npm install -g @deepseek-ai/dsh@0.3.0-rc.4 pnpm@10
dsh plugin --profile web add ./dsh-sjtu-1.5.1.tgz
dsh plugin --profile web exec dsh-sjtu status
dsh web
```

已启动的 Web 需要重启，并使用正常开放插件工具的会话。第一次可直接问 **“查一下交大教务处最新的学生通知，列出日期、标题和原文链接。”** 此查询不要求账号，部分文章仅限校内 IP。`dsh web --dump-config` 中应能找到 `id: sjtu`。宿主模型配置沿用 dsh。

## 可视化账号管理

在 **设置 → 交大账号** 打开面板，也可以在当前 Web 会话中单独发送 `/sjtu login`，或点击 `/sjtu status` 结果上方的「交大账号」。这些入口无需模型 API Key。在服务列表点「连接」展开授权表单。点「管理」可以重新验证、更换授权或断开连接，点「收起」关闭当前行。面板会跟随 dsh 的字体和明暗主题。凭据仅通过 dsh 所有者可用的同源请求提交到运行插件的服务器，表单内容不写入对话或模型工具参数。请仅在自己控制的实例上使用，本机以外须使用 HTTPS。在同一个 dsh 实例内，所有工作区共用相同绑定。

- Canvas、jCourse、邮箱（IMAP）和水源授权均先在线验证再保存；校验失败保留原绑定。水源默认只读，发起后 5 分钟内在面板粘贴官方授权页的密文。断开仅清除当前绑定；撤销令牌请前往相应网站。环境变量托管的服务只能在部署端更换。
- 校园统一登录在独立 Chrome / Edge 窗口进行，用户直接在学校页面完成 jAccount 与二次验证。插件检查目标站点的受保护接口，成功后自动关闭并连接。关闭窗口或点「取消登录」会放弃本次登录。无桌面的远程 dsh 使用下文的本机助手。
- 个人桌面默认使用系统钥匙串。服务器如需重启自动恢复，设置 `SJTU_WEB_STORE=server`，由部署的密钥管理器为每次启动注入同一份 `SJTU_VAULT_KEY`（密码学随机生成的 32 字节密钥的标准 Base64 值）。加密数据文件为 `~/.dsh-sjtu/web/accounts.bin`，用 AES-256-GCM 加密，必须持久保留该目录。不要将密钥写在 Web 配置、脚本、对话或项目中。若密钥缺失或错误，不会覆盖已有数据。使用 `SJTU_WEB_STORE=memory` 可改为临时模式。1.3.0 临时模式升级后需重新连接一次。Web 的服务端凭据库和个人 CLI 的系统钥匙串彼此独立，邮件发送仍须在配置了发信凭据的个人终端操作。
- Dela 桥接模式通过 Dela 桌面客户端管理账号。

在有系统钥匙串的电脑上，也可使用原有 CLI：

```sh
dsh plugin --profile web exec dsh-sjtu login
```

## 无桌面沙箱：在自己电脑上完成学校登录

在自己的电脑上安装 Node.js 24.23 和 Chrome 或 Edge，解压本版源码包并进入 `dsh-sjtu` 目录。Windows 可双击 `校园登录助手.cmd`，macOS 可双击 `校园登录助手.command`。首次运行自动安装依赖。也可直接在该电脑的终端运行：

```sh
npm ci
node cli.mjs companion
```

本机组件只监听 `127.0.0.1:47831`，仅允许 `companion-origin.txt` 里的一个 dsh Web 来源。此源码包已为这次部署填写来源。请核对启动器显示的地址。自建实例可通过 `SJTU_DSH_ORIGIN` 指定自己的 HTTPS 来源（仅协议、域名及可选端口，不带路径或令牌）。通过包管理器安装时需设置该变量再运行 `dsh plugin --profile web exec dsh-sjtu companion`。用 Edge 时可设置 `SJTU_BROWSER=msedge`。

启动 1.5.1 版组件后，在 dsh 的「设置 → 交大账号」或 `/sjtu login` 中点击「校园统一登录」。首次使用浏览器可能要求允许访问本地网络。未登录时将直接打开学校窗口，完成 jAccount 认证后自动验证、关闭窗口并回到原面板。登录页只在用户电脑上显示。已保存且仍有效的登录可以直接恢复，不会重复弹窗。

**出现「无法连接本机」时：** 在打开 dsh 的同一台电脑上启动助手，打开 `http://127.0.0.1:47831/` 自检。无法打开时先处理终端的错误；自检成功则核对所列地址与 dsh 来源一致，回到「交大账号」点「重试连接」。如果网页直连本机受限，请由本人点击「在本机窗口连接」并保留该窗口。它只与预先配置的 dsh 来源通信。若电脑上有多份助手，请先退出旧版。手机的 127.0.0.1 指向手机，不能直接使用另一台电脑的助手。

从 dsh 内登录后，关掉设置面板即可提问，保留 dsh 标签页和本机后台进程即可。若在独立账号页登录，使用「打开 dsh」进入新标签页并保留原账号页。助手用同一个 jAccount 会话处理四个站点的只读查询，每次都在本机显示工具与参数，点击允许后才将结果传给远端。校园账号密码、验证码、登录 Cookie 均不经过云端面板。助手不接收任意 URL、路径或命令。支持教务网成绩、开课、课表等查询，研究生实时课表，课堂课程、录像列表、画面与文稿，以及云盘目录。导出、下载、课表落盘和云盘写入请使用桌面模式。

默认用本机钥匙串和 `~/.dsh-sjtu/companion/accounts.bin` 加密保留校园会话。若不希望保存，在启动本机组件前设置 `SJTU_REMEMBER=0`。无可用钥匙串时仅临时登录。断开连接不会删除记住的登录；切换账号时在当前连接的账号页点「断开连接 → 忘记登录」，或先停止本机组件再运行 `node cli.mjs companion forget`。学校登录过期、撤销或要求二次认证时，请在官方窗口重新验证。浏览器休眠导致连接超时时，重新连接助手即可。

## 邮箱如何获取数据

对照 Dela 3.5.2 的 `src/sjtu/mail/view/presets.ts`、`main/store.ts`、`main/sync.ts`、`main/send.ts`，交大预设使用完整邮箱地址和密码（上游提示为 jAccount 密码），服务地址为 `mail.sjtu.edu.cn`，收信走 IMAP/TLS 993，发信走 SMTP/TLS 465。校园网页登录与邮箱认证分开。请只在可信任的 dsh 主机上连接邮箱，它会接收并验证邮箱凭据。

连接后可在面板点「同步收件箱」，或让模型调用 `sjtu_mail_sync`。默认 INBOX，可传 `folder` 或 `allFolders: true`（跳过草稿和回收站）。每夹按最近 300 个 UID 同步标题等元数据；最近 30 封尝试提取短预览。插件只在内存缓存摘要，断开、换账号和进程重启时清除。`sjtu_mail_search` 优先检索已同步的标题与预览，无缓存时走实时查询。需要完整历史、全文或最新结果时传 `online: true`；按 `freshness` 和 `coverage` 判断查询范围。正文与附件按需读取，不主动标为已读。

## 直接在 Web 会话中试用

在默认独立模式下，下面的命令由 dsh 人工命令系统直接处理，不向模型发送请求。每行单独发送：

```text
/sjtu login
/sjtu status
/sjtu news
/sjtu add 整理课程笔记
/sjtu todos
/sjtu remove 待办的完整UUID
/sjtu doctor
```

`/sjtu news 选课` 筛选教务处最新一页。`/sjtu doctor` 逐个探测 Dela `help`，不访问个人数据。使用自然语言与模型交互时，在 dsh 设置中配置自己的模型。

## 缓存与导出

- `sjtu_get_canvas_status` 查看同步状态；用 `sjtu_refresh_canvas_courses` 刷新目录，`sjtu_refresh_canvas_course` 同步单课资料索引，`sjtu_list_canvas_courses` 与 `sjtu_search_canvas_sources` 可离线查目录和跨课标题。`sjtu_link_canvas_source` 接 `sourceId`、已有绝对目录 `directory` 和可选 `name`，联网导出原文件或 Markdown。
- `sjtu_refresh_assignments` 同步作业，`sjtu_query_assignments` 查询缓存；`sjtu_query_todos` 合并个人待办和只读 Canvas 作业。`sjtu_save_todo` 支持截止时间 `due`、单日时段 `span`、全天 `allDay` 或无时间 `null`，传已有 `id` 进行更新。`sjtu_remove_todo` 仅删除个人事项。
- `sjtu_sync_schedule` 同步一学期本研课表，支持 `semester`、`source` 和第一教学周的 `semesterStart`。`sjtu_query_schedule` 按上海时间的 `startDate/endDate` 或 UTC `startAt/endAt` 查询缓存；缺少学期首日时请补充重同步。
- `sjtu_link_shuiyuan_topic` 将主题全文、图片与附件导出到独立子目录。培养方案和课堂文稿也可选择已有绝对目录。指定目录写入、整帖导出、模型操作个人待办均要求 dsh 逐次审批。
- 插件主目录 `~/.dsh-sjtu/` 下的 `canvas.sqlite`、`timetable.sqlite`、`todos.sqlite` 存放本地明文业务数据。前两者按账号绑定隔离，站点 Cookie 自动续期不会改变课表缓存分区；注销后重新登录或更换 Canvas 令牌则需重新同步。个人待办按本机用户共享。退出账号不删除缓存，彻底清理时请停止 dsh 后删除对应文件。

## 可选：Dela 原生桥接模式

如果已有桌面版 Dela，并希望直接复用它的脚本、资料和凭据，可在启动 dsh 的环境中显式配置下列绝对路径。仅使用可信的本机安装。`DELA_EXECUTABLE` 指向 Dela 可执行文件（兼容构建也可用对应 Node 24）；`DELA_SKILLS_DIR` 默认 `~/.dela/skills`；`DELA_NODE_MODULES` 指向 Dela 依赖目录；`DELA_USER_DATA` 为含 `dela.db` 的用户目录；`DELA_STORAGE` 为 Dela 存储目录。对源码构建可设置 `DELA_ROOT` 指向同时含 `out/skills` 和 `node_modules` 的根目录。桌面安装若依赖打包在 app.asar，文件系统检查可能无法直接识别虚拟目录，以实际探测为准。

```sh
dsh plugin --profile web exec dsh-sjtu doctor --probe
SJTU_DELA_MODE=bridge dsh web
```

上述启动写法适用于 POSIX shell。桥接模式注册 `sjtu_dela_<域>_<操作>` 共 62 项与 `sjtu_dela_doctor`，替换独立模式工具集合。要求八个技能全部安装并能运行 `help`。接受原始 Dela 参数，jCourse 的 `confirmed` 在 dsh 单次批准后由插件注入。诊断命令的 `probe` 只验证脚本启动和命令声明，实际个人数据查询还需 Dela 完成相应登录及数据初始化。两种模式不会自动互相迁移资料。

## 服务与授权

以下命令均接在 `dsh plugin --profile web exec dsh-sjtu` 之后。命令中的 `web` 是安装的 profile，使用其他 profile 时相应替换。请在运行 dsh 的同一台电脑、同一系统用户下登录。

| 子命令 | 可用能力 | 登录方式 |
| --- | --- | --- |
| 无需授权 | 教务处公开通知、正文、附件名称、翻页 | 校内限定文章请连接校内网络 |
| `login campus` | 教务、本研课表、考试、成绩、GPA、修业进度、培养方案、开课、大纲、课堂视频与文稿、交大云盘 | jAccount 一次认证，后续自动续接 |
| `login canvas` | 课程、公告、作业截止与提交状态、资料检索、页面与讨论、文件下载 | [Canvas 设置](https://oc.sjtu.edu.cn/profile/settings) 创建访问令牌 |
| `login jcourse` | 课程、教师、筛选、评价趋势、个人记录、积分、关注、评价、投票 | [选课社区 API Key](https://course.sjtu.plus/api-key) |
| `login shuiyuan` | 水源分类、搜索、主题、楼层与长帖 | 浏览器打开终端生成的 Discourse 授权链接，将加密结果粘回终端 |
| `login shuiyuan --write` | 上述能力和回复、私信、点赞 | 重新授权 read,write；取消点赞在网页进行 |
| `login mail` | 交大邮箱同步、搜索、正文和附件、草稿、审阅发送 | 完整 `@sjtu.edu.cn` 邮箱地址和密码，连接时验证 |

`campus` 会打开独立的可见 Chrome 窗口，支持 `SJTU_BROWSER=msedge`。需有图形桌面，直接在学校登录页完成 jAccount 和二次验证。登录统一从教务网发起；即使本人课表为空，有效接口响应也视为登录成功。后续访问研究生、课堂视频时，会按需用同一会话在后台完成学校跳转并重试一次。课堂视频也可通过已绑定的 Canvas 获取官方入口，云盘走同一会话的 SSO 兑换流程。仅向各站点发送符合域、路径与有效期的 Cookie，刷新结果自动回写。学生身份、课程授权和校内网络限制仍以各站点为准。切换账号前请先 `logout campus`。`status` 只检查本地配置，授权过期时重新登录对应服务。

## 在对话里使用

- “按截止时间列出未来 7 天的 Canvas 作业，区分未交、已交和待确认；再对照这周的课表安排复习时间。”
- “查 2025-2026-2 学期的开课班级、考核方式和教材，对照 jCourse 近两年的评价，分别标注官方信息和学生观点。”
- “找到上周那节数据结构的课堂录像，整理 15:00 到 30:00 的文稿要点，保留时间戳。”
- “在水源搜索毕业手续的经验帖，给我主题和楼层依据。不要回复。”
- “搜索本月来自教务办的邮件，拟一封回复草稿，等我审阅。”

**写入规则**：jCourse、水源和云盘共 12 项线上修改通过 dsh `approval` 逐次请求批准，仅 `allowed-once` 放行；无审批通道、用户拒绝或取消都不提交。社区修读记录只影响 jCourse，正式选退课请去教务系统办理。云盘只允许上传 `~/.dsh-sjtu/downloads/` 中的单个普通文件，不覆盖同名文件。发送邮件由本人在交互终端审阅全文、收件人和附件，按提示输入一次性确认码：

```sh
dsh plugin --profile web exec dsh-sjtu send <草稿编号>
```

将 `<草稿编号>` 整段换成草稿工具返回的 `draftId`。如网络中断导致投递状态不明，先检查邮箱再操作。草稿保留为 `.json.sending` 防止重复发送。

## 数据与权限

- 仅在可信的个人 dsh 环境启用。账号按操作系统用户共享，工具结果（包括所查邮件、成绩、文稿等）会进入 dsh 会话，并可能发送给当前模型提供商。勿向他人开放有权调用这些工具的实例。
- 系统钥匙串模式下，登录信息经 AES-256-GCM 加密后存储在 `~/.dsh-sjtu/accounts.bin`，密钥存系统钥匙串（macOS Keychain、Windows Credential Manager、Linux Secret Service）。默认独立模式不读取 Dela 或个人浏览器的凭据文件。不要将令牌、Cookie 或密码发给模型。Linux 桌面请确保 Secret Service 已解锁。
- 无钥匙串环境可由宿主进程的秘密管理器注入 `SJTU_CANVAS_TOKEN`、`SJTU_JCOURSE_KEY`、`SJTU_MAIL_USER` + `SJTU_MAIL_PASSWORD`、`SJTU_SHUIYUAN_KEY` + `SJTU_SHUIYUAN_CLIENT_ID` 或 `SJTU_CAMPUS_JAR`（tough-cookie 序列化 JSON）。环境变量优先，按服务使用；它们可能被子进程继承。默认推荐钥匙串。
- 本地下载和草稿为普通文件，保存在 `~/.dsh-sjtu/downloads` 和 `drafts`，请自行清理。普通下载单文件限 512 MiB，课堂视频限 4 GiB，邮件发送附件合计限 70 MiB。同名下载需要先移动原文件。云盘按文件操作，未实现 Dela 桌面端的自动项目同步；视频按文件下载，不内嵌播放器。
- `logout [服务名]` 清除相应本机保存的凭据，省略服务名则全部清除。单独撤销站点授权、清理已注入环境变量和下载文件。卸载请运行 `dsh plugin --profile web remove dsh-sjtu` 并重启。

## 源码与验证

安装包含可读 ESM 源文件、测试和 GPL 许可。可解压目录进入 `package/`，执行 `npm install`、`npm test`、`npm pack`。源码 checkout 含 lock 文件时使用 `npm ci`。开发时也可以在本目录 `dsh plugin --profile web add .` 链接源代码，再用 `npm run sjtu -- status` 检查配置。测试使用模拟账号和响应；真实权限、校内网络及接口改版会影响实际返回。见 `NOTICE.md` 了解上游与改动。
