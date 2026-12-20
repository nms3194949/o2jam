"use strict";
/* ---------------- Developer Performance HUD + report export ----------------
   Off by default. When on, every rendered frame of an actual run (state
   "playing", tab visible) is sampled into bounded typed arrays; paused /
   loading / background time is counted separately and never mixed into
   FPS. The HUD text refreshes 4×/s, the frame-time graph shows the last
   ~30 s. Reports (JSON summary + CSV per-frame series) contain no file
   paths and no audio — only timings, counts and settings.
   Definitions used in the report:
     fps           = frames / playing seconds (rAF intervals)
     1% low fps    = 1000 / mean of the slowest 1% frame intervals
     frame ms      = rAF interval; gameplay/render ms = JS time measured with
                     performance.now() around updateNotes() / draw() (not GPU)
     lateAudio     = scheduled BGM/autoplay events whose target time had
                     already passed when the scheduler ran (and by how much)
     inputLag      = handler run time − event.timeStamp
     clockDrift    = smoothed play clock − raw AudioContext song clock */
const PERF_MAX = 400000;            /* ~28 min at 240 Hz; stops recording after that */
const PERF_COLS = ["t", "frameMs", "updateMs", "drawMs", "scanUpdate", "scanDraw", "driftMs", "notesLeft"];
const perf = {
  on: false, running: false, n: 0, cols: null,
  lastNow: 0, startedAt: 0, lastHud: 0,
  pausedFrames: 0, hiddenFrames: 0, otherFrames: 0,
  lateAudio: [], inputLag: [], longTasks: [], scanInput: 0,
  meta: null, observer: null, gfx: null
};
function perfAlloc(){
  perf.cols = PERF_COLS.map(() => new Float32Array(PERF_MAX));
  perf.n = 0;
}
function perfReset(){
  if (!perf.cols) perfAlloc();
  perf.n = 0; perf.lastNow = 0; perf.startedAt = performance.now();
  perf.pausedFrames = perf.hiddenFrames = perf.otherFrames = 0;
  perf.lateAudio = []; perf.inputLag = []; perf.longTasks = []; perf.scanInput = 0;
  perf.meta = null;
}
function perfSetEnabled(on){
  perf.on = !!on;
  const hud = $("perfHud");
  if (hud) hud.hidden = !perf.on;
  if (perf.on){
    if (!perf.cols) perfReset();
    if (!perf.observer && "PerformanceObserver" in window){
      try{
        perf.observer = new PerformanceObserver(list => {
          if (!perf.on) return;
          for (const e of list.getEntries())
            if (perf.longTasks.length < 5000) perf.longTasks.push({ at: e.startTime, ms: e.duration, playing: state === "playing" });
        });
        perf.observer.observe({ type: "longtask", buffered: false });
      }catch(e){ perf.observer = null; perf.longTaskUnsupported = true; }
    }
  }
}
/* called from gameplay hooks */
function perfNoteInputLag(lagSec){
  if (!perf.on || state !== "playing" || !isFinite(lagSec)) return;
  if (perf.inputLag.length < 100000) perf.inputLag.push(lagSec * 1000);
}
function perfNoteLateAudio(lateSec){
  if (!perf.on || state !== "playing") return;
  if (perf.lateAudio.length < 100000) perf.lateAudio.push(lateSec * 1000);
}
function perfRunStarted(){
  if (!perf.on) return;
  perfReset();
  perf.meta = perfMeta();
}
function perfFrame(now, updMs, drawMs){
  const prev = perf.lastNow; perf.lastNow = now;
  if (document.visibilityState !== "visible"){ perf.hiddenFrames++; return; }
  if (state === "paused"){ perf.pausedFrames++; perfHudTick(now); return; }
  if (state !== "playing"){ perf.otherFrames++; perfHudTick(now); return; }
  perf.scanInput += perfScan.input; perfScan.input = 0;
  if (!prev || now - prev > 1000 || perf.n >= PERF_MAX){ perfHudTick(now); return; }
  const i = perf.n++, c = perf.cols;
  c[0][i] = (now - perf.startedAt) / 1000;
  c[1][i] = now - prev;
  c[2][i] = updMs;
  c[3][i] = drawMs;
  c[4][i] = perfScan.update;
  c[5][i] = perfScan.draw;
  c[6][i] = typeof rawSongTime === "function" ? (songTime() - rawSongTime()) * 1000 : 0;
  c[7][i] = notesLeftAtEnd();   /* T01: pending notes after the last resolved one */
  perfHudTick(now);
}
/* ---------- statistics ---------- */
function pct(sorted, p){
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p / 100 * (sorted.length - 1))));
  return +sorted[i].toFixed(3);
}
function seriesStats(arr){
  if (!arr || !arr.length) return { n: 0, avg: null, p50: null, p95: null, p99: null, max: null };
  const s = Array.from(arr).sort((a, b) => a - b);
  let sum = 0; for (const v of s) sum += v;
  return { n: s.length, avg: +(sum / s.length).toFixed(3), p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), max: +s[s.length - 1].toFixed(3) };
}
function perfSummary(fromIdx){
  const n = perf.n, from = Math.max(0, fromIdx || 0);
  const c = perf.cols, sl = k => c ? c[k].subarray(from, n) : new Float32Array(0);
  const frames = sl(1);
  let total = 0; for (const v of frames) total += v;
  const sorted = Array.from(frames).sort((a, b) => b - a);
  const worst = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.01)));
  let ws = 0; for (const v of worst) ws += v;
  const scanU = sl(4), scanD = sl(5);
  let su = 0, sd = 0; for (let i = 0; i < scanU.length; i++){ su += scanU[i]; sd += scanD[i]; }
  return {
    frames: frames.length,
    playingSec: +(total / 1000).toFixed(2),
    fps: frames.length && total ? +(frames.length * 1000 / total).toFixed(2) : null,
    onePercentLowFps: worst.length && ws ? +(1000 / (ws / worst.length)).toFixed(2) : null,
    frameMs: seriesStats(frames),
    over16_7ms: frames.filter(v => v > 16.7).length,
    over33ms: frames.filter(v => v > 33.3).length,
    updateMs: seriesStats(sl(2)),
    renderMs: seriesStats(sl(3)),
    scannedNotesPerFrame: { update: frames.length ? +(su / frames.length).toFixed(1) : null,
                            draw: frames.length ? +(sd / frames.length).toFixed(1) : null,
                            inputTotal: perf.scanInput },
    clockDriftMs: seriesStats(sl(6).map(Math.abs)),
    lateAudioEvents: { count: perf.lateAudio.length, ...seriesStats(perf.lateAudio) },
    inputLagMs: seriesStats(perf.inputLag),
    longTasks: perf.longTaskUnsupported || !("PerformanceObserver" in window) ? "unavailable"
      : { count: perf.longTasks.filter(t => t.playing).length,
          ...seriesStats(perf.longTasks.filter(t => t.playing).map(t => t.ms)) },
    pausedFrames: perf.pausedFrames, hiddenFrames: perf.hiddenFrames, otherFrames: perf.otherFrames,
    recordingTruncated: n >= PERF_MAX
  };
}
function assetVersion(){
  const s = document.querySelector('script[src*="js/core.js"]');
  const m = s && s.getAttribute("src").match(/v=([^&]+)/);
  return m ? m[1] : "";
}
function perfMeta(){
  const ent = typeof playEntry !== "undefined" && playEntry ? playEntry : selEntry && selEntry();
  const ch = typeof chartData !== "undefined" && chartData ? chartData : null;
  return {
    startedAt: new Date().toISOString(),
    chart: ent ? {
      format: ent.kind || null,
      keys: ch ? chartKeyMode(ent, ch) : null,
      label: ch ? ch.label || null : null,
      notes: chart ? chart.length : null,
      durationSec: duration ? +duration.toFixed(1) : null,
      bpm: ch && ch.bpm ? ch.bpm : (ent.bpm || null),
      keysoundSamples: ent.samples ? ent.samples.size : 0
    } : null,
    settings: {
      speed: settings.speed, keyTiming: typeof runKeyTiming !== "undefined" ? runKeyTiming : settings.keyTiming,
      autoPlay: !!settings.autoPlay, judgeMode: settings.judgeMode, ringLane: settings.ringLane, ringVis: settings.ringVis,
      musicOffsetMs: settings.musicOffsetMs, offsetMs: settings.offsetMs,
      bgSource: settings.bgSource, bgStyle: settings.bgStyle,
      errorBar: settings.errorBar !== false, timingDisp: settings.timingDisp,
      recording: !!recState, bgaActive: !!(bgaState && !bgaState.failed),
      audioCacheMB: settings.audioCacheMB
    }
  };
}
function perfEnvironment(){
  const nav = navigator;
  return {
    userAgent: nav.userAgent,
    platform: (nav.userAgentData && nav.userAgentData.platform) || nav.platform || "",
    hardwareConcurrency: nav.hardwareConcurrency || null,
    deviceMemoryGB: nav.deviceMemory || "unavailable",
    dpr: window.devicePixelRatio || 1,
    viewport: [window.innerWidth, window.innerHeight],
    canvas: [canvas.width, canvas.height],
    audio: actx ? { sampleRate: actx.sampleRate,
                    baseLatencyMs: actx.baseLatency != null ? +(actx.baseLatency * 1000).toFixed(1) : "unavailable",
                    outputLatencyMs: actx.outputLatency != null ? +(actx.outputLatency * 1000).toFixed(1) : "unavailable",
                    compensatedLatencyMs: +(audioLatency * 1000).toFixed(1) } : "unavailable",
    jsHeap: performance.memory ? { usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1),
                                   limitMB: +(performance.memory.jsHeapSizeLimit / 1048576).toFixed(1) } : "unavailable"
  };
}
function perfWarnings(sum){
  const w = [];
  if (!sum.frames) w.push("沒有遊玩中的取樣（請在 HUD 開啟時玩一首）");
  if (sum.frameMs.p95 != null && sum.frameMs.p95 > 18) w.push("P95 frame time 超過 18 ms：有明顯掉幀");
  if (sum.lateAudioEvents.count) w.push("有 " + sum.lateAudioEvents.count + " 個音訊事件排程時已過期（主執行緒卡頓）");
  if (sum.longTasks && sum.longTasks.count) w.push("遊玩中有 " + sum.longTasks.count + " 個長任務（>50 ms）");
  if (sum.recordingTruncated) w.push("取樣已達上限，之後的幀沒有記錄");
  if (audioCacheStats.bytes > audioBudgetBytes()) w.push("目前的歌本身就超過音訊快取上限");
  return w;
}
function perfReport(){
  if (typeof measureAudioCache === "function") measureAudioCache();
  const summary = perfSummary(0);
  return {
    schemaVersion: 1,
    app: "MOMO O2Jam remake",
    build: { assetVersion: assetVersion() },
    generatedAt: new Date().toISOString(),
    environment: perfEnvironment(),
    run: perf.meta,
    summary,
    audio: { cacheBytes: audioCacheStats.bytes, cacheBuffers: audioCacheStats.buffers,
             cacheBudgetBytes: audioBudgetBytes(), evictions: audioCacheStats.evictions,
             liveSources: typeof liveSources !== "undefined" ? liveSources.size : null },
    definitions: {
      fps: "frames / playing seconds", onePercentLowFps: "1000 / mean of slowest 1% frame intervals",
      frameMs: "requestAnimationFrame interval", updateMs: "JS time in updateNotes()", renderMs: "JS time in draw() (not GPU)",
      lateAudioEvents: "scheduler events whose target time had passed", inputLagMs: "handler time - event.timeStamp",
      clockDriftMs: "|smoothed play clock - raw audio song clock|"
    },
    warnings: perfWarnings(summary)
  };
}
function perfCsv(){
  const rows = [PERF_COLS.join(",")];
  const c = perf.cols;
  for (let i = 0; i < perf.n; i++){
    rows.push(PERF_COLS.map((_, k) => {
      const v = c[k][i];
      return k >= 4 && k !== 6 ? String(Math.round(v)) : v.toFixed(3);
    }).join(","));
  }
  return rows.join("\n");
}
function perfFileStem(){
  const d = new Date(), z = n => String(n).padStart(2, "0");
  const t = d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + "-" + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds());
  return "o2jam-perf-" + t;
}
function downloadText(name, text, type){
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function perfExportJson(){ downloadText(perfFileStem() + ".json", JSON.stringify(perfReport(), null, 2), "application/json"); }
function perfExportCsv(){ downloadText(perfFileStem() + ".csv", perfCsv(), "text/csv"); }
function perfRunFinished(){
  if (!perf.on || !settings.perfAutoReport || !perf.n) return;
  perfExportJson();
  showToast("已匯出效能報告（JSON）");
}
/* ---------- HUD ---------- */
function perfHudTick(now){
  if (now - perf.lastHud < 250) return;
  perf.lastHud = now;
  const el = $("perfHudText"); if (!el) return;
  const from = Math.max(0, perf.n - 600);          /* last ~5-10 s for the live numbers */
  /* live numbers only: a full-run perfSummary(0) here copied + sorted
     every frame of the run 4×/s and caused the stalls it measures */
  const s = perfSummary(from);
  if (typeof measureAudioCache === "function" && now - audioCacheStats.lastCheck > 2000) measureAudioCache();
  const f = v => v == null ? "—" : v.toFixed(1);
  const lat = actx ? Math.round((actx.outputLatency || 0) * 1000) + "/" + Math.round((actx.baseLatency || 0) * 1000) : "—";
  el.textContent =
    "狀態 " + state + (perf.n ? "　取樣 " + perf.n + " 幀" : "") + "\n" +
    "FPS " + f(s.fps) + "　1% Low " + f(s.onePercentLowFps) + "\n" +
    "Frame ms  P50 " + f(s.frameMs.p50) + "  P95 " + f(s.frameMs.p95) + "  max " + f(s.frameMs.max) + "\n" +
    "判定 " + f(s.updateMs.p95) + " ms　渲染 " + f(s.renderMs.p95) + " ms（P95）\n" +
    "掃描音符/幀  判定 " + (s.scannedNotesPerFrame.update ?? "—") + "  繪製 " + (s.scannedNotesPerFrame.draw ?? "—") + "\n" +
    "時鐘偏差 " + f(s.clockDriftMs.p95) + " ms　輸入延遲 " + f(seriesStats(perf.inputLag.slice(-500)).p95) + " ms\n" +
    "音訊延誤 " + perf.lateAudio.length + " 次　輸出/基礎延遲 " + lat + " ms\n" +
    "音訊快取 " + fmtMiB(audioCacheStats.bytes) + " / " + fmtMiB(audioBudgetBytes()) +
    (performance.memory ? "　JS heap " + Math.round(performance.memory.usedJSHeapSize / 1048576) + " MB" : "");
  perfDrawGraph();
}
function perfDrawGraph(){
  const cv = $("perfGraph"); if (!cv) return;
  const x = cv.getContext("2d"), W = cv.width, H = cv.height;
  x.clearRect(0, 0, W, H);
  x.fillStyle = "rgba(12,21,42,.9)"; x.fillRect(0, 0, W, H);
  const maxMs = 40, y = ms => H - Math.min(1, ms / maxMs) * H;
  x.strokeStyle = "rgba(170,178,191,.35)"; x.lineWidth = 1;
  for (const ms of [8.33, 16.67, 33.3]){ x.beginPath(); x.moveTo(0, y(ms) + .5); x.lineTo(W, y(ms) + .5); x.stroke(); }
  x.fillStyle = "#AAB2BF"; x.font = "9px sans-serif";
  x.fillText("8.3", 2, y(8.33) - 2); x.fillText("16.7", 2, y(16.67) - 2); x.fillText("33", 2, y(33.3) - 2);
  if (!perf.n) return;
  const c = perf.cols[1], tcol = perf.cols[0];
  const tEnd = tcol[perf.n - 1], tStart = tEnd - 30;
  x.strokeStyle = "#E9D18A"; x.lineWidth = 1.2; x.beginPath();
  let first = true;
  for (let i = Math.max(0, perf.n - 30 * 240); i < perf.n; i++){
    if (tcol[i] < tStart) continue;
    const px = (tcol[i] - tStart) / 30 * W, py = y(c[i]);
    if (first){ x.moveTo(px, py); first = false; } else x.lineTo(px, py);
  }
  x.stroke();
}

/* ---------------- 開頁耗時 ----------------
   Times from the moment the page started loading (performance.now() counts
   from navigation start). Marks come from bootMark() calls along the start-up
   path (index.html inline script, core.js, main.js, render.js, title
   normalisation, song folders, score index, cloud). The browser's own
   timings add when the HTML arrived and which files took longest; "快取"
   means the file came from the browser cache without downloading. Shown in
   設定 → 其他 → 開發者工具 and printed to the console a few seconds after
   load. Times and file names of this site only, nothing personal. */
function bootReportData(){
  const out = { marks: [], nav: null, files: [] };
  try{ out.marks = (window.BOOT && BOOT.marks || []).map(([n, t]) => ({ name: n, ms: Math.round(t) })); }catch(e){}
  try{
    const nv = performance.getEntriesByType("navigation")[0];
    if (nv) out.nav = { response: Math.round(nv.responseEnd), domReady: Math.round(nv.domContentLoadedEventEnd),
                        load: Math.round(nv.loadEventEnd), type: nv.type };
  }catch(e){}
  try{
    out.files = performance.getEntriesByType("resource")
      .filter(r => /^https?:/.test(r.name) && !/[?&]_=\d/.test(r.name))
      .map(r => {
        let name = r.name;
        try{ const u = new URL(r.name); name = (u.origin === location.origin ? "" : u.hostname) + u.pathname; }catch(e){}
        /* where it came from: Service Worker cache, browser cache, a quick
           "still the same?" check with the server (304), or a download */
        /* other sites (cloud library, score sync, fonts) report no sizes
           unless they allow it, so a 0 there says nothing about a cache;
           sw.js never answers for them except the Google font files */
        const same = r.name.startsWith(location.origin);
        const viaSw = r.workerStart > 0;
        const src = !same && r.transferSize === 0 && r.encodedBodySize === 0 ? "其他網站（大小不公開）"
                  : r.transferSize === 0 ? (viaSw ? "SW 快取" : r.encodedBodySize > 0 ? "瀏覽器快取" : "快取")
                  : r.encodedBodySize > 0 && r.transferSize < 1200 && r.transferSize < r.encodedBodySize ? "向伺服器確認"
                  : "下載";
        return { name, kb: Math.round((r.encodedBodySize || r.transferSize || 0) / 1024), src,
                 sent: r.transferSize || 0,
                 cached: r.transferSize === 0 && r.encodedBodySize > 0,
                 start: Math.round(r.startTime), end: Math.round(r.responseEnd), ms: Math.round(r.responseEnd - r.startTime) };
      })
      .sort((a, b) => b.ms - a.ms);
    const first = (out.marks.find(m => m.name === "第一個畫面已顯示") || {}).ms || Infinity;
    const before = out.files.filter(f => f.end <= first);
    out.sum = { files: out.files.length, downloadedKB: Math.round(out.files.reduce((a, f) => a + f.sent, 0) / 1024),
                beforeFirst: before.length, beforeFirstKB: Math.round(before.reduce((a, f) => a + f.sent, 0) / 1024),
                fromCache: out.files.filter(f => f.src.includes("快取")).length,
                other: out.files.filter(f => f.src.startsWith("其他網站")).length,
                checked: out.files.filter(f => f.src === "向伺服器確認").length };
    out.files = out.files.slice(0, 12);
  }catch(e){}
  try{
    out.sw = !("serviceWorker" in navigator) ? "瀏覽器不支援"
           : navigator.serviceWorker.controller ? "已接管（重整時從本機快取讀檔）"
           : "未接管（第一次開啟、剛更新、或強制重新整理 Ctrl+F5 時會略過）";
  }catch(e){}
  return out;
}
function bootReportText(){
  const d = bootReportData(), pad = (v, n) => String(v).padStart(n);
  const lines = ["開頁耗時（從開始載入網頁算起，單位毫秒）— 版本 " + (typeof APP_VERSION === "string" ? APP_VERSION : "?")];
  for (const m of d.marks) lines.push(pad(m.ms.toLocaleString(), 7) + "  " + m.name);
  if (d.nav) lines.push("網頁本身下載完 " + d.nav.response.toLocaleString() + "，DOMContentLoaded " +
    d.nav.domReady.toLocaleString() + "，全部載入（load）" + (d.nav.load ? d.nav.load.toLocaleString() : "未完成") +
    (d.nav.type ? "（" + d.nav.type + "）" : ""));
  if (d.sw) lines.push("Service Worker：" + d.sw);
  if (d.sum) lines.push("共 " + d.sum.files + " 個檔案，" + d.sum.fromCache + " 個來自快取、" + d.sum.checked +
    " 個向伺服器確認" + (d.sum.other ? "、" + d.sum.other + " 個其他網站" : "") + "，實際下載 " + d.sum.downloadedKB.toLocaleString() + " KB；第一個畫面前完成 " +
    d.sum.beforeFirst + " 個、下載 " + d.sum.beforeFirstKB.toLocaleString() + " KB");
  if (d.files.length){
    lines.push("花最久的檔案（大小、來源、花費時間、何時完成）：");
    for (const f of d.files)
      lines.push("  " + f.name + "  " + (f.kb ? f.kb.toLocaleString() + " KB" : "—") + "  " + f.src +
                 "  " + f.ms.toLocaleString() + " ms，第 " + f.end.toLocaleString() + " ms 完成");
  }
  return lines.join("\n");
}
function bootReportShow(){
  const pre = document.getElementById("bootReport");
  if (pre){ pre.textContent = bootReportText(); pre.hidden = false; }
}
window.addEventListener("load", () => {
  bootMark("瀏覽器載入完成（load）");
  setTimeout(() => { try{ console.info(bootReportText()); }catch(e){} }, 4000);
});
