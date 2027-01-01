# dsh-sjtu

[English](README.en.md) · [npm](https://www.npmjs.com/package/dsh-sjtu) · [下载安装包](https://github.com/PommesPeter/dsh-sjtu/releases/latest) · [图文使用指南](docs/guide.md)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里使用上海交通大学的校园服务，查课表、看作业、找课堂回放。

> 把下周的课表和 Canvas 作业排在一起。按天列出教室和截止时间，提醒我哪些作业要在上课前交。

公开教务通知和本机待办无需登录。课表、作业和邮件等个人数据按需授权。

## 快速开始

### 从 npm 安装插件

**桌面版**：打开 **插件 → 添加插件 → 安装第三方插件**，在「包名或地址」粘贴下面的 [npm 包名和版本](https://www.npmjs.com/package/dsh-sjtu)，确认来源后点 **安装**。无需先在终端运行 npm。

```text
dsh-sjtu@1.9.0
```

![从侧栏打开插件，点击添加插件旁的箭头，选择安装第三方插件](docs/images/zh-install.png)

**Web 版**：在运行 DSH 的电脑上执行，使用其他配置时将 `web` 换成对应名称：

```sh
dsh plugin --profile web add dsh-sjtu@1.9.0
```

安装后确认 **上海交大校园服务** 已启用，按提示重启 DSH。在对话框输入 `/sjtu`，看到命令列表即表示已加载。不登录也能试试 `/sjtu news 考试`。详见[安装图解与旧版升级](docs/guide.md#安装)。

### 仅安装命令行工具（可选）

只想在终端检查插件是否装好，可以运行 `npx dsh-sjtu@1.9.0 doctor --profile desktop`。经常使用时，可全局安装：

```sh
npm install -g dsh-sjtu@1.9.0
dsh-sjtu doctor --profile desktop
```

全局安装只提供 `dsh-sjtu` 命令，不会把插件添加到 DSH，也不会升级桌面版中已有的插件。详见[独立诊断](docs/guide.md#独立诊断)。

### 其他安装来源

npm 镜像尚未同步时，可在「包名或地址」填入 `https://github.com/PommesPeter/dsh-sjtu`，或选择[下载的发布包](https://github.com/PommesPeter/dsh-sjtu/releases/latest)（`.tgz`）。

已启用 DSH [自定义插件索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)的用户，可在「插件 → 发现 → 添加索引源」填入本项目维护的索引地址。安装来源固定到已发布的 Git 提交。

```text
https://raw.githubusercontent.com/PommesPeter/dsh-sjtu/main/market.json
```

## 连接账号

输入 `/sjtu login`，或打开 **设置 → 交大账号**，按[账号连接图解](docs/guide.md#账号与邮件)选择服务。请在账号面板或学校登录页填写凭据，不要把密码、令牌或 Cookie 发到对话里。

| 想做的事 | 需要连接 |
| --- | --- |
| 查课表、考试、成绩、培养方案和官方课程大纲 | 校园统一登录（jAccount） |
| 看课堂回放、读文稿、访问交大云盘 | 同一个 jAccount |
| 查作业、公告，搜索和下载课程资料 | [Canvas 个人访问令牌](https://oc.sjtu.edu.cn/profile/settings) |
| 查课程评价、教师和选课记录 | [jCourse API Key](https://course.sjtu.plus/api-key) |
| 搜索、阅读或导出水源帖子 | 水源社区授权，默认只读 |
| 查邮件、保存附件、准备回复草稿 | 交大邮箱地址和密码 |

校园统一登录会在运行 DeepSeek Harness 的电脑上打开浏览器，完成验证后自动关闭。部分校内页面需要校园网或 VPN。

## 试试这样问

- **查找出处**　这门课在哪里要求“5 次提问”？一起查作业说明、评分标准、公告和课件，引用原文并标注页码，列出没能读取的文件。
- **核对作业**　这次作业允许交什么格式？列出评分标准，区分截止时间和关闭时间。
- **资料对照**　找出 Canvas 和邮件附件里的项目要求，比较两份文档的截止日期。
- **课件定位**　课件里哪几页讲了 PPO？按页码列出公式、直观解释和出处。
- **课程复习**　整理机器学习第六周的课表、课件、课程公告和待交作业，遇到同名教学班先让我选。
- **课表**　下周二有哪些课只间隔十分钟？把前后两节课的教室列在一起。
- **复习**　找到上周数据结构课的回放，总结第 15 到 30 分钟的内容，给每个要点标上时间。
- **选课**　对照数据结构的官方大纲和近两年的 jCourse 评价，分开列出考核要求和同学反馈。
- **邮件**　找出本周教务办发来的邮件，提取需要我回复的事项，拟一封草稿。

## 常用命令

手动输入 `/sjtu` 命令会直接执行，不消耗模型额度。

| 命令 | 用途 |
| --- | --- |
| `/sjtu` | 查看帮助 |
| `/sjtu login` | 打开账号面板 |
| `/sjtu status` | 查看绑定状态 |
| `/sjtu today` | 查看今天的课、个人待办、七天内截止的作业和近期课件 |
| `/sjtu week` | 查看从今天起七天的日程 |
| `/sjtu news` | 查看最新教务通知，可追加关键词 |
| `/sjtu add 归还图书` | 添加一条个人待办 |
| `/sjtu todos` | 查看个人待办和已同步的 Canvas 作业，可追加关键词 |
| `/sjtu done <UUID>` | 将个人待办标为完成，重新打开用 `/sjtu reopen <UUID>` |
| `/sjtu remove <UUID>` | 用完整编号删除个人待办 |

简报按上海时间显示，默认使用已同步的数据。输入 `/sjtu week live` 可联网查作业、考试和教务通知。想一起看已同步的未读或星标邮件标题，追加 `mail`。详见[简报与课程关联](docs/guide.md#简报与课程关联)。

## 数据与权限

- 模型修改线上数据、变更个人待办或导出到指定目录时，**每次都需要你批准**。jCourse 上的记录不影响学校的正式选退课。
- 模型**只能保存邮件草稿**。发送前需要你在[本机终端](docs/guide.md#发送邮件)核对收件人、正文和附件并确认。
- 文档在本机解析。扫描版 PDF 可选用本机 Tesseract 识别。将 PDF 页面或局部截图交给视觉模型前，会单独询问你。[文档阅读指南](docs/guide.md#按页阅读与识别)
- 凭据默认加密保存。课表和 Canvas 缓存按账号区分，**个人待办、下载和草稿**在同一系统用户下共享。断开账号不会删除这些文件。
- 模型服务商可能收到对话中的课程和邮件内容。请只在可信的个人实例上使用。

## 致谢

感谢 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 团队开源插件框架，提供工具调用、技能加载和用户审批机制。

特别感谢 [Dela](https://github.com/Chang-Yo/Dela) 的作者和贡献者开源交大校园服务的实现。

---

[项目仓库](https://github.com/PommesPeter/dsh-sjtu) · [GPL-3.0-or-later](https://github.com/PommesPeter/dsh-sjtu/blob/main/LICENSE)

本项目由社区维护，与上海交通大学及 DeepSeek 无官方隶属关系。
