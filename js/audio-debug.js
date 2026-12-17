"use strict";
/* ---------------- Audio Debug Mode ----------------
   1) Event log: every sample the engine starts (or fails to find) during a
      run, with scheduled time, the time the engine issued it, bus, sample
      id → resolved OJM sample, duration / rate / channels, volume, pan,
      trigger source and live voice count. Export as JSON or CSV.
   2) Offline render: the selected chart is mixed in an OfflineAudioContext
      with exactly the live voice graph (buildVoice), as Autoplay would play
      it — Background only, Keysounds only or Full mix — and saved as a
      16-bit WAV with peak / RMS / clipping statistics. No limiter, no
      master volume: the raw mix, for comparison with the original game. */
const audioDebug = { on: false, events: [], max: 200000 };

function audioDebugLog(id, sample, when, issuedAt, vol, pan, isKey, source, status){
  if (!audioDebug.on || audioDebug.events.length >= audioDebug.max) return;
  const b = sample && sample.buffer;
  audioDebug.events.push({
    n: audioDebug.events.length + 1,
    scheduled: +(when - startAt).toFixed(4),
    issued: +(issuedAt - startAt).toFixed(4),
    lead_ms: +((when - issuedAt) * 1000).toFixed(1),
    bus: isKey ? "key" : "bgm",
    sampleId: id,
    resolvedId: sample ? ([...activeEntry().samples.entries()].find(([, s]) => s === sample) || [null])[0] : null,
    name: sample ? sample.name || "" : "",
    dur: b ? +b.duration.toFixed(4) : null,
    rate: b ? b.sampleRate : null,
    ch: b ? b.numberOfChannels : null,
    vol: vol == null ? 1 : +vol.toFixed(4),
    pan: +(pan || 0).toFixed(4),
    playbackRate: 1,
    source: source || (isKey ? "key" : "bgm"),
    voices: liveSources.size,
    status
  });
}
function audioDebugReset(){ audioDebug.events = []; }
function audioDebugExport(kind){
  const ev = audioDebug.events;
  if (!ev.length){ showToast("沒有音訊事件（先勾選記錄，再玩一首）"); return; }
  const stem = "o2jam-audio-events-" + new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  if (kind === "csv"){
    const cols = Object.keys(ev[0]);
    const esc = v => v == null ? "" : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    downloadText(stem + ".csv", [cols.join(",")].concat(ev.map(e => cols.map(c => esc(e[c])).join(","))).join("\n"), "text/csv");
  } else {
    const missing = ev.filter(e => e.status === "missing").length;
    downloadText(stem + ".json", JSON.stringify({
      schemaVersion: 1, song: playEntry ? playEntry.title || playEntry.id : null,
      chart: chartData ? chartData.label || null : null,
      settings: { autoPlay: settings.autoPlay, keyTiming: runKeyTiming, musicOffsetMs: settings.musicOffsetMs,
                  volume: settings.volume, bgmVol: settings.bgmVol, keyVol: settings.keyVol },
      summary: { events: ev.length, missing, bgm: ev.filter(e => e.bus === "bgm").length, key: ev.filter(e => e.bus === "key").length },
      events: ev }, null, 1), "application/json");
  }
}

/* ---------- offline render ---------- */
/* 32-bit float WAV: the raw mix routinely exceeds 0 dBFS (WilliamTell HX
   peaks at +11 dB), so a 16-bit export would clip it and change the
   waveform being compared. Float keeps every sample exactly. */
