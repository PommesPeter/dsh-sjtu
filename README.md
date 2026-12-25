<div align="center">

# dsh-sjtu

<p><a href="README.md"><b>简体中文</b></a> · <a href="README.en.md">English</a></p>

<p>
  <img alt="Version" src="https://img.shields.io/badge/version-1.7.4-4f8cff?style=flat-square">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.4%20%3C0.4.0-1f6feb?style=flat-square">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/License-GPL--3.0--or--later-2ea44f?style=flat-square"></a>
  <img alt="Runtime" src="https://img.shields.io/badge/Node.js-ESM-f7df1e?style=flat-square">
</p>

<p><b>上海交通大学校园服务 DeepSeek Harness 插件——一次 jAccount 登录，覆盖课表、成绩、课堂录像、Canvas、云盘、邮箱与社区。</b></p>

</div>

| 项目 | 说明 |
| --- | --- |
| 仓库 | <https://github.com/PommesPeter/dsh-sjtu> |
| 插件入口 | `设置 → 交大账号`、`/sjtu` 命令、`sjtu` 工具 |
| 当前版本 | `1.7.4` |
| 运行要求 | `DeepSeek Harness >=0.3.0-rc.4 <0.4.0` · `Node.js ^24.22.3 \|\| >=26.13.1` |
| 许可协议 | GPL-3.0-or-later |

## ✨ 核心特性

1. **一次 jAccount 登录，多站共享会话**：在运行 DSH 的电脑上完成一次统一身份认证，教务网、研究生系统、课堂视频和交大云盘按需复用同一会话，无需浏览器扩展或额外常驻服务。
2. **渐进披露：1 个工具 + 9 个领域技能**：默认 `compact` 模式仅注册 1 个轻量 `sjtu` 工具（Schema 约 716 B，较 85 个平铺工具约 39 KB 减少约 98%）和 9 个按需加载的 `sjtu-*` 技能，覆盖全部 85 项操作与 `op="help"`；只读操作支持并发执行（`isConcurrencySafe`），跨轮次工具声明稳定利于 KV Cache 复用，也可设 `SJTU_TOOL_MODE=flat` 切回平铺模式。
3. **自动跟随 DSH 语言 + 零消耗命令**：自动读取并订阅 `locale.preference`，同步切换提示词、工具与技能描述、命令输出、设置界面和插件详情文档；`/sjtu` 斜杠命令在本地直接执行，不消耗模型额度。
4. **本地加密存储与安全边界**：默认使用系统钥匙串保存随机 32 字节主密钥，凭据以 AES-256-GCM 加密写入 `~/.dsh-sjtu/accounts.bin`（`0600`）；在线写入、待办变更与自定义目录导出均需 DSH 单次审批，邮件发送严格限制为草稿模式。

## 🚀 快速安装

> **前置要求**：`Node.js ^24.22.3 || >=26.13.1`、`@deepseek-ai/dsh >=0.3.0-rc.4 <0.4.0`、Chrome / Edge（Linux 可用系统 Chromium），以及已解锁的系统钥匙串（macOS 钥匙串、Windows 凭据管理器或 Linux Secret Service）。

### 方式一：DSH 插件页安装（推荐，Desktop / Web 通用）

1. 打开 DeepSeek Harness，进入侧栏 **插件** 页面。
2. 点击 **添加插件** → **安装第三方插件**。
3. 输入以下任意一种官方支持的安装来源，确认后完成安装：
   - **GitHub 仓库**：`https://github.com/PommesPeter/dsh-sjtu` 或 `github:PommesPeter/dsh-sjtu#v1.7.4`（纯 Node.js ESM，无需构建脚本）
   - **本地 `.tgz` 安装包**：`/path/to/dsh-sjtu-1.7.4.tgz`
   - **本地仓库目录**：`/path/to/dsh-sjtu`

> 若目标 GitHub 仓库为私有仓库，需要本机具备 Git/SSH 读取权限，或改用本地 `.tgz` / 克隆目录安装。插件页升级第三方插件时，请先**卸载**旧版本，再安装新版本。

### 方式二：DSH CLI 安装（Web / 自定义 profile）

```bash
# 从 GitHub 标签安装（推荐锁定版本）
dsh plugin --profile web add github:PommesPeter/dsh-sjtu#v1.7.4

# 或从本地 .tgz 安装包安装
dsh plugin --profile web add ./dsh-sjtu-1.7.4.tgz

# 或从本地克隆目录安装
dsh plugin --profile web add ./dsh-sjtu

# 验证并启动 Web
dsh plugin --profile web exec dsh-sjtu status
dsh web

# 卸载
dsh plugin --profile web remove dsh-sjtu
```

