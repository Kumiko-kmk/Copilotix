# README 图像

`docs/images` 只存放文档实际引用的图片。

| 文件 | 内容与来源 | 使用位置 |
|---|---|---|
| `demos/1-home-cipher.gif`、`demos/2-library-browse.gif`、`demos/3-archive-detail.gif` | 完整版真实录屏，未改动像素，2026-10-19 录制 | 根 README |
| `paper-structure.svg` | PDF、Markdown、图组与原页定位的矢量示意图 | 根 README、Wiki 服务配置 |
| `paper-files.svg` | 完整版单篇文献、结果 ZIP 与 macOS 数据库的矢量示意图 | 根 README、Wiki 本地资料与导出 |
| `architecture-processes.png` | 进程职责、IPC／Core RPC、受控资源与凭据库 | 根 README |
| `architecture-document.png` | 来源、基础模型、译文与编辑快照、锚点及重新解析后的匹配 | 根 README |
| `architecture-models.png` | 功能共用入口、额度预算与连接健康状态 | 根 README |
| `library-management.png` | 设置 → 文件存储 → 文档库管理的实际界面，使用临时测试文档库 | [文档库维护](../LIBRARY_MANAGEMENT_ZH.md) |
| `pdf-structure-source.png` | PDF 解析为 Markdown、图片与来源定位的流程示意图 | 历史参考 |
| `local-paper-files-1.1.0.png` | 文献目录、聊天记录、结果 ZIP 与独立数据库的目录示意图 | 历史参考 |
| `screenshots/` | 实际运行截图，见 [截图说明](#截图来源) | Wiki |

## 工作流程图

两张 SVG 为文档绘制，采用独立图形、文本和连线，无外部字体或脚本依赖。页内图表仅用于解释布局。文件名和导出范围按 document、parsing、insight、reader 模块及应用标识核对，可选文件取决于操作与服务返回。早期 [结构示意](pdf-structure-source.png) 和 [1.1.0 目录](local-paper-files-1.1.0.png) 留作历史参考。

## 架构图

三张架构图由 imagegen 于 2026-11-09 生成。校对来源为进程与资源协议、文档模型和模型连接契约。图示用于说明实现，实际交互以运行截图为准。

## 截图来源

screenshots/library-1.2.0.png 录自 2026-10-18 的隔离文库，示例论文为《Factorized Fourier Neural Operators》。另外三张工作台截图录自 2026-10-07 的 1.1.0 版本，使用公开论文《Attention Is All You Need》。问答框中的问题是未发送的草稿。
