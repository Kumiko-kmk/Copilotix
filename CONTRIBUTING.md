# 参与 Copilotix

请遵守[社区行为准则](CODE_OF_CONDUCT.md)。欢迎使用中文或英文在 [Issues](https://github.com/Kumiko-kmk/Copilotix/issues/new/choose) 提交问题、想法或最小复现。安全问题请使用[私密报告](docs/SECURITY.md)。提及论文时可用公开示例、自制 PDF 或简化的版面坐标。

## 本地开发

使用 Node.js 24.19.0 和 pnpm 11.19.0，在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm desktop:dev
```

在 Windows x64 或 Apple silicon 上验证完整版。Lite 的开发入口为 `pnpm --dir desktop dev:lite`。启动前核对文库存储路径和凭据配置。自动交互测试使用隔离文库，真实服务测试会上传内容并消耗服务额度。

## 提交前

1. 从 `master` 创建分支。将修复、回归测试和对应契约放在一起。模块边界见[架构](docs/ARCHITECTURE_ZH.md)。
2. 先跑 `pnpm desktop:test --module reader` 等受影响模块，再运行下方检查。构建后的交互测试与平台要求见[开发指南](docs/DESKTOP_DEVELOPMENT_ZH.md)。
3. 在 PR 里注明复现步骤、平台、验证结果和剩余风险。说明旧文库、暂停恢复或导出格式的影响。截图使用临时文库，检查路径、密钥、签名链接与聊天记录。

```sh
pnpm docs:check
pnpm desktop:typecheck
pnpm desktop:lint
pnpm desktop:deps
pnpm desktop:test:full
pnpm desktop:build
git diff --check
```

文档检查按 Git 索引核对目标名称、大小写和标题锚点。请先把新增文档和图片加入暂存区。指南源文件在 [docs/wiki](docs/wiki)。图片来源与说明见[图像索引](docs/images/README.md)。请保留开源许可与[第三方声明](THIRD_PARTY_NOTICES.md)。PR 使用 CI 构件验证安装程序，公开版本由维护者按[发布流程](docs/DESKTOP_RELEASE_ZH.md)单独管理。
