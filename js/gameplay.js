"use strict";
/* ---------------- game flow ---------------- */
/* 5K/7K for display: parser-stamped keyMode wins; older .o2pack
   charts without it derive from the lanes their notes actually use
   (any note on lane 6 = outer key in play = 7K, else middle-five 5K).
   Native OJN/builtin/custom charts are plain 7K and get no tag. */
function chartKeyMode(entry, ch){
  if (!entry || !ch) return null;
  if (ch.keyMode) return ch.keyMode;
  if (entry.kind === "djmax") return /5K/.test(ch.label || "") ? "5K" : "7K";
  if (entry.kind === "bms")
    return ch.notes.some(n => n.lane >= 6) ? "7K" : "5K";
  return null;
}
/* media a song carries, for list badges + detail + background choice:
   video BGA (avi/mp4), image BGA (#BMP set), cover art (OJN cover,
   DJMAX eyecatch, BMS stagefile/banner/folder JPG, packed cover) */
/* BGA images decode lazily (imageRecs is the full set, images fills
   in when the song is actually played), so badges count imageRecs */
const bgaImageCount = bga => !bga ? 0
  : Math.max(bga.images ? bga.images.size : 0,
             bga.imageRecs ? bga.imageRecs.size : 0);
function entryMedia(entry){
  const bga = entry && entry.bga;
  return {
    video: !!(bga && bga.videoRec),
    imageBga: bgaImageCount(bga) > 0,
    djAnim: !!(entry && (entry.djBga || entry.djAnimClips)),
    cover: !!(entry && (entry.coverUrl ||
      (bga && (bga.coverImg || bga.coverRec)))),
    bga
  };
}
/* cover art is not decoded during bulk load; the first time a song is
   selected / shown, its cover URL + image materialise on demand */
function ensureCoverUrl(entry){
  if (!entry) return;
  if (entry._trimCover && entry.coverUrl) trimEntryCover(entry);
  if (entry.coverUrl || entry._coverUrlLoading) return;
  const rec = entry.bga && entry.bga.coverRec;
  if (!rec) return;
  entry._coverUrlLoading = true;
  recordUrl(rec).then(url => {
    entry.coverUrl = url;
    entry._coverUrlLoading = false;
    if (selEntry() === entry){ renderDetail(); refreshMenu(); }
  }).catch(() => { entry._coverUrlLoading = false; });
}
/* DJMAX eyecatch art sits in a power-of-two texture (e.g. 512×512) with
   the picture in one corner and black / transparent padding around it.
   Find the picture's own box so the cover shows the art alone. */
