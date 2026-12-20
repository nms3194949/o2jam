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
const audioCacheStats = { bytes: 0, buffers: 0, evictions: 0, evictedSongs: 0, lastCheck: 0,
                          pinnedBytes: 0, pinnedOver: false };
let audioBudgetTimer = null;

function audioBudgetBytes(){
  const mb = Number(settings.audioCacheMB) || 512;
  return mb * 1048576;
}
/* T03: picking another song changes what is pinned, so check the budget too */
function touchEntry(entry){
  if (!entry) return;
  entry._lastUsed = performance.now();
  scheduleAudioBudgetCheck();
}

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
  /* the run's song only while a run is on screen (playing / paused /
     result); after leaving it, it is an ordinary song again */
  if (typeof playEntry !== "undefined" && playEntry && state !== "idle") pins.add(playEntry);
  if (selected && selected.entry) pins.add(selected.entry);
  if (typeof activeEntry === "function"){ const a = activeEntry(); if (a) pins.add(a); }
  return pins;
}
function sampleKey(s){ return s.record || s.pakRec || s.file || null; }
/* a song whose samples are still being decoded (preview, prefetch, a run
   loading) is left alone until that finishes: freeing it mid-decode used
   to race with the decode writing its buffers back */
function entryDecoding(entry){
  for (const s of entry.samples.values()) if (s._decoding && !s.buffer && !s._failed) return true;
  return false;
}
function evictEntryAudio(entry){
  if (!entry.samples) return;
  /* files shared with another song that still holds them keep their
     shared decode, so that song's next use doesn't decode a second copy */
  const mine = new Set();
  for (const s of entry.samples.values()){ const k = sampleKey(s); if (k) mine.add(k); }
  const shared = new Set();
  if (mine.size) for (const e of library){
    if (e === entry || !e.samples) continue;
    for (const s of e.samples.values()){ const k = sampleKey(s); if (k && s.buffer && mine.has(k)) shared.add(k); }
  }
  for (const s of entry.samples.values()){
    if (!s.buffer && !s._decoding) continue;
    const key = sampleKey(s);
    if (key && !shared.has(key)) sampleBufferCache.delete(key);
    s._gen = (s._gen || 0) + 1;     /* a decode still in flight won't write back */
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
  const pins = pinnedEntries();
  audioCacheStats.pinnedBytes = perEntry.filter(p => pins.has(p.entry)).reduce((a, p) => a + p.bytes, 0);
  audioCacheStats.pinnedOver = audioCacheStats.pinnedBytes > budget;
  if (audioCacheStats.bytes <= budget){ updateAudioCacheUI(); return; }
  /* never evict while a run is loading or playing its own audio */
  const victims = perEntry.filter(p => !pins.has(p.entry) && !entryDecoding(p.entry))
    .sort((a, b) => (a.entry._lastUsed || 0) - (b.entry._lastUsed || 0));
  /* a buffer shared by several songs (BMS difficulties, DJMAX charts of
     one pak) is only freed when the last of them lets go. A song whose
     buffers are all held by a pinned or still-decoding song would free
     nothing, so it is left alone (it used to clear every unpinned song
     and then decode the shared files twice) */
  const victimSet = new Set(victims.map(v => v.entry));
  const kept = new Set();
  for (const p of perEntry) if (!victimSet.has(p.entry))
    for (const s of p.entry.samples.values()) if (s.buffer) kept.add(s.buffer);
  for (const v of victims){
    if (audioCacheStats.bytes <= budget * 0.85) break;   /* hysteresis */
    let useful = false;
    for (const s of v.entry.samples.values()) if (s.buffer && !kept.has(s.buffer)){ useful = true; break; }
    if (!useful) continue;
    evictEntryAudio(v.entry);
    audioCacheStats.evictions++;
    measureAudioCache();
  }
  measureAudioCache();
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
    (audioCacheStats.evictedSongs ? "，已自動釋放 " + audioCacheStats.evictedSongs + " 首" : "") +
    (audioCacheStats.pinnedOver ? "。正在玩／選中的歌本身就有 " + fmtMiB(audioCacheStats.pinnedBytes) +
      "，超過上限；換歌或離開後會釋放" : "");
}
