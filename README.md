# dsh-sjtu · 上海交大校园服务

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里查询交大课表、成绩、课堂录像、Canvas 作业、教务通知和校园邮箱。插件提供「设置 → 交大账号」、`/sjtu` 命令和 86 个 `sjtu_*` 工具。接口适配与校园登录流程参考 [Dela](https://github.com/Chang-Yo/Dela)。

**校园服务只需登录一次。** 在运行 dsh 的电脑上点击「校园统一登录」，在弹出的交大官网完成 jAccount 认证。插件验证成功后自动关闭窗口，面板显示「已连接」。教务网、研究生系统、课堂视频和交大云盘按需复用这个会话。日常使用只需启动 `dsh web`，无需另外安装 Dela、浏览器扩展或常驻服务。

> **运行位置**：请在自己的 Windows、macOS 或 Linux 图形桌面上启动 dsh。认证窗口开在运行 dsh 的电脑上。仅从浏览器访问远程无桌面服务器时，仍可使用公开通知及其他已授权服务，无法在访问者电脑上弹出学校登录窗口。

## 1. 安装

已验证组合：Node.js 24.23、pnpm 10、`@deepseek-ai/dsh@0.3.0-rc.4`。建议先安装 [Node.js](https://nodejs.org/) 24.23 或同一主版本的更新版本。校园登录需要 Chrome 或 Edge；Linux 也可使用系统 Chromium。默认使用系统钥匙串，Linux 需有已解锁的 Secret Service。

在终端中运行以下命令。若已有相同版本的 dsh 和 pnpm，可跳过安装它们的步骤。

```sh
npm install -g @deepseek-ai/dsh@0.3.0-rc.4 pnpm@10
node -v
pnpm -v
dsh --version
```

### 方式 A：从安装包安装（推荐）

下载 `dsh-sjtu-1.6.0.tgz`，进入文件所在目录，直接安装，无需先解压：

```sh
dsh plugin --profile web add ./dsh-sjtu-1.6.0.tgz
dsh plugin --profile web exec dsh-sjtu status
dsh web
```

### 方式 B：从 Git 仓库构建安装包

克隆本仓库或解压源码 ZIP，进入包含 `package.json` 的 `dsh-sjtu` 目录，执行：

```sh
npm ci
npm test
npm pack
dsh plugin --profile web add ./dsh-sjtu-1.6.0.tgz
dsh web
```

如果安装期间 dsh Web 已运行，请先退出再启动。安装使用 `web` profile；检查命令 `dsh web --dump-config` 应能看到 `id: sjtu` 和 `name: dsh-sjtu`。

## 2. 第一次使用

1. 在 dsh 对话框单独发送 `/sjtu news`。这会列出教务处最近的通知，可以在未绑定账号时检查插件是否正常加载。
2. 打开 **设置 → 交大账号**，或在对话框单独发送 `/sjtu login`。
3. 点击 **校园统一登录**。插件会在这台电脑上打开独立浏览器窗口，从 [教务网登录入口](https://i.sjtu.edu.cn/jaccountlogin) 跳至交大统一身份认证。请在 `jaccount.sjtu.edu.cn` 完成本人登录及二次验证。
4. 保留登录窗口，等待它自动关闭。原面板显示 **已连接** 后即可提问，例如：“帮我查明天的课表，按上课时间列出教室和课程名。”

验证使用教务网受保护的当学期课表接口。即使课表为空，只要学校返回有效的课表结构，也能完成验证。插件会保存会话，并在后续请求中更新 Cookie。学校要求重新认证时，在账号面板点「重新验证」；切换 jAccount 前先「断开连接」。

从旧版升级时，退出旧的独立登录程序，按上面的方式安装插件，重启 dsh 后在账号面板完成一次登录。新版本使用 dsh 自己的凭据库。

## 3. 能做什么

| 入口 | 功能 | 所需授权 |
| --- | --- | --- |
| 教务处 | 通知、原文、附件名称、翻页 | 公开内容可直接查询；部分原文限校内网络 |
| 校园统一登录 | 本研课表、考试、成绩、绩点、修业进度、培养方案、开课和大纲 | jAccount |
| 课堂视频 | 查课程、录像、画面、文稿和下载视频 | 同一校园会话，受课程权限限制 |
| 交大云盘 | 列目录、下载、新建目录和上传文件 | 同一校园会话，受云盘权限限制 |
| Canvas | 课程、作业、公告、讨论、资料检索与导出 | 在 [Canvas 设置](https://oc.sjtu.edu.cn/profile/settings) 生成访问令牌 |
| jCourse | 课程与教师评价、个人记录、评价及投票 | 在 [API Key 页面](https://course.sjtu.plus/api-key) 获取密钥 |
| 水源社区 | 分类、主题、回复、私信和点赞 | 在面板发起授权，按提示确认并粘贴授权密文；默认只读 |
| 交大邮箱 | 同步、搜索、正文、附件、准备草稿 | 完整的 `@sjtu.edu.cn` 地址和邮箱密码，单独验证 IMAP |
| 待办 | 新建、查询、更新、删除个人事项；合并 Canvas 作业 | 本机个人待办可直接使用 |

Canvas、jCourse、水源和邮箱有独立的接口授权，按需在账号面板连接。已绑定 Canvas 时，插件也可通过课程中的官方「课堂视频」入口续接视频会话。

### 不用模型的命令

在 dsh 对话框逐条发送。这些命令由插件直接执行，不消耗模型额度。

| 命令 | 作用 |
| --- | --- |
| `/sjtu` | 查看帮助 |
| `/sjtu login` | 打开账号管理面板 |
| `/sjtu status` | 查看已配置的服务，不返回凭据 |
| `/sjtu news` | 查看最近 10 条教务通知 |
| `/sjtu news 选课` | 在最近一页中筛选选课通知 |
| `/sjtu add 周五前提交实验报告` | 新建一条个人待办 |
| `/sjtu todos` | 查看个人待办和已同步的作业 |
| `/sjtu remove 完整UUID` | 将 `完整UUID` 替换成待办编号，删除对应个人事项 |
| `/sjtu doctor` | 检查可选的 Dela 技能桥接环境 |

### 用自然语言提问

先在 dsh 配置模型，并选用允许调用插件工具的会话。以下示例可直接复制：

- “同步本学期课表，列出下周一到周五的课程、节次和教室，把时间冲突标出来。”
- “刷新 Canvas 作业，列出未来七天还没交的作业，附课程名、截止时间和链接。”
- “查上周数据结构的课堂录像，按时间戳整理第 15 到 30 分钟的文稿要点。”
- “对比这门课的官方大纲和 jCourse 近两年的评价，分开列出学校要求和学生反馈。”
- “找出本月教务办发来的邮件，拟一封回复草稿给我审阅。”

### 同步、缓存和写入

- **课表**：`sjtu_online_schedule` 和 `sjtu_graduate_schedule` 查实时课表。`sjtu_sync_schedule` 同步学期，之后可用 `sjtu_query_schedule` 按日期查询本地缓存。日期按上海时间解释。若无法推断学期首日，可在同步时提供 `semesterStart`。
- **Canvas**：先刷新课程和作业，再查离线缓存。可以说“请刷新课程目录，再同步本学期的课程资料”。`sjtu_get_canvas_status` 可查看同步情况。
- **邮箱**：在面板点「同步收件箱」。每夹同步最近 300 个 UID 的元数据，最近 30 封尝试生成预览。索引只保存在内存里，查历史全文或最新结果可请求实时检索（`online: true`）。预设为 `mail.sjtu.edu.cn`，IMAP/TLS 993，SMTP/TLS 465。
- **确认操作**：模型执行在线写入、个人待办变更和指定目录导出时需要 dsh 单次审批。云盘上传只接受插件下载目录中的普通文件。jCourse 的修读记录仅用于社区，正式选退课请在学校系统办理。
- **发送邮件**：模型只能创建草稿。请在已配置邮箱的本机交互终端运行 `dsh plugin --profile web exec dsh-sjtu send 草稿编号`，将 `草稿编号` 换成返回的 `draftId`，审阅收件人、正文和附件后按提示确认。若发送中断，请先核实投递状态，避免重复发送。

## 4. 账号、数据和隐私

- 只在可信的个人 dsh 实例中启用。默认按操作系统用户存储凭据，同一实例的工作区共用绑定。密码、令牌和 Cookie 请勿粘贴到对话里。工具查询结果会进入 dsh 会话，并可能发送给所配置的模型提供商。
- 默认 `keyring` 模式用系统钥匙串保管随机密钥，凭据以 AES-256-GCM 加密，保存在 `~/.dsh-sjtu/accounts.bin`。重启后可复用仍有效的会话。断开连接会删除对应绑定；站点端令牌要在原服务中撤销。
- `~/.dsh-sjtu/` 中的 `canvas.sqlite`、`timetable.sqlite`、`todos.sqlite` 是本地业务缓存和待办。`downloads/` 与 `drafts/` 分别保存文件与邮件草稿。这些文件为明文，断开账号后仍保留。清理前请退出 dsh，并备份需要的数据。
- 没有钥匙串的临时环境可在启动 Web 前设置 `SJTU_WEB_STORE=memory`，重启后需重新配置。自行管理服务器时，可选 `SJTU_WEB_STORE=server`，从密钥管理器注入固定的 `SJTU_VAULT_KEY`（32 字节随机密钥的标准 Base64 编码），持久保留 `~/.dsh-sjtu/web/accounts.bin`。服务器模式和个人 CLI 的钥匙串分开管理。

## 5. 常见问题

**找不到「交大账号」或 `/sjtu` 命令？** 确认插件装在当前 `web` profile，重新启动 `dsh web`，刷新浏览器。运行 `dsh plugin --profile web exec dsh-sjtu status` 检查命令能否启动。

**点击后没有学校窗口？** 确认 dsh 运行在这台电脑的图形桌面中，Chrome 或 Edge 能正常启动。Linux 需要有效的 X11 或 Wayland 会话。可以在启动 dsh 前指定浏览器，例如：

```sh
# macOS / Linux
SJTU_BROWSER=msedge dsh web
```

```powershell
# Windows PowerShell
$env:SJTU_BROWSER = 'msedge'
dsh web
```

**学校网页已登录，面板还在等待？** 保留学校窗口，等待网页返回教务网。检查是否还有二次验证、是否能正常访问教务系统。登录等待上限为 5 分钟。手动关闭认证窗口或点击「取消登录」即可中止，之后可重新发起。

**已登录但某门课没有录像？** 先确认该账号在学校原站能观看对应课程。统一登录后各服务仍执行自己的权限检查。`/sjtu status` 展示的是本地配置状态。

**怎样升级或卸载？** 用 `dsh plugin --profile web add` 安装新版本的 `.tgz`，重启 dsh 即可。卸载前可先在面板中断开授权，再运行：

```sh
dsh plugin --profile web remove dsh-sjtu
```

## 6. 开发与可选集成

源码为 Node.js ESM，无需编译。`index.mjs` 注册工具与审批，`client.js` 接入 dsh Web，`accounts.mjs` 和 `accounts.html` 管理授权，`campus.mjs` 处理校园会话，`services/` 为各服务适配器。

```sh
npm ci
npm test
npm run sjtu -- status
npm pack --dry-run
```

常规自动化测试使用模拟账号和响应。可将 `SJTU_TEST_DELA_ROOT` 指向已构建的 Dela 根目录，额外检验真实技能脚本的 `help` 接口。

<details>
<summary>已有 Dela 安装时，如何启用可选桥接模式？</summary>

普通安装使用插件自己的账号和工具。若已有 [Dela](https://github.com/Chang-Yo/Dela) 并需要复用其技能，可设置 `DELA_ROOT` 指向同时包含 `out/skills` 和 `node_modules` 的构建根目录，再运行：

```sh
dsh plugin --profile web exec dsh-sjtu doctor --probe
SJTU_DELA_MODE=bridge dsh web
```

以上为 POSIX shell 语法。也可单独指定 `DELA_EXECUTABLE`、`DELA_SKILLS_DIR`、`DELA_NODE_MODULES`、`DELA_USER_DATA`、`DELA_STORAGE`。桥接模式使用 Dela 的账号与资料，注册 8 个领域的 62 个操作及 1 个诊断工具，替代默认工具集合。恢复默认模式时移除 `SJTU_DELA_MODE` 并重启。

</details>

## 许可与致谢

项目以 [GPL-3.0-or-later](LICENSE) 发布。感谢 [Dela](https://github.com/Chang-Yo/Dela) 和 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的贡献者。来源、对应版本和主要改动见 [NOTICE.md](NOTICE.md)。本项目由社区维护，与学校和上游项目均无官方隶属关系。
