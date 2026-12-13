# Copilotix 使用指南

本指南以主分支完整版为准。Windows 正式版本和 Lite 的功能以各自发布说明为准。macOS 目前提供 Apple silicon 测试构建。

Copilotix 将 PDF 解析、中文翻译、原文对照与论文 AI 问答放进同一个桌面阅读工作台。文献产物和对话保存在本地；解析、翻译和问答按实际配置调用在线服务。

[Windows 完整版 1.3.0](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-v1.3.0) · [Lite 1.0](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-lite-v1.0.0) · [macOS 测试指南](https://github.com/Kumiko-kmk/Copilotix/blob/master/docs/MACOS_ACCEPTANCE_ZH.md) · [仓库 README](https://github.com/Kumiko-kmk/Copilotix#readme)

![1.2.0 实际运行：文库档案与标注](https://raw.githubusercontent.com/Kumiko-kmk/Copilotix/master/docs/images/screenshots/library-1.2.0.png)

*独立示例文库中的《Factorized Fourier Neural Operators》。这是实际运行截图，档案分析仍需结合原文核对。*

## 从这里开始

1. [下载安装](https://github.com/Kumiko-kmk/Copilotix/wiki/Installation-and-Upgrade)：下载、安装与覆盖升级。
2. [配置服务](https://github.com/Kumiko-kmk/Copilotix/wiki/Service-Setup)：MinerU Token、翻译来源及问答凭据。
3. [处理第一篇论文](https://github.com/Kumiko-kmk/Copilotix/wiki/First-Paper)：导入、任务进度、阅读、标注与导出。

## 按任务查找

| 你想做什么 | 指南 |
| --- | --- |
| 同时查看 PDF、原文和中文；拖动、拆分与最大化视图 | [阅读工作台](https://github.com/Kumiko-kmk/Copilotix/wiki/Reader-Workbench) |
| 向当前文献提问，加入选区并查看引用；重开后继续对话 | [论文 AI 问答](https://github.com/Kumiko-kmk/Copilotix/wiki/Paper-AI-Chat) |
| 查找本地文件、导出 Markdown／ZIP、备份和迁移文库 | [本地资料与导出](https://github.com/Kumiko-kmk/Copilotix/wiki/Local-Data-and-Export) |
| 排查凭据、任务、聊天恢复、布局或图片问题 | [常见问题](https://github.com/Kumiko-kmk/Copilotix/wiki/FAQ) |

文库中的完整档案包含摘要、背景、结论和讨论。可从原文、译文和图组定位至 PDF，整理段落、添加笔记或将内容带入问答。也可从[本机 Zotero](https://github.com/Kumiko-kmk/Copilotix/blob/master/desktop/src/features/zotero/README.md)导入文献。

问答支持 Qwen、DeepSeek 的预设模型及本机 Codex，使用「服务连接」中相应凭据，独立于翻译模型选择。每篇文献的回答、草稿、选区与模型保存在对应 `chat/` 目录，重新打开恢复。

## 使用前了解

- 正式导入格式为 **PDF**，Markdown 是解析、翻译和导出产物。
- 解析会将 PDF 上传到 MinerU。档案和翻译会自动使用已配置的服务，问答发送前请确认所选模型与资料权限。服务凭据需自行配置。
- Release 只提供安装包与源代码，签章状态以对应版本说明为准，请从本仓库下载。
- 结果 ZIP 包含原稿和已有聊天文件。分享前检查对话、草稿、选区、笔记及编辑记录。完整文库备份不含系统 API 凭据。

技术与维护说明见 [工程文档索引](https://github.com/Kumiko-kmk/Copilotix/blob/master/docs/README.md)。Wiki 的版本化源文件见 [docs/wiki](https://github.com/Kumiko-kmk/Copilotix/tree/master/docs/wiki)。
