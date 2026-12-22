"use strict";
if (typeof bootMark === "function") bootMark("所有程式載入完成");
/* ---------------- original menu bar ---------------- */
function menuItems(name){
  const chk = on => on ? "✓" : "";
  switch (name){
    case "file": return [
      { label:"載入檔案…", act:() => $("fileInput").click() },
      { label:"載入資料夾…", act:() => $("folderInput").click() },
      { sep:true },
      { label:"選曲與設定", act:openPanelMobile },
      { sep:true },
      { label:"匯出設定", act:() => $("exportBtn").click() },
      { label:"匯入設定…", act:() => $("importInput").click() }
    ];
    case "view": return [
      { label:"全螢幕", sc:"F11", act:toggleFullscreen },
      { label:"選曲 / 設定面板", act:() => { loadSpriteCss(); $("panel").classList.toggle("open"); } }
    ];
    case "play": return [
      { label:"開始 / 重新開始", sc:"F6", act:startGame },
      { label: state === "paused" ? "繼續演奏" : "暫停", sc:"Esc",
        act:() => state === "playing" ? pauseGame() : resumeGame() },
      { label:"結束播放", sc:"F7", act:() => quitToMenu(true) },
      { label:"開始畫面", chk:chk(!$("menuOverlay").hidden), act:reopenOverlay },
      { sep:true },
      { label: recState ? "停止錄影並下載" : "開始錄影", sc:"F8", act:toggleRecording },
      { label:"自動演奏", chk:chk(settings.autoPlay), act:toggleAutoPlay },
      { label:"速度 −0.5", sc:"F1 / [", act:() => setSpeed(settings.speed - 0.5, true) },
      { label:"速度 +0.5", sc:"F2 / ]", act:() => setSpeed(settings.speed + 0.5, true) }
    ];
    case "bg": return BG_NAMES.map((n, i) => ({
      label:(i + 1) + ". " + n, chk:chk(settings.bgStyle === i), thumb:bgThumbSrc(i),
      act:() => { settings.bgStyle = i; applySettingsToUI(); showToast("背景：" + n); }
    })).concat([{ sep:true },
      { label:"背景來源：自動（BGA 優先）", chk:chk(songBgMode() === "auto"),
        act:() => setBgSource("auto") },
      { label:"背景來源：只用封面", chk:chk(songBgMode() === "cover"),
        act:() => setBgSource("cover") },
      { label:"背景來源：原版背景", chk:chk(songBgMode() === "original"),
        act:() => setBgSource("original") },
      { label:"下一個背景", sc:"F9", act:cycleBg }]);
    case "sound": return [
      { label:"Keysound 音量 +", sc:"4", act:() => setKeyVol(settings.keyVol + 0.05) },
      { label:"Keysound 音量 −", sc:"Shift+4", act:() => setKeyVol(settings.keyVol - 0.05) },
      { label:"BGM 音量 +", sc:"5", act:() => setBgmVol(settings.bgmVol + 0.05) },
      { label:"BGM 音量 −", sc:"Shift+5", act:() => setBgmVol(settings.bgmVol - 0.05) },
      { sep:true },
      { label:"音量設定…", act:openPanelMobile }
    ];
    case "settings": return [
      { label:"開啟設定面板", act:openPanelMobile },
      { label:"死亡判定", chk:chk(settings.death), act:toggleDeath },
      { label:"還原鍵位 S D F 空白 J K L", act:() => $("resetKeysBtn").click() }
    ];
    case "help": return [
      { label:"快捷鍵一覽", act:() => { $("helpOverlay").hidden = false; updateReopenBtn(); } },
      { label:"玩法說明", act:openPanelMobile },
      { label:"目前版本 " + APP_VERSION, act:() => showToast("目前版本 " + APP_VERSION) }
    ];
  }
  return [];
}
function renderDropdown(item){
  const dd = item.querySelector(".dropdown");
  dd.innerHTML = "";
  menuItems(item.dataset.menu).forEach(mi => {
    if (mi.sep){ dd.appendChild(document.createElement("hr")); return; }
    const b = document.createElement("button");
    b.type = "button";
    const c = document.createElement("span"); c.className = "chk"; c.textContent = mi.chk || "";
    b.appendChild(c);
    if (mi.thumb){
      const im = document.createElement("img");
      im.className = "menu-thumb";
      im.src = mi.thumb;
      im.alt = "";
      b.appendChild(im);
    }
    b.appendChild(document.createTextNode(mi.label));
    if (mi.sc){
      const sc = document.createElement("span"); sc.className = "sc"; sc.textContent = mi.sc;
      b.appendChild(sc);
    }
    b.addEventListener("click", () => { closeMenus(); mi.act(); b.blur(); });
    dd.appendChild(b);
  });
}
function closeMenus(){
  let was = false;
  document.querySelectorAll(".menu-item.open").forEach(el => {
    el.classList.remove("open"); was = true;
  });
  return was;
}
function toggleMenu(name){
  const item = document.querySelector('.menu-item[data-menu="' + name + '"]');
  if (!item) return;
  const wasOpen = item.classList.contains("open");
  closeMenus();
  if (!wasOpen){ renderDropdown(item); item.classList.add("open"); }
}
document.querySelectorAll(".menu-item").forEach(item => {
  const btn = item.querySelector(":scope > button");
  btn.addEventListener("click", () => { toggleMenu(item.dataset.menu); btn.blur(); });
  item.addEventListener("mouseenter", () => {
    if (document.querySelector(".menu-item.open") && !item.classList.contains("open"))
      toggleMenu(item.dataset.menu);
  });
});
document.addEventListener("click", e => {
  if (!e.target.closest(".menubar")) closeMenus();
});
$("exitBtn").addEventListener("click", e => {
  if (state === "playing" || state === "paused" || state === "finished") quitToMenu(true);
  else openPanelMobile();
  e.currentTarget.blur();
});
document.querySelectorAll("[data-close-overlay]").forEach(b =>
  b.addEventListener("click", e => { dismissOverlay(b.dataset.closeOverlay); e.currentTarget.blur(); }));
for (const id of ["menuOverlay","pauseOverlay","resultOverlay","helpOverlay"])
  $(id).addEventListener("pointerdown", e => {
    if (e.target === e.currentTarget) dismissOverlay(id); /* clicked outside the card */
  });
$("reopenBtn").addEventListener("click", e => { reopenOverlay(); e.currentTarget.blur(); });
$("helpCloseBtn").addEventListener("click", e => {
  $("helpOverlay").hidden = true; updateReopenBtn();
  e.currentTarget.blur();
});

/* ---------------- panel wiring ---------------- */
function openPanelMobile(){ loadSpriteCss(); $("panel").classList.add("open"); }
/* skin-sprites.css (227 KB) is only used by the settings-panel previews:
   it no longer competes with the game files while the page opens */
