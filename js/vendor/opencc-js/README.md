# opencc-js 1.4.2（vendored）

- 來源：npm `opencc-js@1.4.2`（https://github.com/nk2028/opencc-js），檔案 `dist/umd/cn2t.js` 原樣複製為 `opencc-cn2t.js`，未修改。
- 授權：程式碼 MIT（`LICENSE`），字典資料來自 opencc-data，Apache-2.0（`Apache-2.0.txt`、`THIRD_PARTY_LICENSES.md`）。
- 用途：`js/title-normalize.js` 以 `OpenCC.Converter({ from: 'cn', to: 'tw' })`（等同 OpenCC `s2tw`，只換字形、不換地區詞彙）把簡體歌名轉成臺灣正體顯示用。
- 升級：換新檔後把 `title-normalize.js` 的 `TITLE_NORM_VERSION` 改掉，顯示快取就會重建。
