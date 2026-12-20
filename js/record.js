"use strict";
/* ---------------- recording (canvas + BGM/keysound mix) ----------------
   For rhythm-offset analysis: the file name and the on-canvas overlay
   carry speed / music offset / judge offset / output latency, and an
   optional white flash + beep marks the start for alignment. */
let recState = null; /* { recorder, chunks, startedAt, title, diffLabel, mime, videoTrack } */
let recFlashUntil = 0, recTimer = null;
const recSupported = () => typeof MediaRecorder !== "undefined" &&
  typeof canvas.captureStream === "function";
const fmtRecTime = ms => {
  const s = Math.floor(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" +
         String(s % 60).padStart(2, "0");
};
function syncRecUI(){
  const on = !!recState;
  const btn = $("recBtn");
  btn.textContent = on ? "■" : "⏺";
  btn.classList.toggle("recording", on);
  btn.setAttribute("aria-label", on ? "停止錄影（F8）" : "開始錄影（F8）");
  const label = on ? "■ 停止錄影並下載（F8）" : "⏺ 開始錄影（F8）";
  $("menuRecBtn").textContent = label;
  $("panelRecBtn").textContent = label;
  $("recHud").classList.toggle("show", on);
  if (on) $("recHudText").textContent =
    "錄影中 " + fmtRecTime(performance.now() - recState.startedAt);
}
function recFileName(meta, ext){
  const clean = s => String(s || "").replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 40) || "未選曲";
  const d = new Date();
  const stamp = d.getFullYear() +
    String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") +
    "-" + String(d.getHours()).padStart(2, "0") + String(d.getMinutes()).padStart(2, "0") +
    String(d.getSeconds()).padStart(2, "0");
  const off = settings.musicOffsetMs;
  return "O2Jam_" + clean(meta.title) + "_" + clean(meta.diffLabel) + "_" +
    settings.speed.toFixed(1) + "x_音樂偏移" + (off > 0 ? "+" : "") + off + "ms_" +
    stamp + "." + ext;
}
function startRecording(){
  if (recState) return true;
  if (!recSupported()){
    showToast("此瀏覽器不支援錄影（MediaRecorder）");
    $("recInfo").textContent =
      "✕ 此瀏覽器不支援錄影（MediaRecorder / canvas.captureStream），請改用 Chrome / Edge / Safari 新版。";
    return false;
  }
  ensureAudio();
  if (actx.state === "suspended") actx.resume();
  measureAudioLatency();
  const mime = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus",
                "video/webm", "video/mp4"]
    .find(m => { try{ return MediaRecorder.isTypeSupported(m); }catch(e){ return false; } }) || "";
  /* encode at most 1920 px wide: a 2.6K live encode competes with the game for CPU */
  let mirror = null, videoStream;
  const REC_MAX_W = 1920;
  if (canvas.width > REC_MAX_W){
    const mc = document.createElement("canvas");
    mc.width = REC_MAX_W & ~1;
    mc.height = Math.round(canvas.height * REC_MAX_W / canvas.width) & ~1;
    mirror = { cvs: mc, ctx: mc.getContext("2d") };
    videoStream = mc.captureStream(60);
  } else videoStream = canvas.captureStream(60);
  const tracks = [...videoStream.getVideoTracks()];
  if (recDest) tracks.push(...recDest.stream.getAudioTracks());
  let recorder;
  try{
    recorder = new MediaRecorder(new MediaStream(tracks), {
      mimeType: mime || undefined,
      videoBitsPerSecond: 8_000_000,
      audioBitsPerSecond: 192_000
    });
  }catch(e){
    /* the capture track would otherwise keep running */
    for (const t of videoStream.getVideoTracks()){ try{ t.stop(); }catch(_){} }
    showToast("錄影啟動失敗：" + e.message);
    return false;
  }
  const entry = selEntry(), ch = selChart();
  const meta = {
    title: songTitle || (entry && songDisplayTitle(entry)) || "未選曲",
    diffLabel: (chartData && chartData.label) || (ch && ch.label) ||
               DIFFS[settings.diff].name
  };
  const chunks = [];
  const thisRec = { recorder, chunks, startedAt: performance.now(), meta, mirror,
                    mime: recorder.mimeType || mime,
                    videoTrack: videoStream.getVideoTracks()[0] || null,
                    hasAudio: tracks.some(t => t.kind === "audio") };
  recorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.onerror = e => {
    showToast("錄影中斷：" + ((e && e.error && e.error.message) || "錄影器錯誤"));
    if (recState === thisRec) stopRecording();
  };
  recorder.onstop = () => {
    if (thisRec.videoTrack) thisRec.videoTrack.stop();
    /* the recorder stopped by itself (error, track ended): the UI must not
       keep showing 錄影中 */
    if (recState === thisRec){ recState = null; clearInterval(recTimer); recTimer = null; syncRecUI(); }
    const type = thisRec.mime || "video/webm";
    const blob = new Blob(chunks, { type });
    const ext = type.includes("mp4") ? "mp4" : "webm";
    const name = recFileName(meta, ext);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    $("recInfo").textContent = "✓ 錄影完成：" + name + "（" +
      (blob.size / 1048576).toFixed(1) + " MB，" + ext +
      (thisRec.hasAudio ? "，含 BGM+keysound 音訊" : "，無音訊軌") + "）已下載。";
    showToast("錄影已下載：" + name);
  };
  recorder.start(1000);
  recState = thisRec;
  recHudSecond = -1;
  if (settings.recMarker){
    recFlashUntil = performance.now() + 140;
    try{ /* alignment beep: heard and recorded, ~60 ms */
      const o = actx.createOscillator(), gn = actx.createGain();
      o.type = "sine"; o.frequency.value = 880;
      const t0 = actx.currentTime + 0.05;
      gn.gain.setValueAtTime(0, t0);
      gn.gain.linearRampToValueAtTime(0.25, t0 + 0.01);
      gn.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.09);
      o.connect(gn); gn.connect(master);
      o.start(t0); o.stop(t0 + 0.12);
    }catch(e){}
  }
  clearInterval(recTimer);
  recTimer = setInterval(syncRecUI, 250);
  syncRecUI();
  showToast("● 錄影中（F8 停止並下載）");
  return true;
}
function stopRecording(){
  if (!recState) return;
  const r = recState;
  recState = null;
  clearInterval(recTimer); recTimer = null;
  syncRecUI();
  try{ r.recorder.stop(); }catch(e){}
}
function toggleRecording(){ recState ? stopRecording() : startRecording(); }
/* drawn into the canvas itself, so it lands in the video (DOM HUD doesn't) */
function drawRecOverlay(now){
  if (!recState) return;
  const sec = Math.floor((now - recState.startedAt) / 1000);
  if (sec !== recHudSecond){
    recHudSecond = sec;
    $("recHudText").textContent = "錄影中 " + fmtRecTime(now - recState.startedAt);
  }
  const W = layout.wCss;
  if (settings.recOverlay){
    const off = settings.musicOffsetMs, joff = settings.offsetMs;
    const lines = [
      "● REC " + fmtRecTime(now - recState.startedAt),
      recState.meta.title + " · " + recState.meta.diffLabel,
      "速度 ×" + settings.speed.toFixed(1) +
        "  音樂偏移 " + (off > 0 ? "+" : "") + off + "ms" +
        "  判定偏移 " + (joff > 0 ? "+" : "") + joff + "ms",
      "outputLatency " + Math.round(audioLatency * 1000) + "ms" +
        ((state === "playing" || state === "paused")
          ? "  歌曲時間 " + songTime().toFixed(2) + "s" : "")
    ];
    const fs = Math.max(11, Math.min(14, W * 0.016));
    g.font = "700 " + fs + "px ui-monospace, Menlo, Consolas, 'Noto Sans TC', monospace";
    const bw = Math.max(...lines.map(l => g.measureText(l).width)) + 20;
    const bh = lines.length * (fs + 5) + 12;
    const bx = W - bw - 10, by = 86; /* below the DOM HUD buttons */
    g.fillStyle = "rgba(2,12,20,.72)";
    g.beginPath();
    g.roundRect(bx, by, bw, bh, 10);
    g.fill();
    g.strokeStyle = "rgba(255,120,110,.65)";
    g.lineWidth = 1.2;
    g.stroke();
    g.textAlign = "left"; g.textBaseline = "top";
    lines.forEach((l, i) => {
      g.fillStyle = i === 0 ? "#ff8a80" : "#ffffff";
      g.fillText(l, bx + 10, by + 7 + i * (fs + 5));
    });
  }
  if (now < recFlashUntil){
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, W, layout.h);
  }
}