function loadSpriteCss(){
  if (loadSpriteCss.done) return;
  loadSpriteCss.done = true;
  const meta = document.querySelector('meta[name="o2jam-sprites"]');
  const l = document.createElement("link");
  l.rel = "stylesheet"; l.href = meta ? meta.content : "css/skin-sprites.css";
  document.head.appendChild(l);
}
function closePanelMobile(){ $("panel").classList.remove("open"); }
/* U03: toolbar buttons never keep focus (Space is a lane key) */
$("settingsBtn").addEventListener("click", e => { openPanelMobile(); e.currentTarget.blur(); });
$("menuSettingsBtn").addEventListener("click", e => { openPanelMobile(); e.currentTarget.blur(); });
$("closePanel").addEventListener("click", closePanelMobile);
$("startBtn").addEventListener("click", e => { startGame(); e.currentTarget.blur(); });
/* U02: the AUTO PLAY chip turns autoplay off (the run still does not count) */
$("autoChip").addEventListener("click", e => {
  e.currentTarget.blur();
  if (settings.autoPlay) setAutoPlay(false);
  else showToast("這場用過自動演奏，結算不列入紀錄");
  if (state === "playing" || state === "paused") $("game").focus({ preventScroll: true });
});
$("pauseBtn").addEventListener("click", e => {
  if (state === "playing") pauseGame();
  else if (state === "paused") resumeGame();
  e.currentTarget.blur();
});
$("resumeBtn").addEventListener("click", e => { resumeGame(); e.currentTarget.blur(); });
$("restartBtn").addEventListener("click", e => { startGame(); e.currentTarget.blur(); });
$("quitBtn").addEventListener("click", () => quitToMenu(true));
$("againBtn").addEventListener("click", e => { startGame(); e.currentTarget.blur(); });
$("backBtn").addEventListener("click", () => quitToMenu(true));
$("packPreviewBtn").addEventListener("click", e => { renderPackPreview(); e.currentTarget.blur(); });
$("packExportBtn").addEventListener("click", e => { exportLibraryPack(); e.currentTarget.blur(); });
for (const id of ["loadCancelBtn", "packCancelBtn", "jobCancelBtn"])
  $(id).addEventListener("click", e => { cancelActiveJob(); e.currentTarget.blur(); });
$("jobKeepBtn").addEventListener("click", e => {
  if (activeJob && activeJob.promptResolve) activeJob.promptResolve(true);
  e.currentTarget.blur();
});
$("jobDiscardBtn").addEventListener("click", e => {
  if (activeJob && activeJob.promptResolve) activeJob.promptResolve(false);
  e.currentTarget.blur();
});
$("fileInput").addEventListener("change", e => { handleFiles(e.target.files); e.target.value = ""; });
$("folderInput").addEventListener("change", e => { handleFiles(e.target.files); e.target.value = ""; });
$("searchInput").addEventListener("input", renderLibrary);
/* 推算 % filter: low / high bound, empty = no limit; remembered with the settings */
function readPctBound(el){
  const v = el.value.trim();
  if (v === "") return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
}
function onPctFilter(){
  settings.pctMin = readPctBound($("pctMinIn"));
  settings.pctMax = readPctBound($("pctMaxIn"));
  $("pctFilter").classList.toggle("on", settings.pctMin != null || settings.pctMax != null);
  renderLibrary();
}
$("pctMinIn").addEventListener("input", onPctFilter);
$("pctMaxIn").addEventListener("input", onPctFilter);
$("pctClearBtn").addEventListener("click", e => {
  e.currentTarget.blur();
  $("pctMinIn").value = ""; $("pctMaxIn").value = "";
  onPctFilter();
});
document.querySelectorAll(".format-tabs button").forEach(b =>
  b.addEventListener("click", () => {
    songTab = b.dataset.tab;
    document.querySelectorAll(".format-tabs button").forEach(x =>
      x.classList.toggle("selected", x === b));
    $("tableViewport").scrollTop = 0;
    renderLibrary(); b.blur();
  }));
document.querySelectorAll(".scope-row button").forEach(b =>
  b.addEventListener("click", () => {
    songScope = b.dataset.scope;
    document.querySelectorAll(".scope-row button").forEach(x =>
      x.classList.toggle("selected", x === b));
    $("tableViewport").scrollTop = 0;
    renderLibrary(); b.blur();
  }));
$("show5k").addEventListener("change", e => {
  settings.show5k = e.target.checked;
  renderLibrary();
  e.target.blur();
});
document.querySelectorAll(".diff-filter").forEach(el =>
  el.addEventListener("change", () => { $("tableViewport").scrollTop = 0; renderLibrary(); }));
$("tableHead").addEventListener("pointerdown", e => {
  const handle = e.target.closest(".col-resize");
  if (!handle) return;
  e.preventDefault();
  e.stopPropagation();
  const col = parseInt(handle.dataset.col, 10);
  const buttons = [...document.querySelectorAll("#tableHead button")];
  const widths = buttons.map(b => b.clientWidth);
  const mins = [90, 34, 28, 30, 40, 0];
  const startX = e.clientX, startW = widths[col];
  handle.setPointerCapture(e.pointerId);
  const move = ev => {
    widths[col] = Math.max(mins[col], Math.min(900,
      startW + ev.clientX - startX));
    settings.colWidths = widths.slice();
    applyColWidths();
  };
  const up = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
    renderTableRows();
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
});
$("tableHead").addEventListener("dblclick", e => {
  if (!e.target.closest(".col-resize")) return;
  e.preventDefault();
  settings.colWidths = null;
  applyColWidths();
  renderTableRows();
  showToast("欄寬已重設");
});
document.querySelectorAll("#tableHead button").forEach(b =>
  b.addEventListener("click", e => {
    if (e.target.closest(".col-resize")) return;
    if (sortKey === b.dataset.sort) sortDir = -sortDir;
    else { sortKey = b.dataset.sort; sortDir = b.dataset.sort === "score" ? -1 : 1; }
    if ($("scoreSortSel")) $("scoreSortSel").value = ["acc", "plays", "recent", "rating"].includes(sortKey) ? sortKey : "";
    renderLibrary(); b.blur();
  }));
