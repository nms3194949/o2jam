# O2Jam 復刻遊戲

網頁版 7K 節奏遊戲，在瀏覽器直接玩自己的 O2Jam（OJN/OJM）、BMS、DJMAX（PT/PAK）原始譜面。

- 網址：https://o2jam.momowinwin.com
- 音樂檔只在玩家自己的瀏覽器本機解析，不會上傳。
- 無後端、無建置工具：GitHub Pages 直接 serve 靜態檔，push 即部署。

## 原始碼結構

```
index.html          入口（HTML 結構 + 載入 css/js）
css/main.css        介面樣式
css/skin-sprites.css 原版 skin sprite（data URI 集中一檔）
js/assets-bg.js     12 種背景圖的檔名清單（圖在 img/bg/01–12.jpg，用到才載入）
sw.js               Service Worker：重整時從本機快取讀遊戲檔
tools/stamp-versions.py  改完 CSS/JS 後更新 index.html 的檔案指紋與版本號
js/assets-skin.js   skin 圖檔載入（data URI）
js/core.js          可取消工作、幾何常數
js/state.js         全域狀態與設定
js/audio.js         Web Audio 排程、keysound/BGM、自動生譜
js/encoding.js      標題編碼偵測
js/parsers/ojn.js   OJN/OJM 解析
js/parsers/bms.js   BMS/BME 解析
js/parsers/pt.js    DJMAX PT/PAK 解析
js/gameplay.js      遊戲流程與判定
js/render.js        Canvas 繪製
js/record.js        錄影
js/loaders.js       檔案/ZIP/配對
js/format-loaders.js 格式載入 registry
js/video.js         BGA/AVI/WebCodecs
js/songlist.js      歌單與曲庫
js/preview.js       選曲試聽
js/records.js       個人最佳紀錄（整場最佳＋歷史最佳＋最近 20 場）
js/audio-cache.js   已解碼音訊快取上限（LRU）
js/perf.js          開發者效能 HUD 與報告匯出
js/library-store.js 記住的資料夾（永久曲庫，IndexedDB）
js/cloud-library.js 雲端曲庫（私人 R2：索引、選歌才下載、瀏覽器快取）
js/djmax-bga.js DJMAX Online 背景動畫（.vcq 播放順序＋.vce 動畫片段，WebGL 繪製）
js/organize.js      曲庫整理 .o2pack
js/settings-ui.js   設定介面
js/input.js         鍵盤/觸控輸入
js/main.js          選單、面板、校準、啟動
dist-single.html    拆分前的單檔備份版
js/score-store.js   S01 正式成績（IndexedDB o2jam-scores：每場一筆、譜面指紋 chartId＋規則 rulesetId 摘要、舊 records:v1 備份與對照）
js/title-normalize.js  歌名顯示正名（簡體→臺灣正體，只改顯示，不改原始標題/ID/檔名）
js/vendor/opencc-js/   OpenCC-JS 1.4.2 cn2t（MIT＋Apache-2.0，授權檔在同資料夾）
```

JS 依 index.html 中的順序以一般 script 載入、共享全域作用域（拆分時不改邏輯）。
素材以 data URI 放在獨立檔案，是因為推送工具只支援 UTF-8 文字檔、無法推二進位圖片；
這樣素材仍可被瀏覽器快取，改程式也不用重傳素材。

個人遊玩用。O2Jam、DJMAX 名稱與原版 skin 素材屬原權利人所有。

## 更新時注意（快取）

GitHub Pages 會讓瀏覽器快取 CSS／JS 約 10 分鐘。改了 CSS 或 JS 之後，**在 repo 根目錄跑 `python3 tools/stamp-versions.py <版本號>`**（例如 `20261221-1`）：
- `index.html` 裡每個 `css/`、`js/` 連結的 `?v=` 會換成該檔內容的指紋（SHA-1 前 10 碼）。只有內容真的變了的檔案網址才會變，玩家更新後只重新下載那幾個檔，其他照舊從快取讀。
- `<meta name="o2jam-build">` 寫入你給的版本號；「有新版本」提示比對的就是它。
- 從 JS 裡載入的檔案自己帶版本：`img/bg/*.jpg`（`?v=1`，寫在 js/assets-bg.js）、OpenCC（`?v=1.4.2`，寫在 js/title-normalize.js），換檔時手動改。

已開著的頁面約每 5 分鐘（及切回分頁時）會讀一次線上 `index.html` 裡 `<meta name="o2jam-build">` 的版本號，跟自己不同就在選曲或結算畫面顯示「有新版本」與「立即更新」按鈕（遊玩、暫停、錄影中不顯示）。所以換版本號也就是觸發這個提示。

## 開頁速度

