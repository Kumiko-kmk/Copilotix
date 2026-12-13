# Copilotix

<div align="center">

**读论文，也读懂论文。**

[Windows 完整版](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-v1.3.0) · [Windows Lite](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-lite-v1.0.0) · [macOS 测试指南](docs/MACOS_ACCEPTANCE_ZH.md) · [使用指南](https://github.com/Kumiko-kmk/Copilotix/wiki) · [反馈](https://github.com/Kumiko-kmk/Copilotix/issues/new/choose)

[![Windows 构建](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-windows.yml/badge.svg?branch=master)](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-windows.yml)
[![macOS 构建](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-macos.yml/badge.svg?branch=master)](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-macos.yml)
[![Lite 构建](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-lite-windows.yml/badge.svg?branch=master)](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-lite-windows.yml)

</div>

Copilotix 是一款面向科研论文的桌面阅读工具。导入 PDF，先从档案了解论文的背景、结论与局限，再对照原文、译文和图表核实细节。批注、对话与文库保存在本机。

## 从文库走进论文

![完整版文库浏览](docs/images/demos/2-library-browse.gif)

用标题或文件名搜索论文。展开档案可查看摘要、背景、结论和讨论，点击封面即可进入阅读。

![完整版档案展开](docs/images/demos/3-archive-detail.gif)

## 阅读，让线索连起来

| 对照阅读 | 带着上下文提问 | 留下自己的理解 |
|---|---|---|
| PDF、原文、中文与问答自由拆分 | 段落、选区和图片加入对话 | 高亮、下划线、笔记与双击编辑 |
| 内容块定位，公式与表格呈现 | 可定位引用带你回到论文 | 引用卡片悬停查看、点击复制 |
| Qwen、DeepSeek 与本机 Codex | 对话与模型选择按论文保存 | Markdown、图片与结果 ZIP 导出 |

通过 [Zotero](desktop/src/features/zotero/README.md) 导入文献，接着阅读和整理。

<details>
<summary>查看完整版首页</summary>

![完整版首页与导入](docs/images/demos/1-home-cipher.gif)

</details>

## 一组子图如何对应到 PDF

![PDF 经 MinerU 解析为正文和图片，阅读器用版面、图注和块映射识别子图并定位原页](docs/images/paper-structure.svg)

阅读器结合栏宽、子图的行列位置和图注，尽量还原双栏、跨栏和上下排列的图组。遇到正文隔断、坐标冲突或归属不明时，保留解析图片供核对。点选已定位的内容块，可回到 PDF 对应位置。

## 选择你的工作台

| | 完整版 | Lite 1.0 |
|---|---|---|
| 文献入口 | 可视化文库、档案展开 | 列表侧栏、标题搜索、置顶与分类 |
| 阅读 | PDF、原文、中文、问答四视图 | 四视图、双论文分屏、独立窗口 |
| 界面 | 完整档案场景与首页特效 | 静态加载、简洁首页 |
| 设置 | 多密钥与模型配置 | 服务、存储、外观 |
| 安装 | 独立程序与数据 | 独立程序与数据，可并存 |

**Windows x64** 可下载[完整版 1.3.0](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-v1.3.0) 或 [Lite 1.0](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-lite-v1.0.0)。两个版本使用独立文库和凭据。[Lite 更新说明](docs/releases/lite/1.0.0.zh-CN.md)

**macOS · Apple silicon** 的完整版目前提供[开发测试构建](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-macos.yml)。DMG、ZIP 和校验值随成功的 CI 运行提供。构建采用本地临时签名，尚未通过 Apple 公证。请按[真机验收指南](docs/MACOS_ACCEPTANCE_ZH.md)核对来源与摘要。

## 开始使用

1. 按平台[安装应用](https://github.com/Kumiko-kmk/Copilotix/wiki/Installation-and-Upgrade)，在「设置 → 文件存储」确认文库位置。
2. 在「服务连接」配置 MinerU Token 和模型 API Key，或连接本机 Codex。测试连接、保存并在模型设置中确认启用的服务。
3. 选择一份可以上传的 PDF，确认处理方式后开始解析。译文与档案会在解析后并行生成。可从文库进入阅读器查看进度。

主分支对单篇 8–30 页且不超过 8 MiB 的 PDF 提供「按页段并行解析」。开启后会将同一 PDF 向 MinerU 上传两次或三次，重叠页增加服务用量。拼接校验不通过时会重新按整篇解析。取消勾选即可只提交一次。实际耗时也受网络、服务排队和模型响应影响。

[第一篇论文](https://github.com/Kumiko-kmk/Copilotix/wiki/First-Paper) · [服务配置](https://github.com/Kumiko-kmk/Copilotix/wiki/Service-Setup) · [阅读工作台](https://github.com/Kumiko-kmk/Copilotix/wiki/Reader-Workbench) · [常见问题](https://github.com/Kumiko-kmk/Copilotix/wiki/FAQ)

## 本地资料与分享

![原稿、正文、译文和档案按文献存储，结果 ZIP 和应用数据库的范围不同](docs/images/paper-files.svg)

- **处理前** 请确认文献允许上传。PDF 发给 MinerU，翻译、档案和问答使用所选服务。凭据保存在 macOS 钥匙串或 Windows 凭据管理器中。
- **分享前** 请检查结果 ZIP 中的原稿、问答、草稿、选区和笔记。只分享正文时，可另存 Markdown 和关联图片。
- **换电脑前** 在文档库管理中创建[完整备份](docs/LIBRARY_MANAGEMENT_ZH.md)，保留清单、数据库与文献目录。迁移后重新配置凭据。

## 开发与贡献

<details>
<summary>查看进程、文档模型与模型调用架构</summary>

### 进程与职责

![Renderer、Main、Utility 的职责与通信路径](docs/images/architecture-processes.png)

React 负责交互，Main 管理窗口、权限与模型请求，Utility 拥有 SQLite 和文档计算。Core RPC 传递小型描述，大资源经受控协议读取。

### 一份文档，多种视图

![文档来源、基础模型、版本化快照与内容消费者](docs/images/architecture-document.png)

原始内容、译文和用户编辑分别保留版本，组合为共享快照。阅读、翻译、问答、导出和档案沿用同一套块身份与映射。重新解析后只关联唯一匹配的内容。

### 共享模型调用

![模型请求预算、连接健康状态与冷却后的单请求试探](docs/images/architecture-models.png)

各功能保留自己的提示词，共享连接检查、排队预算与用量记录。故障连接进入冷却，后续请求快速跳过。恢复由新请求触发单次试探。

</details>

开发环境使用 **Node.js 24.19.0 · pnpm 11.19.0**。

```powershell
pnpm install --frozen-lockfile
pnpm desktop:dev
pnpm --dir desktop dev:lite
```

[架构](docs/ARCHITECTURE_ZH.md) · [开发与测试](docs/DESKTOP_DEVELOPMENT_ZH.md) · [发布](docs/DESKTOP_RELEASE_ZH.md) · [参与贡献](CONTRIBUTING.md) · [社区准则](CODE_OF_CONDUCT.md) · [图像来源](docs/images/README.md)

## 许可与致谢

[MIT](LICENSE.md)。感谢 MinerU、Electron、React、PDF.js、KaTeX 等开源项目。[第三方声明](THIRD_PARTY_NOTICES.md) · [安全反馈](docs/SECURITY.md)