/* S02: record sorts / filters / which rules the list shows */
$("scoreSortSel").addEventListener("change", e => {
  if (e.target.value){ sortKey = e.target.value; sortDir = e.target.value === "rating" ? 1 : -1; }
  else { sortKey = "title"; sortDir = 1; }
  $("tableViewport").scrollTop = 0; renderLibrary(); e.target.blur();
});
$("scoreFilterSel").addEventListener("change", e => {
  scoreFilter = e.target.value || "all";
  if (scoreFilter.startsWith("rec") && typeof recoRefreshSoon === "function" && !recoModel.ready) recoRefreshSoon();
  $("tableViewport").scrollTop = 0; renderLibrary(); e.target.blur();
});
$("scoreAllRulesOn").addEventListener("change", e => {
  settings.scoreAllRules = e.target.checked;
  renderLibrary(); e.target.blur();
});
let tableScrollRaf = 0;
$("tableViewport").addEventListener("scroll", () => {
  if (tableScrollRaf) return;
  tableScrollRaf = requestAnimationFrame(() => { tableScrollRaf = 0; renderTableRows(); });
});
$("tableSpacer").addEventListener("click", e => {
  const row = e.target.closest(".song-row");
  if (!row) return;
  const r = currentRows[parseInt(row.dataset.i, 10)];
  if (r) selectEntry(r.entry, r.chartIdx);
});
$("tableSpacer").addEventListener("dblclick", e => {
  const row = e.target.closest(".song-row");
  if (!row) return;
  const r = currentRows[parseInt(row.dataset.i, 10)];
  if (r && r.chart.notes.length){ selectEntry(r.entry, r.chartIdx); startGame(); }
});
$("favBtn").addEventListener("click", e => {
  if (!selected) return;
  const key = selected.entry.id + ":" + selected.chartIdx;
  if (favorites.has(key)) favorites.delete(key); else favorites.add(key);
  renderLibrary(); e.currentTarget.blur();
});
$("detailStartBtn").addEventListener("click", e => { startGame(); e.currentTarget.blur(); });
$("issueToggle").addEventListener("click", e => {
  issuePanelOpen = !issuePanelOpen;
  issueSig = ""; // force detail re-render with fresh open state
  renderIssues(); e.currentTarget.blur();
});
$("regenBtn").addEventListener("click", e => { regenerateCustom(); e.currentTarget.blur(); });
$("diffSeg").addEventListener("click", e => {
  const btn = e.target.closest("button[data-diff]");
  if (!btn) return;
  settings.diff = btn.dataset.diff;
  syncDiffSeg();
  if (selKind() === "ojn" && selEntry()){
    const idx = DIFF_KEYS.indexOf(settings.diff);
    if (selEntry().charts[idx] && selEntry().charts[idx].notes.length)
      selectEntry(selEntry(), idx);
  }
  refreshDiffCharts();
  btn.blur();
});
$("noteSeg").addEventListener("click", e => {
  const btn = e.target.closest("button[data-note]");
  if (!btn) return;
  settings.noteStyle = parseInt(btn.dataset.note, 10);
  applySettingsToUI();
  btn.blur();
});
$("bgSourceSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-bgsrc]"); if (!b) return;
  setBgSource(b.dataset.bgsrc);
  b.blur();
});
$("coverDimRange").addEventListener("input", e => {
  settings.coverDim = Math.max(0, Math.min(0.8,
    parseInt(e.target.value, 10) / 100 || 0));
  $("coverDimVal").textContent = Math.round(settings.coverDim * 100) + "%";
});
$("judgeModeSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-jm]"); if (!b) return;
  settings.judgeMode = b.dataset.jm === "fixed" ? "fixed" : "bpm";
  applySettingsToUI(); b.blur();
  showToast("判定範圍：" + (settings.judgeMode === "fixed" ? "固定毫秒" : "依 BPM（原版）") +
            (state === "playing" ? "（下一首生效）" : ""));
});
$("keyTimingSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-kt]"); if (!b) return;
  settings.keyTiming = b.dataset.kt === "chart" ? "chart" : "press";
  applySettingsToUI(); b.blur();
  showToast("按鍵音時機：" + (settings.keyTiming === "chart" ? "對齊譜面" : "按下時（原版）") +
            (state === "playing" ? "（下一個音符起生效）" : ""));
});
$("timingDispSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-td]"); if (!b) return;
  settings.timingDisp = ["off","gb","all"].includes(b.dataset.td) ? b.dataset.td : "gb";
  applySettingsToUI(); b.blur();
});
$("errorBarOn").addEventListener("change", e => { settings.errorBar = e.target.checked; });
$("audioDebugOn").addEventListener("change", e => { audioDebug.on = e.target.checked; if (audioDebug.on) audioDebugReset(); });
$("adJson").addEventListener("click", e => { e.currentTarget.blur(); audioDebugExport("json"); });
$("adCsv").addEventListener("click", e => { e.currentTarget.blur(); audioDebugExport("csv"); });
$("adBgm").addEventListener("click", e => { e.currentTarget.blur(); audioDebugRender("bgm"); });
$("adKeys").addEventListener("click", e => { e.currentTarget.blur(); audioDebugRender("keys"); });
$("adFull").addEventListener("click", e => { e.currentTarget.blur(); audioDebugRender("full"); });
$("perfHudOn").addEventListener("change", e => { settings.perfHud = e.target.checked; perfSetEnabled(settings.perfHud); });
$("perfAutoOn").addEventListener("change", e => { settings.perfAutoReport = e.target.checked; });
$("bootReportBtn").addEventListener("click", e => { e.currentTarget.blur(); bootReportShow(); });
$("bootReportCopy").addEventListener("click", async e => {
  e.currentTarget.blur(); bootReportShow();
  try{ await navigator.clipboard.writeText(bootReportText()); showToast("已複製開頁耗時"); }
  catch(err){ showToast("無法自動複製，請直接選取下方文字複製"); }
});
["perfJsonBtn", "perfJsonBtn2"].forEach(id => $(id).addEventListener("click", e => { perfExportJson(); e.currentTarget.blur(); }));
["perfCsvBtn", "perfCsvBtn2"].forEach(id => $(id).addEventListener("click", e => { perfExportCsv(); e.currentTarget.blur(); }));
$("perfResetBtn").addEventListener("click", e => { perfReset(); perf.meta = perfMeta(); e.currentTarget.blur(); });
$("perfCloseBtn").addEventListener("click", e => { settings.perfHud = false; perfSetEnabled(false); applySettingsToUI(); e.currentTarget.blur(); });
$("audioCacheSelect").addEventListener("change", e => {
  settings.audioCacheMB = parseInt(e.target.value, 10) || 512;
  enforceAudioBudget(); updateAudioCacheUI();
});
$("audioCacheClear").addEventListener("click", () => {
  const n = clearAudioCache();
  showToast(n ? "已釋放 " + n + " 首歌的解碼音訊" : "沒有可釋放的音訊（目前的歌會保留）");
});
$("endAfterLastOn").addEventListener("change", e => { settings.endAfterLastNote = e.target.checked; });
$("scrollModeSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-sm]"); if (!b) return;
  settings.scrollMode = b.dataset.sm === "constant" ? "constant" : "bpm";
  applySettingsToUI(); b.blur();
  showToast("變速：" + (settings.scrollMode === "constant" ? "固定速度" : "跟隨 BPM（原版）") +
            (state === "playing" ? "（下一首生效）" : ""));
});
$("ringLaneSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-ring]"); if (!b) return;
  settings.ringLane = b.dataset.ring;
  applySettingsToUI(); b.blur();
  showToast("戒指：" + { none:"無", mirror:"Mirror 鏡像", random:"Random 打亂" }[settings.ringLane] +
            (state === "playing" ? "（下一首生效）" : ""));
});
$("ringVisSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-vis]"); if (!b) return;
  settings.ringVis = b.dataset.vis;
  applySettingsToUI(); b.blur();
  showToast("戒指：" + { none:"正常顯示", hidden:"Hidden", sudden:"Sudden", dark:"Dark" }[settings.ringVis]);
});
$("autoPlayOn").addEventListener("change", e => {
  if (!!settings.autoPlay !== e.target.checked) toggleAutoPlay();
});
$("levelSongsOn").addEventListener("change", async e => {
  settings.levelSongs = e.target.checked; e.target.blur();
  const run = state === "playing" || state === "paused";
  loudApply(run ? playEntry : null, chartData);
  if (!run && selEntry()) schedulePreview(selEntry(), selChart());
});
$("previewOn").addEventListener("change", e => {
  settings.preview = e.target.checked;
  if (!settings.preview) stopPreview(true);
  else if (selEntry() && (state === "idle" || state === "finished")) schedulePreview(selEntry(), selChart());
  e.target.blur();
});
$("bgaFitSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-bgafit]"); if (!b) return;
  settings.bgaFit = b.dataset.bgafit === "cover" ? "cover" : "contain";
  applySettingsToUI();
  showToast("BGA 顯示方式：" +
    (settings.bgaFit === "cover" ? "填滿裁切" : "完整顯示"));
  b.blur();
});
$("titleEncodingSelect").addEventListener("change", e => {
  settings.titleEncoding = TITLE_ENCODINGS.includes(e.target.value)
    ? e.target.value : "auto";
  applyTitleEncoding();
  showToast("標題編碼：" + e.target.selectedOptions[0].textContent);
});
$("speedRange").addEventListener("input", e => setSpeed(parseFloat(e.target.value)));
$("offsetRange").addEventListener("input", e => {
  settings.offsetMs = parseInt(e.target.value, 10);
  $("offsetVal").textContent = (settings.offsetMs > 0 ? "+" : "") + settings.offsetMs + " ms";
});
function setMusicOffset(ms, announce){
  settings.musicOffsetMs = Math.max(-500, Math.min(500, Math.round(ms)));
  $("musicOffsetRange").value = settings.musicOffsetMs;
  $("musicOffsetVal").textContent =
    (settings.musicOffsetMs > 0 ? "+" : "") + settings.musicOffsetMs + " ms";
  if (announce) showToast("音樂偏移 " +
    (settings.musicOffsetMs > 0 ? "+" : "") + settings.musicOffsetMs + " ms");
}
$("musicOffsetRange").addEventListener("input", e =>
  setMusicOffset(parseInt(e.target.value, 10)));
