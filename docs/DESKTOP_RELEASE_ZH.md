# Windows 桌面发布

## 本地开发包

使用 [開發工具版本](DESKTOP_DEVELOPMENT_ZH.md)，僅使用者要求時打包：

```powershell
pnpm desktop:build:bundles
pnpm desktop:release:from-built
```

desktop:release 會先 build；不可並行打包，僅源碼與 out 均未改變才可重用 out。預設 COPILOTIX_RELEASE_MODE=development。Electron 下載失敗可暫設 COPILOTIX_USE_INSTALLED_ELECTRON=1，僅接受本工作區同版本 dist，用完清除變數，不改依賴來源或門禁。

- release/setup.exe 為安裝入口；uninstall.exe、安裝說明與 advanced 校驗資料為內部交付。
- release-artifacts/<build-id>/ 包含緊湊 ZIP 及 program/Copilotix.exe 開發副本；不可單獨搬 EXE。
- ZIP 只有一個版本根目錄，含 Setup、卸載入口、說明、內部校驗資料，runtime 已嵌入 Setup，不重複放 program。
- manifest schema 5：distribution=compact-setup、runtime.embeddedIn；外層 artifactDirectory 指 ZIP、runtimeArtifactDirectory 指開發副本。外層含 transport.sha256、不進 ZIP；內層 bundle-manifest 不含外部路徑或自引用 ZIP hash。

封裝只在精確 .release-next-<buildId> staging：驗四 bundle、獨立 uninstall-cleanup.js、ASAR entry、keyring unpack、locale、fuses、資源及體積；以同一 runtime 生成 Setup，前後 EXE／ASAR bytes 不變。fuses 在簽名前寫入讀回；簽後改資源須重簽並重算 hash。重新解壓驗入口、hash／簽章，packaged smoke 僅接受版本匹配 marker 與空 stderr。CLI smoke 不建 renderer 窗口。

runtime-file-times.mjs 只更新 staging runtime 時間戳，不改依賴、內容、簽章或文庫。全部成功才原子替換 release；失敗還原舊 release、保留 staging。成功只清上一成功構建中已驗證的受限產物路徑。硬限 ASAR 40MiB、Setup 180MiB、ZIP 155MiB；runtime 360MiB 目前列 ADVISORY_RELEASE_LIMITS，只警告，恢復硬限須從清單移除。Renderer-only 依賴放 devDependencies，Main 純 JS 優先 bundle，原生／刻意 externalize 才留 dependencies。

## GitHub 正式发布

### CI 调度与验收证据

Windows CI 在单元测试与覆盖率之前串行准备 Electron，避免多个测试进程同时触发延迟下载。下载最多尝试 3 次；失败即停止，不重试测试、不放宽断言。安装包仍通过完整封装与安装验收。

PR 及合併到 `master` 後均執行 Windows 完整版與 macOS 整合檢查，Lite 和跨平台文庫測試按工作流條件執行。`master` 的受影響範圍使用 push 前的 SHA。移植整合分支 `port/macos-arm64-full` 仍走 Windows 全量開發驗收。PR、分支和普通手動執行只保留 CI 產物。公開發行需要明確的版本 tag 並通過獨立門檻。

- PR／普通手動：checks 跑 docs:check、lint、typecheck、deps、受影響單測＋必跑安全集；3 個 e2e runner 並行 build 並選受影響 spec，每個單 worker。全局改動仍全量。僅受影響模式容許空分片，tag 全量不容許。
- 必需檢查仍叫 build，以 always() 等待 checks 與全部 e2e；只有兩者 success 才通過，取消／跳過／失敗均拒絕。publish 依賴此門檻及 e2e。回復調度須同步工作流與選擇器，不可僅移除依賴。
- tag／full_validation：完整回歸與覆蓋率（第1片）、全部 E2E、checks 完整構建封裝、fuses／簽章／smoke、隔離安裝生命週期、下載解壓刪除、遠端資產數量與 hash。archive_diagnostic 僅專項診斷，不替代完整發布驗收。
- 報告留7天：Copilotix-Windows-verification-reports 為封裝／安裝證據；Copilotix-Windows-e2e-reports-<n> 為 trace／截圖／HTML，第1片另含全量 JUnit／coverage；單測結果在 desktop/unit-test-results。

