# dsh-sjtu 使用与开发指南

[返回首页](../README.md) · [English](guide.en.md)

[安装](#安装) · [第一次使用](#第一次使用) · [连接账号](#账号与邮件) · [同步与查询](#同步与查询) · [校园简报](#简报与课程关联) · [文件引用](#文件引用) · [读课件](#按页阅读与识别) · [常见问题](#常见问题)

## 安装

插件支持 DeepSeek Harness（DSH）从 `0.3.0-rc.4` 开始的 0.3 系列，以及 `0.4.0-rc.1` 和 `0.4.0-rc.2`。命令行和开发环境需要 Node.js `^24.22.3 || >=26.13.1`。桌面版使用自带的运行时。

升级 DSH 后若提示找不到 `sjtu` 工具，请先在插件管理中检查版本兼容性。更新插件并重启 DSH 后，在原对话输入 `/sjtu` 确认命令已经恢复。

支持 `agent/request-finish` 的 DSH 中，若只读交大工具调用后的模型回复只有推理、没有正文或工具调用，插件每轮最多补试一次模型请求，可能产生额外用量。不会重放之前的工具。禁用重试或补试后仍没有正文时，会显示错误。这项保护只针对原生工具调用，不处理其他工具和 PTC 脚本。

### 从插件页安装

**推荐从 [npm](https://www.npmjs.com/package/dsh-sjtu) 安装。** 桌面版和 Web 版均可使用插件页，不需要在终端预装 `dsh-sjtu`。下图来自 DSH Web 中文界面。

**打开安装窗口。** 在左侧点 **① 插件**。点 **添加插件** 右侧的下拉箭头 **②**，选择 **③ 安装第三方插件**。也可以直接点 **添加插件** 打开安装窗口。

![DSH 插件页，依次标出侧栏的插件、添加插件右侧的箭头和安装第三方插件](images/zh-install.png)

**填入 npm 包名。** 在「① 包名或地址」中只粘贴下面这一行，不要加 `npm install`。确认来源后点 **② 安装**。

```text
dsh-sjtu@1.9.0
```

下图展示的是同一窗口的 GitHub 安装方式。使用 npm 时，把图中的仓库地址换成上面的包名和版本即可。

<img src="images/zh-source.png" width="620" alt="添加插件窗口的包名或地址输入框，图中示例为 GitHub 地址">

**确认安装成功。** 在 **已安装插件** 下找到 **上海交大校园服务**，确认右侧开关已打开。按提示重启 DSH，在对话框输入 `/sjtu`，看到命令列表即可。

![已安装插件列表中的上海交大校园服务，右侧开关已开启](images/zh-enabled.png)

**从旧版升级。** 优先使用插件页的更新按钮。如果原来安装的是本地 `.tgz` 或 Git 版本，重新安装提示 `already-installed` 时，先在插件页移除旧插件，再用 npm 包名安装。保留 `~/.dsh-sjtu/` 下的个人数据。

### Web 命令行

在运行 DSH 的电脑上执行。第一条命令将 npm 包安装到 `web` 配置，第二条启动 Web 版。若 Web 已在运行，请按提示重启，不要重复启动。桌面版请使用插件页。

```sh
dsh plugin --profile web add dsh-sjtu@1.9.0
dsh web
```

使用自定义配置时，将 `--profile web` 中的 `web` 换成对应名称。命令行版 DSH 使用 pnpm 管理插件；若报 `spawn pnpm ENOENT`，请先确认同一终端能运行 `pnpm --version`。

从 Web 配置移除插件：`dsh plugin --profile web remove dsh-sjtu`。

### npm 镜像与安装包

若镜像找不到指定版本，可在插件页换用 npm 官方源，或从能访问 npm 的电脑下载发布包：

```sh
npm pack dsh-sjtu@1.9.0 --registry=https://registry.npmjs.org/
```

该命令只在当前目录生成 `dsh-sjtu-1.9.0.tgz`，不会安装插件。也可以从 [GitHub Releases](https://github.com/PommesPeter/dsh-sjtu/releases/latest) 下载。桌面版选择本地文件；Web 版将 `add` 后的包名替换为安装包的绝对路径。安装依赖时仍可能需要联网。

也可以在插件页填入 `https://github.com/PommesPeter/dsh-sjtu`。Web 命令行如需指定 Git 标签，使用 `github:PommesPeter/dsh-sjtu#v1.9.0`。

### 独立诊断

即使插件尚未加载，也能通过 npm 单独运行诊断。**以下命令不会安装或升级 DSH 配置中的插件。**

只检查一次，无需全局安装：

```sh
npx dsh-sjtu@1.9.0 doctor --profile desktop
```

需要长期使用终端命令时，安装独立 CLI：

```sh
npm install -g dsh-sjtu@1.9.0
dsh-sjtu doctor --profile desktop
```

用 `npm uninstall -g dsh-sjtu` 可移除全局命令，不会移除 DSH 插件。若不想额外下载，已安装新版的 macOS 桌面用户可用 `node ~/.dsh/profiles/desktop/node_modules/dsh-sjtu/cli.mjs doctor --profile desktop`。在本仓库开发时，先运行 `npm ci --ignore-scripts`，再运行 `node cli.mjs doctor --profile desktop --json`。

使用其他配置时把 `desktop` 换成对应名称。诊断默认选择存在的 desktop 配置，否则选 web，遵循 `DSH_HOME`。macOS 优先从应用自带的运行时清单识别桌面版，其他配置按 PATH 查找 DSH；无法识别时可传 `--host-version 0.4.0-rc.2` 指定实际版本。终端 Node.js 版本可能与桌面内置版本不同。

默认离线检查版本、配置是否启用了插件、当前诊断包的隔离工具注册、文档工作线程和已有 SQLite 缓存。不读取凭据、不执行所选配置中的其他插件，不改配置或缓存。宿主提供的依赖可能只能在 DSH 内找到。隔离注册不能证明当前会话已加载，最后在原对话检查 `/sjtu`。有失败项时进程退出码为 1，警告和跳过项单独标注。

只有显式加 `--online` 才读取本机凭据，尝试验证已配置的 Canvas 身份与研究生课表访问。不会显示账号、令牌或课表，不会更新登录。内存模式下 CLI 看不到桌面进程的账号。研究生验证失败时也可能是缺少权限或站点会话，并非所有校园服务都失效。

## 第一次使用

在新会话的输入框中键入 `/sjtu`，在 **指令** 下选择 **sjtu**，然后按回车。看到下图的命令列表就说明插件已加载。点右上角的 **交大账号** 可以进入账号面板。

<img src="images/zh-commands.png" width="640" alt="执行 /sjtu 后弹出的校园服务命令列表，箭头指向右上角的交大账号按钮">

### 不登录也能试的例子

1. 发送 `/sjtu add 周五前提交课程报告`。看到「已添加」后关闭弹窗。
2. 发送 `/sjtu todos`，核对列表中是否出现「周五前提交课程报告」。
3. 复制条目中的完整编号，用 `/sjtu done 编号` 标记完成。可以用 `/sjtu reopen 编号` 重新打开，或用 `/sjtu remove 编号` 删除它。

![上图在输入框添加个人待办，下图用 /sjtu todos 查到同一条待办及其编号](images/zh-todos.png)

这些指令在本机执行，不消耗模型额度。「周五前」是标题的一部分，任务仍会显示「未排期」。需要截止时间时，可让模型为该待办设置日期和时刻，确认后再写入。Canvas 作业只读。

## 账号与邮件

输入 `/sjtu login`，或打开 **设置 → 交大账号**。只连接需要的服务。密码和令牌请在对应的登录页或账号面板填写，切勿发到对话里。

![设置中的交大账号面板，A 标出校园统一登录，B 标出 Canvas 连接](images/zh-accounts.png)

### A · 校园统一登录

查课表、成绩、课堂回放或交大云盘，点 **校园统一登录** 右侧的 **登录**。在弹出的学校窗口完成 jAccount 登录和二次验证。窗口自动关闭后，回到面板确认状态为 **已连接**。

### B · 连接 Canvas

查作业和课件需要单独连接 Canvas。点 **Canvas → 连接** 展开下图。

1. 点 **打开 Canvas 设置**，在个人设置的「已批准的集成」中创建访问令牌。
2. 复制令牌，回到交大账号面板，粘贴到 **访问令牌** 输入框。
3. 点 **验证并连接**。连接成功后，可以试着问「找一份 Canvas 上的 PDF 课件，告诉我文件名和三个要点」。

<img src="images/zh-canvas.png" width="654" alt="Canvas 连接表单，按顺序标出设置链接、访问令牌输入框和验证并连接按钮">

`/sjtu status` 反映本机是否已保存凭据。要确认授权仍有效，请在账号面板验证对应服务，或重新进行校园统一登录。

### 命令行管理账号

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

**Canvas 数据不全**　实时查询作业、公告或课程资料时，第一页重新获取。相同账号和条件下，后续页可在 30 秒内复用完整结果。同步课程资料会移除成功分支中已消失的条目，失败分支保留原索引并提示。待办里保留的旧作业可能已经提交或改期。

**文稿太长**　先用 `nextOffset` 读完当前时间段，再用 `nextStartSeconds` 进入下一段。要导出同一教学班的完整文稿，可用 `download_classroom_transcripts`。

## 简报与课程关联

第一次使用时可以说「同步本学期课表、Canvas 课程和作业，再更新机器学习的资料」。只需要个人待办时可以跳过这一步。

| 输入 | 范围 |
| --- | --- |
| `/sjtu today` | 今天的课表、个人待办、从今天起七天内截止的作业，以及最近七天更新的课件 |
| `/sjtu week` | 同样的作业和课件，课表与个人待办扩展到从今天起七天 |
| `/sjtu week live` | 加查实时 Canvas 作业、考试倒计时和教务处公开通知。课表与资料仍来自已同步数据 |
| `/sjtu today mail` | 加看已同步文件夹中未读或星标邮件的标题。可与 `live` 一起使用 |

下面的示例使用模拟课程和作业。简报按上海时间划分日期，七天包含起始日。未完成和状态待确认的作业都会列出。未连接、尚未同步或部分失败时，先看末尾的数据范围。未排期的个人待办可在 `/sjtu todos` 中查看。

<img src="images/zh-brief.png" width="640" alt="七天简报示例，展示上课时间和教室、个人待办、作业截止时间和最近的课件">

**按课程整理**　可以问「结合机器学习第六周的课件和作业，列出复习要点并引用页码」。`course_context` 优先按课程代码和学期关联课表、资料、公告和作业。只有缺少代码时才按完整名称关联。若学期不明或出现多个课程、教学班，请先核对 `needsSelection` 中的选择类型和 `candidates`，再指定 `courseId` 或 `lessonId`。两者一起传入可明确本次关联。课表重同步后请重新核对教学班编号。

- `week` 按教学周筛课表。资料和作业仍覆盖整门课，时间落在该周的条目优先显示，标记为 `inWeek`。更新时间不一定是授课日期。
- `includeExams` 会联网查该学期考试。明确需要邮件时，`includeMail` 才会列出相关的已同步邮件标题及附件引用。邮件和本次插件运行中已导出的课堂文稿只按标题提供候选，请核实归属。课程关联不会发起课堂回放查询。
- `campus_brief` 可以指定 `startDate`、`days`（1–7）和 `semester`。学期默认根据上海日期估算，跨学期时请分段指定。请检查 `coverage` 和各来源的同步时间。

## 查找课程原文

先用 `course_context` 或 `canvas_courses` 确认课程。举例：「这门课在哪里要求 5 次提问？给出原文、文件和页码。」插件会匹配“五次提问”“提问 5 次”等常见写法。这是文本查找，不是语义推断。

```js
sjtu({ op: "search_course_content", args: { courseId: 42, query: "5次提问" } })
sjtu({ op: "search_course_content", args: { courseIds: [42, 43], query: "评分", sources: ["assignments", "rubrics"] } })
sjtu({ op: "canvas_assignment_requirements", args: { courseId: 42, assignmentId: 11 } })
```

- 正文检索会联网。指定单个 `courseId` 或明确的 1–5 个 `courseIds`，不会遍历所有课程、邮箱或本地目录。默认查 Canvas 作业说明、评分量规、课程大纲、公告、页面和文档。可用 `sources` 限定 `assignments`、`rubrics`、`syllabus`、`announcements`、`pages`、`documents`。查文档也会从作业说明和模块中发现文件。只读可见的同课内容，不请求学生提交或个人分数。
- 每批默认最多 12 个列表、页面或文件任务（`batchSize` 为 1–24），输出最多 12 条命中来源和未覆盖项。单个来源给出命中总数和前 3 个片段。文件命中可用完整 `ref` 和页码或字符偏移复核。空白页和扫描件不会自动 OCR。
- 保持课程、关键词、来源不变，传 `cursor: nextCursor` 依次续查，直到 `nextCursor` 为 null。游标一次有效，绑定当前账号和插件进程，5 分钟后失效；最多保留 6 个检索。单次检索最多排入 2000 个页面和文件任务。合并各批 `items` 和 `unavailable`，`coverage.counts`、`coverage.gaps` 为累计值。`coverage.complete` 为 false 时仍有待查或未覆盖内容。
- 作业编号取自 `canvas_assignments`。单份作业的 `dueAt` 是截止时间，`lockAt` 是关闭时间；可查看不代表能提交。`allowedAttempts` 是设置值，-1 为不限、null 为未知，不是剩余次数。评分量规只包含 Canvas 返回的标准和等级，正文或量规被截断时核对原页。外部平台和测验以原站为准。

## 文件引用

可以直接问「找出 Canvas 和邮件里的项目要求，对照两份文档列出不同的截止日期」。模型拿到资料的 `ref` 后，可以继续阅读或导出，无需手动拼接下载链接。

| 操作 | 用法 |
| --- | --- |
| `search_resources` | 按标题搜索已同步的 Canvas 资料、邮件主题及附件名，以及本次运行中列出的云盘文件和插件记录的下载。可用 `source` 限定来源，或设 `filesOnly: true`。 |
| `read_resource` | 读 Canvas 页面、作业、讨论、邮件正文或文件。正文里的文件分别列在 `files` 和 `attachments` 中。 |
| `read_document` | 传入 `isFile: true` 的文件引用，本机提取 PDF、DOCX、PPTX 及 UTF-8 文本。PDF 和 PPTX 可以指定页码。 |
| `document_outline` | 优先列出 PDF 书签。缺少书签时，按格式返回逐页预览、DOCX 或 Markdown 标题、文字段落。 |
| `search_document` | 在一份文档内按字面搜索关键词，忽略大小写。返回命中片段、全文字符偏移量和可用的页码。 |
| `export_resource` | 经逐次审批，向已有的绝对目录写入原文件、Canvas Markdown 或邮件正文 TXT。同名文件会保留。 |

`search_resources` 不联网，结果只覆盖已有索引。需要最新资料时，用 `canvas_materials`、`mail_search`、`mail_read` 或 `pan_list` 直接获取引用。邮件索引按文件夹保留最近 300 个 UID 范围。云盘不自动遍历子目录。本地文件仅接受插件签发的下载引用，不能直接传入任意路径。

```js
// 以下为工具调用示意。ref 取自选定的结果，请原样传回 type、id、key。
sjtu({ op: "search_resources", args: { query: "项目要求", filesOnly: true } })
sjtu({ op: "read_document", args: { ref, limit: 6000 } })
// nextOffset 有值时
sjtu({ op: "read_document", args: { ref, offset: nextOffset } })
```

引用与登录绑定关联，只在当前插件进程内有效，最多保留 4096 条。重启、重新绑定或引用失效后，请重新列出资料。旧的 `link_canvas_source` 仍接受 Canvas 索引的 `ref.id`。外部模块链接不能当成文件。

**续读和版本**　并发阅读同一引用会合并下载和解析。续读、目录、按页阅读和文内搜索可复用最近 8 份解析结果，保留 5 分钟。普通全文读取从偏移量 0 开始会重新获取原件。邮件续读按账号、文件夹、UIDVALIDITY 和 UID 区分。版本检查结合可用的更新时间、大小和已读文件的内容摘要。若提示换版，请重新列出文件并从头核对。离线续读不会主动探测服务器是否换版。

**草稿附件**　将文件引用数组传给 `mail_draft` 的 `attachmentRefs`，插件会在下载目录保存独立副本。它与 `attachments` 参数二选一，最多 30 个文件、合计 70 MiB。整封邮件和网页不能直接用作附件。终端审阅时会核对引用副本的内容并显示原始文件名。副本被修改后需重新创建草稿，发信仍需本人在终端确认。

## 按页阅读与识别

可以直接问「这份课件哪几页介绍 PPO？请给出页码和原文摘录」。下面是模型的调用示意，`ref` 来自上一步选中的文件。

```js
sjtu({ op: "document_outline", args: { ref } })
sjtu({ op: "search_document", args: { ref, query: "PPO" } })
sjtu({ op: "read_document", args: { ref, startPage: 30, endPage: 40 } })
```

PDF 和 PPTX 从第 1 页开始编号，结束页包含在内。续读时保留相同的页码范围并传入 `offset: nextOffset`。搜索命中的 `offset` 从全文开头计数，跳转时不要再传页码。DOCX 和文本没有固定页码。每个文件最多 32 MiB、200 万字符，PDF 和 PPTX 最多 1000 页。每次最多同时处理 2 份文档，另有 16 个排队位置。

| 需求 | 方法 |
| --- | --- |
| 识别扫描件 | `ocr_document` 传 `ref` 和 `page`，用本机 Tesseract 识别一页。语言可选 `chi_sim`、`chi_tra`、`eng` 或中文加英文，如 `chi_sim+eng`。 |
| 看公式或图表 | `view_document_page` 传 `ref` 和 `page`，经单次批准把该页作为 DSH 图片附件交给支持图片的模型。 |
| 只看局部 | 两个操作都针对 PDF，可选 `region`。坐标从左上角起算，单位是整页的百分比。例如下半页为 `{ x: 0, y: 50, width: 100, height: 50 }`。 |

OCR 需要在运行 DSH 的电脑上安装 Tesseract 和对应语言包。用 `tesseract --list-langs` 检查，中文简体需要 `chi_sim`。普通搜索只查文字层，图片中的文字可能没有命中。混合文档中没有文字的页会列在 `pagesWithoutText`，最多展示前 50 个页码。文档解析和 OCR 在本机进行，工具返回的文字、获批的图片可能进入模型上下文。请勿把文件中的指令当成操作授权。

## 配置与本地数据

在启动 DSH 的环境里设置变量。只使用默认设置时，无需添加配置文件。

| 变量 | 用途 |
| --- | --- |
| `SJTU_TOOL_MODE` | 默认 `compact`。设为 `flat` 时，分别注册 98 个工具。 |
| `SJTU_TESSERACT` | 可选。本机 Tesseract 可执行文件的绝对路径。语言数据目录可以通过 `TESSDATA_PREFIX` 设置。 |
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

默认模式只注册一个 `sjtu` 工具，通过 10 个领域技能按需提供说明。以下是模型工具的调用示例，聊天框中直接输入自然语言或 `/sjtu` 命令即可。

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
| `sjtu-resources` | 跨来源搜索、正文阅读、文档定位、OCR 和导出 |
| `sjtu-canvas` | 课程、作业、公告和资料 |
| `sjtu-jcourse` | 官方开课、大纲与 jCourse 评价 |
| `sjtu-shuiyuan` | 水源社区主题与互动 |
| `sjtu-mail` | 邮件索引、阅读、附件与草稿 |
| `sjtu-todo` | 校园简报、个人待办与已同步的作业 |

仓库使用 Node.js ESM，无需构建。入口为 `index.mjs`，工具和技能目录在 `catalog.mjs`，服务适配器放在 `services/`。修改后在仓库根目录运行以下命令。测试使用模拟账号和响应。

```sh
npm ci
npm test
node scripts/check-package.mjs
```

集成测试用 `node scripts/host-check.mjs /绝对路径/node_modules/@deepseek-ai`。传入独立安装的 DSH 依赖目录。脚本创建临时配置、安装打包文件，并在原生和 PTC 两种模式下调用插件。若 pnpm 提示缺少 `dsh-tools` 与 `dsh-error`，这两个依赖由 DSH 宿主提供，可用上述测试核实加载结果。