$("volRange").addEventListener("input", e => {
  settings.volume = parseInt(e.target.value, 10) / 100;
  $("volVal").textContent = e.target.value + "%";
  applyVolumes();
});
$("keyVolRange").addEventListener("input", e => {
  settings.keyVol = parseInt(e.target.value, 10) / 100;
  $("keyVolVal").textContent = e.target.value + "%";
  applyVolumes();
});
$("bgmVolRange").addEventListener("input", e => {
  settings.bgmVol = parseInt(e.target.value, 10) / 100;
  $("bgmVolVal").textContent = e.target.value + "%";
  applyVolumes();
});
$("deathSeg").addEventListener("click", e => {
  const btn = e.target.closest("button[data-death]");
  if (!btn) return;
  if ((btn.dataset.death === "1") !== settings.death) toggleDeath();
  btn.blur();
});
$("autoSeg").addEventListener("click", e => {
  const btn = e.target.closest("button[data-auto]");
  if (!btn) return;
  if ((btn.dataset.auto === "1") !== settings.autoPlay) toggleAutoPlay();
  btn.blur();
});
const recSeg = (id, attr, key, label) => $(id).addEventListener("click", e => {
  const btn = e.target.closest("button[data-" + attr + "]");
  if (!btn) return;
  settings[key] = btn.dataset[attr] === "1";
  applySettingsToUI();
  showToast(label + (settings[key] ? "開啟" : "關閉"));
  btn.blur();
});
recSeg("autoRecSeg", "autorec", "autoRecord", "自動錄影");
recSeg("recOverlaySeg", "recoverlay", "recOverlay", "錄影資訊疊加");
recSeg("recMarkerSeg", "recmarker", "recMarker", "錄影起點標記");
for (const id of ["recBtn", "menuRecBtn", "panelRecBtn"])
  $(id).addEventListener("click", e => { toggleRecording(); e.currentTarget.blur(); });