第一個畫面只等必要的東西：遊戲程式、skin 圖與目前用的那張背景。其他都延後：
- **Service Worker（`sw.js`）**：重整時遊戲程式、CSS、圖檔直接從本機快取讀，不再逐檔問伺服器。帶 `?v=` 的檔案快取優先（網址變了才重抓，每個檔只留最新一版）；網頁本身（index.html）先上網拿新版，離線才用快取；Google 字型檔快取。雲端曲庫、成績同步、新版本檢查都不經過它。第一次開啟時頁面會把已載入的檔案交給它存好，下一次重整就生效。強制重新整理（Ctrl+F5）會略過它。要停用：刪掉 `sw.js`，或在瀏覽器清除網站資料。
- 12 張背景圖是獨立 JPEG，只載入正在用的那張；設定裡的縮圖要真的出現在畫面上才載入（`loading="lazy"` 會提早載，已改用 IntersectionObserver）。
- `css/skin-sprites.css`（227 KB，只有設定面板的預覽用）在開頁完成後的空檔或打開面板時才載入，不跟遊戲程式搶頻寬。
- 簡繁轉換（OpenCC，1.1 MB 字典、建置約 0.2 秒）在第一個畫面出來後才載入，完成後歌單與開始卡片自動重畫；寫入雲端索引和 .o2pack 的顯示歌名會先等它就緒。
- 網頁字型不擋住第一個畫面（字型到之前先用系統字）。
- 本機資料夾曲庫（0.3 秒後）、成績索引（1.2 秒後）、雲端曲庫連線（0.8 秒後，有勾自動連線時）照舊在背景載入。
- 程式沒有合併成一個檔：耗時主要在下載量，合併不會變少；改用 Service Worker 快取和逐檔指紋後，重整不必下載、更新只抓改過的檔。

**開頁耗時紀錄**：設定 → 其他 → 開發者工具 →「顯示開頁耗時」，列出從開始載入到各階段（程式開始執行、初始化完成、第一個畫面、外觀圖、背景圖、簡繁轉換、本機曲庫、成績索引、雲端曲庫）的毫秒數、Service Worker 是否接管、總共下載多少，以及花最久的檔案（大小、來源：SW 快取／瀏覽器快取／向伺服器確認／下載）。按「複製」可貼給 Claude 分析；載入 4 秒後也會印在瀏覽器 console。

## 雲端歌曲快取與離線（T03）

- 下載過的雲端檔案只存在這個瀏覽器的 Cache Storage（`o2jam-cloud-v1`），上限在「雲端歌曲快取上限」設定，超過時刪最久沒玩的；不會上傳任何東西，也不跟帳號綁定（換 Cloudflare Access 帳號登入，快取的仍是同一份私人曲庫檔案；要清掉按「清除雲端快取」）。
- 每個檔案的快取依索引裡的版本（檔案大小＋修改時間；BMS 是整個資料夾的雜湊）分開存。重新上傳過的檔案要**重建並上傳索引**，遊戲才會下載新版並刪掉舊版；舊索引沒有版本欄位時，只用檔案大小判斷。
- 瀏覽器空間不夠時先刪到上限的一半再存一次，還是不夠就直接玩、不存快取。
- 連不上雲端（離線）時，若這個檔案以前下載過（即使是舊版本），先用舊版並提示。
- 下載中可以按「✕ 取消下載」全部停止；網路錯誤、伺服器 5xx／429、或 30 秒沒有進度會自動重試兩次，登入失效（401／403）與找不到檔案（404）不重試。

## 圖示

`icons/logo.svg`（大圖）與 `icons/favicon.svg`（16–32 px 用的簡化版）是原創設計：五條軌道、往上的音符、發光判定線。其他尺寸（`favicon.ico` 16/32/48、`apple-touch-icon` 180、PWA 192/512 與 maskable 512）都由這兩個 SVG 轉出；改圖時改 SVG 再重新轉檔，並把 `index.html` 裡圖示連結的 `?v=` 加一。

## 推薦（依遊玩紀錄自動推薦歌曲）

`js/recommend.js`。全部自動，不用輸入任何資料：
- **推算難度**：只看譜面音符（每秒加權音符數，最難的 3%／25% 段落與平均；和弦、快速連打、長押放開、按住長押時的其他音符、變速／STOP、歌曲長度都有加權），不看標示等級。本機譜面在背景慢慢算並記在瀏覽器；雲端歌要用這版以後產生的索引才會在下載前就有。
- **實力**：用自己手動玩的正式成績（自動演奏不算）加上舊格式紀錄的歷史，依場次順序加權（最近一場算 1，往回約 60 場減半，跟隔幾天沒玩無關），找出「通關又打得準」和「打不過」之間的那個難度。
- **越玩越準**：某張譜你一直打得比預估好（或差），它的推算難度會往下（或往上）調，最多 25%。
- 歌單「成績篩選」選「★ 推薦」：挑戰（略高於實力且還沒打到 95%）、相近新歌（沒玩過、難度相近）、舒適（略低）。沒有任何紀錄時先從曲庫偏易的三分之一開始。

## 遊玩分析（📈 分析 分頁）

`js/analysis.js`。從這版開始，每場手動的正式成績會把每顆音符的判定（軌道、譜型、COOL／GOOD／BAD／MISS、早晚毫秒數）存在這台裝置的 IndexedDB `o2jam-analysis`（不同步、不匯出）。分頁會自動算出：
1. 早按／晚按與建議的判定偏移（可一鍵套用）
2. 各軌 Miss 率與最弱的那一軌
3. 弱譜型（和弦、同軌連打、長押按下／放開、高密度段、變速／STOP 附近），最弱的一種會讓「★ 推薦：弱點練習」挑那種音符多、難度略低於實力的歌
5. 手感狀態：連玩第幾首開始下滑、哪個時段打最好；結算畫面在這一輪表現往下掉時提醒休息
6. Hi-Speed：各速度下的表現，有更好的速度時可一鍵套用

5、6 用的是所有正式成績（含這版以前的），1–3 需要這版以後玩的場次。結果都跟「推算難度對你實力的預期」比較，所以難歌和簡單歌可以一起算。