> 官方 `dsh plugin` CLI 仅用于 `web` 等非桌面 profile，不管理 `desktop` profile；DSH Desktop 请使用**方式一**在插件页中安装或卸载。

## 📖 使用指南

### 首次配置

1. 在 DSH 对话框发送 `/sjtu news`，验证插件已正常加载（公开教务通知无需登录）。
2. 打开 **设置 → 交大账号**，或发送 `/sjtu login`。
3. 点击 **校园统一登录**，在弹出的交大官网完成 jAccount 登录及二次验证，等待窗口自动关闭、面板显示 **已连接**。
4. 按需在同一面板分别连接 **Canvas**（个人访问令牌）、**jCourse**（API Key）、**水源社区**（User API Key，默认只读）和 **交大邮箱**（完整 `@sjtu.edu.cn` 地址与密码，IMAP/TLS 993）。

### 支持的服务与内置技能

| 服务 | 领域技能 | 主要能力 | 授权 |
| --- | --- | --- | --- |
| 教务通知与课表 | `sjtu-curriculum`（7） | 公开教务通知与正文、本研实时/离线课表、考试安排 | 通知公开；课表与考试需 jAccount |
| 教务与培养方案 | `sjtu-academics`（8） | 成绩、分项成绩、官方 GPA 与排名、修业进度、培养计划与方案下载 | jAccount |
| 课堂视频 | `sjtu-classroom`（6） | 课程与回放列表、画面流、按时间段读文稿、下载视频与完整文稿 | 同一校园会话（或 Canvas 令牌续期） |
| 交大云盘 | `sjtu-pan`（4） | 列目录、下载单文件、新建目录、上传下载目录内的普通文件 | 同一校园会话 |
| Canvas | `sjtu-canvas`（14） | 课程、作业、公告、资料搜索、正文阅读、下载与 Markdown 导出 | Canvas 个人访问令牌 |
| 开课大纲与 jCourse | `sjtu-jcourse`（26） | 官方开课、大纲、教材与进度；jCourse 评价、教师、趋势、记录与投票 | 官方用校园会话；社区用 API Key |
| 水源社区 | `sjtu-shuiyuan`（10） | 授权校验、分类与主题浏览、搜索、读楼层、导出、回复、私信与点赞 | 水源 User API Key（默认只读） |
| 交大邮箱 | `sjtu-mail`（6） | 文件夹、内存索引同步、搜索、正文与附件只读、保存附件与草稿 | `@sjtu.edu.cn` 地址与密码 |
| 待办与日程 | `sjtu-todo`（3） | 本机个人待办增删改查，并与只读 Canvas 作业缓存合并查询 | 本机直接使用 |

以上 9 个技能加上 1 个全局 `status` 操作，合计 **85 项操作**；模型可随时调用 `sjtu({ op: "help" })` 按需查阅域约定与完整参数 Schema。

<details>
<summary>展开查看提问示例与同步/缓存机制</summary>

- “同步本学期课表，列出下周一到周五的课程、节次和教室，把时间冲突标出来。”
- “刷新 Canvas 作业，列出未来七天还没交的作业，附课程名、截止时间和链接。”
- “查上周数据结构的课堂录像，按时间戳整理第 15 到 30 分钟的文稿要点。”
- “对比这门课的官方大纲和 jCourse 近两年的评价，分开列出学校要求和学生反馈。”
- “找出本月教务办发来的邮件，拟一封回复草稿给我审阅。”

- **课表缓存**：`online_schedule` 与 `graduate_schedule` 查实时数据；`sync_schedule` 写入本地 SQLite 后可用 `query_schedule` 按 `Asia/Shanghai` 日期查询。跳节如 `1,3` 按离散节次展开；实践课 `sjkList` 或不规则周次会在 `coverage.warnings` 标为不完整；人工校正的 `semesterStart` 按 `(账号, 学期, 来源)` 保留，可用 `resetSemesterStart: true` 重设。
- **Canvas 并发与缓存**：跨课实时作业/公告采用受限并发（最多 4）、稳定排序与短时分页快照（第 1 页始终实时，后续 `offset` 复用，换号/重连/刷新/销毁失效，不缓存失败）；离线索引支持 `refresh_canvas_courses`、`refresh_assignments`（自动恢复重新激活的归档课程），并向 `query_todos` 与 `/sjtu todos` 透传同步状态。
- **课堂视频加速与防护**：已绑定 Canvas 令牌时优先通过纯 HTTP Canvas LTI 续期 `v.sjtu.edu.cn` 会话（断开或更换 Canvas 会清理关联会话与缓存）；在途请求与同站点 SSO 支持按等待者独立取消，分页设有页数/记录上限与重复页检测，文稿分页按 Unicode 码点切片避免拆开表情。
- **邮箱两阶段索引与草稿绑定**：同步时先发布最近 300 个 UID 的标题快照（并发搜索直接命中内存不另建连接），再在时间预算内补齐最多 30 封预览；历史全文或实时查询请传 `online: true`。预设 `mail.sjtu.edu.cn`（IMAP/TLS 993、SMTP/TLS 465）。创建草稿时记录所属邮箱，切换邮箱后阻止误发（旧草稿仍保留人工审阅确认）。

