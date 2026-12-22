"use strict";
/* ---------------- song preview (選曲試聽) ----------------
   Selecting a song in the menu plays ~15 s of it, like the original's
   song select. The chart's own events are scheduled from a point about a
   third of the way in: BGM/autoplay samples plus every note's keysound
   (what a perfect play would sound like). Samples already sounding at
   the start point (long BGM files) begin mid-way with an offset, so a
   one-file BMS/DJMAX song previews just as well as an O2Jam keysound
   song. Plays through its own gain node with fades; never during play. */
const PREVIEW_LEN = 15, PREVIEW_FADE = 1.2;
const preview = { token: 0, timer: null, gain: null, sources: [] };

function stopPreview(fast){
  preview.token++;
  clearTimeout(preview.timer); preview.timer = null;
  const gn = preview.gain, srcs = preview.sources;
  preview.gain = null; preview.sources = [];
  if (!gn || !actx) return;
  const t = actx.currentTime, d = fast ? 0.05 : 0.35;
  try{
    gn.gain.cancelScheduledValues(t);
    gn.gain.setValueAtTime(gn.gain.value, t);
    gn.gain.linearRampToValueAtTime(0, t + d);
  }catch(e){}
  setTimeout(() => {
    for (const s of srcs){ try{ s.stop(); }catch(e){} }
    try{ gn.disconnect(); }catch(e){}
  }, (d + 0.05) * 1000);
}

/* the preview belongs to the song list: it only plays while the 選曲／設定
   panel is open, and stops (with a short fade) whenever the panel closes —
   ✕ button, Esc, the menu toggle, starting a song or anything else that
   removes the panel's "open" class. Reopening the panel previews the
   selected song again. */
/* the preview plays only while the song list is in front: the panel is
   open, its 歌曲 tab is the one shown, and the browser tab is visible
   (not switched away / minimised) */
const previewPanelOpen = () => {
  const p = $("panel");
  if (p && !p.classList.contains("open")) return false;
  const songs = document.querySelector('.ptab-page[data-ptab="songs"]');
  if (songs && songs.hidden) return false;
  if (document.visibilityState === "hidden") return false;
  return true;
};
function schedulePreview(entry, ch){
  stopPreview(true);
  if (settings.preview === false || !entry || !ch || entry.cloudPending) return;
  if (!previewPanelOpen()) return;
  if ((state !== "idle" && state !== "finished") || starting) return;
  const token = preview.token;
  /* wait a moment: scrolling through the list shouldn't start every song */
  preview.timer = setTimeout(() => startPreview(entry, ch, token), 450);
}

function previewSample(entry, id){
  const s = resolveSample(entry, id);
  return s && s.buffer ? s.buffer : null;
}

