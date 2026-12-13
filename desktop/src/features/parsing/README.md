# parsing

PDF 解析：調用 MinerU 解析 API、下載與發布解析產物、建立塊映射（PDF 版面 ↔ Markdown 段落），以及用 PDF 文字層修復破碎行。

## 公開 API

- `contract/blocks.ts`／`blockSchemas.ts`：塊幾何、映射與文字層修復結果的型別與 schema；`parserApi.ts`：解析服務來源 `PARSER_API_ORIGIN`。
- `contract/ipc.ts`：`documents:repair-text-layer`；`contract/rpc.ts`：`parsingOperations`（`compute:parser-range-count`、`compute:assemble-parser-ranges`、`compute:normalize-parser`、`compute:rebuild-mappings`、`compute:repair-text-layer`）。
- `core/index.ts`：塊映射 `buildBlockMappings`／`BLOCK_MAPPING_VERSION`，Markdown 分塊與對齊 `splitMarkdownBlocks`、`alignMarkdownBlocks`、`MARKDOWN_MAPPING_ALGORITHM_VERSION` 等；翻譯、閱讀、問答都以它切塊。
- `main/index.ts`：`OfficialParserClient`、`ElectronFileUploader`、`ParseJobRunner`（`parse` 作業）、`registerParsingIpc`。
- `utility/index.ts`：`createParsingOperations`，以及文庫導入共用的 `hashFile`、`isNotFound`。
- `renderer/index.ts`：`useTextLayerRepair`（閱讀器「修復文字層」）。

## 資料（文獻目錄）

`full.md`、`layout.json`、`content_list.json`、`images/`、`block_list.json`、`text-layer-repair.json`；發布經暫存＋校驗＋原子 rename，修復不改寫使用者編輯層。

## 可選的分段解析

在單篇導入頁勾選「按页段并行解析」時，Utility 重新核對已保存的原稿大小與 PDF 頁樹。只接受 ≤8 MiB、8–30 頁的 PDF。8–11 頁用兩段，其餘三段，段首段尾各多取相鄰一頁。每段向 MinerU 上傳相同 PDF，經官方 `files[].page_ranges` 指定頁碼，保留 VLM、公式與表格識別。較大、多篇、未選、頁數不可靠或舊請求沿用整篇流程。此選項增加上傳與重疊頁的服務用量。

1. Main 僅持久化批次識別、`ranges-v1-頁數`、作業階段和回退狀態。恢復時重新查詢服務，禁止把簽名連結寫入 checkpoint。先完成的段可以提早下載，寫入受限 `.parsed.partial-<jobId>`，每段解壓上限 160 MiB，拒絕連結。失敗或取消先收齊在途寫入，再清理暫存。
2. `compute:parser-range-count` 只回傳頁數，`compute:assemble-parser-ranges` 只回傳驗證結果。Utility 自行解析受控目錄，以工作 ID、各段頁數、順序、兩頁交集、唯一文字錨點、Markdown 節點與圖片內容核對接縫。圖檔名包含全局頁碼、位置序號及內容摘要，避免相同圖誤併。合併僅修正來源路徑與頁碼，正文沿用原段字串。
3. 交集表格僅在結構、位置、圖像和正文證據一致時，容許已知數學運算子的反斜線表示差異。比較規則只用於找接縫，選中的表格原文完整保留。接縫不可靠、段數不符或服務不接受分段時設 `rangeFallback`，以整篇重跑一次。網路或憑據錯誤走正常作業策略，取消不觸發重送。通過檢查後才進入原有規範化與發布流程，從不發布部分正文。
4. 新舊路徑不改文庫 schema。中斷後可由已保存批次繼續。舊程式不識別分段標記，降版前應先完成在途工作。

每次 API 查詢與申請上傳連結最多 30 秒，單次上傳或下載最多 10 分鐘。HTTP 截止與作業取消同時生效，輪詢間隔結束即移除該次取消監聽。上游排隊及總作業等待另計。

## 測試

`tests/features/parsing/`（`pnpm desktop:test --module parsing`）；真實解析驗收用 `COPILOTIX_LAYOUT_ORACLE_DIR`／`COPILOTIX_LAYOUT_ACCEPTANCE_DIR`／`COPILOTIX_READER_REGRESSION_DIR`。
