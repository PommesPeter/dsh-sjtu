# 来源与许可

本插件是独立的上海交通大学服务适配器，基于 [Dela](https://github.com/Chang-Yo/Dela) 的 `0594b35` 版本开发。Dela 的著作权归原作者及贡献者所有。原版与本插件均按 GNU GPL v3.0 或更高版本分发，许可全文见 `LICENSE`。

2026-12-22 的适配：将 `src/sjtu/{campus,academics,timetable,classroom,canvas,jwc,mail,pan,shuiyuan,jcourse}` 中的接口、筛选规则与解析逻辑移植/改写为 Node.js ESM。替换 Electron、Pi、桌面数据库、窗口与应用内审批，改用独立登录、系统钥匙串、本地文件和 DeepSeek Harness 工具与审批服务。未包含 Dela 品牌素材。安装包内的 `.mjs` 为可编辑源代码。

宿主：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（MIT），使用其公开 `dsh.bundle` 和工具 SDK。运行时依赖由包管理器另行安装，各自适用其原许可证。本项目不代表学校、Dela 或 DeepSeek 官方。
