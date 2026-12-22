"use strict";
/* ---------------- custom music (auto chart) ---------------- */
function regenerateCustom(){
  if (!custom) return;
  const bpm = parseFloat($("bpmInput").value) || custom.bpm;
  const off = Math.max(0, parseFloat($("offsetInput").value) || 0);
  custom.bpm = bpm; custom.offset = off;
  custom.chart = buildCustomChart(custom.analysis, bpm, off, settings.diff);
  const entry = upsertEntry({
    id: "custom", kind: "custom", title: custom.name, artist: "自動生譜",
    genre: "自動生譜", noter: "自動生譜", fileName: custom.name,
    bpm, samples: new Map(), diagnostics: [], coverUrl: null,
    charts: [{ label: DIFFS[settings.diff].name, level: 0, notes: custom.chart,
               autoplay: [], beatTimes: [], duration: custom.duration,
               headerDuration: custom.duration }]
  });
  selectEntry(entry, 0);
}
async function handleAudioFile(file, job){
  ensureAudio();
  if (job) setJobProgress(job, "分析音樂中…（長歌曲需要幾秒）", 0.9);
  else setLoaderInfo("分析音樂中…（長歌曲需要幾秒）", 0.4);
  try{
    const audioBuf = await actx.decodeAudioData(await file.arrayBuffer());
    throwIfCancelled(job); /* decode itself cannot abort; drop result */
    const analysis = analyzeBuffer(audioBuf);
    let bpm = parseFloat($("bpmInput").value);
    if (!bpm || bpm < 40 || bpm > 260){
      bpm = estimateBPM(analysis);
      $("bpmInput").value = bpm;
    }
    custom = { name: file.name.replace(/\.[^.]+$/, ""), buffer: audioBuf,
               duration: audioBuf.duration, analysis, bpm, offset: 0, chart: [] };
    $("customControls").hidden = false;
    regenerateCustom();
    setLoaderInfo('<span class="ok">✓ 已載入音樂</span> ' + escapeHtml(custom.name) +
      "，自動生譜完成，按開始演奏。", 1);
    closePanelMobile();
  }catch(err){
    if (isJobCancel(err)) throw err;
    setLoaderInfo('<span class="err">✕ 無法讀取這個音樂檔</span>，請換 MP3 / WAV / OGG / M4A 再試一次。', 1);
  }
}

/* ---------------- settings UI ---------------- */
function syncDiffSeg(){
  document.querySelectorAll("#diffSeg button").forEach(el =>
    el.classList.toggle("selected", el.dataset.diff === settings.diff));
}

/* ---- thumbnail pickers: background + effect style (original skin art) ---- */
const effectiveFxStyle = () => settings.fxStyle >= 0 ? settings.fxStyle : settings.bgStyle;
const bgThumbSrc = i => "img/bg/thumb/" + String(i + 1).padStart(2, "0") + ".jpg?v=1"; /* small thumbs: menu opens fast */
/* The thumbnails get their picture only when they are really on screen.
   loading="lazy" was not enough: browsers start lazy images well before
   they scroll into view (and the settings panel sits just off screen), so
   all 12 backgrounds downloaded on every page open. */
const lazyThumbIO = typeof IntersectionObserver === "function"
  ? new IntersectionObserver(list => {
      for (const en of list){
        if (!en.isIntersecting) continue;
        const im = en.target;
        im.dataset.seen = "1";
        if (im.dataset.src){ im.src = im.dataset.src; delete im.dataset.src; }
        lazyThumbIO.unobserve(im);
      }
    }, { rootMargin: "0px" })
  : null;