$("resetKeysBtn").addEventListener("click", e => {
  settings.keys = DEFAULT_KEYS.slice();
  listeningLane = -1;
  applySettingsToUI();
  e.currentTarget.blur();
});
$("exportBtn").addEventListener("click", e => {
  for (const k of REMOVED_SETTING_KEYS) delete settings[k];
  const outSettings = beatTest ? { ...settings, autoPlay: !!beatTest.prevAuto } : settings;
  const blob = new Blob([JSON.stringify({ app:"o2jam-settings", version:3, settings: outSettings, favorites:[...favorites] }, null, 2)],
                        { type:"application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "o2jam-settings.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  $("settingsInfo").textContent = "設定檔已下載，下次用「匯入設定」還原。";
  e.currentTarget.blur();
});
function applySettingsObject(s){
    if (!s || typeof s !== "object") return;
    if (DIFFS[s.diff]) settings.diff = s.diff;
    if (typeof s.speed === "number") settings.speed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(s.speed * 2) / 2));
    if (typeof s.offsetMs === "number") settings.offsetMs = Math.max(-200, Math.min(200, s.offsetMs));
    if (typeof s.musicOffsetMs === "number") settings.musicOffsetMs = Math.max(-500, Math.min(500, s.musicOffsetMs));
    if (typeof s.volume === "number") settings.volume = Math.max(0, Math.min(1, s.volume));
    if (typeof s.keyVol === "number") settings.keyVol = Math.max(0, Math.min(1, s.keyVol));
    if (typeof s.bgmVol === "number") settings.bgmVol = Math.max(0, Math.min(1, s.bgmVol));
    if (Number.isInteger(s.fxStyle) && s.fxStyle >= -1 && s.fxStyle < 12) settings.fxStyle = s.fxStyle;
    if (typeof s.death === "boolean") settings.death = s.death;
    if (typeof s.autoPlay === "boolean") setAutoPlay(s.autoPlay, { silent: true });   /* U02: one gate, marks the run */
    if (typeof s.autoRecord === "boolean") settings.autoRecord = s.autoRecord;
    if (typeof s.recOverlay === "boolean") settings.recOverlay = s.recOverlay;
    if (typeof s.recMarker === "boolean") settings.recMarker = s.recMarker;
    if (["auto","cover","original"].includes(s.bgSource)) settings.bgSource = s.bgSource;
    else if (typeof s.bga === "boolean") /* legacy on/off setting */
      settings.bgSource = s.bga ? "auto" : "original";
    if (typeof s.coverDim === "number")
      settings.coverDim = Math.max(0, Math.min(0.8, s.coverDim));
    if (s.bgaFit === "contain" || s.bgaFit === "cover") settings.bgaFit = s.bgaFit;
    if (Array.isArray(s.colWidths) && (s.colWidths.length >= 4 && s.colWidths.length <= 6) &&
        s.colWidths.every(w => typeof w === "number" && w >= 0 && w <= 900))
      settings.colWidths = s.colWidths.slice();
    if (Number.isInteger(s.bgStyle) && s.bgStyle >= 0 && s.bgStyle < 12) settings.bgStyle = s.bgStyle;
    if (TITLE_ENCODINGS.includes(s.titleEncoding)) settings.titleEncoding = s.titleEncoding;
    if (s.noteStyle === 0 || s.noteStyle === 1) settings.noteStyle = s.noteStyle;
    if (typeof s.show5k === "boolean") settings.show5k = s.show5k;
    /* 推算 % filter (null = no limit on that side) */
    for (const k of ["pctMin", "pctMax"])
      settings[k] = typeof s[k] === "number" && s[k] >= 0 && s[k] <= 100 ? Math.round(s[k]) : null;
    if (typeof s.scoreAllRules === "boolean") settings.scoreAllRules = s.scoreAllRules;
    if (typeof s.scoreSync === "boolean") settings.scoreSync = s.scoreSync;
    if (s.judgeMode === "bpm" || s.judgeMode === "fixed") settings.judgeMode = s.judgeMode;
    if (s.scrollMode === "bpm" || s.scrollMode === "constant") settings.scrollMode = s.scrollMode;
    if (typeof s.endAfterLastNote === "boolean") settings.endAfterLastNote = s.endAfterLastNote;
    if (s.keyTiming === "press" || s.keyTiming === "chart") settings.keyTiming = s.keyTiming;
    if (["off","gb","all"].includes(s.timingDisp)) settings.timingDisp = s.timingDisp;
    if (typeof s.errorBar === "boolean") settings.errorBar = s.errorBar;
    if ([256,512,1024,2048].includes(s.audioCacheMB)) settings.audioCacheMB = s.audioCacheMB;
    if (typeof s.perfHud === "boolean") settings.perfHud = s.perfHud;
    if (typeof s.libAutoLoad === "boolean") settings.libAutoLoad = s.libAutoLoad;
    if (typeof s.cloudBase === "string" && /^https?:\/\//.test(s.cloudBase)) settings.cloudBase = s.cloudBase;
    if (typeof s.cloudAuto === "boolean") settings.cloudAuto = s.cloudAuto;
    if ([512,1024,2048,4096,8192].includes(s.cloudCacheMB)) settings.cloudCacheMB = s.cloudCacheMB;
    if (typeof s.perfAutoReport === "boolean") settings.perfAutoReport = s.perfAutoReport;
    if (["none","mirror","random"].includes(s.ringLane)) settings.ringLane = s.ringLane;
    if (["none","hidden","sudden","dark"].includes(s.ringVis)) settings.ringVis = s.ringVis;
    if (typeof s.preview === "boolean") settings.preview = s.preview;
    if (typeof s.levelSongs === "boolean") settings.levelSongs = s.levelSongs;
    if (Array.isArray(s.keys) && s.keys.length === 7 &&
        s.keys.every(k => typeof k === "string" && k.length) &&
        new Set(s.keys).size === 7) settings.keys = s.keys.slice();
}
$("importInput").addEventListener("change", async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try{
    const data = JSON.parse(await file.text());
    applySettingsObject(data.settings || data);
    if (Array.isArray(data.favorites)) data.favorites.forEach(k => typeof k === "string" && favorites.add(k));
    applySettingsToUI();
    applyTitleEncoding();
    refreshDiffCharts();
    renderLibrary();
    saveStoredState();
    $("settingsInfo").textContent = "✓ 設定已匯入套用。";
  }catch(err){
    $("settingsInfo").textContent = "✕ 設定檔讀取失敗，請確認是匯出的 o2jam-settings.json。";
  }
});
window.addEventListener("dragover", e => {
  e.preventDefault();
  stageWrap.classList.add("dragover");
});
window.addEventListener("dragleave", e => {
  if (!e.relatedTarget) stageWrap.classList.remove("dragover");
});
window.addEventListener("drop", async e => {
  e.preventDefault();
  stageWrap.classList.remove("dragover");
  const dt = e.dataTransfer;
  if (!dt) return;
  const job = beginJob("load");
  if (!job) return; /* busy: toast already shown */
  openPanelMobile();
  const items = [];
  try{
    const entries = [...(dt.items || [])]
      .map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    if (entries.length){
      const walk = async (entry, prefix) => {
        throwIfCancelled(job);
        if (entry.isFile){
          const file = await new Promise((res, rej) => entry.file(res, rej));
          items.push({ file, path: prefix + entry.name });
          if (items.length % 100 === 0)
            setJobProgress(job, "掃描拖放資料夾…已找到 " + items.length + " 個檔案", 0.02);
        } else if (entry.isDirectory){
          const reader = entry.createReader();
          let batch;
          do{
            batch = await new Promise((res, rej) => reader.readEntries(res, rej));
            for (const child of batch) await walk(child, prefix + entry.name + "/");
          }while (batch.length);
        }
      };
      for (const entry of entries){
        try{ await walk(entry, ""); }
        catch(err){ if (isJobCancel(err)) throw err; /* skip unreadable */ }
      }
    }
    if (!items.length && dt.files.length)
      [...dt.files].forEach(f => items.push({ file: f, path: f.name }));
  }catch(err){
    endJob(job);
    if (isJobCancel(err)) setLoaderInfo("已取消載入。", 1);
    return;
  }
  if (items.length) handleFiles(items, job);
  else endJob(job);
});

/* ---------------- audio latency calibration ----------------
   Clicks are scheduled on the AudioContext clock; the player taps on what
   they HEAR. tap − scheduled = the real output delay (Bluetooth included,
   which outputLatency often misses) + their own habit. The game already
   subtracts audioLatency, so the music offset to apply is the rest. */
