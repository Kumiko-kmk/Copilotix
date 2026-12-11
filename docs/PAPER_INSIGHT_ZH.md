# 文庫 AI 檔案卡

文庫「查看档案」使用 Paper Brief v2；顯示內容見 [Paper Brief v2](#四部分分析)。沒有 v2 時保留規則提取欄位與舊版 AI 解讀。生成／重新生成／取消及狀態位於閱讀器「AI 问答」頁籤工具列的「档案卡」點擊選單，不佔用檔案摘要區；缺少服務設定時提供設定入口。已有結果可離線閱讀，重新生成期間仍保留已保存內容。

## 首頁事實提取

作者／單位由共享 `features/library/core/paperProfile.ts` 在本地從標題後的首頁區域提取；Main 與介面共用同一份算法。支援未標 Abstract 的期刊摘要、長作者名單、姓名附註及中英文姓名；日期、DOI、郵件及正文不作作者。無標題摘要只在可信作者後的首個長段落中推定。

本地缺失的標題、作者、發表年份、期刊／會議及 DOI，隨既有全文分析請求的 `missingMetadata` 詢問，不額外串行請求；本地已知者不重填。模型回傳 `metadata` 每項為 null 或 `{value,evidence,anchors}`；證據須在首頁區域與所引全文分塊均存在，值須可從原文引用直接讀到，年份／DOI 再檢查格式。不得從參考文獻、文件名或模型記憶推測；無證據就丟棄該欄，不讓資料兜底失敗拖垮四部分分析。本地值優先，介面僅在 source 非 stale 時使用模型補全值。這是證據約束，不能替代人工作者／出版資訊核對。

## 生成與生命週期

- 每篇原文完成規範化並提交全文產物後，即排入中文檔案生成；同批其他論文仍可繼續解析。解析及翻譯任務完成事件可補排，同篇共用一個生成任務，已有未過期結果即跳過。
- 啟動時按「模型設定」的順序建立可用清單；儲存設定、重新驗證或憑據失效後刷新。只使用已啟用的服務商與已驗證的雲端密鑰；跳過被拒或冷卻中的連接，Codex 使用本地登入狀態。設定恢復可用後補排有全文且缺檔案的論文，舊檔可繼續閱讀。Lite 不執行背景生成。
- 每篇 single-flight，全域最多 8 條分析管線、200 個待處理任務；出隊後各次嘗試合用 600 秒。已啟用的連接在首段正文前失敗，可依序換服務商。部分輸出後的傳輸失敗結束該次生成。完整回答格式或證據編號不合格時，給同一服務商一次依全文重新分析及修訂的機會；Codex 兩次不合格才按既有策略換服務商。雲端上限 6000 個輸出 token，Codex 使用 medium。
- 閱讀器「Chat → 档案卡」顯示當前步驟、該步秒數及入隊以來的總秒數。主程序的 `copilotix-desktop.log` 可按 `event=paper-insight`、`documentId` 篩選；`phase` 記錄每段耗時與嘗試編號，`model-response` 記錄服務商、模型及輸出字元數，終態的 `phasesMs` 匯總排隊、舊檔、路由、全文、模型連接、首段正文、持續輸出、校驗及保存。失敗或取消也記錄已耗時間。計時不含論文、模型正文或憑據。
- 刪除論文、文庫維護與退出均先阻止新生成、取消並等待落盤；取消不能中斷已開始的原子提交。失敗不覆蓋已保存結果。

## 接口與兼容

- IPC 仍為 `paperInsight:get/generate/cancel` 與 `paperInsight:changed`；ready 狀態為舊 `insight` 或新 `brief + anchors + promptOutdated`，兩者均 strict 校驗。generating 可帶 progress（階段、任務與階段開始時間、嘗試次數、是否為修訂）；舊的不帶 progress 狀態仍可讀取。Main／Preload／Renderer 隨同一應用版本更新。
- Core RPC 為 `insight:get`、`insight:brief-source`、兼容分類用的 `insight:brief-context` 及 `insight:save-brief`；取代不再由 Main 使用的 v1 context/save operation。Utility data 通道負責讀寫，取消與維護語義不變。
- v2 保存於 `insight/brief.v2.json`，上限 256 KiB；包含 brief、程式 checks／provenance，以及分析與 metadata 引用的原始摘錄及章節名。保存 schema 的 metadata 為可選以讀取舊 v2，新生成要求完整 metadata 物件；提示詞版本已更新，舊結果不強制重生，需手動重新生成才取得兜底。先讀 v2，缺少時回退 `insight.v1.json`（128 KiB）；損壞檔案報錯，不悄悄當成缺少。v1 不刪除，不改 SQLite migration／備份 manifest v1；IPC／Core RPC 隨同一應用版本更新。
- sourceRevision 記錄原文與譯文 artifact ID、revision、hash；以原文生成的 v2 僅在原文變更時標 stale，發布譯文不重複生成。譯文回退與舊 v1 仍按完整 revision 檢查。promptVersion 不同只提示可重新生成。
- PathPolicy 限定文獻目錄並拒絕鏈接。寫入使用獨佔 `.pending-*`、fsync、atomic rename；Windows EPERM／EACCES／EBUSY 最多約 6.3 秒重試，永久失敗保留舊檔並清理臨時檔。備份／恢復／遷移包含完整文獻樹；明確授權的卸載清理包含 v1、v2 與臨時檔。

全文來源、四部分分析、提示詞、檢查限制與請求校驗見 [Paper Brief v2](#四部分分析)。測試入口：`paperBrief.test.ts`、`paperInsight.test.ts`、`ipcContracts.test.ts`、`chatProvider.test.ts`、備份與卸載清理測試，以及 `e2e/paper-insight.spec.ts`／`paper-archive.spec.ts`。Mock 測試驗證流程，不代表模型品質。

## 文庫就緒與進度

選中論文後，在進入詳情前準備整圖；翻譯成功、已保存檔案非 stale、所需可靠整圖與排版封面均已準備後才開放「查看档案」。按鈕、Enter 與場景卡片入口共用門禁；「打开阅读」仍可使用。未完成或失敗不顯示 100%／成功對號。

標題分隔線右端只顯示細圓環，不放數字或說明；完成後綠色對號停留約 1 秒，再淡出。`localStorage` 按 document ID 保存一次性完成標記；刷新、重啟、換篇返回及後續重新生成均不重播，門禁仍按當前內容就緒狀態檢查。測試入口：`useArchivePreparation.test.tsx`、`ArchiveProgressRing.test.tsx`、`LibraryPage.test.tsx`、`PaperArchiveScene.test.tsx`。

Codex 可作為已啟用的首選服務：使用服務連接中選定的 Codex 問答模型；不讀取 API Key。圖片還需模型支持 image，否則明確失敗。結果仍經既有 schema／grounding 校驗與原子保存。運行時與資料庫 provider 擴展見 [架構](ARCHITECTURE_ZH.md#codex-provider本机-app-server)，設定步驟見 [服務配置](wiki/Service-Setup.md)。


## 驗證邊界

歷史實測在工作區 investigation/efficiency-20261016；不能保證一分鐘完成、模型品質或當前構建驗收。測試須覆蓋生成／取消／落盤／恢復與所有入口門檻。封面單頁回歸見 [未決事項](DESKTOP_DEVELOPMENT_ZH.md#待验证事项)。

## 四部分分析

- 詳情依序「摘要 → 背景 → 結論 → 討論」。摘要忠實壓縮研究目的、方法、結果與意義；背景從本文引言／相關工作總結；結論以條目說明核心工作、方法及結果，附可展開的全文分塊證據；討論包含領域貢獻、本文呈現的研究進展、局限與展望。
- 研究進展限於論文寫作時及全文涵蓋的範圍，不代表截至今日的最新進展。作者自述與 AI 推斷在措辭上區分，不能憑模型記憶增加後續文獻。
- 新模型輸出包含分類、總結、關鍵詞、`analysis` 四部分、覆蓋資訊及缺失的首頁 `metadata`；資訊兜底及證據驗證契約見 [首頁事實提取](PAPER_INSIGHT_ZH.md#首頁事實提取)。程序投影舊 v2 必要欄位以維持消費端兼容，不再要求模型生成隱藏的術語／閱讀路線。新舊檔案展示均不再顯示證據基礎／檢驗方式，舊字段僅保留存儲兼容。
- 漢字／全形標點計 1，其餘非空白字元計 0.5。原生解碼另限制摘要不超過 300 個原始字符、引導結論寫向範圍中部；不改舊檔保存契約。四部分單項與合計均校驗；範圍是提示目標，驗收容許上下 15%（首次與修復相同，tldr 等舊欄位亦同；2026-10-22 使用者決定）。一次修復後仍超出時，Codex 改用下一個已啟用的 Qwen／DeepSeek 重新生成，其餘服務商生成失敗，原檔保留。「原文未說明」允許短於下限，不為字數補造內容。
- 摘要及其餘三頁正文統一 16px，摘要維持段落與首行縮排；背景、結論、討論統一三點，短標題＋正文，每點 100–140 字，合計 300–420 字（標題另計）。各點正文首行縮排兩字，點間固定 18px 間距並向上排列，不按面板高度拉開；長內容保持字號並滾動。背景仍存字串，以空行分隔三個「短標題：正文」，舊單段背景按句分組並顯示「領域現狀／已有方法與不足／研究切入點」兜底標題，不回寫源文。結論不顯示通用免責、強度或核對標籤，保留點擊展開的原文依據；具體條件保留在結果中，局限集中於討論。
- 四頁選區共用閱讀器的高亮、下劃線及筆記工具列，不提供加入對話。檔案文字使用 `archive:<頁>:<點>:title/body` 區塊鍵；標註沿用原文產物的 revision／差量 IPC，僅改動 archive 區塊，不刪除正文標註。筆記沿用 `notes.v1.json`，按 archive 錨點獨立顯示；不改 schema、IPC 或資料庫。重新生成後按引文及上下文重定位，無法匹配的標註／筆記保留但不錯配到新文字；切頁清除選區，保存失敗顯示錯誤。舊版仍可讀記錄，找不到 archive 區塊時不繪製。
- 新內容的數學變量／公式使用 LaTeX；顯示仍經 `ArchiveText.tsx`、閱讀器 `prepareReaderMarkdown` 和 KaTeX。舊數學兼容只作用於顯示，不改源文或已存檔案。
- `grounded` 僅表示證據編號存在，`numbersVerified` 僅表示數字匹配，不驗證推論、單位、條件或論文可靠性；核對結果仍保存，結論頁保留條目及原文依據，不另加標籤。

## 全文與請求

- 档案生成改用 `buildFullBriefContext`，完整發送已解析原文；原文缺少／空白才回退譯文。只做可還原的順序分塊及 E1…編號，不選段、不丟參考文獻／附錄、不清理長公式或壓縮表格。圖片保留 Markdown 鏈接，不表示已發送圖片像素或完成視覺分析。
- Utility 通過 `insight:brief-source` 返回已校驗文獻的路徑、雜湊與 revision 小描述符；Main 讀全文，檢查普通文件／大小／SHA-256，讀後重新確認 revision。全文不經 Renderer 或 1 MiB Core RPC 信封，Core RPC 全局上限不變。取消與源文更新不接受半截輸入。
- 原始文本安全上限 16 MiB，序列化模型請求上限 20 MiB；這些是傳輸限制，不是模型 token 上限。超限明示失敗，不截斷、不降回摘錄；所選模型仍須能容納全文及輸出。
- Qwen／DeepSeek 沿用 temperature 0.2、max_tokens 6000 與 JSON 格式；Codex 檔案使用結構化輸出與 medium 檔位，任務最多 10 分鐘。修復追加一次先前回答與具體問題；依全文重新核對比較條件、數字、原文引用及跨欄位一致性。首次和修訂均驗證結構、字數與各結論引用的分塊編號。檢查請求上限及授權，通過才原子保存。
- `buildBriefContext` 的舊選段預算僅保留供其他摘要／分類流程使用，不再是檔案生成入口。

旧 v2 的 analysis 可选；展示时归类为四页，保留缺失提示和既有译文摘要。只有新生成的结果接受新字数校验。