function lazyThumb(img, src){
  if (!lazyThumbIO || img.dataset.seen === "1"){ if (!lazyThumbIO) img.loading = "lazy"; img.src = src; return; }
  img.dataset.src = src;
  lazyThumbIO.observe(img);
}
/* position a sprite-sheet cell (sx,sy,sw,sh in sheet px) at dispW CSS px */
function setSprite(el, sheetW, sheetH, sx, sy, sw, sh, dispW){
  const k = dispW / sw;
  el.style.width = dispW + "px";
  el.style.height = (sh * k) + "px";
  el.style.backgroundSize = (sheetW * k) + "px " + (sheetH * k) + "px";
  el.style.backgroundPosition = (-sx * k) + "px " + (-sy * k) + "px";
}
const setClickSprite = (el, style, frame, dispW) =>
  setSprite(el, 1680, 960, frame * 80, style * 80, 80, 80, dispW);
const setJudgeSprite = (el, style, dispW) => /* COOL cell */
  setSprite(el, 512, 576, 0, style * 48, 128, 48, dispW);

/* Mini 7-lane board with key beams lit, shown beside the explosion
   pattern. Beam sprites are the original channel-active art (one
   shared set for all 12 styles); percentage background sizing
   stretches each sprite cell to its lane at any board width.
   litLanes = lanes shown pressed; side = narrow strip variant. */
function miniBoard(litLanes, side){
  const board = document.createElement("span");
  board.className = "mini-board" + (side ? " side" : "");
  const noteAt = { 0:18, 2:38, 4:12, 6:30 }; /* a few falling notes for context */
  for (let i = 0; i < 7; i++){
    const lane = document.createElement("span");
    lane.className = "mini-lane";
    lane.style.flex = LANE_W[i] + " 1 0";
    const src = CA_SRC[LANE_TYPE[i]];
    const beam = document.createElement("span");
    beam.className = "mini-beam" + (litLanes.includes(i) ? " on" : "");
    beam.dataset.lane = String(i);
    beam.style.backgroundSize =
      (512 / src.w * 100) + "% " + (512 / src.h * 100) + "%";
    beam.style.backgroundPosition =
      (src.u / (512 - src.w) * 100) + "% " + (1 / (512 - src.h) * 100) + "%";
    lane.appendChild(beam);
    if (noteAt[i] !== undefined){
      const note = document.createElement("span");
      note.className = "mini-note";
      note.style.top = noteAt[i] + "%";
      note.style.background = ["#e8eef4", "#2fb9e8", "#f2c53d"][LANE_TYPE[i]];
      lane.appendChild(note);
    }
    board.appendChild(lane);
  }
  const line = document.createElement("span");
  line.className = "mini-judge-line";
  board.appendChild(line);
  return board;
}
function fxThumbArt(style){
  const art = document.createElement("span");
  art.className = "thumb-art";
  /* main picture: this style's hit-explosion pattern (Note_Click) */
  const click = document.createElement("span");
  click.className = "sprite click main";
  setClickSprite(click, style, FX_THUMB_FRAME[style], 58);
  art.appendChild(click);
  /* beside it: key beams on a narrow board strip — one lane of each
     colour lit (white yellow-green, blue purple, space orange);
     same beams for every style, as in the original */
  art.appendChild(miniBoard([0, 1, 3, 5], true));
  /* underneath: this style's COOL judgement word */
  const judge = document.createElement("span");
  judge.className = "sprite judge mini-cool";
  setJudgeSprite(judge, style, 42);
  art.appendChild(judge);
  return art;
}
function thumbBtn(name, art){
  const b = document.createElement("button");
  b.type = "button";
  b.className = "thumb-btn";
  b.setAttribute("aria-pressed", "false");
  const check = document.createElement("span");
  check.className = "thumb-check";
  check.textContent = "✓";
  const label = document.createElement("span");
  label.className = "thumb-name";
  label.textContent = name;
  b.append(check, art, label);
  return b;
}

/* enlarged preview: hit-explosion animation playing both large and
   in context on the board's judgement line, key beams lighting in
   turn as if pressed, beside combo digits + COOL, over that style's
   background; follows hover/focus, otherwise the selected style.
   Beam brightness follows the beam-strength slider via CSS variables. */
