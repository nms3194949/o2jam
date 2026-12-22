"use strict";
/* ---------------- state ---------------- */
let settings = { diff:"normal", speed:1.0, offsetMs:0, musicOffsetMs:0, volume:0.8,
                 keyVol:1.0, bgmVol:1.0,
                 fxStyle:-1, /* -1 = follow background */
                 death:false, autoPlay:false, titleEncoding:"auto",
                 bgSource:"auto", coverDim:0.25, /* auto=BGA>cover>original */
                 bgaFit:"contain", /* contain=完整顯示, cover=填滿裁切 */
                 colWidths:null, /* song table column px widths, null=default */
                 autoRecord:false, recOverlay:true, recMarker:true,
                 bgStyle:1, noteStyle:0, show5k:false, pctMin:null, pctMax:null, scoreAllRules:false, scoreSync:false, judgeMode:"bpm", scrollMode:"bpm", endAfterLastNote:true, keyTiming:"press", audioCacheMB:512, cloudBase:"https://lib.momowinwin.com", cloudAuto:false, cloudCacheMB:2048, libAutoLoad:true, perfHud:false, perfAutoReport:false, timingDisp:"gb", errorBar:true, ringLane:"none", ringVis:"none", preview:true, levelSongs:true, keys:DEFAULT_KEYS.slice() };
/* Settings that used to exist and were removed (Visual Fidelity Lab, look
   sliders, mix headroom). They are never read from old localStorage or
   settings files and never written back (settings is an allowlist built
   by applySettingsObject; these are also stripped before every save). */
const REMOVED_SETTING_KEYS = ["judgeScale", "mask", "fxPower", "fxSize", "beamPower",
  "clickDurMs", "clickOffX", "clickOffY", "lnSize", "lnPower", "lnFrameMs", "lnOffX", "lnOffY",
  "bgaScale", "mixHeadroomDb", "showFps"];
let library = [];               // unified song entries
let selected = null;            // { entry, chartIdx }
let custom = null;              // { name, buffer, duration, analysis, bpm, offset, chart }
let state = "idle";             // idle | playing | paused | finished
let chart = [], chartData = null, duration = 0, songTitle = "";
let playEntry = null, playMissDmg = null; /* fixed at startGame: clicking another row mid-song must not swap keysounds/damage */
const activeEntry = () => (state !== "idle" && playEntry) ? playEntry : selEntry();
let practice = null;            // 段落練習 running now (js/practice.js)
let playRate = 1;               // chart seconds per real second (< 1 only in 段落練習)
let startAt = 0, stats = null, starting = false;
let laneDown = new Array(7).fill(false);
let autoBeamUntil = new Array(7).fill(0); /* autoplay key-beam flash expiry (performance.now) */
let particles = [], flares = [];
let judgeFx = { kind:"", at:0 };
let layout = { wCss:0, h:0, laneX:0, laneAreaW:0, scale:1, judgeY:0, kbH:0, lifeX:0, lifeW:0, panelR:0 };
let idleT0 = performance.now();
let listeningLane = -1;

/* Dismissible start/pause/result cards: closing one never changes game
   state — the full lane board shows for trying key beams / backgrounds,
   and the reopen pill (or 播放 → 開始畫面) always brings the card back. */
function updateReopenBtn(){
  const btn = $("reopenBtn");
  const anyShown = ["menuOverlay","pauseOverlay","resultOverlay","helpOverlay"]
    .some(id => !$(id).hidden);
  const label = state === "paused" ? "⏸ 暫停畫面"
    : state === "finished" ? "🏆 結算畫面" : "▶ 開始畫面";
  btn.textContent = label;
  btn.setAttribute("aria-label", "重新顯示" + label.slice(2));
  btn.classList.toggle("show", !anyShown && state !== "playing");
}
function setOverlayHidden(id, hidden){
  $(id).hidden = hidden;
  updateReopenBtn();
}
function dismissOverlay(id){
  setOverlayHidden(id, true);
  if (id === "menuOverlay")
    showToast("開始畫面已關閉：按鍵試光柱，右上按鈕可重開");
  canvas.focus({ preventScroll:true });
}
function reopenOverlay(){
  if (state === "playing"){ pauseGame(); return; }
  setOverlayHidden(state === "paused" ? "pauseOverlay"
    : state === "finished" ? "resultOverlay" : "menuOverlay", false);
  if (state === "idle") refreshMenu();
}
const selEntry = () => selected && selected.entry;
const selKind = () => selected ? selected.entry.kind : "builtin";
const selChart = () => selected ? selected.entry.charts[selected.chartIdx] : null;
const hasKeysounds = entry => !!entry &&
  (entry.kind === "ojn" || entry.kind === "bms" || entry.kind === "djmax");

