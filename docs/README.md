# 文檔索引

先讀根 [AGENTS](../AGENTS.md)，按改動只選一個所屬契約；模組 README 負責公開入口與資料定位，不預載全部文檔。

| 需求 | 唯一入口 |
|---|---|
| 現行交接／未決問題 | [交接](DESKTOP_DEVELOPMENT_ZH.md#待验证事项) |
| 進程／IPC／RPC／DB／原子性／Codex | [架構](ARCHITECTURE_ZH.md)、[模組決策](adr/0001-feature-modules.md) |
| 開發工具／測試選擇／夾具 | [開發](DESKTOP_DEVELOPMENT_ZH.md) |
| CI／打包／安裝驗收／發布 | [發布](DESKTOP_RELEASE_ZH.md) |
| 簽章授權／配置 | [政策](CODE_SIGNING_POLICY.md)、[接入](DESKTOP_RELEASE_ZH.md#签名测试) |
| Markdown／編輯／翻譯格式／導出 | [格式契約](MARKDOWN_FORMAT_ZH.md) |
| 單篇問答／圖片加入／歷史恢復 | [問答](../desktop/src/features/chat/README.md#服務商與隊列) |
| 檔案卡生命週期／輸出／圖片解讀 | [生命週期](PAPER_INSIGHT_ZH.md)、[Brief格式](PAPER_INSIGHT_ZH.md#四部分分析)、[圖片](FIGURE_INSIGHT_ZH.md) |
| UI偏好／校準／動畫 | [介面](UI_PREFERENCES_ZH.md) |
| 文庫備份／分類／Zotero | [維護](LIBRARY_MANAGEMENT_ZH.md)、[分類](LIBRARY_MANAGEMENT_ZH.md#文库分类)、[Zotero](../desktop/src/features/zotero/README.md) |
| 使用者指南／安全／截圖 | [Wiki源](#wiki-维护)、[安裝](WINDOWS_INSTALLATION_ZH.md)、[安全](SECURITY.md)、[截圖](images/README.md#截图来源) |

歷史版本說明留 docs/releases，歷史代碼／搬檔表查 Git，不複製到交接。

## Wiki 维护

docs/wiki/ 是独立 [GitHub Wiki](https://github.com/Kumiko-kmk/Copilotix/wiki) 的版本化来源。保持页面名、侧栏、页脚及已发布图片地址稳定。主仓库合并后才同步页面到 Wiki 仓库；同步需单独授权。