const CALIB = { prep: 4, count: 16, interval: 0.6 };
let calib = null;
function calibDotsHtml(done, total){
  let h = "";
  for (let i = 0; i < total; i++)
    h += '<span style="width:12px;height:12px;border-radius:50%;background:' +
      (i < done ? "#ffd95e" : "rgba(255,255,255,.22)") + '"></span>';
  return h;
}
function openCalibration(){
  if (state === "playing") pauseGame();
  closeMenus();
  closePanelMobile(); /* the settings panel would cover the card */
  for (const id of ["menuOverlay", "pauseOverlay", "resultOverlay"]) setOverlayHidden(id, true);
  calib = null;
  $("calibText").innerHTML = "用你平常玩的喇叭或耳機。按開始後會先響 4 下預備，接著 16 下：<b>每聽到一聲「嗶」就按一下空白鍵</b>（或點這張卡片），跟著聲音按，不要看畫面。";
  $("calibDots").innerHTML = calibDotsHtml(0, CALIB.count);
  $("calibStartBtn").hidden = false;
  $("calibApplyBtn").hidden = true; $("calibRetryBtn").hidden = true;
  setOverlayHidden("calibOverlay", false);
}
async function startCalibration(){
  ensureAudio();
  if (actx.state === "suspended") await actx.resume();
  measureAudioLatency();
  const t0 = actx.currentTime + 0.8;
  const clicks = [];
  for (let i = 0; i < CALIB.prep + CALIB.count; i++){
    const at = t0 + i * CALIB.interval;
    voice(i < CALIB.prep ? 1046 : 1568, at, 0.06, "sine", i < CALIB.prep ? 0.12 : 0.2);
    if (i >= CALIB.prep) clicks.push(at);
  }
  calib = { clicks, deltas: new Map(), endAt: clicks[clicks.length - 1] + 0.9 };
  $("calibStartBtn").hidden = true;
  $("calibText").innerHTML = "預備…聽到高音的「嗶」開始按空白鍵。";
  const wait = () => {
    if (!calib) return;
    if (actx.currentTime < calib.endAt){ requestAnimationFrame(wait); return; }
    finishCalibration();
  };
  requestAnimationFrame(wait);
}
function calibTap(timeStamp){
  if (!calib || !actx) return;
  const tapAt = actx.currentTime - Math.max(0, performance.now() - timeStamp) / 1000;
  let best = -1, bestAbs = 1e9;
  calib.clicks.forEach((c, i) => { const d = Math.abs(tapAt - c - 0.12); if (d < bestAbs){ bestAbs = d; best = i; } });
  if (best < 0 || bestAbs > CALIB.interval * 0.5 || calib.deltas.has(best)) return;
  calib.deltas.set(best, tapAt - calib.clicks[best]);
  $("calibDots").innerHTML = calibDotsHtml(calib.deltas.size, CALIB.count);
  $("calibText").textContent = "跟著聲音繼續按…（" + calib.deltas.size + " / " + CALIB.count + "）";
}
function finishCalibration(){
  const d = [...calib.deltas.values()].sort((a, b) => a - b);
  $("calibRetryBtn").hidden = false;
  if (d.length < 8){
    $("calibText").textContent = "只收到 " + d.length + " 次有效按鍵（至少要 8 次），請再測一次。";
    calib = null; return;
  }
  const med = d[Math.floor(d.length / 2)];
  const spread = d[Math.floor(d.length * 0.8)] - d[Math.floor(d.length * 0.2)];
  const totalMs = Math.round(med * 1000), reportedMs = Math.round(audioLatency * 1000);
  const suggest = Math.max(-500, Math.min(500, Math.round((totalMs - reportedMs) / 5) * 5));
  calib.suggest = suggest;
  $("calibText").innerHTML = "量到你聽到聲音比排程晚 <b>" + totalMs + " ms</b>（瀏覽器回報的輸出延遲 " + reportedMs +
    " ms，遊戲已自動補償）。<br>建議音樂偏移：<b>" + (suggest > 0 ? "+" : "") + suggest + " ms</b>（目前 " +
    (settings.musicOffsetMs > 0 ? "+" : "") + settings.musicOffsetMs + " ms）" +
    (spread > 0.08 ? "<br>這次按的時間有點分散（±" + Math.round(spread * 500) + " ms），建議再測一次確認。" : "");
  $("calibApplyBtn").hidden = false;
}
$("calibBtn").addEventListener("click", e => { openCalibration(); e.currentTarget.blur(); });
$("beatTestBtn").addEventListener("click", e => { e.currentTarget.blur(); closeMenus && closeMenus(); startBeatTest(); });
$("beatTestApply").addEventListener("click", e => { e.currentTarget.blur(); applyBeatTest(); });
$("resultBeatApply").addEventListener("click", e => { e.currentTarget.blur(); applyBeatTest(); e.currentTarget.hidden = true; });
$("calibStartBtn").addEventListener("click", e => { e.currentTarget.blur(); startCalibration(); });
$("calibRetryBtn").addEventListener("click", e => { e.currentTarget.blur(); openCalibration(); });
$("calibApplyBtn").addEventListener("click", e => {
  e.currentTarget.blur();
  if (calib && calib.suggest != null){ setMusicOffset(calib.suggest, true); saveStoredState(); }
  calib = null;
  setOverlayHidden("calibOverlay", true);
  if (state === "idle" || state === "finished") setOverlayHidden("menuOverlay", false);
  else if (state === "paused") setOverlayHidden("pauseOverlay", false);
});
window.addEventListener("keydown", e => {
  if (calib && !$("calibOverlay").hidden && e.code === "Space" && !e.repeat){
    e.preventDefault(); e.stopImmediatePropagation(); calibTap(e.timeStamp);
  }
}, true);
$("calibOverlay").addEventListener("pointerdown", e => {
  if (calib && !e.target.closest("button")) calibTap(e.timeStamp);
});

/* ---------------- auto-save (settings + favorites) ---------------- */
const STORE_KEY = "o2jam-remake:v1";
let lastStored = "";
function saveStoredState(){
  try{
    for (const k of REMOVED_SETTING_KEYS) delete settings[k];
    /* 節拍測試 forces autoplay for the test only: store the player's own choice */
    const saved = beatTest ? { ...settings, autoPlay: !!beatTest.prevAuto } : settings;
    const json = JSON.stringify({ settings: saved, favorites:[...favorites] });
    if (json === lastStored) return;
    localStorage.setItem(STORE_KEY, json);
    lastStored = json;
  }catch(e){ /* storage blocked/full: export/import still works */ }
}
function loadStoredState(){
  try{
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    applySettingsObject(data.settings);
    if (Array.isArray(data.favorites)) data.favorites.forEach(k => typeof k === "string" && favorites.add(k));
    lastStored = raw;
    return true;
  }catch(e){ return false; }
}
setInterval(saveStoredState, 3000);
window.addEventListener("pagehide", saveStoredState);
document.addEventListener("visibilitychange", () => { if (document.hidden) saveStoredState(); });