const BEAM_PATTERNS = [[0,3],[1,4],[2,5],[3,6],[0,1,5],[2,3,6]];
function setPreviewBeams(lit){
  document.querySelectorAll("#fxPreviewBoard .mini-beam").forEach(b =>
    b.classList.toggle("on", lit.includes(parseInt(b.dataset.lane, 10))));
}
let fxPreviewHover = false, fxPreviewAnim = null, fxPreviewKey = "";
function renderFxPreview(style, nameText){
  const key = style + "|" + nameText;
  if (key === fxPreviewKey) return;
  fxPreviewKey = key;
  lazyThumb($("fxPreviewBg"), bgThumbSrc(style));
  setJudgeSprite($("fxPreviewJudge"), style, 104);
  const combo = $("fxPreviewCombo");
  combo.innerHTML = "";
  for (const ch of "128"){
    const d = document.createElement("span");
    d.className = "sprite combo";
    setSprite(d, 324, 768, (ch.charCodeAt(0) - 48) * 26, style * 64, 26, 64, 20);
    combo.appendChild(d);
  }
  const word = document.createElement("span");
  word.className = "sprite combo";
  setSprite(word, 324, 768, 260, style * 64, 64, 64, 48);
  combo.appendChild(word);
  $("fxPreviewName").textContent = nameText;
  const clickEl = $("fxPreviewClick");
  const boardClickEl = $("fxPreviewBoardClick");
  const showFrame = frame => {
    setClickSprite(clickEl, style, frame, 70);       /* large, isolated */
    setClickSprite(boardClickEl, style, frame, 66);  /* on the board */
  };
  clearInterval(fxPreviewAnim);
  fxPreviewAnim = null;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches){
    setPreviewBeams([0, 1, 3, 5]);
    showFrame(FX_THUMB_FRAME[style]);
    return;
  }
  const total = CLICK_FRAMES[style];
  let tick = 0;
  const step = () => {
    if (!$("panel").classList.contains("open") || document.hidden) return;
    /* play the explosion, then hold its most recognisable frame for
       about half the cycle so the pattern is easy to study (and the
       preview never sits on the faded-out tail frames) */
    const phase = tick % (total + 14);
    showFrame(phase < total ? phase : FX_THUMB_FRAME[style]);
    if (tick % 4 === 0) /* beams change at a press-like pace */
      setPreviewBeams(BEAM_PATTERNS[Math.floor(tick / 4) % BEAM_PATTERNS.length]);
    tick++;
  };
  step();
  fxPreviewAnim = setInterval(step, 55);
}
function previewSelectedFx(){
  const s = effectiveFxStyle();
  renderFxPreview(s, settings.fxStyle < 0
    ? "跟隨背景：" + (s + 1) + ". " + BG_NAMES[s]
    : (s + 1) + ". " + BG_NAMES[s]);
}