async function startPreview(entry, ch, token){
  if (token !== preview.token || !previewPanelOpen()) return;
  if ((state !== "idle" && state !== "finished") || starting) return;
  ensureAudio();
  try{ if (actx.state === "suspended") await actx.resume(); }catch(e){}
  if (actx.state !== "running") return; /* no user gesture yet: stay silent */
  const total = ch.headerDuration || ch.duration || 0;
  const startPt = Math.max(0, Math.min(total * 0.33, total - PREVIEW_LEN));
  const endPt = startPt + PREVIEW_LEN;
  const plan = [];
  if (typeof touchEntry === "function") touchEntry(entry);
  if (hasKeysounds(entry)){
    await ensureOjmLoaded(entry);
    if (token !== preview.token) return;
    /* decode only what the window needs, then the rest in the background */
    const need = new Set();
    for (const e of ch.autoplay) if (e.time < endPt) need.add(e.sampleId);
    for (const n of ch.notes) if (n.time >= startPt - 0.05 && n.time < endPt) need.add(n.sampleId);
    const pending = [...need].map(id => entry.samples && entry.samples.get(id))
      .filter(s => s && !s.buffer && !s._failed);
    for (let i = 0; i < pending.length; i += 8){
      await Promise.all(pending.slice(i, i + 8).map(s => decodeSample(s).catch(() => {})));
      if (token !== preview.token) return;
    }
    for (const e of ch.autoplay) plan.push(e);
    for (const n of ch.notes) plan.push(n);
  } else if (entry.kind === "custom" && custom && custom.buffer){
    plan.push({ time: 0, buffer: custom.buffer, vol: 1 });
  } else return; /* built-in synth demo songs: no preview */
  if (token !== preview.token || (state !== "idle" && state !== "finished") || starting) return;
  if (!previewPanelOpen()) return;

  /* 各歌音量一致: the remembered gain, or a quick measurement of just this part */
  loudApply(null);
  let level = loudGainOf(entry, ch);
  if (settings.levelSongs !== false && !loudMap.has(loudKeyOf(entry, ch))){
    try{
      const m = await loudMeasurePlan(plan.map(ev => ({ time: ev.time, vol: ev.vol, pan: ev.pan, buffer: ev.buffer || previewSample(entry, ev.sampleId) })), startPt, endPt);
      level = Math.pow(10, loudGainDb(m) / 20);
    }catch(e){}
    if (token !== preview.token || (state !== "idle" && state !== "finished") || starting || !previewPanelOpen()) return;
  }
  const gn = actx.createGain();
  gn.connect(bgmGain || master);
  const t0 = actx.currentTime + 0.08;
  gn.gain.setValueAtTime(0, t0);
  gn.gain.linearRampToValueAtTime(0.85 * level, t0 + PREVIEW_FADE);
  gn.gain.setValueAtTime(0.85 * level, t0 + PREVIEW_LEN - PREVIEW_FADE);
  gn.gain.linearRampToValueAtTime(0, t0 + PREVIEW_LEN);
  preview.gain = gn;
  let started = 0;
  for (const ev of plan){
    if (ev.time >= endPt) continue;
    const buf = ev.buffer || previewSample(entry, ev.sampleId);
    if (!buf) continue;
    const offset = Math.max(0, startPt - ev.time);
    if (offset >= buf.duration) continue;          /* finished before the window */
    const when = t0 + Math.max(0, ev.time - startPt);
    const src = actx.createBufferSource(); src.buffer = buf;
    const vg = actx.createGain();
    vg.gain.value = Math.max(0, Math.min(1, ev.vol == null ? 1 : ev.vol));
    src.connect(vg);
    if (actx.createStereoPanner && ev.pan){
      const p = actx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, ev.pan));
      vg.connect(p); p.connect(gn);
    } else vg.connect(gn);
    src.start(when, offset);
    src.stop(t0 + PREVIEW_LEN + 0.05);
    preview.sources.push(src);
    started++;
  }
  if (!started){ stopPreview(true); return; }
  /* afterwards: decode the rest so pressing Start is instant */
  if (hasKeysounds(entry)) decodeSongSamples(entry, ch, { quiet: true,
    isStale: () => token !== preview.token && !(selected && selected.entry === entry) }).catch(() => {});
  preview.timer = setTimeout(() => { if (token === preview.token) stopPreview(); },
                             (PREVIEW_LEN + 0.3) * 1000);
}

(function watchPanelForPreview(){
  const panel = $("panel");
  let wasOpen = previewPanelOpen();
  /* panel closed, another tab of the panel (設定, 📈 分析, 匯入 …) or the
     browser tab hidden: stop; back on the song list: preview the selected song */
  const check = () => {
    const open = previewPanelOpen();
    if (open === wasOpen) return;
    wasOpen = open;
    if (!open) stopPreview();
    else if (selEntry() && (state === "idle" || state === "finished")) schedulePreview(selEntry(), selChart());
  };
  if (typeof MutationObserver === "function"){
    if (panel) new MutationObserver(check).observe(panel, { attributes: true, attributeFilter: ["class"] });
    const songs = document.querySelector('.ptab-page[data-ptab="songs"]');
    if (songs) new MutationObserver(check).observe(songs, { attributes: true, attributeFilter: ["hidden"] });
  }
  document.addEventListener("visibilitychange", check);
})();