</details>

### 斜杠命令与 CLI

| 斜杠命令（零模型消耗） | 作用 |
| --- | --- |
| `/sjtu` | 查看帮助 |
| `/sjtu login` | 打开交大账号管理面板 |
| `/sjtu status` | 查看本机服务绑定状态（不输出凭据） |
| `/sjtu news [关键词]` | 查看最近 10 条教务通知，可筛选当前页 |
| `/sjtu add <标题>` | 新建一条本机个人待办 |
| `/sjtu todos [关键词]` | 查看个人待办与已同步的 Canvas 作业 |
| `/sjtu remove <完整UUID>` | 按完整 UUID 删除对应个人待办 |

| CLI 命令（`dsh plugin --profile web exec dsh-sjtu ...`） | 作用 |
| --- | --- |
| `status` | 输出本机配置状态（JSON，不含凭据） |
| `login [campus\|canvas\|jcourse\|shuiyuan [--write]\|mail]` | 交互式配置指定服务 |
| `send <draftId>` | 审阅草稿收件人、正文与附件，确认后通过 SMTP 发送 |
| `logout [service]` | 清除本机保存的凭据；省略服务名则清除全部 |

### 配置、存储与安全

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SJTU_TOOL_MODE` | `compact` | `compact`（1 个 `sjtu` 工具 + 9 个技能）或 `flat`（85 个独立 `sjtu_*` 工具） |
| `SJTU_LOCALE` | 跟随 DSH `locale.preference` | 强制覆盖插件语言（`zh` 或 `en`） |
| `SJTU_WEB_STORE` | `keyring` | 凭据存储：`keyring`（系统钥匙串）、`memory`（仅内存）或 `server`（外部密钥） |
| `SJTU_VAULT_KEY` | *(未设置)* | `server` 模式必填：32 字节 Base64 密钥，读取后从 `process.env` 清除 |
| `SJTU_BROWSER` | 自动检测 | 指定登录浏览器通道（如 `chrome`、`msedge`） |
| `SJTU_*` 凭据变量 | *(未设置)* | 如 `SJTU_CANVAS_TOKEN`，按服务成组托管并覆盖凭据库（邮箱与水源的成对变量仅设其一时不会混用旧库值） |

- **凭据存储**：`keyring` 模式将随机 32 字节主密钥存入系统钥匙串（`dsh-sjtu` / `vault-v1`），凭据与跨进程绑定代次加密存于 `~/.dsh-sjtu/accounts.bin`（`0600`），写入使用文件锁保护存活进程锁；`memory` 仅存进程内存（CLI 不可见）；`server` 独立持久化至 `~/.dsh-sjtu/web/accounts.bin`（CLI 与 Web 共用）。邮箱（`SJTU_MAIL_USER` + `SJTU_MAIL_PASSWORD`）与水源（`SJTU_SHUIYUAN_KEY` + `SJTU_SHUIYUAN_CLIENT_ID`）环境变量按服务成组托管，缺项时会明确提示且不会与凭据库混用；通过 Web 或 CLI 切换/断开 Canvas 会同步清理已持久化的 `v.sjtu.edu.cn` 课堂会话 Cookie。
- **缓存与数据**：`~/.dsh-sjtu/` 下的 `canvas.sqlite`、`timetable.sqlite` 按账号隔离；`todos.sqlite`、`downloads/`、`drafts/` 为本机共享明文（邮件草稿记录创建邮箱），断开连接不会自动删除；`mailCache`、`classroomCache` 与 Canvas 分页快照仅在内存中，断开或退出即清空。
- **审批与发信**：在线写入、个人待办增删改与自定义目录导出均须 DSH 单次审批（提示不输出密钥摘要，冻结嵌套参数快照、绑定账号与跨进程代次，课堂审批含 Canvas 依赖，上传校验审批前后文件一致）；模型只能用 `mail_draft` 保存纯文本草稿，实际发送须在终端运行 `send <draftId>` 确认；云盘上传仅限下载目录内的普通文件，下载拒绝 `206`、长度不符与登录页。
- **运行边界**：交互式 jAccount 窗口只在运行 DSH 的图形桌面本机弹出，无桌面远程服务器无法向访问者电脑弹窗；部分教务原文与校园接口需校内网或 VPN；jCourse 修读记录不代表正式选退课。
- **隐私提醒**：请仅在可信个人 DSH 实例中启用，勿将密码、令牌或 Cookie 粘贴进对话；工具返回内容会进入会话上下文并可能发送给所配置的模型提供商。

<details>
<summary>展开查看常见问题（FAQ）</summary>

- **找不到「交大账号」或 `/sjtu`？** 确认插件已装入当前 profile，重启 DSH 并刷新浏览器；Web 环境可运行 `dsh plugin --profile web exec dsh-sjtu status` 排查。
- **点击登录没有弹出浏览器？** 确认处于图形桌面且已安装 Chrome / Edge / Chromium（Linux 需有 X11 或 Wayland）。可指定浏览器通道，例如：`SJTU_BROWSER=msedge dsh web`（PowerShell：`$env:SJTU_BROWSER = 'msedge'; dsh web`）。
- **网页已登录但面板仍在等待？** 请保持窗口打开直至跳回 `i.sjtu.edu.cn` 并完成二次验证；超时上限为 5 分钟，可关闭窗口或点击「取消登录」后重试。
- **已登录但某门课没有录像？** 请先在 `v.sjtu.edu.cn` 确认该账号是否有权观看对应课程；`/sjtu status` 仅展示本机配置状态。

</details>

## 🛠️ 开发与目录

```text
dsh-sjtu/
├── package.json       插件清单与 exports（./client、./locale/*）
├── cordis.patch.yml   DSH 组合包 patch 入口
├── index.mjs          插件入口：工具/技能注册、系统指引、审批与语言订阅
├── catalog.mjs        9 领域目录、紧凑签名、双语描述与 op="help" 生成器
├── commands.mjs       /sjtu 零模型消耗斜杠命令
├── client.js          DSH Web / Desktop 设置界面接入
├── accounts.html      交大账号管理面板页面
├── accounts.mjs       keyring / memory / server 加密凭据库
├── runtime.mjs        设置外观、HTTP / IO / 错误公共工具
├── campus.mjs         Playwright jAccount 登录与共享校园会话
├── auth.mjs           CLI 交互式登录流程
├── cli.mjs            独立命令行入口（dsh-sjtu）
├── services/          教务、课堂、Canvas、jCourse、水源、邮箱、云盘与待办适配器
├── locale/            zh.json（README.md）与 en.json（README.en.md）
└── test/              node --test 模拟测试套件
```

```bash
npm ci
npm test
npm run sjtu -- status
npm pack --dry-run
```

源码为纯 Node.js ESM，无需构建编译；自动化测试使用模拟账号与响应，无需真实校园凭据。

<details>
<summary>展开查看版本变更记录（1.6.0 – 1.7.4）</summary>

| 版本 | 要点 |
| --- | --- |
| `1.7.4` | 修复审批期间换号、凭据并发写入和课表缓存问题。加快 Canvas 翻页和邮件同步，补齐中英文参数说明，改进云盘上传校验 |
| `1.7.3` | 修复 `accounts.html` 启动时因 `state` 声明顺序导致的 TDZ `ReferenceError` 卡住问题，并补充启动与语言切换测试 |
| `1.7.2` | 新增中英双语自动跟随（`locale.preference` / `SJTU_LOCALE`），覆盖宿主、技能、命令、设置界面与详情文档 |
| `1.7.1` | 升级为 `compact` 渐进披露架构（1 个 `sjtu` 工具 + 9 个 `sjtu-*` 技能），新增纯 HTTP Canvas LTI 课堂视频续期与 `classroomCache` 内存缓存 |
| `1.6.0` | 首个独立版本，支持原生 jAccount 统一登录与九大校园服务 |

</details>

## 🤝 许可与说明

本项目采用 [GPL-3.0-or-later](LICENSE) 协议发布，来源说明与主要变更记录见 [NOTICE.md](NOTICE.md)。本项目由社区维护，与上海交通大学及 DeepSeek 无官方隶属关系。
