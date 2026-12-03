# Copilotix 完整版 macOS ARM64 迁移工程报告

本报告记录 [PR #22](https://github.com/Kumiko-kmk/Copilotix/pull/22) 中已验证到 `b0977f87` 的工程结果。基线为 `ce2601ea`，完整版版本为 1.3.0。该检查点的 Windows 完整版、Lite 和跨系统文库恢复已通过。Apple Silicon 上的依赖安装与编译已通过，应用签名校验失败，阻止了安装镜像验收。后续提交以 PR 中对应 SHA 的 Checks 和产物为准。

## 架构与迁移决策

Renderer 用 React 展示 PDF、翻译、笔记和文库，Preload 通过限定 IPC 暴露能力。Main 管理窗口、凭据和模型服务，Utility 独占 SQLite 和文档计算。这些边界已能跨系统复用。原实现中影响迁移的部分集中在依赖 Windows 可执行文件和目录的发现逻辑、模拟窗口按钮、托盘生命周期，以及专门生成 Windows 安装器的打包链。

| 工作面 | 实现及兼容约束 |
|---|---|
| 窗口与交互 | macOS 使用系统菜单、原生窗口按钮与 Dock 激活。关闭主窗口保留后台任务，关闭阅读器窗口只结束该窗口。应用退出等待 Utility 收尾。Windows 延续托盘和原有窗口实现。 |
| 本机服务 | Codex 继续使用无 shell 的 stdio app-server。macOS 检查程序可执行权限，搜索 PATH、Homebrew 和应用资源目录，关闭连接时处理该连接建立的进程组。Zotero 从 macOS profile 读取首选项，复用现有本机 API 和只读数据库副本路径。 |
| 凭据 | 两个平台沿用原生 keyring 绑定。Windows 的 service/account 标识保持兼容。密钥不随数据库备份迁移，Mac 上的使用者在本机重新配置。 |
| 数据恢复 | 文库 v1 清单和 SQLite schema 延续原格式。恢复过程保留目标机器的 Codex 可执行路径，重写文献存储路径并恢复可移植的模型设置。原件复制、哈希校验和数据库事务切换仍按既有顺序执行。 |
| 打包与构建 | 复用 Electron、Vite、pnpm lockfile 和版本号。macOS 入口仅打包完整版，校验 ARM64 二进制、Electron fuses、签名、原生 Keychain 模块以及已挂载 DMG 内的程序。Windows 完整版与 Lite 继续各走自己的构建和安装验证。 |
| 依赖治理 | 删除 pnpm 11 已废弃的 `onlyBuiltDependencies` 配置，以及 lockfile 中不存在的 `better-sqlite3` 安装脚本授权。现有 SQLite 持久化使用 Node 的 `DatabaseSync`。 |

## 性能测量

3D 文库为最多 1,729 张卡片分配实例缓冲区。每个槽包含 16 个变换矩阵分量和两组各 3 个颜色分量，共 88 字节。旧实现每次更新上传整个池。新实现将每次需要绘制的实例连续写在池的前部，只标记这一段；若两次布局之间没有渲染，后一次覆盖待上传范围。

| 初次分配之后的布局 | 原实现上传字节数 | 新实现上传字节数 |
|---|---:|---:|
| 普通浏览上限 549 张 | 152,152 | 48,312 |
| 1 张 | 152,152 | 88 |
| 0 张（此前一轮已上传） | 152,152 | 0 |
| 全容量 1,729 张 | 152,152 | 152,152 |

使用 lockfile 中的 Three.js 0.183.2 和记录型 WebGL 接口，统计 `WebGLAttributes.update` 调用 `bufferSubData` 的字节数。普通浏览上限下，三项缓冲区的每轮传输量下降 68.25%。可用 `pnpm --dir desktop exec vitest run tests/features/library/archiveInstanceUploads.test.ts` 重现，包括布局合并用例。真机帧率、功耗和整机响应时间仍待测量。

备份清单原先为每个文件线性扫描所有文档 ID。现在先建立 ID 集合，再按规范化路径中的文档段查归属，减少了文件数与文档数乘积级别的比较。文件校验仍逐字节执行 SHA-256，未对恢复总耗时给出提升比例。

## 基线、执行分工与审核

上游 PR #21 的头提交 `bea83964` 与本次起点的 Git tree 都是 `60a0c2e23bab62de865fe42e797c627dd252fcff`。该树已有 Windows 完整版的静态检查、构建及三个 E2E 分片，以及 Lite 的构建和安装验证。完整版安装器验收在该基线运行中跳过。[完整版基线](https://github.com/Kumiko-kmk/Copilotix/actions/runs/46388845737) · [Lite 基线](https://github.com/Kumiko-kmk/Copilotix/actions/runs/46388845776)

| 独立工作分支或角色 | 交付与复核 |
|---|---|
| `work/macos-native` | Codex、Zotero 和原生凭据适配及相应测试。 |
| `work/macos-desktop` | 原生菜单、窗口控制、退出处理和 macOS 专项窗口 E2E。另行审查打包 GUI 测试是否可能访问个人钥匙串或文档目录。 |
| `work/macos-storage` | 文档归属索引、大小写冲突拒绝、备份与恢复时的本机 CLI 设置处理。 |
| `work/macos-performance` | Three.js 上传范围和测量用例，以及集成分支的 Windows 完整版、Lite 回归触发。 |
| `work/macos-build` | ARM64 打包、签名与安装镜像校验。根据交叉审查，将打包后真实 GUI 启动限制在一次性托管账户。 |
| 环境验证、独立审核与集成 | 在 Linux checkout 使用 Node 24.19.0 和 pnpm 11.19.0 运行静态与定向测试。独立审核发现初版 macOS CI 未运行原生窗口用例，以及 mock 凭据测试无法验证 Apple Keychain。集成分支加入原生窗口测试和跨机文库夹具，真实钥匙串往返须查看相应后续运行。 |

原 Windows 开发终端的命令执行器在启动时遇到 CET 错误。本地编译检查来自 Linux x64，Windows 安装行为和 Darwin 原生行为分别以对应的 CI Runner 和真机记录为依据。

## 验证记录

| `b0977f87` 的验证项 | 结果与证据 |
|---|---|
| Windows x64 完整版 | checks、三个 E2E 分片和 build 通过。[上游运行](https://github.com/Kumiko-kmk/Copilotix/actions/runs/46884394596) |
| Windows x64 Lite | verify 通过，发布步骤跳过。[上游运行](https://github.com/Kumiko-kmk/Copilotix/actions/runs/46884394919) |
| Windows → Apple Silicon 文库 | Windows 以迁移前提交生成真实格式备份，上传到同一运行的 Mac 作业。恢复后重新打开数据库、比对原件 SHA-256、解析 PDF、检查译文和图片内容，并通过应用存储接口读取笔记、问答轮次和草稿。两个作业通过。[上游运行](https://github.com/Kumiko-kmk/Copilotix/actions/runs/46884394950) |
| Linux x64 开发验证 | 对与该提交相同的 Git tree，冻结依赖安装、typecheck、lint、依赖边界、bundle 和 Utility smoke 通过。定向测试通过 34 项，跨机交换用例在 Linux 跳过。 |
| macOS ARM64 完整版 | 架构断言、冻结依赖安装与 `pnpm desktop:build` 通过。electron-builder 在 fork PR 中跳过签名，`codesign --verify --deep --strict` 报错。后续安装镜像、GUI、原生集成测试及产物上传在该次运行中跳过。[失败日志](https://github.com/Kumiko-kmk/Copilotix/actions/runs/46884394636/job/143602280569) |

## 下载与真机验证

成功的 macOS 构建以 Actions Artifact 交付 `.app.zip`、`.dmg` 和 SHA-256 清单。下载时核对提交 SHA、工作流及必需测试的结论。仅在代码运行于 Apple Silicon、镜像内签名和启动均通过、实际产物可取得后，才可开始安装验收。实机还需检查 Finder 首次启动、系统权限与钥匙串提示、长任务退出、Retina 图形表现、个人安装的 Codex 和 Zotero，以及迁移后继续读写。结果在同一 PR 反馈。[真机验收指南](MACOS_ACCEPTANCE_ZH.md) · [文库恢复契约](LIBRARY_MANAGEMENT_ZH.md) · [打包说明](DESKTOP_RELEASE_ZH.md)
