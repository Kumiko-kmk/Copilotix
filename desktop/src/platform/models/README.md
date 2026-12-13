# models

Main 進程共用的模型連接、傳輸、資源預算、取消、健康狀態與用量入口；不依賴 features。提示詞與結果校驗屬於各功能。

contract/models.ts 定義 ModelConnection、ProviderKey、ModelRequest、ModelResult、ConnectionHealth。每個 Qwen／DeepSeek 密鍵是一個連接（`<provider>:default` 或 `<provider>:<uuid>`，每供應商最多 5 個），credentialRef 由 id 推導、Key 只在系統憑據庫；同供應商的密鍵共用 quotaGroup，增加密鍵不增加併發。`keyConnection` 把密鍵雜湊入 configVersion，配置或憑據變化僅重置該連接。

runtime/modelRuntime.ts 在入隊及發送前檢查。首次及冷卻結束只放行一個真實請求，等待者可取消；沒有背景探測。雲端串流在首個有效非空文字片段交付後即可放行等待者，原請求仍佔用原配額至結束。後續斷線仍計入冷卻，部分輸出不重放。網路／暫時服務錯誤冷卻 30 秒起、倍增至 5 分鐘，尊重有效 Retry-After；憑據失效保持 invalid 直至修改／手動驗證。輸入錯誤及取消不使連接失效，已在途的遲到成功不能清除冷卻。

候選依序嘗試：冷卻或被拒的密鍵直接跳過，暫時錯誤或 401/403 換下一個；`onCredentialRejected` 在連接首次被拒時通知一次，供 settings 持久化該鍵狀態。每額度組保留 1 個互動槽位。背景上限 Qwen 15、Codex 8。DeepSeek 從 15 起，每個成功的背景請求增加一個槽位，最多 32；暫時錯誤降至 15 並暫停增加 30 秒，已在途的請求等自然結束。部分串流輸出禁止重放或回退。跨供應商授權由功能設定決定，平台不擅自添加候選。

通常每個候選只發送一次。僅在單候選、連接健康、非串流的 DeepSeek 背景翻譯收到 HTTP 522，且無 Retry-After 或部分輸出時，模型層在原槽位等待 350ms，再核對取消、憑據版本和健康狀態後可補發一次。每個供應商 30 秒內最多一次，並降回 15 個背景槽位。首次試探、其他 HTTP 錯誤、一般斷線、其他服務及問答／檔案均不適用。補發可能增加服務用量。第二次失敗依既有錯誤分類處理，不在作業或功能層疊加重試。

main/cloudProvider.ts 與 completionTransport.ts 擁有線上傳輸；modelGateway.ts 接入既有 Codex runtime。execute 回傳實際連接／供應商／模型／用量，onUsage 在應用組裝處接入既有統計。日誌與統計不含 Key、正文或供應商原始錯誤內容。健康狀態只存本次運行；持久憑據驗證仍由 settings 擁有。

tests/platform/modelRuntime.test.ts 覆蓋單次驗證、同時失敗、冷卻試探、取消、配置重置、額度與部分輸出。Codex 與傳輸測試驗證無疊加重試。