function coverContentBox(img){
  const w = img.naturalWidth, h = img.naturalHeight;
  if (!w || !h) return null;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, w, h).data;
  const rowHit = new Uint32Array(h), colHit = new Uint32Array(w);
  for (let y = 0, i = 0; y < h; y++){
    for (let x = 0; x < w; x++, i += 4){
      if (d[i + 3] >= 24 && (d[i] > 20 || d[i + 1] > 20 || d[i + 2] > 20)){
        rowHit[y]++; colHit[x]++;
      }
    }
  }
  const rowMin = Math.max(1, w * 0.02), colMin = Math.max(1, h * 0.02);
  let top = 0, bottom = h - 1, left = 0, right = w - 1;
  while (top < h && rowHit[top] < rowMin) top++;
  while (bottom > top && rowHit[bottom] < rowMin) bottom--;
  while (left < w && colHit[left] < colMin) left++;
  while (right > left && colHit[right] < colMin) right--;
  if (top >= h || left >= w) return null;
  const bw = right - left + 1, bh = bottom - top + 1;
  if (bw >= w * 0.97 && bh >= h * 0.97) return null;   /* no padding */
  if (bw * bh < w * h * 0.08) return null;             /* too small to trust */
  return { x: left, y: top, w: bw, h: bh };
}
function trimEntryCover(entry){
  entry._trimCover = false;
  const src = entry.coverUrl;
  const img = new Image();
  img.onload = () => {
    let box = null;
    try{ box = coverContentBox(img); }catch(e){ return; }
    if (!box) return;
    const c = document.createElement("canvas"); c.width = box.w; c.height = box.h;
    c.getContext("2d").drawImage(img, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    c.toBlob(blob => {
      if (!blob || entry.coverUrl !== src) return;
      const url = URL.createObjectURL(blob);
      const cropped = new Image(); cropped.src = url;
      entry.coverUrl = url;
      if (entry.bga && !entry.bga.coverRec) entry.bga.coverImg = cropped;
      if (selEntry() === entry){ renderDetail(); refreshMenu(); }
      setTimeout(() => URL.revokeObjectURL(src), 3000);
    }, "image/png");
  };
  img.src = src;
}
function mediaTagsHtml(entry){
  const m = entryMedia(entry);
  return (m.djAnim ? '<span class="media-tag anim" title="有 DJMAX 背景動畫">動畫</span>' : "") +
         (m.video ? '<span class="media-tag video" title="有影片 BGA（avi／mp4 背景動畫）">影</span>' : "") +
         (m.imageBga ? '<span class="media-tag bga" title="有圖片 BGA（#BMP 背景圖）">BGA</span>' : "") +
         (m.cover ? '<span class="media-tag cover" title="有封面圖（可當遊玩背景）">圖</span>' : "");
}
function songBgMode(){
  return ["auto","cover","original"].includes(settings.bgSource)
    ? settings.bgSource : "auto";
}
function entryCoverImg(entry){
  if (!entry) return null;
  if (entry.bga && entry.bga.coverRec && !entry.bga.coverImg &&
      !entry.bga._coverLoading){
    entry.bga._coverLoading = true;
    recordImage(entry.bga.coverRec)
      .then(img => { entry.bga.coverImg = img; })
      .catch(() => { entry.bga._coverLoading = false; });
  }
  if (entry.bga && entry.bga.coverImg) return entry.bga.coverImg;
  if (entry.coverImg) return entry.coverImg;
  if (entry.coverUrl){
    if (!entry._coverImgEl){
      entry._coverImgEl = new Image();
      entry._coverImgEl.src = entry.coverUrl;
    }
    return entry._coverImgEl;
  }
  return null;
}
function setBgSource(mode){
  settings.bgSource = ["auto","cover","original"].includes(mode) ? mode : "auto";
  applySettingsToUI();
  if (settings.bgSource !== "auto") stopBga();
  else if (state === "playing" || state === "paused")
    prepareBga(playEntry || selEntry(), chartData || selChart()).then(() => { if (state === "playing") resumeBga(); });
  showToast("背景來源：" + { auto:"自動（BGA 優先）", cover:"只用封面",
                             original:"原版背景" }[settings.bgSource]);
}
let runKeyTiming = "press";
let endFade = false, lastNoteEnd = 0;
/* ---- 節拍測試: play the selected song (autoplay = full music), hide the
   notes, and tap ANY lane key on every beat you hear. Each tap is compared
   with the nearest beat of the chart's own beat grid (follows BPM
   changes). The median error is exactly how much the music offset should
   move: tapping +x ms late means the music reaches you x ms late. */
let beatTest = null, pendingBeatTest = false, lastBeatTest = null;
/* U02 start-of-run reminder: "自動演奏已啟用 / AUTO PLAY" fades in and out
   over the BGA (never over the lanes) for AUTO_HINT_MS; drawn by render.js.
   Purely visual: does not touch startAt, audio or judgement. */
const AUTO_HINT_MS = 1800;
let autoHint = null;              /* { at: performance.now() } */
let scoreRun = null;              /* S01: score-store context of the current run */
/* 遊玩分析: every judgement of a manual run, in order:
   [chart index, "C"|"G"|"B"|"M", signed ms (late +) or null, 1 = long-note end] */
let noteLog = null;
function armAutoHint(){ autoHint = { at: performance.now() }; }
function startBeatTest(){
  if (!selEntry() || !selChart()){ showToast("請先在歌單選一首歌"); return; }
  pendingBeatTest = true;
  startGame();
}
function beatTestTap(ts){
  const t = eventJudgeTime(ts) - settings.offsetMs / 1000;   /* music clock, judge offset excluded */
  const beats = beatTest.beats;
  if (!beats.length || t < beats[0] - 0.5) return;
  let lo = 0, hi = beats.length - 1;
  while (lo < hi){ const mid = (lo + hi) >> 1; if (beats[mid] < t) lo = mid + 1; else hi = mid; }
  let i = lo; if (i > 0 && Math.abs(beats[i - 1] - t) < Math.abs(beats[i] - t)) i--;
  const prevGap = i > 0 ? beats[i] - beats[i - 1] : 0.5, nextGap = i + 1 < beats.length ? beats[i + 1] - beats[i] : 0.5;
  const err = t - beats[i];
  if (Math.abs(err) > Math.min(prevGap, nextGap) * 0.45) return;     /* not near any beat */
  beatTest.taps.push(err);
  beatTest.lastAt = performance.now(); beatTest.last = err;
}
function beatTestStats(bt){
  const taps = bt.taps.slice(4);                 /* first taps: still finding the beat */
  if (taps.length < 6) return { n: bt.taps.length, ok: false };
  const s = taps.slice().sort((a, b) => a - b);
  const med = s[s.length >> 1];
  const mad = s.map(v => Math.abs(v - med)).sort((a, b) => a - b)[s.length >> 1];
  const kept = s.filter(v => Math.abs(v - med) <= Math.max(0.03, mad * 3));
  const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
  const sd = Math.sqrt(kept.reduce((a, b) => a + (b - mean) ** 2, 0) / kept.length);
  const suggest = Math.max(-500, Math.min(500, Math.round((settings.musicOffsetMs + mean * 1000) / 5) * 5));
  return { n: bt.taps.length, ok: true, meanMs: Math.round(mean * 1000), sdMs: Math.round(sd * 1000), suggest, used: kept.length };
}
function endBeatTest(){
  if (!beatTest) return;
  settings.autoPlay = beatTest.prevAuto;
  if (typeof applySettingsToUI === "function") applySettingsToUI();
  lastBeatTest = beatTestStats(beatTest);
  beatTest = null;
  renderBeatTestInfo();
}
function renderBeatTestInfo(){
  const el = $("beatTestInfo"), btn = $("beatTestApply"), rb = $("resultBeatApply");
  const r = lastBeatTest;
  if (!r){ el.textContent = ""; btn.hidden = true; return; }
  if (!r.ok){ el.textContent = "上次測試只敲了 " + r.n + " 下，不夠判斷（至少 10 下）。"; btn.hidden = true; if (rb) rb.hidden = true; return; }
  const dir = Math.abs(r.meanMs) < 10 ? "已經很準" : r.meanMs > 0 ? "你敲得比拍點晚 → 音樂晚到" : "你敲得比拍點早 → 音樂早到";
  el.textContent = "上次節拍測試：" + r.used + " 下有效，平均 " + (r.meanMs > 0 ? "+" : "") + r.meanMs + " ms（" + dir +
    "），穩定度 ±" + r.sdMs + " ms。建議音樂偏移 " + (r.suggest > 0 ? "+" : "") + r.suggest + " ms（目前 " + settings.musicOffsetMs + " ms）。";
  btn.hidden = false; btn.textContent = "✓ 套用建議值 " + (r.suggest > 0 ? "+" : "") + r.suggest + " ms";
}
function applyBeatTest(){
  if (!lastBeatTest || !lastBeatTest.ok) return;
  settings.musicOffsetMs = lastBeatTest.suggest;
  applySettingsToUI();
  showToast("音樂偏移已設為 " + (lastBeatTest.suggest > 0 ? "+" : "") + lastBeatTest.suggest + " ms");
  lastBeatTest = { ...lastBeatTest, applied: true };
  renderBeatTestInfo();
}
/* ---- presses outside the BAD window (too early / too late) ---- */
/* press-mode keysounds: one voice per lane. A new press on a lane fades
   the sound the previous press on that lane started (stray presses used to
   leave long phrases ringing on top of the song), and a stray (empty)
   press is capped to STRAY_MAX seconds. */
const laneVoice = new Array(7).fill(null);
const STRAY_MAX = 1.2;
function playLaneSound(lane, n, stray){
  const now = actx.currentTime;
  if (laneVoice[lane]){ fadeKeysound(laneVoice[lane], now); laneVoice[lane] = null; }
  const h = playSample(n.sampleId, now, n.vol, n.pan, true, stray ? "stray" : "press", lane);
  if (h){
    laneVoice[lane] = h;
    chokeKeysound(h);          /* re-pressing the same keysound cuts its previous copy */
    if (stray){
      try{ h.gn.gain.setValueAtTime(h.gn.gain.value, now + STRAY_MAX - 0.15);
           h.gn.gain.linearRampToValueAtTime(0, now + STRAY_MAX); h.src.stop(now + STRAY_MAX + 0.02); }catch(e){}
    }
  }
}
const OUT_RANGE = 0.6;                      /* seconds: farther than this is just a stray press */
const laneMissedAt = new Array(7).fill(-1e9);
let outFx = null;                           /* { dt, at } shown under the judgement */
function noteOutOfWindow(lane, t, nextInLane){
  if (!stats || settings.autoPlay) return;
  let dt = null;
  if (nextInLane && nextInLane.time - t <= OUT_RANGE) dt = t - nextInLane.time;     /* negative: early */
  const late = t - laneMissedAt[lane];
  if (late >= 0 && late <= OUT_RANGE && (dt == null || late < -dt)) dt = late;     /* positive: late */
  if (dt == null) return;
  dt /= playRate;
  if (!stats.outErrs) stats.outErrs = [];
  stats.outErrs.push(dt);
  outFx = { dt, at: performance.now() };
}
/* ---- BPM-relative scroll (變速) ----
   O2Jam / BMS / DJMAX scroll notes by beats: when the BPM rises the notes
   fall faster, a STOP freezes them. scrollOf(t) is the scroll position in
   "seconds at the song's base BPM"; positions are drawn relative to it,
   while judgement and audio keep using real seconds. Constant mode
   (or a chart without a tempo map) makes scrollOf(t) = t. */
let scrollMap = null;   /* { t: Float64Array, s: Float64Array, r: Float64Array } */
function buildScrollMap(ch){
  scrollMap = null;
  if (settings.scrollMode === "constant") return;
  const tp = ch && ch.tempo;
  if (!tp || tp.length < 2) return;
  const list = tp.filter(p => isFinite(p.time) && isFinite(p.bpm)).sort((a, b) => a.time - b.time);
  /* base = the BPM most of the song is played at (time-weighted) */
  const dur = ch.duration || (list[list.length - 1].time + 1);
  const w = new Map();
  for (let i = 0; i < list.length; i++){
    const end = i + 1 < list.length ? list[i + 1].time : dur;
    if (list[i].bpm > 0) w.set(list[i].bpm, (w.get(list[i].bpm) || 0) + Math.max(0, end - list[i].time));
  }
  let base = list[0].bpm || 120, best = -1;
  for (const [b, d] of w) if (d > best){ best = d; base = b; }
  if (!(base > 0)) return;
  if (!list.some(p => Math.abs(p.bpm - base) > 1e-6)) return;     /* no tempo change at all */
  const n = list.length, T = new Float64Array(n), S = new Float64Array(n), R = new Float64Array(n);
  for (let i = 0; i < n; i++){
    T[i] = list[i].time;
    R[i] = Math.max(0, Math.min(20, list[i].bpm / base));
    S[i] = i === 0 ? list[0].time : S[i - 1] + (T[i] - T[i - 1]) * R[i - 1];
  }
  scrollMap = { t: T, s: S, r: R, base };
}
function scrollOf(t){
  const m = scrollMap;
  if (!m) return t;
  const T = m.t;
  if (t <= T[0]) return m.s[0] + (t - T[0]) * (m.r[0] || 1);   /* countdown: first rate */
  let lo = 0, hi = T.length - 1;
  while (lo < hi){ const mid = (lo + hi + 1) >> 1; if (T[mid] <= t) lo = mid; else hi = mid - 1; }
  return m.s[lo] + (t - T[lo]) * m.r[lo];
}
function freshStats(){
  return { score:0, combo:0, maxCombo:0, cool:0, good:0, bad:0, miss:0,
           judged:0, weight:0, life:100, jam:0, jamCount:0, maxJam:0, jamAt:-1e9,
           pills:0, coolRun:0, pillAt:-1e9, pillUsedAt:-1e9, pillsUsed:0, errs:[],
           usedAuto:false,
           failed:false, lifeZero:false };
}
function refreshMenu(){
  const entry = selEntry(), ch = selChart();
  if (!entry || !ch) return;
  ensureCoverUrl(entry);
  $("menuTitle").textContent = songDisplayTitle(entry);
  $("mbTitle").textContent = "Mania 1.2.0 :: " + songDisplayTitle(entry) + " :: 難度:" + ch.label;
  const cover = $("menuCover");
  if (entry.coverUrl){ cover.src = entry.coverUrl; cover.hidden = false; }
  else cover.hidden = true;
  const kindName = { ojn:"OJN 原譜", bms:"BMS 譜面", djmax:"DJMAX PT 譜面", builtin:"內建合成曲", custom:"你的音樂 · 自動生譜" }[entry.kind];
  const keyMode = chartKeyMode(entry, ch);
  $("menuSub").textContent =
    (entry.artist ? entry.artist + " · " : "") + kindName + " · " +
    Math.round(entry.bpm) + " BPM · " + ch.label +
    (keyMode === "5K" ? " · 5K" : "") +
    (ch.level ? " Lv." + ch.level
              : entry.kind === "bms" ? " · 未標等級" : "") +
    (entry.cloudPending
      ? (ch.headerNoteCount ? " · " + ch.headerNoteCount + " 個音符" : "") +
        (entry.noter ? " · 譜面 " + entry.noter : "") + " · ☁ 雲端歌曲下載中…"
      : " · " + ch.notes.length + " 個音符 · 約 " +
        Math.round(ch.headerDuration || ch.duration || 0) + " 秒" +
        (entry.noter ? " · 譜面 " + entry.noter : "") +
        (ch.notes.length === 0 ? "（此譜面沒有音符）" : ""));
  const best = recordSummary(entry, selected ? selected.chartIdx : 0);
  if (best) $("menuSub").textContent += " · " + best;
  renderKeysGuide();
}
function keyLabel(code){
  if (code === "Space") return "SPACE";
  return code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num");
}
function renderKeysGuide(){
  const wrap = $("keysGuide");
  wrap.innerHTML = "";
  /* 5K charts: dim the outer keys the chart never uses (L always,
     S too when there is no scratch lane), middle five stay lit */
  const entry = selEntry(), ch = selChart();
  const is5k = chartKeyMode(entry, ch) === "5K";
  const scratchUsed = is5k && ch.notes.some(n => n.lane === 0);
  settings.keys.forEach((code, i) => {
    const s = document.createElement("span");
    s.className = "keycap" + (LANE_TYPE[i] === 1 ? " blue" : LANE_TYPE[i] === 2 ? " space" : "") +
      (is5k && (i === 6 || (i === 0 && !scratchUsed)) ? " dim" : "");
    s.textContent = keyLabel(code);
    wrap.appendChild(s);
  });
}
async function startGame(){
  /* F6 / R / 重新開始 during 段落練習 restarts the same section */
  if (practice && !practicePending && (state === "playing" || state === "paused") && selEntry() === practice.entry && selChart() === practice.ch)
    practicePending = { entry: practice.entry, ch: practice.ch, a: practice.a, b: practice.b, rate: practice.rate };
  if (starting) return;
  stopPreview(true);
  if (selEntry() && selEntry().cloudPending){
    /* blocked while the download runs (no second start), and a song
       picked meanwhile is kept: the run starts only if the selection is
       still this cloud song */
    const ph = selEntry(), idx = selected ? selected.chartIdx : 0;
    starting = true;
    let real = null;
    try{ real = await cloudMaterialize(ph); }
    catch(e){ return; }
    finally{ starting = false; }
    if (selEntry() !== ph && selEntry() !== real) return;
    selected = { entry: real, chartIdx: idx };
  }
  const entry = selEntry(), ch = selChart();
  if (!entry || !ch || !ch.notes.length){
    setOverlayHidden("menuOverlay", false);
    refreshMenu();
    return;
  }
  ensureAudio();
  /* decode every sample and get the clock actually running BEFORE
     startAt is fixed, so nothing shifts the first beats */
  starting = true;
  try{
    if (actx.state === "suspended") await actx.resume();
    if (entry.ojmItem && entry.ojmItem.parsed && entry.ojmItem.parsed.lazy){
      const btn = $("startBtn"), old = btn.textContent;
      btn.textContent = "讀取音源中…";
      try{ await ensureOjmLoaded(entry); } finally{ btn.textContent = old; }
    }
    if (entry.samples && entry.samples.size &&
        (!entry.decoded || [...entry.samples.values()].some(s => !s.buffer))){
      const btn = $("startBtn"), old = btn.textContent;
      btn.textContent = "解碼音源中…";
      try{
        await decodeSongSamples(entry, ch, { full: true,
          onProgress: (d, n) => { btn.textContent = "解碼音源中… " + d + " / " + n; } });
      } finally{ btn.textContent = old; }
    }
  } finally{ starting = false; }
  /* 段落練習: this run's section and its (slowed) music, ready before the clock is set */
  let prac = practicePending; practicePending = null;
  if (prac && (prac.entry !== entry || prac.ch !== ch)) prac = null;
  if (!prac && typeof pracDrop === "function") pracDrop();
  starting = true;
  try{
    await loudEnsure(entry, ch);          /* measured once per chart, then remembered */
    if (prac){
      const btn = $("startBtn"), old = btn.textContent;
      showToast("準備練習段落中…");
      try{ prac.music = await pracMusic(prac); } finally{ btn.textContent = old; }
    }
  }catch(e){ showToast("段落練習準備失敗：" + (e && e.message || e)); return; }
  finally{ starting = false; }
  measureAudioLatency();
  $("latencyInfo").textContent = "目前偵測輸出延遲約 " +
    Math.round(audioLatency * 1000) + " ms，已自動補償。";
  stopAllSources();
  stopPreview(true);
  loudApply(entry, ch);
  practice = null; playRate = prac ? prac.rate : 1;
  playSession++; clearKeyVoices();
  /* run settings are fixed for the whole run */
  runKeyTiming = settings.keyTiming === "chart" ? "chart" : "press";
  chartData = ch;
  playEntry = entry; playMissDmg = DIFFS[settings.diff].missDmg;
  if (typeof touchEntry === "function") touchEntry(entry);
  chart = (prac ? ch.notes.filter(n => n.time >= prac.a && n.time < prac.b) : ch.notes).map(n => ({ ...n, state:"pending" }));
  applyLaneRing(chart, chartKeyMode(entry, ch) === "5K");
  chart.sort((a, b) => a.time - b.time || a.lane - b.lane);
  duration = ch.duration; songTitle = songDisplayTitle(entry);
  JW = judgeWindowsFor(entry, ch);
  if (prac) for (const k of ["COOL", "GOOD", "BAD"]) JW[k] *= playRate;   /* same real milliseconds */
  buildScrollMap(ch);
  for (const n of chart){ n.sp = scrollOf(n.time); n.sq = n.dur ? scrollOf(n.time + n.dur) : n.sp; }
  if (beatTest) endBeatTest();
  if (pendingBeatTest){
    pendingBeatTest = false;
    beatTest = { taps: [], beats: (ch.beatTimes || []).map(b => b.time).sort((a, b) => a - b),
                 prevAuto: settings.autoPlay, lastAt: -1e9, last: 0 };
    settings.autoPlay = true;            /* full music: every keysound plays itself */
  }
  stats = freshStats();
  laneMissedAt.fill(-1e9); outFx = null; laneVoice.fill(null);
  lastMissSongTime = -99;          /* no POOR image left over from the previous run */
  if (typeof audioDebugReset === "function" && audioDebug.on) audioDebugReset();
  judgeFx = { kind: null, at: -1e9, dt: null };   /* no MISS left over from the previous run */
  endFade = false;
  lastNoteEnd = chart.reduce((m, n) => Math.max(m, n.time + (n.dur || 0)), 0);
  if (typeof applyVolumes === "function") applyVolumes();   /* undo a previous end fade */
  stats.usedAuto = !!settings.autoPlay;     /* sticky: setAutoPlay() only ever sets it true */
  stats.beatTest = !!beatTest;              /* 節拍測試 never counts, independent of autoplay */
  autoHint = null;
  if (stats.usedAuto && !beatTest && !prac) armAutoHint();
  if (typeof perfRunStarted === "function" && !prac) setTimeout(perfRunStarted, 0);
  stats.run = { keyTiming: runKeyTiming, judgeMode: settings.judgeMode || "bpm",
                ringLane: settings.ringLane || "none", ringVis: settings.ringVis || "none",
                death: !!settings.death, speed: settings.speed,
                musicOffsetMs: settings.musicOffsetMs, offsetMs: settings.offsetMs,
                keys: chartKeyMode(entry, ch), rulesVersion: 2 };
  /* S01: fix the run's identity + ruleset now (the chart fingerprint is
     hashed in the background while the song plays) */
  scoreRun = (!beatTest && !prac && typeof scoreRunBegin === "function")
    ? scoreRunBegin(entry, ch, entry.charts.indexOf(ch), stats.run, playMissDmg) : null;
  noteLog = (!beatTest && !prac && !settings.autoPlay) ? [] : null;
  if ($("resultAdvice")) $("resultAdvice").hidden = true;
  laneDown.fill(false); particles = []; flares = [];
  judgeFx = { kind:"", at:0 };
  if (prac){
    practice = Object.assign(prac, { base: chart, run: stats.run, round: 1, last: null, best: null, voice: null });
    practiceRound(true);
  } else startAt = actx.currentTime + 1.5;
  state = "playing";
  prepareBga(entry, ch);
  closeMenus();
  setOverlayHidden("menuOverlay", true);
  setOverlayHidden("pauseOverlay", true);
  setOverlayHidden("resultOverlay", true);
  $("practiceOverlay").hidden = true;
  $("pauseAdjustBtn").hidden = !practice;
  $("restartBtn").textContent = practice ? "↻ 這一段重新開始（F6）" : "↻ 重新開始（F6）";
  closePanelMobile();
  if (practice){
    /* its music is one buffer, started by practiceRound() */
  } else if (hasKeysounds(entry)){
    const hasAudio = entry.samples && [...entry.samples.values()].some(s => s.buffer);
    schedEvents = hasAudio
      ? ch.autoplay.map(e => ({ time:e.time, kind:"sample", sampleId:e.sampleId, vol:e.vol, pan:e.pan }))
      : (ch.beatTimes || []).map(b => ({ time:b.time, kind:"click", accent:b.accent }));
    schedIdx = 0;
    schedTimer = setInterval(schedulerTick, 25);
    schedulerTick();
  } else if (entry.kind === "custom" && custom){
    customSource = actx.createBufferSource();
    customSource.buffer = custom.buffer;
    customSource.connect(bgmGain || master);
    customSource.start(startAt);
    trackSource(customSource);
  } else {
    schedEvents = buildBuiltinEvents(entry.track, chart);
    schedIdx = 0;
    schedTimer = setInterval(schedulerTick, 25);
    schedulerTick();
  }
  if (settings.autoRecord && !practice){
    if (recState) stopRecording(); /* restart: close out the previous take */
    startRecording(); /* marker lands in the 1.5 s countdown */
  }
}
function showOfficialRecord(res, fc){
  const recEl = $("resultRecord");
  recEl.className = "result-record";
  if (!res || !res.ok){
    recEl.textContent = "⚠ 成績保存失敗" + (res && res.error ? "（" + res.error + "）" : "") + "，舊格式紀錄已保存";
    return;
  }
  const s = res.summary, r = res.run;
  if (r.clear){
    if (res.isNew){
      recEl.textContent = "★ NEW RECORD" + (res.prev ? "（+" + (r.score - res.prev.score).toLocaleString() + "）" : "") +
                          (fc ? " · FULL COMBO" : "");
      recEl.classList.add("new");
    } else {
      const gap = s.best.score - r.score;
      recEl.textContent = "最佳 " + s.best.score.toLocaleString() +
        (gap > 0 ? "（差 " + gap.toLocaleString() + "）" : "（與最佳同分）") + (fc ? " · FULL COMBO" : "");
    }
  } else {
    recEl.textContent = "未通關 · 已記入失敗紀錄" +
      (s.best ? " · 通關最佳 " + s.best.score.toLocaleString() : " · 尚未通關");
  }
  const ruleEl = $("resultRule");
  if (ruleEl && s.life) ruleEl.textContent += " · 這張譜第 " + s.life.plays + " 場" +
    (typeof syncRunLabel === "function" ? " · " + syncRunLabel() : "");
}
/* Mirror / Random rings remap lanes once per play. 5K charts only
   permute the middle five so notes never land on the unused outer keys. */
function applyLaneRing(notes, is5k){
  const mode = settings.ringLane;
  if (mode !== "mirror" && mode !== "random") return;
  const pool = is5k ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
  let target = pool.slice().reverse();
  if (mode === "random"){
    do {
      target = pool.slice();
      for (let i = target.length - 1; i > 0; i--){
        const j = Math.floor(Math.random() * (i + 1));
        [target[i], target[j]] = [target[j], target[i]];
      }
    } while (target.every((l, i) => l === pool[i]));   /* never the original order */
  }
  const map = [0, 1, 2, 3, 4, 5, 6];
  pool.forEach((l, i) => { map[l] = target[i]; });
  for (const n of notes) if (n.lane >= 0 && n.lane < 7) n.lane = map[n.lane];
}
function pauseGame(){
  if (state !== "playing") return;
  state = "paused";
  pauseBga();
  if (actx) actx.suspend();
  setOverlayHidden("pauseOverlay", false);
}
function resumeGame(){
  if (state !== "paused") return;
  state = "playing";
  setOverlayHidden("pauseOverlay", true);
  if (actx) actx.resume();
  resumeBga();
}
/* toList: the player asked to leave (回到選曲 / Esc / F7 / EXIT) → show the
   song list; otherwise (a new song was picked) show that song's start card */
function quitToMenu(toList){
  toList = toList === true;
  scoreRun = null;               /* S01: a run left early is never recorded */
  practice = null; playRate = 1;
  playSession++;
  endFade = false;
  if (typeof applyVolumes === "function") applyVolumes();
  if (beatTest){ endBeatTest(); if (lastBeatTest && lastBeatTest.ok) showToast("節拍測試結果在「同步・音效」分頁"); }
  if (settings.autoRecord && recState) stopRecording();
  stopBga(true);                 /* leaving the run: free its video file */
  stopAllSources();
  if (actx && actx.state === "suspended") actx.resume();
  state = "idle";
  playEntry = null;
  /* T03: the song left is no longer pinned in the audio budget, and its
     DJMAX animation textures leave the GPU */
  if (typeof scheduleAudioBudgetCheck === "function") scheduleAudioBudgetCheck();
  if (typeof djBgaRelease === "function" && typeof djActive !== "undefined" && djActive) djBgaRelease(djActive);
  setOverlayHidden("pauseOverlay", true);
  setOverlayHidden("resultOverlay", true);
  setOverlayHidden("menuOverlay", toList);
  refreshMenu();
  if (toList){
    if (typeof showPanelTab === "function") showPanelTab("songs");
    if (typeof openPanelMobile === "function") openPanelMobile();
  }
}
function finishGame(failed){
  if (state === "finished") return;
  state = "finished";
  playSession++;
  const wasBeatTest = !!beatTest;
  if (beatTest) endBeatTest();
  stats.failed = !!failed;
  /* 段落練習 suggests the part missed most */
  if (noteLog && playEntry && chartData)
    pracLast = { key: pracKeyOf(playEntry, chartData), times: noteLog.filter(x => (x[1] === "M" || x[1] === "B") && chart[x[0]]).map(x => chart[x[0]].time + (x[3] ? chart[x[0]].dur || 0 : 0)) };
  $("resultPracticeBtn").hidden = !(!wasBeatTest && pracLast && pracLast.times.length && playEntry && chartData && pracLast.key === pracKeyOf(playEntry, chartData) && pracCan(playEntry, chartData));
  pauseBga();
  stopAllSources();
  endFade = false;
  if (typeof applyVolumes === "function") applyVolumes();
  const acc = stats.judged ? stats.weight / stats.judged * 100 : 0;
  let grade = "D";
  if (!failed){
    if (acc >= 95) grade = "S"; else if (acc >= 88) grade = "A";
    else if (acc >= 78) grade = "B"; else if (acc >= 65) grade = "C";
  } else grade = "F";
  $("resultKicker").textContent = failed ? "STAGE FAILED" : "STAGE CLEAR";
  $("resultGrade").textContent = grade;
  $("resultScore").textContent = stats.score.toLocaleString();
  $("resultSong").textContent = songTitle + " · 準確率 " + acc.toFixed(2) + "%" +
    (stats.maxJam ? " · 最大 " + stats.maxJam + " JAM" : "") +
    (stats.pillsUsed ? " · 藥丸救回 " + stats.pillsUsed + " 次" : "") +
    (!failed && stats.lifeZero ? " · 血量曾歸零（死亡判定關閉）" : "");
  /* personal best (autoplay never counts) */
  const recEl = $("resultRecord");
  recEl.textContent = ""; recEl.className = "result-record";
  /* S02: say whether this run counts and under which rules */
  const ruleEl = $("resultRule");
  if (ruleEl){
    const counts = playEntry && chartData && !settings.autoPlay && !stats.usedAuto && !stats.beatTest;
    ruleEl.className = "result-rule" + (counts ? " official" : "");
    ruleEl.textContent = counts
      ? "正式紀錄 · " + (scoreRun && typeof rulesetLabel === "function" ? rulesetLabel(scoreRun.ruleset.rules) : "")
      : stats.beatTest ? "節拍測試，不列入紀錄" : "不列入正式紀錄";
  }
  if (playEntry && chartData && !settings.autoPlay && !stats.usedAuto && !stats.beatTest){
    const idx = playEntry.charts.indexOf(chartData);
    if (idx >= 0){
      const fc = !failed && stats.miss === 0 && stats.bad === 0;
      const { isNew, prev } = saveRecord(playEntry, idx, {
        score: stats.score, grade, acc, maxCombo: stats.maxCombo, maxJam: stats.maxJam,
        fc, clear: !failed, cool: stats.cool, good: stats.good, bad: stats.bad, miss: stats.miss,
        pillsUsed: stats.pillsUsed, run: stats.run });
      recEl.textContent = (isNew ? "★ NEW RECORD" + (prev ? "（+" + (stats.score - prev.score).toLocaleString() + "）" : "") :
                          "最佳 " + prev.score.toLocaleString()) + (fc ? " · FULL COMBO" : "");
      if (isNew) recEl.classList.add("new");
      renderLibrary();
      /* S01: the official record (per chart fingerprint + ruleset, clears
         only for the best score) replaces the line above once saved */
      if ($("resultAdvice")) $("resultAdvice").hidden = true;   /* filled after the run is analysed */
      if (scoreRun && typeof scoreSaveRun === "function"){
        const ctx = scoreRun, runLog = noteLog, runChart = chart;
        scoreSaveRun(ctx, { score: stats.score, grade, acc, maxCombo: stats.maxCombo, maxJam: stats.maxJam,
          cool: stats.cool, good: stats.good, bad: stats.bad, miss: stats.miss, pillsUsed: stats.pillsUsed,
          lifeZero: !!stats.lifeZero, clear: !failed, fc, notes: chart.length })
          .then(res => {
            /* 遊玩分析: keep this run's per-note judgements */
            if (res && res.ok && runLog && typeof analysisSaveRun === "function")
              analysisSaveRun(ctx, res, runLog, runChart, { acc, clear: !failed, lifeZero: !!stats.lifeZero });
            if (state === "finished" && scoreRun === ctx) showOfficialRecord(res, fc);
            if (res && res.ok && typeof renderLibrary === "function") renderLibrary();   /* S02 list columns */
          });
      }
    }
  } else if (settings.autoPlay || stats.usedAuto) recEl.textContent = "使用過自動演奏，不列入紀錄";
  renderErrorSummary(stats.errs || [], stats.outErrs || []);
  const rb = $("resultBeatApply");
  if (wasBeatTest && lastBeatTest){
    $("resultErr").hidden = false;
    $("errText").textContent = $("beatTestInfo").textContent;
    rb.hidden = !lastBeatTest.ok; rb.textContent = $("beatTestApply").textContent;
    $("resultRecord").textContent = "節拍測試（不列入紀錄）";
  } else rb.hidden = true;
  if (typeof perfRunFinished === "function") perfRunFinished();
  $("rAcc").textContent = acc.toFixed(1) + "%";
  $("rCombo").textContent = stats.maxCombo;
  $("rNotes").textContent = chart.length;
  $("rDiff").textContent = chartData ? chartData.label : DIFFS[settings.diff].name;
  $("cCool").textContent = stats.cool; $("cGood").textContent = stats.good;
  $("cBad").textContent = stats.bad;   $("cMiss").textContent = stats.miss;
  setOverlayHidden("resultOverlay", false);
  /* 接下來可以試: after a run that counts it appears once the skill has
     been worked out again with this run in it (recoRefresh) */
  const npBox = document.querySelector('.next-picks[data-next="result"]');
  if (npBox) npBox.hidden = true;
  if (typeof nextPicksUpdate === "function" && (settings.autoPlay || stats.usedAuto)) nextPicksUpdate();
  if (settings.autoRecord && recState){
    /* let the last notes ring out — but only stop THIS take: a restart
       within 0.9 s starts a new recording that must keep running */
    const take = recState;
    setTimeout(() => { if (recState === take) stopRecording(); }, 900);
  }
}
/* Chart position of what the player is HEARING right now, on the
   AudioContext clock (never performance.now): an event scheduled at
   startAt+T is heard audioLatency later, so visual/judgement time
   subtracts that latency — otherwise the music sounds late against
   the notes by exactly the output delay (Bluetooth can be 100+ ms).
   musicOffsetMs > 0 = music earlier: notes reach the line later
   relative to the heard beat. offsetMs (judgement) stays separate. */
const rawSongTime = () => actx
  ? (actx.currentTime - audioLatency - startAt - settings.musicOffsetMs / 1000) * playRate
  : -99;
/* AudioContext time at which chart time t is sounded */
const ctxAt = t => startAt + t / playRate;
/* Smooth play clock. AudioContext.currentTime advances in audio-callback
   steps (often 5–20 ms on Windows), so reading it every frame made notes
   move in uneven jumps even at high FPS. While playing, the clock runs on
   performance.now() and is pulled toward the audio clock with a ~0.25 s
   time constant: motion is even, and it can never drift from the music.
   Large jumps (resume, a long stall) snap straight to the audio clock. */
const playClock = { t: null, at: 0, session: -1 };
function songTime(){
  const raw = rawSongTime();
  if (!actx || state !== "playing"){ playClock.t = null; return raw; }
  const p = performance.now();
  /* new run / restart: start from the audio clock again */
  if (playClock.t == null || playClock.session !== playSession){
    playClock.t = raw; playClock.at = p; playClock.session = playSession; return raw;
  }
  const dt = Math.max(0, (p - playClock.at) / 1000) * playRate;
  let v = playClock.t + dt;
  const err = raw - v;
  if (Math.abs(err) > 0.045) v = raw;                /* big jump: follow the audio clock, either way */
  else {
    v += err * (1 - Math.exp(-dt / 0.25));
    if (v < playClock.t) v = playClock.t;            /* small corrections never run backwards */
  }
  playClock.t = v; playClock.at = p;
  return v;
}
const judgeTime = () => songTime() + settings.offsetMs / 1000 * playRate;

/* ---------------- judgement ----------------
   O2Jam measures its windows in beats, not milliseconds, so slow songs
   judge wider and fast songs tighter. "bpm" mode scales the base windows
   (tuned at 150 BPM) by the beat length, clamped so extreme BPMs stay
   playable; "fixed" keeps constant ms. */
let JW = { COOL: JUDGE.COOL, GOOD: JUDGE.GOOD, BAD: JUDGE.BAD };
function judgeWindowsFor(entry, ch){
  const bpm = (ch && ch.bpm) || (entry && entry.bpm) || 150;
  const f = settings.judgeMode === "fixed" ? 1
    : Math.max(0.75, Math.min(1.35, 150 / Math.max(30, bpm)));
  return { COOL: JUDGE.COOL * f, GOOD: JUDGE.GOOD * f, BAD: JUDGE.BAD * f, factor: f };
}
/* O2Jam-style scoring: base + a bonus per JAM held (COOL +10/JAM,
   GOOD +5/JAM); BAD/MISS break the JAM chain and empty the gauge. */
const JUDGE_STYLE = {
  COOL:{ score:200, jamBonus:10, weight:1.0, life:1.2, jam:4 },
  GOOD:{ score:100, jamBonus:5,  weight:0.7, life:0.6, jam:2 },
  BAD: { score:4,   jamBonus:0,  weight:0.3, life:-3,  jam:0 },
  MISS:{ score:-10, jamBonus:0,  weight:0,   life:0,   jam:0 }
};
const PILL_MAX = 5, PILL_RUN = 15; /* 15 COOLs in a row earn a pill (max 5) */
function applyJudge(kind, lane, dt){
  /* pill: a BAD is rescued into a COOL while pills last */
  if (kind === "BAD" && stats.pills > 0){
    stats.pills--; stats.pillsUsed++;
    stats.pillUsedAt = performance.now();
    kind = "COOL";
  }
  const st = JUDGE_STYLE[kind];
  stats.judged++; stats.weight += st.weight;
  stats[kind.toLowerCase()]++;
  if (kind === "COOL" || kind === "GOOD"){
    stats.combo++;
    stats.maxCombo = Math.max(stats.maxCombo, stats.combo);
    if (lane !== undefined) spawnHitFx(lane);
  } else stats.combo = 0;
  stats.score = Math.max(0, stats.score + st.score + st.jamBonus * stats.jamCount);
  const dmg = kind === "MISS" ? -(playMissDmg ?? DIFFS[settings.diff].missDmg) : st.life;
  stats.life = Math.max(0, Math.min(100, stats.life + dmg));
  if (kind === "BAD" || kind === "MISS"){
    stats.jam = 0; stats.jamCount = 0;           /* JAM chain broken */
  } else {
    stats.jam += st.jam;
    while (stats.jam >= 100){                    /* gauge full: one more JAM, refill */
      stats.jam -= 100; stats.jamCount++;
      stats.maxJam = Math.max(stats.maxJam, stats.jamCount);
      stats.jamAt = performance.now();
    }
  }
  if (kind === "COOL"){
    if (++stats.coolRun >= PILL_RUN){
      stats.coolRun = 0;
      if (stats.pills < PILL_MAX){ stats.pills++; stats.pillAt = performance.now(); }
    }
  } else stats.coolRun = 0;
  judgeFx = { kind, at: performance.now(), dt: dt == null ? null : dt };
  if (practice) stats.life = 100;               /* 段落練習: no LIFE */
  if (stats.life <= 0){
    stats.lifeZero = true;
    if (settings.death && state === "playing") finishGame(true);
  }
}
/* Judgement uses the moment the key/touch actually went down
   (event.timeStamp), not the moment this handler got to run: a busy
   frame (decode, GC, layout) can delay handlers by several ms, which
   used to shift the judgement by the same amount. */
function eventJudgeTime(ts){
  const t = judgeTime();
  if (ts == null || !isFinite(ts)) return t;
  const lag = (performance.now() - ts) / 1000;
  if (typeof perfNoteInputLag === "function") perfNoteInputLag(lag);
  return t - Math.max(0, Math.min(0.1, lag)) * playRate;
}
/* ---- T01: note index ----
   The judgement and draw loops used to walk the whole chart every frame
   and on every key press. The chart is sorted by time (then lane) at
   startGame and a note's state only ever moves forward
   (pending → holding/done/broken, holding → done/broken), so a few
   cursors give the same answers while touching only the notes near now:
   - head: first note still pending (everything before it is resolved,
     except long notes being held, which sit in the hold list)
   - per-lane note lists with their own first-pending cursor (presses)
   - hold list: every note currently held, in chart order (releases,
     hold ends, autoplay beams)
   - draw start: first note that can still appear on screen
   Every loop still visits the notes it acts on in chart order, so the
   judgement order, score, combo and sounds are exactly as before. */
const noteIdx = { chart: null, head: 0, lanes: [], laneHead: [], hold: [], maxLeft: -1,
                  spMono: false, r: 0, rJ: NaN, rP: NaN, rTs: -Infinity };
function noteIndexFor(){
  if (noteIdx.chart === chart) return noteIdx;
  noteIdx.chart = chart;
  noteIdx.head = 0; noteIdx.hold = []; noteIdx.maxLeft = -1;
  noteIdx.lanes = []; noteIdx.laneHead = [];
  let mono = true;
  for (let i = 0; i < chart.length; i++){
    const n = chart[i];
    n._i = i;
    (noteIdx.lanes[n.lane] || (noteIdx.lanes[n.lane] = [])).push(n);
    if (i && !((n.sp ?? n.time) >= (chart[i - 1].sp ?? chart[i - 1].time))) mono = false;
    if (n.state !== "pending"){
      noteIdx.maxLeft = i;
      if (n.state === "holding") noteIdx.hold.push(n);
    }
  }
  noteIdx.spMono = mono;
  noteIdx.r = 0; noteIdx.rJ = NaN; noteIdx.rP = NaN; noteIdx.rTs = -Infinity;
  return noteIdx;
}
/* call whenever a note leaves "pending" */
function noteLeftPending(n){
  const ix = noteIndexFor();
  if (n._i > ix.maxLeft) ix.maxLeft = n._i;
  if (n.state === "holding"){
    const h = ix.hold;
    let k = h.length;
    while (k > 0 && h[k - 1]._i > n._i) k--;
    h.splice(k, 0, n);
  }
}
/* drop notes that are no longer held */
function noteHoldList(){
  const h = noteIndexFor().hold;
  let w = 0;
  for (let r = 0; r < h.length; r++) if (h[r].state === "holding") h[w++] = h[r];
  h.length = w;
  return h;
}
function noteHead(){
  const ix = noteIndexFor();
  while (ix.head < chart.length && chart[ix.head].state !== "pending") ix.head++;
  return ix.head;
}
/* notes left to play at the end of the chart (performance HUD) */
function notesLeftAtEnd(){ return chart.length - 1 - noteIndexFor().maxLeft; }
/* any note still pending or held */
function notesStillLive(){ return noteHead() < chart.length || noteHoldList().length > 0; }
/* first note that can still be drawn: done notes and missed notes that
   fell below the screen stay hidden while the clock moves forward and
   the lane geometry is unchanged */
function noteDrawStart(ts, judgeY, pxPerSec){
  const ix = noteIndexFor();
  if (judgeY !== ix.rJ || pxPerSec !== ix.rP || !(ts >= ix.rTs)){ ix.r = 0; ix.rJ = judgeY; ix.rP = pxPerSec; }
  ix.rTs = ts;
  while (ix.r < chart.length){
    const n = chart[ix.r];
    if (n.state === "done"){ ix.r++; continue; }
    if (n.state === "broken"){
      const tailY = n.dur ? judgeY - ((n.sq ?? n.time + n.dur) - ts) * pxPerSec
                          : judgeY - ((n.sp ?? n.time) - ts) * pxPerSec;
      if (tailY > judgeY + 30){ ix.r++; continue; }
    }
    break;
  }
  return ix.r;
}
function pressLane(lane, ts){
  laneDown[lane] = true;
  if (state !== "playing") return;
  if (beatTest){ beatTestTap(ts); return; }
  /* autoplay already plays and judges every note: a manual press would
     sound the same keysound a second time (heard as an echo) */
  if (settings.autoPlay) return;
  const t = eventJudgeTime(ts);
  let best = null, bestAbs = Infinity;
  let nextInLane = null;
  /* T01: only this lane's notes, from its first pending note. The best
     note is the pending one nearest in time up to the BAD window ahead
     (first one wins a tie, as in chart order); the lane's next note
     past the window is kept for an empty press, but only if no note of
     any lane more than 2 s ahead comes before it (the old full-chart
     scan stopped there). */
  const ix = noteIndexFor(), L = ix.lanes[lane] || [];
  let k = ix.laneHead[lane] || 0;
  while (k < L.length && L[k].state !== "pending") k++;
  ix.laneHead[lane] = k;
  for (; k < L.length; k++){ perfScan.input++;
    const n = L[k];
    if (n.time - t > JW.BAD){
      if (n.state !== "pending") continue;
      const prev = n._i > 0 ? chart[n._i - 1] : null;
      if (!(n.time - t > 2 && prev && prev.time - t > 2)) nextInLane = n;
      break;
    }
    if (n.state !== "pending") continue;
    const dt = Math.abs(n.time - t);
    if (dt < bestAbs){ bestAbs = dt; best = n; }
  }
  if (!best || bestAbs > JW.BAD){
    /* out-of-window press: tell how far off it was (no judgement change),
       so "I press with the music and it's always MISS" can be diagnosed */
    noteOutOfWindow(lane, t, nextInLane);
    /* O2Jam behaviour: an empty press still sounds the lane's next keysound (no judgement) */
    if (runKeyTiming !== "chart" &&
        nextInLane && nextInLane.sampleId != null && hasKeysounds(activeEntry()))
      playLaneSound(lane, nextInLane, true);
    return;
  }
  const kind = bestAbs <= JW.COOL ? "COOL" : bestAbs <= JW.GOOD ? "GOOD" : "BAD";
  if ((hasKeysounds(activeEntry())) && best.sampleId != null && !best.keyScheduled){
    if (runKeyTiming === "chart"){
      /* pressed before the scheduler reached this note (large offsets):
         still sound it on the chart time, never at the press */
      best.keyScheduled = true;
      best.keyHandle = playSample(best.sampleId, Math.max(ctxAt(best.time), actx.currentTime),
                                  best.vol, best.pan, true, "chart-early") || null;
    } else playLaneSound(lane, best, false);
  }
  best.state = best.dur > 0 ? "holding" : "done";
  noteLeftPending(best);
  const dtSigned = (t - best.time) / playRate;                /* + = pressed late */
  stats.errs.push({ dt: dtSigned, k: kind });
  if (noteLog) noteLog.push([best._i, kind[0], Math.round(dtSigned * 1000), 0]);
  applyJudge(kind, lane, dtSigned);
}
function releaseLane(lane, ts){
  laneDown[lane] = false;
  if (state !== "playing") return;
  if (settings.autoPlay) return; /* autoplay holds its own long notes */
  const t = eventJudgeTime(ts);
  /* T01: held notes only (chart order), not the whole chart */
  for (const n of noteHoldList().slice()){ perfScan.input++;
    if (n.lane === lane && n.state === "holding"){
      const done = t >= n.time + n.dur - 0.13 * playRate;
      n.state = done ? "done" : "broken"; /* grey body keeps falling */
      if (noteLog) noteLog.push([n._i, done ? "C" : "M", null, 1]);
      applyJudge(done ? "COOL" : "MISS", lane);
    }
  }
}
function updateNotes(){
  if (state !== "playing") return;
  const t = judgeTime();
  if (practice && songTime() > practice.end){ practiceRound(false); return; }   /* next round */
  const rawT = actx ? (actx.currentTime - startAt) * playRate : t; /* schedule-clock position */
  /* T01: same checks as the old whole-chart loop, in the same chart
     order, but only over (1) long notes still held from before the first
     pending note and (2) the notes from the first pending note up to the
     first one nothing can happen to yet (not due for keysound
     pre-scheduling, autoplay or a miss; later notes are later still). */
  const head = noteHead();
  for (const n of noteHoldList()){
    if (n._i >= head) break;
    perfScan.update++;
    if (n.state === "holding" && t >= n.time + n.dur){
      n.state = "done";
      if (noteLog && !settings.autoPlay) noteLog.push([n._i, laneDown[n.lane] ? "C" : "M", null, 1]);
      applyJudge((laneDown[n.lane] || settings.autoPlay) ? "COOL" : "MISS", n.lane);
      if (state !== "playing") return;
    }
  }
  for (let i = head; i < chart.length; i++){ perfScan.update++;
    const n = chart[i];
    if (!(rawT >= n.time - 0.25) && !(t >= n.time)) break;
    /* Autoplay keysounds are pre-scheduled at startAt+note.time, exactly
       like BGM events, so they are heard in sync with the music despite
       output latency; triggering them at judgement time would make them
       one latency late. (Manual presses can't be pre-scheduled.) */
    if ((settings.autoPlay || runKeyTiming === "chart") && n.state === "pending" && !n.keyScheduled &&
        rawT >= n.time - 0.25 &&
        (hasKeysounds(activeEntry())) && n.sampleId != null){
      n.keyScheduled = true;
      n.keyHandle = playSample(n.sampleId, Math.max(ctxAt(n.time), actx.currentTime),
                               n.vol, n.pan, true, settings.autoPlay ? "autoplay" : "chart") || null;
    }
    if (settings.autoPlay && n.state === "pending" && t >= n.time){
      if (!n.keyScheduled && (hasKeysounds(activeEntry())) && n.sampleId != null)
        playSample(n.sampleId, actx.currentTime, n.vol, n.pan, true, "autoplay");
      n.state = n.dur > 0 ? "holding" : "done";
      noteLeftPending(n);
      autoBeamUntil[n.lane] = performance.now() + 150;
      applyJudge("COOL", n.lane);
      if (state !== "playing") return;
    } else if (n.state === "pending" && t - n.time > JW.BAD){
      n.state = n.dur > 0 ? "broken" : "done";
      noteLeftPending(n);
      /* 對齊譜面 mode: the keysound was pre-scheduled with the music; a
         missed note cuts it so a miss is still audible */
      if (n.keyHandle){ fadeKeysound(n.keyHandle); n.keyHandle = null; }
      lastMissSongTime = songTime();
      laneMissedAt[n.lane] = n.time;
      if (noteLog) noteLog.push([n._i, "M", null, 0]);
      applyJudge("MISS", n.lane);
      if (state !== "playing") return;
    } else if (n.state === "holding" && t >= n.time + n.dur){
      n.state = "done";
      if (noteLog && !settings.autoPlay) noteLog.push([n._i, laneDown[n.lane] ? "C" : "M", null, 1]);
      applyJudge((laneDown[n.lane] || settings.autoPlay) ? "COOL" : "MISS", n.lane);
      if (state !== "playing") return;
    }
  }
  if (songTime() > duration + 1.2) finishGame(false);
  else if (settings.endAfterLastNote !== false && !endFade && chart.length){
    /* outro with no notes left: fade the music out and go to the result */
    const last = lastNoteEnd;
    if (songTime() > last + 2.0 && duration - last > 4 && !notesStillLive()){
      endFade = true;
      const t0 = actx.currentTime;
      for (const gn of [bgmGain, keyGain]) if (gn){
        try{ gn.gain.cancelScheduledValues(t0); gn.gain.setValueAtTime(gn.gain.value, t0); gn.gain.linearRampToValueAtTime(0, t0 + 1.2); }catch(e){}
      }
      setTimeout(() => { if (state === "playing" && endFade) finishGame(false); }, 1250);
    }
  }
}


/* ---- result: whole-song hit-error distribution ---- */
function renderErrorSummary(errs, outErrs){
  const box = $("resultErr");
  outErrs = outErrs || [];
  if (settings.autoPlay || (errs.length < 5 && outErrs.length < 3)){ box.hidden = true; return; }
  if (errs.length < 5){
    box.hidden = false;
    const c = $("errHist"); c.getContext("2d").clearRect(0, 0, c.width, c.height);
    const e = outErrs.filter(v => v < 0).length, l = outErrs.length - e;
    const avg = Math.round(outErrs.reduce((a, b) => a + b, 0) / outErrs.length * 1000);
    $("errText").textContent = "幾乎沒有落在判定範圍內的按鍵。判定外的按鍵 " + outErrs.length + " 次：太早 " + e + "／太晚 " + l +
      "，平均 " + (avg > 0 ? "+" : "") + avg + " ms。";
    return;
  }
  box.hidden = false;
  const n = errs.length;
  let sum = 0; for (const e of errs) sum += e.dt;
  const mean = sum / n;
  let v = 0; for (const e of errs) v += (e.dt - mean) ** 2;
  const sd = Math.sqrt(v / n);
  const fast = errs.filter(e => e.dt < -JW.COOL).length, slow = errs.filter(e => e.dt > JW.COOL).length;
  const c = $("errHist"), x = c.getContext("2d");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = c.clientWidth || 480, chh = 92;
  c.width = Math.round(cw * dpr); c.height = Math.round(chh * dpr);
  x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, cw, chh);
  const win = JW.BAD, bins = 41, counts = new Array(bins).fill(0);
  for (const e of errs){
    const b = Math.round((Math.max(-1, Math.min(1, e.dt / win)) + 1) / 2 * (bins - 1));
    counts[b]++;
  }
  const maxC = Math.max(1, ...counts), pad = 10, bw = (cw - pad * 2) / bins, base = chh - 20;
  const px = s => pad + (s / win + 1) / 2 * (cw - pad * 2);
  x.fillStyle = "rgba(255,176,77,.14)"; x.fillRect(pad, 6, cw - pad * 2, base - 6);
  x.fillStyle = "rgba(94,224,138,.16)"; x.fillRect(px(-JW.GOOD), 6, px(JW.GOOD) - px(-JW.GOOD), base - 6);
  x.fillStyle = "rgba(94,231,245,.18)"; x.fillRect(px(-JW.COOL), 6, px(JW.COOL) - px(-JW.COOL), base - 6);
  for (let i = 0; i < bins; i++){
    if (!counts[i]) continue;
    const s = ((i / (bins - 1)) * 2 - 1) * win, a = Math.abs(s);
    x.fillStyle = a <= JW.COOL ? "#5ee7f5" : a <= JW.GOOD ? "#5ee08a" : "#ffb04d";
    const h = (base - 10) * counts[i] / maxC;
    x.fillRect(pad + i * bw + 1, base - h, Math.max(1, bw - 2), h);
  }
  x.fillStyle = "#fff"; x.fillRect(Math.round(px(0)) - 1, 4, 2, base - 2);
  const mx = px(Math.max(-win, Math.min(win, mean)));
  x.fillStyle = "#ffd23f";
  x.beginPath(); x.moveTo(mx, base + 2); x.lineTo(mx - 5, base + 10); x.lineTo(mx + 5, base + 10); x.closePath(); x.fill();
  x.font = "700 11px 'Noto Sans TC', sans-serif"; x.textBaseline = "alphabetic";
  x.fillStyle = "#5fc8ff"; x.textAlign = "left";  x.fillText("◀ FAST（早）", pad, chh - 3);
  x.fillStyle = "#ff9d4d"; x.textAlign = "right"; x.fillText("SLOW（晚）▶", cw - pad, chh - 3);
  const m = Math.round(mean * 1000);
  const lean = Math.abs(m) < 6 ? "大致準時" : m > 0 ? "整體偏晚" : "整體偏早";
  let tip = "";
  if (Math.abs(m) >= 15)
    tip = "　建議：「判定偏移校正」往" + (m > 0 ? "負" : "正") + "的方向調約 " + (Math.round(Math.abs(m) / 5) * 5) + " ms";
  let outTxt = "";
  if (outErrs.length){
    const oe = outErrs.filter(v => v < 0).length, ol = outErrs.length - oe;
    const oavg = Math.round(outErrs.reduce((a, b) => a + b, 0) / outErrs.length * 1000);
    outTxt = "　判定外按鍵 " + outErrs.length + " 次（太早 " + oe + "／太晚 " + ol + "，平均 " + (oavg > 0 ? "+" : "") + oavg + " ms）";
  }
  $("errText").textContent = "平均誤差 " + (m > 0 ? "+" : "") + m + " ms（" + lean + "）· 穩定度 ±" +
    Math.round(sd * 1000) + " ms · FAST " + fast + "／SLOW " + slow + "（" + n + " 次擊中）" + tip + outTxt;
}
