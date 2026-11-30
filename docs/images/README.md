# README 图像

`docs/images` 只存放文档实际引用的图片。

| 文件 | 内容与来源 | 使用位置 |
|---|---|---|
| `demos/1-home-cipher.gif`、`demos/2-library-browse.gif`、`demos/3-archive-detail.gif` | 完整版真实录屏，未改动像素，2026-10-19 录制 | 根 README |
| `architecture-processes.png` | 进程职责、IPC／Core RPC、受控资源与凭据库 | 根 README |
| `architecture-document.png` | 来源、基础模型、译文与编辑快照、锚点及重新解析后的匹配 | 根 README |
| `architecture-models.png` | 功能共用入口、额度预算与连接健康状态 | 根 README |
| `library-management.png` | 设置 → 文件存储 → 文档库管理的实际界面，使用临时测试文档库 | [文档库维护](../LIBRARY_MANAGEMENT_ZH.md) |
| `pdf-structure-source.png` | PDF 解析为 Markdown、图片与来源定位的流程示意图 | Wiki 服务配置 |
| `local-paper-files-1.1.0.png` | 文献目录、聊天记录、结果 ZIP 与独立数据库的目录示意图 | Wiki 本地数据与导出 |
| `screenshots/` | 实际运行截图，见 [截图说明](screenshots/README.md) | Wiki |

三张架构图由内置 imagegen 生成，按 `docs/ARCHITECTURE_ZH.md`、`features/document/README.md` 和 `platform/models/README.md` 校对，用于说明架构，不是界面截图；[提示词与校对记录](architecture-prompts.md)。示意图须与应用截图分别标注。