function wavBlob(buf){
  const nCh = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate, bps = 4;
  const out = new DataView(new ArrayBuffer(44 + len * nCh * bps));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); out.setUint32(4, 36 + len * nCh * bps, true); w(8, "WAVE"); w(12, "fmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 3, true); out.setUint16(22, nCh, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * nCh * bps, true); out.setUint16(32, nCh * bps, true);
  out.setUint16(34, 32, true); w(36, "data"); out.setUint32(40, len * nCh * bps, true);
  const chans = []; for (let c = 0; c < nCh; c++) chans.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < nCh; c++){ out.setFloat32(o, chans[c][i], true); o += 4; }
  return new Blob([out], { type: "audio/wav" });
}
function mixStats(buf){
  let peak = 0, sum = 0, clip = 0, n = 0;
  for (let c = 0; c < buf.numberOfChannels; c++){
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++){ const a = Math.abs(d[i]); if (a > peak) peak = a; if (a >= 1) clip++; sum += d[i] * d[i]; n++; }
  }
  const rms = Math.sqrt(sum / Math.max(1, n));
  const db = v => v > 0 ? +(20 * Math.log10(v)).toFixed(2) : -Infinity;
  return { peak: +peak.toFixed(4), peakDb: db(peak), rms: +rms.toFixed(4), rmsDb: db(rms), clippedSamples: clip };
}
async function renderChartOffline(mode){
  const entry = selEntry(), ch = selChart();
  if (!entry || !ch){ showToast("請先在歌單選一首歌"); return null; }
  if (!hasKeysounds(entry)){ showToast("這首沒有 OJM／按鍵音資料，無法離線渲染"); return null; }
  ensureAudio();
  await ensureOjmLoaded(entry);
  await decodeSongSamples(entry, ch, { full: true, quiet: true });
  const sr = actx.sampleRate;
  const events = [];
  if (mode !== "keys") for (const e of ch.autoplay) events.push({ t: e.time, id: e.sampleId, vol: e.vol, pan: e.pan, bus: "bgm" });
  if (mode !== "bgm") for (const n of ch.notes) if (n.sampleId != null) events.push({ t: n.time, id: n.sampleId, vol: n.vol, pan: n.pan, bus: "key" });
  let end = 1;
  const plan = [];
  let missing = 0;
  for (const e of events){
    const s = resolveSample(entry, e.id);
    if (!s || !s.buffer){ missing++; continue; }
    plan.push({ ...e, buf: s.buffer });
    end = Math.max(end, e.t + s.buffer.duration);
  }
  const lead = 0.5;   /* events at t < 0 (rare) still fit */
  const ctx = new OfflineAudioContext(2, Math.ceil((end + lead + 0.5) * sr), sr);
  const bus = ctx.createGain(); bus.connect(ctx.destination);
  for (const p of plan){
    const { src } = buildVoice(ctx, p.buf, p.vol, p.pan, bus);
    src.start(Math.max(0, p.t + lead));
  }
  const out = await ctx.startRendering();
  return { buf: out, stats: { ...mixStats(out), events: events.length, played: plan.length, missing,
                              seconds: +(out.length / sr).toFixed(2), leadInSec: lead },
           title: entry.title || entry.id, label: ch.label || "" };
}
async function audioDebugRender(mode){
  const names = { bgm: "背景", keys: "按鍵音", full: "完整" };
  showToast("離線渲染中（" + names[mode] + "）…");
  try{
    const r = await renderChartOffline(mode);
    if (!r) return;
    const safe = String(r.title).replace(/[^\w\u4e00-\u9fff\- ]+/g, "_").slice(0, 40);
    const url = URL.createObjectURL(wavBlob(r.buf));
    const a = document.createElement("a"); a.href = url; a.download = safe + "_" + r.label + "_" + mode + ".wav";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    $("audioDebugInfo").textContent = "已渲染「" + r.title + " " + r.label + "」" + names[mode] + "：" + r.stats.played + "/" + r.stats.events +
      " 個事件，找不到音源 " + r.stats.missing + " 個，峰值 " + r.stats.peakDb + " dBFS，RMS " + r.stats.rmsDb + " dBFS，超過 0 dBFS 的取樣 " + r.stats.clippedSamples +
      " 個（32-bit 浮點 WAV 照存、不削波，開頭含 0.5 秒前導）。";
  }catch(e){
    showToast("離線渲染失敗：" + (e && e.message || e));
  }
}