/* ---------------- boot ---------------- */
const restoredSettings = loadStoredState();
buildThumbGrids();
library = builtinEntries();
library.forEach(e => { e.addedAt = ++entrySeq; });
selected = { entry: library[0], chartIdx: 0 };
applySettingsToUI();
updateReopenBtn();
renderLibrary();
resize();
refreshMenu();
if (restoredSettings){ applyTitleEncoding(); refreshDiffCharts(); }
bootMark("開頁初始化完成");
requestAnimationFrame(loop);
/* after the page has loaded: sprite CSS for the settings panel, and the
   Service Worker that serves the game files from this device on reload */
window.addEventListener("load", () => {
  const idle = window.requestIdleCallback || (f => setTimeout(f, 200));
  idle(() => loadSpriteCss());
  swRegister();
});
function swRegister(){
  if (!("serviceWorker" in navigator) || !/^https:$/.test(location.protocol)) return;
  navigator.serviceWorker.register("sw.js").then(reg => {
    /* first visit: copy the files this page already loaded into the
       worker's cache, so the very next reload is served from it */
    const urls = performance.getEntriesByType("resource").map(r => r.name)
      .filter(u => u.startsWith(location.origin) && /[?&]v=/.test(u) && !/[?&]_=/.test(u));
    const send = w => { try{ w.postMessage({ type: "precache", urls }); }catch(e){} };
    const w = reg.active || reg.waiting || reg.installing;
    if (w && w.state === "activated") send(w);
    else if (w) w.addEventListener("statechange", () => { if (w.state === "activated") send(w); });
  }).catch(e => console.warn("service worker", e));
}
/* the 簡→繁 converter is built only after the first screen is up */
requestAnimationFrame(() => setTimeout(() => { if (typeof titleNormLoad === "function") titleNormLoad(); }, 50));
/* ---- settings panel tabs (remembered between visits) ---- */
const PTAB_KEY = "o2jam-remake:ptab";
function showPanelTab(name){
  const btns = document.querySelectorAll(".ptabs button[data-ptab]");
  if (![...btns].some(b => b.dataset.ptab === name)) name = "songs";
  btns.forEach(b => {
    const on = b.dataset.ptab === name;
    b.classList.toggle("selected", on); b.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll(".ptab-page").forEach(s => { s.hidden = s.dataset.ptab !== name; });
  try { localStorage.setItem(PTAB_KEY, name); } catch (e) {}
  if (typeof syncJobUI === "function") syncJobUI();
  if (name === "stats" && typeof renderAnalysis === "function") renderAnalysis();
  $("panel").scrollTop = 0;
  /* the song table is virtualised: re-measure once it is visible again */
  if (name === "songs"){
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
      if (typeof renderLibrary === "function") renderLibrary();
    });
  }
}
document.querySelector(".ptabs").addEventListener("click", e => {
  const b = e.target.closest("button[data-ptab]"); if (b){ showPanelTab(b.dataset.ptab); b.blur(); }
});
/* restore the last tab */
try { showPanelTab(localStorage.getItem(PTAB_KEY) || "songs"); } catch (e) { showPanelTab("songs"); }

/* remembered folders: list them and auto-load what the browser still allows */
setTimeout(() => {
  libStartup().catch(e => console.warn("library", e)).then(() => bootMark("本機曲庫載入完成"));
}, 300);
initCloudUI();

/* ---- quick HUD: speed dropdown + volume popover ---- */
(function initQuickHud(){
  syncQuickHud();
  const backToGame = () => { if (state === "playing" || state === "paused") $("game").focus({ preventScroll: true }); };
  $("speedSel").addEventListener("change", e => {
    setSpeed(parseFloat(e.target.value), false); e.target.blur(); backToGame();
  });
  /* keys typed while the dropdown has focus must not be eaten by it */
  $("speedSel").addEventListener("keydown", e => { if (!/^(ArrowUp|ArrowDown|Enter|Escape|Tab)$/.test(e.key)) { e.target.blur(); } });
  const pop = $("volPop"), btn = $("volBtn");
  const openPop = on => { pop.hidden = !on; btn.setAttribute("aria-expanded", on ? "true" : "false"); };
  btn.addEventListener("click", e => { openPop(pop.hidden); e.currentTarget.blur(); syncQuickHud(); });
  document.addEventListener("pointerdown", e => {
    if (!pop.hidden && !e.target.closest("#quickHud")) openPop(false);
  });
  pop.addEventListener("click", e => {
    const b = e.target.closest("button[data-vol]"); if (!b) return;
    const kind = b.dataset.vol, cur = kind === "bgm" ? settings.bgmVol : kind === "key" ? settings.keyVol : settings.volume;
    setQuickVol(kind, cur + parseFloat(b.dataset.d)); b.blur();
  });
  [["qBgmVol", "bgm"], ["qKeyVol", "key"], ["qMasterVol", "master"]].forEach(([id, kind]) => {
    $(id).addEventListener("input", e => setQuickVol(kind, parseInt(e.target.value, 10) / 100, true));
    $(id).addEventListener("change", e => { e.target.blur(); backToGame(); });
  });
})();
$("djBgaScanBtn").addEventListener("click", e => { e.currentTarget.blur(); djmaxBgaScan(); });
$("djCmpBtn").addEventListener("click", e => { e.currentTarget.blur(); djmaxComparePickOld(); });
$("djCmpBtn2").addEventListener("click", e => { e.currentTarget.blur(); djmaxComparePickNew(); });
$("mania5kBtn").addEventListener("click", e => { e.currentTarget.blur(); mania5kScan(); });

