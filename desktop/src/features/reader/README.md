# reader

閱讀器：四視圖工作台（PDF、原文、中文、問答）、Markdown 與 PDF 視圖、捲動同步、選區工具列（高亮、下劃線、筆記、加入問答）、正文引用、圖片分組與裁圖、閱讀器內編輯／刪除／排序，以及閱讀文件與導出。契約見本頁、[Markdown 格式](../../../../docs/MARKDOWN_FORMAT_ZH.md)、[介面偏好](../../../../docs/UI_PREFERENCES_ZH.md)。

## 公開 API

- `contract/`：`ipc.ts`（`reader-figure-display:*`、`reader-notes:*`、`reader-annotations:*`、`documents:edit-markdown`、`documents:cache-figure`，`createReaderApi`）、`rpc.ts`（`readerOperations`：`notes:*`、`markdown-edits:apply`、`annotations:*`）、`markdownEdits`（編輯層 schema 與解析）、`readerNotes`、`figureDisplay`、`readerSchemas`／`readerTypes`（標註、圖片快取的 schema 與型別）。
- `core/index.ts`：`readerContentMappings`、`buildReaderFigureGeometries`、`paperSelectionText`、標註重定位；翻譯、問答與文庫用它們讀取閱讀內容與圖片幾何。
- `runtime/index.ts`：`readMarkdownEditsFile`（翻譯計劃讀取編輯層）。
- `main/index.ts`：`ArtifactService`（閱讀文件、Markdown／ZIP 導出、裁圖）、`FigureDisplayStore`、`registerReaderIpc`。
- `utility/index.ts`：`createReaderOperations`、`MarkdownEditStore`（問答上下文也讀編輯層）、`ReaderNoteStore`。
- `renderer/index.ts`：`loadReaderPage`／`loadedReaderPage`（`ReaderPage` 只經此懶載入，保留分包；`showBack={false}` 去掉返回鍵，`resumePosition` 按 `readerPositions.ts` 的會話記憶繼續閱讀位置，兩者供 Lite 使用）、`loadFigureArtifacts`（同理）、`SafeMarkdown`、`ReaderAnnotationToolbar`、`useReaderNoteLayer`、選區與標註工具。

正文雙擊才進入編輯；單擊保留選段與定位。段落選單移除整段邊框與上移／下移，保留拖曳排序及恢復原始順序。歷史邊框與排序繼續讀取；編輯契約不再接受 `box`／`unbox`，不批次改寫舊檔案。

## 資料（文獻目錄，均無 migration）

- `edits/markdown-edits.v1.json`：使用者編輯層（含可選 `order`）；解析、修復與翻譯不得改寫。
- `notes/notes.v1.json`、`reader/figure-display.v1.json`、`figures.json` 與裁圖 PNG。
- 標註在 SQLite（經 library 的倉庫）；localStorage `copilotix.reader.layout.v1`（工作台佈局）。

## 測試

`tests/features/reader/`（`pnpm desktop:test --module reader`）；E2E `e2e/reader.spec.ts`、`reader-figures.spec.ts`、`qa-fixes.spec.ts`。

## 圖像資源與記憶體

- PDF 文件、導入預覽共用 worker，最後一個載入任務關閉後空閒 1.2 秒才終止。延遲的舊失敗不得釋放新租約。可見頁預熱、裁圖尺寸和畫質不變。預覽與整圖匯出同時進行時，僅同一 PDF 實例共用 PDF.js 頁面指令，最多六頁，每頁最長 1.85 秒。匯出完成、取消或到期後釋放，跨文檔與版本不共用。圖區同時渲染最多兩個，熱快取以 20 MiB 限制，正在顯示的畫布由視圖持有。首次裁圖由單個可取消的 Worker 按原像素輸出無損 PNG，平台不支援或編碼異常則回退 canvas.toBlob。每輪處理結束終止 Worker。已存 PNG 優先轉移 ImageBitmap，無支援時回退 2D。中止和卸載要關閉解碼資源。
- 同篇原文與譯文切換時，已脫離舊頁的畫布可由新頁接手。只接受 URL、頁碼、頁面大小、裁圖座標和顯示倍率完全相符者。移交窗口最多 800 ms／192 MiB，無新配置的像素。新頁卸載、後續切換或逾時立即釋放未領取的畫布。
- `documents:cache-figure` 查詢仍可省略圖片。寫入由同版本 Renderer／Preload／Main 使用 `pngBytes: Uint8Array`，上限 32 MiB，要求獨立且無多餘尾端的緩衝區。Main 核對來源 revision、完整幾何和 PNG，沿用 `figures.json` 與原始 PNG，不遷移。寫入期間最多短暫保留最後一份通過摘要比對的模型及 Markdown 索引，5 秒無操作即釋放。
- `figures.json` 的會話元資料最多 128 篇。淘汰不刪磁碟產物。圖組缺少可信 PDF 裁圖或使用者選擇解析圖時，讀取已驗證的子圖行列。多重歸屬和不可靠座標保留原圖，禁止重複隱藏或串組。測量需分辨 renderer、GPU、Main 與 Utility。加總 RSS 會重算共用頁面。

