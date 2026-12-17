"use strict";
/* ---------------- decoded-audio cache budget (LRU) ----------------
   Decoded keysounds are raw Float32 PCM (about 10 MiB per 30 s of stereo
   audio), and every previewed / played song used to keep its buffers for
   the whole session. This keeps the total under a budget: when it is
   exceeded, the songs used longest ago lose their decoded buffers
   (they decode again on next use). The song being played, the selected
   song and the one being previewed are pinned and never evicted.
   Byte figures are estimates (length × channels × 4) of unique
   AudioBuffers, not the browser's total memory use. */
const audioCacheStats = { bytes: 0, buffers: 0, evictions: 0, evictedSongs: 0, lastCheck: 0 };
let audioBudgetTimer = null;

function audioBudgetBytes(){
  const mb = Number(settings.audioCacheMB) || 512;
  return mb * 1048576;
}
function touchEntry(entry){ if (entry) entry._lastUsed = performance.now(); }

function measureAudioCache(){
  const seen = new Set(); let bytes = 0;
  const perEntry = [];
  for (const e of library){
    if (!e.samples || !e.samples.size) continue;
    let eb = 0, any = false;
    for (const s of e.samples.values()){
      const b = s.buffer;
      if (!b) continue;
      any = true;
      if (seen.has(b)) continue;
      seen.add(b);
      const n = b.length * b.numberOfChannels * 4;
      bytes += n; eb += n;
    }
    if (any) perEntry.push({ entry: e, bytes: eb });
  }
  audioCacheStats.bytes = bytes;
  audioCacheStats.buffers = seen.size;
  audioCacheStats.lastCheck = performance.now();
  return perEntry;
}

function pinnedEntries(){
  const pins = new Set();
  if (typeof playEntry !== "undefined" && playEntry) pins.add(playEntry);
  if (selected && selected.entry) pins.add(selected.entry);
  if (typeof activeEntry === "function"){ const a = activeEntry(); if (a) pins.add(a); }
  return pins;
}

function evictEntryAudio(entry){
  if (!entry.samples) return;
  for (const s of entry.samples.values()){
    if (!s.buffer && !s._decoding) continue;
    const key = s.record || s.pakRec || s.file || null;
    if (key) sampleBufferCache.delete(key);
    s.buffer = null;
    s._decoding = null;
  }
  entry.decoded = false;
  audioCacheStats.evictedSongs++;
}

function enforceAudioBudget(){
  audioBudgetTimer = null;
  let perEntry = measureAudioCache();
  const budget = audioBudgetBytes();
  if (audioCacheStats.bytes <= budget) return;
  const pins = pinnedEntries();
  /* never evict while a run is loading or playing its own audio */
  const victims = perEntry.filter(p => !pins.has(p.entry))
    .sort((a, b) => (a.entry._lastUsed || 0) - (b.entry._lastUsed || 0));
  for (const v of victims){
    if (audioCacheStats.bytes <= budget * 0.85) break;   /* hysteresis */
    evictEntryAudio(v.entry);
    audioCacheStats.evictions++;
    measureAudioCache();
  }
  updateAudioCacheUI();
}
function scheduleAudioBudgetCheck(){
  if (audioBudgetTimer) return;
  audioBudgetTimer = setTimeout(enforceAudioBudget, 400);
}
/* manual "清除快取": everything not pinned */
function clearAudioCache(){
  const pins = pinnedEntries();
  let n = 0;
  for (const e of library){
    if (pins.has(e) || !e.samples) continue;
    if ([...e.samples.values()].some(s => s.buffer || s._decoding)){ evictEntryAudio(e); n++; }
  }
  measureAudioCache(); updateAudioCacheUI();
  return n;
}
const fmtMiB = b => (b / 1048576).toFixed(b >= 100 * 1048576 ? 0 : 1) + " MB";
function updateAudioCacheUI(){
  const el = document.getElementById("audioCacheInfo");
  if (!el) return;
  el.textContent = "目前已解碼音訊約 " + fmtMiB(audioCacheStats.bytes) +
    "（" + audioCacheStats.buffers + " 個音源），上限 " + fmtMiB(audioBudgetBytes()) +
    (audioCacheStats.evictedSongs ? "，已自動釋放 " + audioCacheStats.evictedSongs + " 首" : "");
}