/* ---------------- S02 成績備份 / 還原 ---------------- */
const scoreFileStamp = () => { const d = new Date(); return d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0"); };
async function scoreBackupInfo(prefix){
  try{
    const st = await scoreStats();
    $("scoreBackupInfo").textContent = (prefix ? prefix + " " : "") + "目前正式成績 " + st.runs + " 場、" + st.summaries +
      " 組譜面＋規則；舊格式紀錄 " + st.legacy + " 筆。";
  }catch(e){ $("scoreBackupInfo").textContent = (prefix || "") + " 讀不到成績資料庫：" + (e && e.message || e); }
}
async function scoreExportClick(kind, btn){
  btn.blur();
  try{
    const data = await scoreExportAll();
    if (kind === "json") downloadText("o2jam-scores-" + scoreFileStamp() + ".json", JSON.stringify(data), "application/json");
    else if (kind === "runs") downloadText("o2jam-scores-runs-" + scoreFileStamp() + ".csv", scoreRunsCsv(data), "text/csv");
    else downloadText("o2jam-scores-summary-" + scoreFileStamp() + ".csv", scoreSummaryCsv(data), "text/csv");
    scoreBackupInfo(kind === "json" ? "已匯出，含 " + data.details.length + " 場的逐音紀錄。" : "已匯出。");
  }catch(e){ $("scoreBackupInfo").textContent = "匯出失敗：" + (e && e.message || e); }
}
$("scoreExportJsonBtn").addEventListener("click", e => scoreExportClick("json", e.currentTarget));
$("scoreExportRunsCsvBtn").addEventListener("click", e => scoreExportClick("runs", e.currentTarget));
$("scoreExportSumCsvBtn").addEventListener("click", e => scoreExportClick("sum", e.currentTarget));
$("scoreImportInput").addEventListener("change", async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try{
    const r = await scoreImport(JSON.parse(await file.text()));
    await scoreBackupInfo("匯入完成：新增 " + r.added + " 場、已有 " + r.duplicate + " 場" +
      (r.deleted ? "、套用刪除 " + r.deleted + " 場" : "") +
      (r.conflict ? "、同 ID 內容不同而保留原資料 " + r.conflict + " 場" : "") +
      (r.invalid ? "、無法匯入 " + r.invalid + " 筆（" + r.reasons.join("；") + "）" : "") +
      (r.legacyAdded ? "、舊格式紀錄 " + r.legacyAdded + " 筆" : "") +
      (r.detailsAdded ? "、逐音紀錄 " + r.detailsAdded + " 場" : "") +
      (r.detailsInvalid ? "、逐音紀錄格式不對略過 " + r.detailsInvalid + " 場" : "") + "。");
    if (r.detailsAdded && typeof recoRefresh === "function") recoModel.anaDone = false;
    renderLibrary();
  }catch(err){ $("scoreBackupInfo").textContent = "匯入失敗：" + (err && err.message || err); }
});
{ const miscTab = document.querySelector('button[data-ptab="misc"]');
  if (miscTab) miscTab.addEventListener("click", () => { scoreBackupInfo(""); syncRenderStatus(); }); }
/* S03: cloud score sync switch (off by default) */
$("scoreSyncOn").addEventListener("change", e => {
  settings.scoreSync = e.target.checked;
  e.target.blur();
  if (settings.scoreSync){ scoreSync.failures = 0; scoreSync.nextAt = 0; scoreSyncNow(); }
  else { scoreSync.state = "off"; clearTimeout(scoreSync.timer); syncCountPending().then(n => { scoreSync.pending = n; syncRenderStatus(); }); }
});
$("scoreSyncNowBtn").addEventListener("click", e => {
  e.currentTarget.blur();
  if (!settings.scoreSync){ showToast("先勾選「雲端同步成績」"); return; }
  scoreSync.failures = 0; scoreSync.nextAt = 0; scoreSyncNow();
});

/* ---------------- 新版本提示 ----------------
   This page knows its own build from the ?v= on its main.js tag. Every few
   minutes (and when the tab comes back) it fetches index.html with the
   browser cache bypassed and reads the ?v= there. A different build shows a
   bar with 立即更新. The bar never appears during a run (playing / paused)
   or while recording: it waits for the song list or the result screen.
   立即更新 reloads through a one-off ?u= address so the cached index.html is
   not reused, then the address is cleaned again. Settings/favourites are
   saved first; records are already saved as each run ends. */
/* the build number lives in <meta name="o2jam-build"> (each file's own
   ?v= is now a fingerprint of that file, so it no longer says the build);
   pages from before that read main.js?v= of the new index, which also
   differs, so they still see the update */
const APP_VERSION = (() => {
  const meta = document.querySelector('meta[name="o2jam-build"]');
  if (meta && meta.content) return meta.content;
  const tag = [...document.scripts].find(x => /js\/main\.js\?v=/.test(x.src));
  const m = tag && tag.src.match(/[?&]v=([^&#]+)/);
  return m ? m[1] : "";
})();
if ($("mbVersion")) $("mbVersion").textContent = APP_VERSION ? "版本 " + APP_VERSION : "";
let updateRemote = "", updateDismissed = "", updateChecking = false, updateLastCheck = 0;
const UPDATE_EVERY_MS = 5 * 60 * 1000;
(function cleanUpdateParam(){
  try{
    const u = new URL(location.href);
    if (u.searchParams.has("u")){ u.searchParams.delete("u"); history.replaceState(null, "", u.pathname + u.search + u.hash); }
  }catch(e){}
})();
async function checkForUpdate(){
  if (!APP_VERSION || updateChecking || !/^https?:$/.test(location.protocol)) return;
  updateChecking = true; updateLastCheck = Date.now();
  try{
    const res = await fetch(location.pathname.replace(/[^/]*$/, "") + "index.html?_=" + Date.now(), { cache: "no-store" });
    if (!res.ok) return;
    const text = await res.text();
    const m = text.match(/<meta name="o2jam-build" content="([^"]+)"/) || text.match(/js\/main\.js\?v=([^"'&#\s]+)/);
    if (m && m[1] !== APP_VERSION) updateRemote = m[1];
  }catch(e){ /* offline: try again later */ }
  finally{ updateChecking = false; syncUpdateBar(); }
}
function syncUpdateBar(){
  const bar = $("updateBar");
  if (!bar) return;
  const show = !!updateRemote && updateRemote !== updateDismissed &&
               (state === "idle" || state === "finished") && !recState;
  if (show) $("updateText").textContent = "有新版本（" + updateRemote + "），按「立即更新」載入";
  if (bar.hidden === !show) return;
  bar.hidden = !show;
}
$("updateNowBtn").addEventListener("click", () => {
  try{ saveStoredState(); }catch(e){}
  const u = new URL(location.href);
  u.searchParams.set("u", updateRemote || String(Date.now()));
  location.replace(u.pathname + u.search + u.hash);
});
$("updateLaterBtn").addEventListener("click", e => {
  updateDismissed = updateRemote; syncUpdateBar(); e.currentTarget.blur();
});
setInterval(() => {
  syncUpdateBar();
  if (Date.now() - updateLastCheck > UPDATE_EVERY_MS && !document.hidden) checkForUpdate();
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - updateLastCheck > 60 * 1000) checkForUpdate();
});
updateLastCheck = Date.now() - UPDATE_EVERY_MS + 20 * 1000;   /* first check ~20 s after load */

/* 📈 分析 tab */
if ($("anaRefreshBtn")) $("anaRefreshBtn").addEventListener("click", e => { e.currentTarget.blur(); renderAnalysis(); });