renderer 與測試統一解析直接依賴的 KaTeX：rehype-katex 及所匯入的字體／CSS 不能各用不同 DOM 版本。renderer.resolve.dedupe 與 Vitest 去重一致，測試另內聯 rehype-katex，避免外部化繞過解析；實測單個短公式、分式、根式、矩陣，短公式不拆行。原公式字串與保存資料不變。

## 例外（超過 600 行）

`tests/features/reader/MarkdownPane.test.tsx` 使用同一組視圖、載入與互動夾具測試編輯、圖組和排版的交互，新增版型資料放在獨立的 `figureTemplates.test.ts`。

`renderer/components/MarkdownPane.tsx`（超過600行）：一個視圖元件，漸進掛載、圖片就緒、捲動同步、選區與編輯共用約二十個 ref 與同一組 layout effect；塊視圖、圖片狀態、重排單元、狀態面板與 DOM 工具已拆至 `MarkdownBlockView.tsx`、`useMarkdownFigures.ts`、`MarkdownPaneParts.tsx`、`markdownPaneDom.ts`。再拆需改變 effect 次序，留待功能分支並配合真實文庫驗收。

## 工作台契約

- PDF 貼合完整 clientWidth，無外圍 padding／邊框／陰影、原生捲動條、頁間或末頁 gap；浮動捲動條支援拖曳／鍵盤且不佔位。透明欄分隔器覆蓋右欄。寬度／縮放／延遲尺寸改變時，layout effect 按頁號與頁內比例恢復，停用 overflow anchoring 並取消舊 frame；人工翻頁與引用定位正常更新頁碼。
- PDF 按整個視口的首末可見頁加前後各一頁掛載，避免窄欄／橫版頁在縮小後留白；仍使用共用 worker、排程器與畫布像素上限。原文／引用與直接跳頁以累積頁面幾何定位，不依賴未掛載的 DOM；初始選段在 PDF 載入完成後定位，程式跳轉不回報為人工同步。頁碼可點擊輸入（Enter 確認、Escape 取消），提供適合寬度與區塊邊框開關；隱藏邊框不取消點擊、鍵盤聚焦與選中高亮。不改持久化格式或圖片排版。
- 只提供 PDF、原文、中文、問答四視圖，JSON 僅保留底層產物與 ZIP。`readerLayout.ts` 為 split／group 純函式樹，每視圖僅出現一次、最後一個不可關閉；localStorage `copilotix.reader.layout.v1` 校驗修復後載入，缺省「PDF｜原文·中文·問答」，首次沿用舊 sessionStorage 欄寬。
- 工作台分組最小 240×140；拆分、移動、關閉／重開、拖曳（5px 起拖、Esc 取消；邊緣四分之一拆分，中間合併）不得破壞唯一視圖。拖曳預覽走獨立 DragContext；分隔器拖動僅本地更新、放開提交。最大化純 CSS、其他分組保持掛載、不持久化；split pane 不设 position，分隔線用 ::after。
- Markdown 僅選中時掛載並恢復 `initialScrollTop`；PDF／問答首次顯示後保持掛載。工具列 portal 到所在分組；PdfPane 的 `toolbarHost`、`initialViewState`／`onViewStateChange` 保持移動／重開錨點。頂欄不再提供複製；另存作用於聚焦分組。
- 圖片分組（`readerFigureGroups.ts`）：MinerU 常把子圖拆成獨立圖塊、把 `(a) …` 子圖說誤標為 table_caption 或掛在別的圖下；子圖說按幾何視為圖內文字，不作屏障；`Figure N |`（Nature 式）視為圖說；這類圖說緊貼其上方一行子圖時，按該行寬度展開成分隔，只認上方子圖（右側列不再串到下一張圖，解析器跨圖說的錯誤父子關係忽略）。仍無法確認 PDF 裁圖（無圖說／歧義／裁圖失敗）且子圖左右並排時，`ReaderFigureMosaic` 用解析出的子圖按 PDF 相對位置拼排並隱藏逐段原圖，不再逐行堆疊。改動須用真實文庫逐篇核對並排子圖歸屬。圖組預設顯示 PDF 裁圖（有圖說的 complete／ambiguous；無圖說 unsupported 保留解析圖）；圖組下方不放按鈕，右鍵選單可「以解析子图显示／以 PDF 原图显示」、加入問答、在 PDF 中查看、刪除此圖（連同圖說各段），按圖（geometry ID）存文獻目錄 `reader/figure-display.v1.json`（IPC `reader-figure-display:get/set`，無 migration，損壞視為自動），選回自動結果即清除；只覆寫顯示狀態，不改裁圖產物。
- 選區工具列：高亮、下劃線、羽毛筆「写笔记」、加入問答。筆記存文獻目錄 `notes/notes.v1.json`（Core RPC `notes:list/upsert/delete`，IPC `reader-notes:*`），錨點同標註以 quote／前後文重定位；虛線底紋＋頁邊羽毛筆，懸停顯示並可直接編輯（使用者明確要求的懸停例外之一，見介面偏好），點外部自動保存、Esc 放棄。問答選區發送後移入該輪並以 `userSelections` 告知模型，見問答入口文檔。
- 正文引用（第二個懸停例外）：`readerCitations.ts` 從論文自身的 References 區塊（標題範圍，或無標題時從 1 起、像參考文獻的編號段落；容許雙欄亂序、跨頁續行與合併段）建立「標記 → 條目」索引，識別方括號數字（含區間／列表、全形括號）、上標數字（僅在正文不用方括號引用時，作者行的單位上標排除）與作者年份（敘述式／括號式，中文「等人」、全形標點）；完全本地，對不上不標記。`ReaderCitations.tsx` 以 CSS Highlight 標色、caret 命中測試懸停顯示條目（另一視圖文字不同時並列），點擊正文標記經選區同步跳到條目並閃爍高亮；懸停卡片優先在標記上方顯示，移入卡片不關閉，點擊條目複製編號之後的文字（不含編號），離開延時關閉。編輯後若正文早於引用索引顯示，建好後只在同一元素仍位於指針下時重測一次。移出、拖選、捲動、按下滑鼠、Esc、失焦或停用視圖時取消。PDF 視圖未做（無鏈接注釋層）。邊界見介面偏好。
- 快捷鍵：Ctrl+1–4 顯示四視圖，Ctrl+反斜線右拆，Ctrl+Alt+←/→ 移組，Ctrl+W 關閉，Ctrl+Shift+T 重開，Ctrl+Shift+M／雙擊最大化，Esc 還原。
- `readerScrollSync.ts` 以 mappingId＋塊內比例對齊視口 35% 閱讀線；僅人工捲動領先，120ms 程式回聲不回報，每幀最多一次。參與者為分組選中且在 layout.synced 的視圖（預設原文＋中文、PDF 關閉、問答不參與）；PDF 用 `pdfSyncPosition`。引用無可見閱讀視圖時，`ensureReadingView` 在問答旁拆開／重開原文或中文／PDF，先還原最大化，不能取代問答。共用少量 mappingId 的合成夾具有歧義，同步／選段聯動須用真實解析資料驗收。

## 統一文檔模型

通用塊、對齊、圖組與編輯解析已歸 [document](../document/README.md)。原有 core／contract／runtime 路徑只轉出以相容舊引用。閱讀與導出使用同一 getSnapshot 投影；Renderer 讀取 Utility 建立的 base 模型，編輯不重跑全文對齊。新文字錨點含來源版本與塊 ID，舊筆記／標註經唯一文字及上下文適配；不確定時保留記錄而不掛到另一段。

- 阅读定位统一为 instant：缩略图标题、PDF 跳页与段落联动不使用平滑滚动；工作台进入／最大化、拖放预览位置及缩略框尺寸不做滑移动画。滚动容器 CSS 使用 auto，避免继承平滑滚动。
