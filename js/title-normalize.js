"use strict";
/* ---------------- M01: 歌名正名 / 簡體 → 臺灣正體（顯示用） ----------------
   One shared entry point for every place that SHOWS a song title (song list,
   search, detail box, start card, menu bar, HUD, result, recording overlay
   and file name). entry.title stays the decoded original: ids, records,
   favourites, folder/file names, BMS/OJM references and cloud indexes never
   use the display title.
   Conversion: OpenCC-JS cn → tw (s2tw: character forms only, no regional
   vocabulary swaps), vendored in js/vendor/opencc-js (MIT + Apache-2.0).
   Language rules (keep the original when unsure, never guess):
   - no Han characters → unchanged (English, numbers, symbols)
   - any kana → Japanese, unchanged; any Hangul → Korean, unchanged
   - decoded as Big5 / Shift_JIS / EUC-KR → unchanged
   - decoded as GBK → Chinese, converted
   - otherwise (UTF-8, ASCII mix, unknown): converted only when it has a
     character that is simplified-only, i.e. not also an ordinary Japanese
     form (JP_SHARED). Pure-kanji Japanese titles stay as they are.
   Song-specific corrections (official names) go in TITLE_ALIASES, keyed by
   the entry id, and win over the conversion. Results are cached per
   (hint, string); nothing is converted per frame. */
const TITLE_NORM_VERSION = "opencc-js-1.4.2-s2tw-1";
/* entry.id → { title, source }. Only add with evidence (source = where the
   official name was confirmed). Empty on purpose: no names invented. */
const TITLE_ALIASES = {};
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff\u31f0-\u31ff\uff66-\uff9f]/;
const HANGUL_RE = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
/* simplified forms that are ALSO the normal Japanese form: on their own
   they do not prove a title is Chinese */
const JP_SHARED = new Set("国学会体来声当号与万台区旧双乱礼写宝余尽将状条争浅践残径茎恋湾蛮誉党参断属献点炉灯担胆壮弥蚕滞届医麦黄画励虫窃干后里面系");
/* The converter (1.1 MB of dictionaries, ~0.2 s to build) is not needed
   for the first screen, so it is no longer a blocking <script>: main.js
   calls titleNormLoad() after the first frame is drawn, which adds the
   script, builds the converter and then redraws the song list and menu.
   Until then display titles show as decoded (nothing is cached), and the
   two places that WRITE a display title into a file (cloud index, .o2pack)
   wait for titleNormReady() first. If the script cannot load, titles stay
   as decoded, the same as before when OpenCC was missing. */
const OPENCC_SRC = "js/vendor/opencc-js/opencc-cn2t.js?v=1.4.2";
let s2twFn = null, s2twState = "idle", s2twPromise = null;   /* idle | loading | ready | failed */
function titleNormLoad(){
  if (s2twPromise) return s2twPromise;
  s2twState = "loading";
  s2twPromise = new Promise(resolve => {
    const build = () => {
      try{ if (typeof OpenCC !== "undefined" && OpenCC.Converter) s2twFn = OpenCC.Converter({ from: "cn", to: "tw" }); }
      catch(e){ s2twFn = null; }
      s2twState = s2twFn ? "ready" : "failed";
      titleNormCache.clear(); charChangeCache.clear();
      if (typeof bootMark === "function") bootMark(s2twFn ? "簡繁轉換就緒" : "簡繁轉換載入失敗");
      resolve();
      if (s2twFn){
        try{
          if (typeof renderLibrary === "function") renderLibrary();
          if (typeof refreshMenu === "function" && (state === "idle" || state === "finished")) refreshMenu();
        }catch(e){ console.warn("title redraw", e); }
      }
    };
    if (typeof OpenCC !== "undefined"){ build(); return; }
    if (typeof document === "undefined"){ build(); return; }
    const sc = document.createElement("script");
    sc.src = OPENCC_SRC;
    sc.async = true;
    sc.onload = sc.onerror = () => setTimeout(build, 0);
    document.head.appendChild(sc);
  });
  return s2twPromise;
}
const titleNormReady = () => titleNormLoad();
function s2twConvert(str){ return s2twFn ? s2twFn(str) : str; }
const charChangeCache = new Map();
function charIsSimplified(ch){
  let v = charChangeCache.get(ch);
  if (v === undefined){ v = s2twConvert(ch) !== ch; charChangeCache.set(ch, v); }
  return v;
}
const titleNormCache = new Map();
function normalizeSongText(raw, hint){
  if (typeof raw !== "string" || !raw) return raw || "";
  if (!HAN_RE.test(raw) || KANA_RE.test(raw) || HANGUL_RE.test(raw)) return raw;
  if (hint === "big5" || hint === "shift_jis" || hint === "euc-kr") return raw;
  if (s2twState === "idle" || s2twState === "loading") return raw;   /* converter not built yet: not cached */
  const key = (hint || "") + "\u0001" + raw;
  let v = titleNormCache.get(key);
  if (v !== undefined) return v;
  v = raw;
  const conv = s2twConvert(raw);
  if (conv !== raw){
    let ok = hint === "gbk";
    if (!ok) for (const ch of raw){ if (!JP_SHARED.has(ch) && charIsSimplified(ch)){ ok = true; break; } }
    if (ok) v = conv;
  }
  if (titleNormCache.size > 20000) titleNormCache.clear();
  titleNormCache.set(key, v);
  return v;
}
/* the title to SHOW for a library entry */
function songDisplayTitle(entry){
  if (!entry) return "";
  const alias = TITLE_ALIASES[entry.id];
  if (alias && alias.title) return alias.title;
  return normalizeSongText(entry.title || "", entry.textEncoding);
}
/* M01 fields written into the cloud index and .o2pack manifests: the
   original title stays the source of truth, these are display helpers */
function titleMetaFields(rawTitle, hint){
  const display = normalizeSongText(rawTitle || "", hint);
  const aliases = [...new Set([rawTitle || "", display].filter(Boolean))];
  return { displayTitle: display, aliases, normalizationVersion: TITLE_NORM_VERSION };
}
/* search: a simplified or traditional query finds the same song */
function normalizeSearchQuery(q){ return normalizeSongText(q, "gbk"); }
