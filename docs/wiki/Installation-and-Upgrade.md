# 安装、升级与卸载

## macOS · Apple silicon

完整版开发构建保留在 [macOS ARM64 工作流](https://github.com/Kumiko-kmk/Copilotix/actions/workflows/desktop-macos.yml)。选择与目标提交一致的成功运行，下载构件并解开外层 ZIP。构件有保留期限。

1. 按[测试指南](https://github.com/Kumiko-kmk/Copilotix/blob/master/docs/MACOS_ACCEPTANCE_ZH.md)核对提交和 SHA-256。测试版本使用 ad hoc 签名，尚未通过 Apple 公证。
2. 打开 DMG，将 Copilotix.app 拖入「应用程序」。若系统阻止打开，请先核对来源及提示，再参考测试指南。无需关闭全局系统保护。
3. 更新前等待任务结束并创建完整备份。按 `⌘Q` 退出后再替换应用。删除应用本体会保留文库、应用数据与钥匙串中的凭据。

## Windows x64

### 下载与安装文件

选择[完整版 1.3.0](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-v1.3.0) 或 [Lite 1.0](https://github.com/Kumiko-kmk/Copilotix/releases/tag/desktop-lite-v1.0.0)。二者可并存，安装和文库相互独立。

| 文件 | 用途 |
| --- | --- |
| `setup.exe` | 独立安装器，已内嵌完整程序，可直接安装 |
| Source code | GitHub 按版本 tag 提供的源码 ZIP／tar.gz，供开发使用 |

从 1.2.0 起，Release 只提供安装包与源代码，校验信息保留在构建流程内部。安装包的签章状态以对应 Release 说明为准，请从本仓库下载。

### 首次安装

1. 下载并运行 `setup.exe`，无需另外下载程序目录或源码。
2. 选择当前用户可写的安装位置，按需创建桌面快捷方式。
3. 完成安装后启动 Copilotix；桌面应用不需要 Python、CUDA 或本地解析模型。
4. 按[服务配置](https://github.com/Kumiko-kmk/Copilotix/wiki/Service-Setup)验证并保存凭据，再选择文献保存位置。

![Copilotix 1.2.0 文库档案](https://raw.githubusercontent.com/Kumiko-kmk/Copilotix/master/docs/images/screenshots/library-1.2.0.png)

*独立示例文库中的档案展示与文本标注。*

安装目录放程序，文献保存位置放论文和处理产物，两者相互独立。程序目录提供 `uninstall.exe`。

### 覆盖升级

1. 等待解析、翻译及问答结束；需要时先[创建完整文库备份](https://github.com/Kumiko-kmk/Copilotix/wiki/Local-Data-and-Export)。
2. 从系统托盘退出 Copilotix。关闭主窗口可能仅隐藏到托盘。
3. 运行新版 Setup 完成覆盖安装。
4. 启动后检查文献、产物、聊天和设置；版本以「关于」或正式发布记录为准。

覆盖升级保留个人资料，不会因为安装到新位置而迁移旧文库。安装器检测程序仍运行时会提示退出，不应强制结束后台任务。

### 卸载与资料保留

卸载默认保留文献、应用数据及系统凭据，可供重装后继续使用。只有确实要清除个人资料时，才勾选清除选项并完成第二次原生确认。覆盖升级和静默卸载不会触发该清理。

如果电脑上还有需要保留的文献或聊天，先确认备份和文库路径，再选择清理。重装到同一电脑时已有凭据可能仍在系统存储；跨电脑恢复备份后需要重新配置凭据。

### 开发副本依赖

源代码构建产生的 `program/Copilotix.exe` 依赖同目录的 DLL、PAK 和 `resources/`。需要直接运行开发副本时须保留完整 `program/`；正式下载的 Setup 已嵌入运行依赖。

详细安装契约见仓库的 [Windows 安装、升级与卸载](https://github.com/Kumiko-kmk/Copilotix/blob/master/docs/WINDOWS_INSTALLATION_ZH.md)。