function buildThumbGrids(){
  $("fxPreviewBoard").appendChild(miniBoard([0, 1, 3, 5]));
  const bgGrid = $("bgThumbGrid"), fxGrid = $("fxThumbGrid");
  BG_NAMES.forEach((name, i) => {
    const art = document.createElement("span");
    art.className = "thumb-art";
    const img = document.createElement("img");
    img.className = "bg-thumb";
    img.alt = "";
    lazyThumb(img, bgThumbSrc(i));
    art.appendChild(img);
    /* badge: the hit-explosion pattern paired with this background */
    const badge = document.createElement("span");
    badge.className = "bg-click";
    const click = document.createElement("span");
    click.className = "sprite click";
    setClickSprite(click, i, FX_THUMB_FRAME[i], 36);
    badge.appendChild(click);
    art.appendChild(badge);
    const b = thumbBtn((i + 1) + " " + name, art);
    b.dataset.bg = String(i);
    b.setAttribute("aria-label", "背景風格 " + (i + 1) + " " + name);
    b.addEventListener("click", () => {
      settings.bgStyle = i;
      applySettingsToUI();
      showToast("背景：" + name);
    });
    bgGrid.appendChild(b);
  });
  /* follow-background item first; its art tracks the current background */
  const follow = thumbBtn("跟隨背景", fxThumbArt(settings.bgStyle));
  follow.dataset.fx = "-1";
  follow.id = "fxFollowBtn";
  const sub = document.createElement("span");
  sub.className = "thumb-sub";
  follow.appendChild(sub);
  fxGrid.appendChild(follow);
  BG_NAMES.forEach((name, i) => {
    const b = thumbBtn((i + 1) + " " + name, fxThumbArt(i));
    b.dataset.fx = String(i);
    b.setAttribute("aria-label", "特效風格 " + (i + 1) + " " + name);
    fxGrid.appendChild(b);
  });
  fxGrid.querySelectorAll(".thumb-btn").forEach(b => {
    const v = parseInt(b.dataset.fx, 10);
    const styleOf = () => v >= 0 ? v : settings.bgStyle;
    const nameOf = () => v >= 0 ? (v + 1) + ". " + BG_NAMES[v]
      : "跟隨背景：" + (settings.bgStyle + 1) + ". " + BG_NAMES[settings.bgStyle];
    b.addEventListener("click", () => {
      settings.fxStyle = v;
      applySettingsToUI();
      showToast(v < 0 ? "特效風格：跟隨背景" : "特效風格：" + BG_NAMES[v]);
    });
    const peek = () => { fxPreviewHover = true; renderFxPreview(styleOf(), nameOf()); };
    b.addEventListener("mouseenter", peek);
    b.addEventListener("focus", peek);
  });
  fxGrid.addEventListener("mouseleave", () => {
    fxPreviewHover = false;
    previewSelectedFx();
  });
  fxGrid.addEventListener("focusout", e => {
    if (!fxGrid.contains(e.relatedTarget)){
      fxPreviewHover = false;
      previewSelectedFx();
    }
  });
}
function syncThumbGrids(){
  document.querySelectorAll("#bgThumbGrid .thumb-btn").forEach(b => {
    const on = parseInt(b.dataset.bg, 10) === settings.bgStyle;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("#fxThumbGrid .thumb-btn").forEach(b => {
    const on = parseInt(b.dataset.fx, 10) === settings.fxStyle;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const follow = $("fxFollowBtn");
  if (follow){
    const art = follow.querySelector(".thumb-art");
    const fresh = fxThumbArt(settings.bgStyle);
    art.replaceWith(fresh);
    follow.querySelector(".thumb-sub").textContent =
      "目前：" + BG_NAMES[settings.bgStyle];
    follow.setAttribute("aria-label",
      "特效風格跟隨背景，目前是 " + BG_NAMES[settings.bgStyle]);
  }
  if (!fxPreviewHover) previewSelectedFx();
}
function applySettingsToUI(){
  if ($("previewOn")) $("previewOn").checked = settings.preview !== false;
  if ($("levelSongsOn")){ $("levelSongsOn").checked = settings.levelSongs !== false; loudInfo(); }
  if ($("autoPlayOn")) $("autoPlayOn").checked = !!settings.autoPlay;
  const segSel = (id, attr, val) => document.querySelectorAll("#" + id + " button").forEach(el =>
    el.classList.toggle("selected", el.dataset[attr] === val));
  segSel("judgeModeSeg", "jm", settings.judgeMode || "bpm");
  segSel("scrollModeSeg", "sm", settings.scrollMode || "bpm");
  $("endAfterLastOn").checked = settings.endAfterLastNote !== false;
  segSel("keyTimingSeg", "kt", settings.keyTiming || "press");
  segSel("timingDispSeg", "td", settings.timingDisp || "gb");
  $("errorBarOn").checked = settings.errorBar !== false;
  $("audioCacheSelect").value = String(settings.audioCacheMB || 512);
  $("perfHudOn").checked = !!settings.perfHud;
  $("libAutoOn").checked = settings.libAutoLoad !== false;
  $("perfAutoOn").checked = !!settings.perfAutoReport;
  if (typeof perfSetEnabled === "function" && perf.on !== !!settings.perfHud) perfSetEnabled(settings.perfHud);
  if (typeof updateAudioCacheUI === "function") updateAudioCacheUI();
  segSel("ringLaneSeg", "ring", settings.ringLane || "none");
  segSel("ringVisSeg", "vis", settings.ringVis || "none");
  if ($("show5k")) $("show5k").checked = !!settings.show5k;
  if ($("pctMinIn")) $("pctMinIn").value = settings.pctMin == null ? "" : settings.pctMin;
  if ($("pctMaxIn")) $("pctMaxIn").value = settings.pctMax == null ? "" : settings.pctMax;
  if ($("pctFilter")) $("pctFilter").classList.toggle("on", settings.pctMin != null || settings.pctMax != null);
  if ($("scoreAllRulesOn")) $("scoreAllRulesOn").checked = !!settings.scoreAllRules;
  if ($("scoreSyncOn")) $("scoreSyncOn").checked = !!settings.scoreSync;
  $("speedRange").value = settings.speed;
  $("speedVal").textContent = "×" + settings.speed.toFixed(1);
  $("speedHud").textContent = "速度 ×" + settings.speed.toFixed(1);
  syncQuickHud();
  $("offsetRange").value = settings.offsetMs;
  $("offsetVal").textContent = (settings.offsetMs > 0 ? "+" : "") + settings.offsetMs + " ms";
  $("musicOffsetRange").value = settings.musicOffsetMs;
  $("musicOffsetVal").textContent = (settings.musicOffsetMs > 0 ? "+" : "") + settings.musicOffsetMs + " ms";
  $("volRange").value = Math.round(settings.volume * 100);
  $("volVal").textContent = Math.round(settings.volume * 100) + "%";
  $("keyVolRange").value = Math.round(settings.keyVol * 100);
  $("keyVolVal").textContent = Math.round(settings.keyVol * 100) + "%";
  $("bgmVolRange").value = Math.round(settings.bgmVol * 100);
  $("bgmVolVal").textContent = Math.round(settings.bgmVol * 100) + "%";
  syncThumbGrids();
  document.querySelectorAll("#deathSeg button").forEach(el =>
    el.classList.toggle("selected", (el.dataset.death === "1") === settings.death));
  document.querySelectorAll("#autoSeg button").forEach(el =>
    el.classList.toggle("selected", (el.dataset.auto === "1") === settings.autoPlay));
  document.querySelectorAll("#autoRecSeg button").forEach(el =>
    el.classList.toggle("selected", (el.dataset.autorec === "1") === settings.autoRecord));
  document.querySelectorAll("#recOverlaySeg button").forEach(el =>
    el.classList.toggle("selected", (el.dataset.recoverlay === "1") === settings.recOverlay));
  document.querySelectorAll("#recMarkerSeg button").forEach(el =>
    el.classList.toggle("selected", (el.dataset.recmarker === "1") === settings.recMarker));
  $("titleEncodingSelect").value = settings.titleEncoding;
  document.querySelectorAll("#noteSeg button").forEach(el =>
    el.classList.toggle("selected", parseInt(el.dataset.note, 10) === settings.noteStyle));
  document.querySelectorAll("#bgSourceSeg button").forEach(el =>
    el.classList.toggle("selected", el.dataset.bgsrc === songBgMode()));
  $("coverDimRange").value = Math.round((settings.coverDim ?? 0.25) * 100);
  $("coverDimVal").textContent = Math.round((settings.coverDim ?? 0.25) * 100) + "%";
  applyColWidths();
  document.querySelectorAll("#bgaFitSeg button").forEach(el =>
    el.classList.toggle("selected",
      el.dataset.bgafit === (settings.bgaFit === "cover" ? "cover" : "contain")));
  syncDiffSeg();
  renderKeyGrid();
  renderKeysGuide();
  applyVolumes();
}
/* Re-decode already-loaded songs from their raw bytes (OJN header fields,
   BMS source file) after a title-encoding change; search/sort read the
   decoded entry fields, so they follow automatically. */
function applyTitleEncoding(){
  rebuildOjnEntries().then(() => { renderLibrary(); refreshMenu(); });
  for (const entry of library){
    if (entry.kind !== "bms" || !entry.sourceBytes) continue;
    try{
      const parsed = parseBms(entry.sourceBytes, entry.sourceFileName || entry.fileName,
                              settings.titleEncoding);
      const oldSamples = entry.samples, oldCover = entry.coverUrl;
      entry.title = parsed.title; entry.artist = parsed.artist;
      entry.noter = parsed.artist; entry.genre = parsed.genre;
      entry.bpm = parsed.bpm; entry.charts = parsed.charts;
      entry.wavDefs = parsed.wavDefs; entry.bmpDefs = parsed.bmpDefs;
      entry.bgaEvents = parsed.bgaEvents; entry.referencedIds = parsed.referencedIds;
      entry.stageFile = parsed.stageFile;
      entry.banner = parsed.banner; entry.baseDiagnostics = parsed.diagnostics;
      pairBmsSamples(entry).then(() => { renderLibrary(); refreshMenu(); });
      entry.samples.forEach((s, id) => {
        const old = oldSamples.get(id);
        if (old && old.buffer && (old.file === s.file || old.name === s.name))
          s.buffer = old.buffer;
      });
      entry.decoded = entry.samples.size > 0 &&
        [...entry.samples.values()].every(s => s.buffer);
      if (oldCover) entry.coverUrl = oldCover;
    }catch(e){ /* keep previous decoded text if reparse fails */ }
  }
  renderLibrary();
  refreshMenu();
}
/* quick HUD (top right): speed dropdown + volume popover */
function syncQuickHud(){
  const sel = $("speedSel");
  if (!sel.options.length){
    for (let v = SPEED_MIN; v <= SPEED_MAX + 1e-9; v += 0.5){
      const o = document.createElement("option"); o.value = v.toFixed(1); o.textContent = "×" + v.toFixed(1);
      sel.appendChild(o);
    }
  }
  sel.value = settings.speed.toFixed(1);
  const set = (r, b, v) => { $(r).value = Math.round(v * 100); $(b).textContent = Math.round(v * 100) + "%"; };
  set("qBgmVol", "qBgmVal", settings.bgmVol);
  set("qKeyVol", "qKeyVal", settings.keyVol);
  set("qMasterVol", "qMasterVal", settings.volume);
}
function setQuickVol(kind, v, silent){
  v = Math.max(0, Math.min(1, Math.round(v * 20) / 20));
  if (kind === "bgm") settings.bgmVol = v;
  else if (kind === "key") settings.keyVol = v;
  else settings.volume = v;
  applyVolumes(); applySettingsToUI();
  if (!silent) showToast((kind === "bgm" ? "音樂" : kind === "key" ? "音效" : "總") + "音量 " + Math.round(v * 100) + "%");
}
/* Setting .value only inserts setValueAtTime(now): a ramp still scheduled
   after it (the end-of-song fade to 0) would keep running and leave the
   bus silent for the next run. Clear pending automation first. */
function setGainNow(node, v){
  if (!node) return;
  const p = node.gain;
  try{
    p.cancelScheduledValues(0);
    p.setValueAtTime(v, actx ? actx.currentTime : 0);
  }catch(e){ p.value = v; }
}
function applyVolumes(){
  setGainNow(master, settings.volume);
  setGainNow(headroom, headroomGain());
  /* a settings change during the outro fade must not undo the fade
     (startGame / quitToMenu / finishGame clear endFade first) */
  if (endFade && state === "playing") return;
  setGainNow(keyGain, settings.keyVol);
  setGainNow(bgmGain, settings.bgmVol);
}
function setKeyVol(v){
  settings.keyVol = Math.max(0, Math.min(1, Math.round(v * 20) / 20));
  applyVolumes(); applySettingsToUI();
  showToast("Keysound 音量 " + Math.round(settings.keyVol * 100) + "%");
}
function setBgmVol(v){
  settings.bgmVol = Math.max(0, Math.min(1, Math.round(v * 20) / 20));
  applyVolumes(); applySettingsToUI();
  showToast("BGM 音量 " + Math.round(settings.bgmVol * 100) + "%");
}
/* U02: the ONE gate for every way autoplay changes (選單、歌單勾選、設定分頁、
   匯入設定). stats.usedAuto is sticky for the run: once autoplay is on at
   any moment of a run (countdown and pause included) the run never counts,
   even if it is switched off again. During 節拍測試 the test keeps its own
   full-music autoplay; the player's choice is kept for after the test.
   opt.silent: no toast and no UI refresh (boot / import refresh later). */
function setAutoPlay(on, opt){
  on = !!on; opt = opt || {};
  const inRun = !!stats && (state === "playing" || state === "paused");
  if (beatTest && inRun){
    beatTest.prevAuto = on;
    if (!opt.silent){
      applySettingsToUI();          /* the checkbox keeps showing the real (test) state */
      showToast("節拍測試中固定自動演奏；測試結束後自動演奏" + (on ? "開啟" : "關閉"));
    }
    return;
  }
  if (on === !!settings.autoPlay) return;
  settings.autoPlay = on;
  if (on && inRun){
    stats.usedAuto = true;
    if (typeof armAutoHint === "function") armAutoHint();
  }
  if (typeof syncAutoChrome === "function") syncAutoChrome(true);
  if (opt.silent) return;
  applySettingsToUI();
  showToast(on ? "自動演奏 開啟" + (inRun ? "（本場不列入紀錄）" : "")
               : "自動演奏 關閉" + (inRun && stats.usedAuto ? "（本場仍不列入紀錄）" : ""));
}
function toggleAutoPlay(){ setAutoPlay(!settings.autoPlay); }
function toggleDeath(){
  settings.death = !settings.death;
  applySettingsToUI();
  showToast("死亡判定 " + (settings.death ? "開啟（血量歸零中斷）" : "關閉"));
}
function cycleBg(){
  settings.bgStyle = (settings.bgStyle + 1) % BG_NAMES.length;
  applySettingsToUI();
  showToast("背景：" + BG_NAMES[settings.bgStyle]);
}
function toggleFullscreen(){
  try{
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  }catch(e){ showToast("瀏覽器攔截全螢幕，請用瀏覽器選單"); }
}
let speedPulseTimer = null;
function setSpeed(v, announce){
  settings.speed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(v * 2) / 2));
  $("speedRange").value = settings.speed;
  $("speedVal").textContent = "×" + settings.speed.toFixed(1);
  const hud = $("speedHud");
  hud.textContent = "速度 ×" + settings.speed.toFixed(1);
  syncQuickHud();
  const q = $("quickHud");
  q.classList.add("pulse");
  clearTimeout(speedPulseTimer);
  speedPulseTimer = setTimeout(() => q.classList.remove("pulse"), 650);
  /* keyboard changes get a centre toast too, so a keypress that worked
     is unmistakable even mid-song (slider drags don't announce) */
  if (announce) showToast("速度 ×" + settings.speed.toFixed(1));
}
function renderKeyGrid(){
  const grid = $("keyGrid");
  grid.innerHTML = "";
  settings.keys.forEach((code, i) => {
    const b = document.createElement("button");
    b.className = (LANE_TYPE[i] === 1 ? "blue" : LANE_TYPE[i] === 2 ? "space" : "") +
                  (listeningLane === i ? " listening" : "");
    b.innerHTML = (listeningLane === i ? "按新鍵…" : escapeHtml(keyLabel(code))) +
                  "<small>軌道 " + (i + 1) + "</small>";
    b.addEventListener("click", () => { listeningLane = i; renderKeyGrid(); b.blur(); });
    grid.appendChild(b);
  });
}
function refreshDiffCharts(){
  library.forEach(entry => {
    if (entry.kind === "builtin") entry.charts = [builtinChart(entry.track)];
  });
  if (selKind() === "custom" && custom) regenerateCustom();
  else { renderLibrary(); refreshMenu(); }
}