變更工作流須驗證 YAML、actionlint、矩陣與受保護分支所需的 `build` 狀態，並以同一提交的實際 CI 結果驗收。第三方 Action 固定到穩定版本的完整提交並標註版號，升級時核對其 action.yml 使用 Node 24，checkout 不保留憑據。Windows 發布任務不自動掛載套件管理器快取。失敗先看斷言、trace 與階段，禁止以重試或更改產品門檻掩蓋回歸。軟體 WebGL 結果不能代替實機 GPU 驗證。

### 版本、签章与公开发布

tag 嚴格為 desktop-v<desktop/package.json version>。docs/releases/<版本>.zh-CN.md 首行作 Release 標題，沿用首版簡體中文分節，充分說明變更、下載安裝、服務設定、升級資料保留及限制；缺檔／版本不符停止。PR 說明包含行為變化、風險、驗證範圍，不以綠燈代替產品契約。

簽章授權、精確 tag 例外唯一依據為 [CODE_SIGNING_POLICY](CODE_SIGNING_POLICY.md)；後續版本不繼承1.3.0未簽名授權。當前直接支持 PFX/P12：WIN_CSC_LINK、WIN_CSC_KEY_PASSWORD；Token／HSM／雲簽需改造，見 [配置](#签名测试)。正常正式構建缺可信證書即失敗，forceCodeSigning；主程式、Setup、卸載器 Authenticode Valid 並記 manifest 主體。自簽不能代替。

build 僅 contents:read，publish 僅 contents:write。自1.2.0起草稿只上傳 **setup.exe**，源碼 ZIP／tar.gz 由 GitHub tag 自動提供；內部 ZIP、SHA、manifest 不公開。回讀草稿恰好一項上傳資產，下載比內部 SHA-256 並按政策驗簽才公開；任一門禁失敗保持未發布，不改寫綠狀態。

## 安装生命周期验收

- desktop:test:installer：隔離位置測首次安裝／覆蓋升級／卸載保留資料／重裝；唯一標記與測試憑據、原庫只讀 hash。預檢已有安裝／快捷方式／實例即拒絕，不繞過保護。
- desktop:test:release-download：本地 HTTP 下載、整包與入口 hash、解壓及實際刪除；不等於 GitHub 下載驗收。
- desktop:test:release-download:install：獨立 GUID、Unicode／空格 Temp 路徑、同一 installer.nsh 和最終 EXE／ASAR、實際卸載器，驗既有安裝／庫／登記不變；不冒充互動清資料 UI。
- desktop:test:installer:wizard：原生向導在隔離位置檢查中文／空格路徑、桌面圖示選項、快捷方式、運行中保護與取消。安裝器字陣 sidebar164×314、header150×57，由 scripts/generate-installer-assets.ps1 生成；頁序／控件ID／文案為測試契約。

下載驗收證據：desktop/test-artifacts/release-download-acceptance.json、isolated-launcher-acceptance.json。packaged smoke 前須有 Setup、uninstaller、manifest、ZIP，其餘源碼 E2E 只需 bundle。真實付費服務與個人安裝不在這些驗收範圍。

## Lite 版獨立安裝

Lite 與完整版是兩個互不相干的安裝。差異集中在 `src/app/contract/appIdentity.mjs`（Main、卸載 Utility、打包腳本共用）；完整版的值已在使用者機器上生效，不得改動。

| | 完整版 | Lite |
|---|---|---|
| appId／產品名／執行檔 | `com.kumiko.copilotix.translation`／Copilotix／Copilotix.exe | `com.kumiko.copilotix.lite`／Copilotix Lite／CopilotixLite.exe |
| userData（%APPDATA%） | Copilotix-Translation-v2 | Copilotix-Lite |
| Windows 憑據服務 | Copilotix-Translation | Copilotix-Lite |
| 預設文檔目錄（文檔） | Copilotix | Copilotix Lite |
| 安裝 GUID | 14328922-… | 0bd267d6-… |
| 發布目錄 | release/ | release-lite/ |

- 資料與密鑰不共用；使用者可用「導出／導入論文數據」帶走資料，API 密鑰仍須重新填寫。單實例鎖跟隨 userData，兩版可同時運行。
- 卸載清理的 userData 資料夾在 Utility 建構時固定（`--mode lite`），不取自請求，因此 Lite 卸載不會碰到完整版的資料或憑據，反之亦然；憑據服務由 Main 依同一身份傳入。
- `pnpm desktop:release:lite` 先建構 out-lite，打包期間暫時把它放到 desktop/out（asar 內路徑各版相同），結束後刪除 out；重跑完整版 E2E 或打包前須重建。中斷時殘留的標記會讓 `from-built` 拒絕打包。其他門禁（fuses、簽章、packaged smoke、ZIP 校驗、體積上限）與完整版相同。
- electron-builder 合併陣列，覆寫只用純量；教程 PDF（約 2 MB）因此仍隨 Lite 打包而不使用。

`pnpm desktop:test:installer:lite` 用真實 Setup 在 Temp 內的中文／空格路徑驗收：向導文案、拒絕全機安裝、安裝與啟動、單實例、運行中拒絕安裝／卸載且不強殺、覆蓋安裝保留資料、卸載保留資料、下載版 uninstall.exe 只跟隨 Lite 的登記、清資料（確認框須只列 Lite 路徑才點確認，否則取消）。開始前記錄完整版的登記值、程式雜湊、快捷方式、資料、文庫清單與憑據名稱，每階段比對，只讀不啟動；若 Lite 資料或憑據已存在則拒絕執行，證據在 desktop/test-artifacts/lite-installer。向導與對話框窗口會短暫出現，可真正點擊的只有測試自己建立的資料。

安裝後的主窗口由 `installer-lite-ui.mjs` 經 Chromium CDP 確認首頁、側欄與三個設定頁實際顯示，並由 Chromium 截圖；不以 `PrintWindow` 的空白 GPU 畫面或存活進程作為界面驗收。僅測試啟動時開啟隨機 loopback CDP 端口，不啟用 Node inspector，不修改發布 fuses。連線失敗或界面未出現即阻止發布。

產品僅支援簡體中文，Electron 僅打包 `zh-CN.pak`。正常啟動時由應用在 `ready` 前設定 `lang=zh-CN`，避免跟隨英文 Windows 去讀不存在的語言資源。安裝驗收不額外傳入語言參數，須確認 renderer 的 `navigator.language` 為 `zh-CN` 且界面正常。

Lite 的版本由 `LITE_IDENTITY.version` 獨立管理（首版 1.0.0），electron-builder 的 extraMetadata 同步寫入安裝包與 app.asar；不改完整版 package.json 版本。標籤為 `desktop-lite-v<version>`，說明在 `docs/releases/lite/<version>.zh-CN.md`。

維護者於 2026-11-08 明確授權 `desktop-lite-v1.0.0` 未簽章發布，僅在同名 tag 與 `COPILOTIX_UNSIGNED_LITE_RELEASE_TAG=desktop-lite-v1.0.0` 同時匹配時生效。例外允許 `NotSigned`，不接受損壞或無效簽章；安裝驗收與回下載 hash 檢查照常，發布後刪除例外變數。

`desktop-lite-windows.yml` 對桌面程式、發布腳本及 Lite 發布說明等相關 PR、主分支與手動調度產生驗收產物，完整單測覆蓋率、Lite Electron 流程、封裝與隔離安裝／升級／卸載全過後才上傳安裝包。Lite tag 在同樣門禁後發布；可信簽章仍依 CODE_SIGNING_POLICY，無本版本授權時不公開未簽章產物。發布只上傳 setup.exe，草稿回下載驗 hash／簽章後公開，保留完整版為 latest。完整工作流第 3 片也建構 Lite，避免其 E2E 因缺 bundle 被跳過。`test-installer-*` 其餘腳本只驗完整版的 GUID 與路徑。

## 安裝、資料與許可邊界

appId、四 bundle、單實例與 userData 保持兼容。只裝當前使用者，運行中提示正常退出不強殺；更改安裝位置不等於文庫遷移。下載 uninstall.exe 只轉交已登記安裝的真實卸載器，不清下載目錄。

升級／靜默卸載預設保留資料與憑據；清資料須向導明確選擇＋Main 第二次原生確認，獨立 Utility 驗 token／唯讀清單／固定 userData 邊界。清理程序只用單實例鎖確認沒有實例運行，隨後釋放並改以臨時 userData 運行，不得持有或改寫待刪目錄；token 比對資料庫與 -wal 內容，-shm 不含資料故不比（只讀打開 WAL 資料庫也會動到 -shm／-wal 日期）。junction／漂移拒絕，保護來源 PDF、共享檔、外部備份。新儲存／憑據／原生資源同步打包與卸載清單；退出／備份／維護先等聊天取消落盤，文庫遷移包含 chat。自動更新、MSIX／Store、其他平台尚未接入。

自有代碼 MIT，不覆蓋第三方及歷史許可。打包匯總第三方（含開發依賴）並保留 Electron 聲明，放 resources/licenses；缺文本如實列出。使用者操作見 [安裝指南](WINDOWS_INSTALLATION_ZH.md)、[文庫恢復](LIBRARY_MANAGEMENT_ZH.md)。

## macOS Apple Silicon 完整版开发构建

在 ARM64 Mac 安装上述固定版本的 Node 和 pnpm，运行 `pnpm install --frozen-lockfile`、`pnpm desktop:build` 和 `node desktop/scripts/package-macos.mjs`。每次构建写入独立的 `desktop/dist-macos-*/artifacts/`。ZIP 保留 .app 的可执行权限、资源和符号链接。DMG 提供拖入 Applications 的安装入口。用 `shasum -a 256 -c SHA256SUMS.txt` 校验下载文件。

macOS 打包使用锁定的 Electron 运行时和原始应用图标。Main 与 Utility 在构建时打入适合内联的依赖，按需加载 PDF 操作及归档代码。外置运行时模块采用允许列表，保留原生 arm64 凭据模块、KaTeX 运行时、字体、示例和许可。仅当同一字型存在三种编码时，渲染包保留 Chromium 优先加载的 WOFF2。公式验收须加载全部 20 种字型。ZIP 使用无损压缩，DMG 使用 ULMO。包内代码、资源、权限及原生模块均需随成品验证。

每次制作 DMG 都使用独立临时文件。只有 `hdiutil create` 明确报告 `Resource busy` 时，才记录原因并分别等待 1 秒、4 秒，最多再尝试两次。镜像通过 `hdiutil verify` 后才能进入产物目录，已存在的同名文件不会被覆盖。其他创建错误、进程中止、校验失败或持续占用都会终止构建。每个成品仍须通过只读挂载、复制、签名、启动与窗口检查。

macOS CI 先执行 typecheck、lint、依赖边界、全量单元测试和单 worker Electron 场景。使用完整和 Lite 构建及仓库自带的示例 PDF 运行全套适用场景，覆盖原生窗口、编辑后引用、图组、档案持久化、展开中间帧和公式。涉及模拟凭据的测试在退出前由同一 Electron 应用清除隔离服务中的解析和模型凭据及验证记录，避免跨进程读取钥匙串时等待授权。打包只使用完整版。随后在原生 Apple Silicon 上检查 ad-hoc 签名、Electron fuses 与 Keychain 原生模块，挂载镜像后启动应用和 SQLite Utility，再从解压副本打开完整版教程页并保存截图。产物使用本地 ad-hoc 签名，没有 Developer ID 或 Apple 公证。CI 产物保留 14 天。

## 签名测试

desktop/scripts/create-test-certificate.ps1 可生成本地自签测试证书。私钥不可导出，证书不加入 Trusted Root 或 Trusted Publishers。CER 和样本位于 %LOCALAPPDATA%/Copilotix/Signing。SignPath Foundation 申请尚无批准记录，公开发布仍适用签章政策。
