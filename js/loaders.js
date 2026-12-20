"use strict";
/* ---------------- sample decoding ---------------- */
function pcmToBuffer(sample){
  const { audioFormat, channels, sampleRate, bitsPerSample } = sample.wav;
  const ch = Math.max(1, Math.min(2, channels || 1));
  const srcCh = Math.max(1, channels || 1);
  const rate = (sampleRate >= 8000 && sampleRate <= 192000) ? sampleRate : 44100;
  const bytesPer = Math.max(1, Math.round((bitsPerSample || 16) / 8));
  const frames = Math.floor(sample.data.length / (bytesPer * srcCh));
  if (!frames) throw new Error("empty pcm");
  const buffer = actx.createBuffer(ch, frames, rate);
  const dv = new DataView(sample.data.buffer, sample.data.byteOffset, sample.data.byteLength);
  for (let c = 0; c < ch; c++){
    const out = buffer.getChannelData(c);
    for (let i = 0; i < frames; i++){
      const off = (i * srcCh + c) * bytesPer;
      let v = 0;
      if (audioFormat === 3 && bytesPer === 4) v = dv.getFloat32(off, true);
      else if (bytesPer === 1) v = (sample.data[off] - 128) / 128;
      else if (bytesPer === 2) v = dv.getInt16(off, true) / 32768;
      else if (bytesPer === 3){
        let n = sample.data[off] | (sample.data[off+1] << 8) | (sample.data[off+2] << 16);
        if (n & 0x800000) n -= 0x1000000;
        v = n / 8388608;
      } else if (bytesPer === 4) v = dv.getInt32(off, true) / 2147483648;
      out[i] = Math.max(-1, Math.min(1, v));
    }
  }
  return buffer;
}
/* Decoded buffers are shared across charts that reference the same file
   record / PAK entry (e.g. three BMS difficulties, four DJMAX PTs), and
   decoding is lazy: samples are decoded in first-use order, the game
   starts once the opening seconds are ready, and the rest keeps
   decoding in the background instead of freezing on 856 keysounds. */
const sampleBufferCache = new WeakMap();
function decodeSample(sample){
  if (sample.buffer) return Promise.resolve(sample.buffer);
  if (sample._decoding) return sample._decoding;
  /* T03: an eviction while this decode is in flight bumps sample._gen;
     the late result is then dropped instead of silently refilling a
     song the budget just freed */
  const gen = sample._gen || 0;
  const keep = buf => { if ((sample._gen || 0) === gen) sample.buffer = buf; return buf; };
  const cacheKey = sample.record || sample.pakRec || sample.file || null;
  if (cacheKey && sampleBufferCache.has(cacheKey)){
    sample._decoding = sampleBufferCache.get(cacheKey).then(keep);
    return sample._decoding;
  }
  ensureAudio();
  sample._decoding = (async () => {
    let buf;
    if (sample.kind === "wav") buf = pcmToBuffer(sample);
    else {
      let bytes, fresh = false;
      if (sample.kind === "file"){ bytes = new Uint8Array(await sample.file.arrayBuffer()); fresh = !sample.file.url; }
      else if (sample.kind === "record"){
        bytes = await recordBytes(sample.record);
        /* the compressed bytes were only needed for this decode: don't keep
           a second copy of every keysound file next to its PCM (it is read
           again if the song is ever decoded again) */
        if (sample.record._bytes === bytes && !sample.record._url) sample.record._bytes = null;
      }
      else if (sample.kind === "pak") bytes = extractPakFile(sample.pak, sample.pakRec);
      else bytes = sample.data;
      /* decodeAudioData detaches its buffer: hand it a private copy, except
         when the bytes are already a private whole buffer */
      const whole = fresh && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
      buf = await actx.decodeAudioData(whole ? bytes.buffer : bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
    keep(buf);
    if (typeof scheduleAudioBudgetCheck === "function") scheduleAudioBudgetCheck();
    return buf;
  })();
  if (cacheKey) sampleBufferCache.set(cacheKey, sample._decoding);
  sample._decoding.catch(() => {
    sample._failed = true;
    if (cacheKey) sampleBufferCache.delete(cacheKey);
  });
  return sample._decoding;
}
async function decodeSongSamples(entry, chart, opts = {}){
  /* opts.full: resolve only when every sample is decoded (game start —
     no decoding left to compete with the first seconds of play).
     opts.quiet: no loader text (background prefetch / preview).
     opts.onProgress(done, total) */
  if (!entry.samples || !entry.samples.size){ entry.decoded = true; return; }
  if (typeof touchEntry === "function") touchEntry(entry);
  if (entry.decoded && ![...entry.samples.values()].some(s => !s.buffer && !s._failed)) return;
  ensureAudio();
  const firstUse = new Map();
  const noteUse = (id, time) => {
    if (!firstUse.has(id) || time < firstUse.get(id)) firstUse.set(id, time);
  };
  if (chart){
    chart.notes.forEach(n => noteUse(n.sampleId, n.time));
    chart.autoplay.forEach(e => noteUse(e.sampleId, e.time));
  }
  const list = [...entry.samples.entries()]
    .filter(([, s]) => !s.buffer && !s._failed)
    .sort((a, b) => (firstUse.get(a[0]) ?? 1e9) - (firstUse.get(b[0]) ?? 1e9));
  if (!list.length){ entry.decoded = true; return; }
  let done = 0, failed = 0, released = false;
  const total = list.length;
  let release;
  const gate = new Promise(r => { release = r; });
  const run = (async () => {
    let sliceAt = performance.now();
    for (let i = 0; i < list.length; i += 8){
      /* WAV samples (OMC OJM) convert synchronously, so a batch resolves
         without ever giving the page a frame: hand the main thread back
         every ~12 ms so scrolling and the song list stay smooth */
      if (performance.now() - sliceAt > 12){ await new Promise(r => setTimeout(r, 0)); sliceAt = performance.now(); }
      if (opts.isStale && opts.isStale()) break;   /* user moved on: stop adding batches */
      await Promise.all(list.slice(i, i + 8).map(async ([, sample]) => {
        try{ await decodeSample(sample); }catch(e){ failed++; }
        done++;
      }));
      if (opts.onProgress) opts.onProgress(done, total);
      if (!released && !opts.quiet)
        setLoaderInfo("解碼音源中… " + done + " / " + total, done / Math.max(1, total));
      const nextUse = i + 8 < list.length ? (firstUse.get(list[i + 8][0]) ?? 1e9) : 1e9;
      if (!released && !opts.full && nextUse > 8){
        released = true;
        if (!opts.quiet) setLoaderInfo("音源就緒（其餘 keysound 背景解碼中 " + done + " / " + total + "）", 1);
        release();
      }
    }
    entry.decoded = true;
    entry.decodeFailed = failed;
    if (failed && !entry._decodeDiagShown){
      entry._decodeDiagShown = true;
      entry.diagnostics = entry.diagnostics.concat(
        ["有 " + failed + " 個音效解碼失敗（格式不支援或檔案損壞），這些音不會出聲。"]);
    }
    renderLibrary();
    if (!released){ released = true; release(); }
  })();
  /* never block the start for more than ~20 s (60 s when waiting for all) */
  await Promise.race([opts.full ? run : gate, run,
                      new Promise(r => setTimeout(r, opts.full ? 60000 : 20000))]);
}


/* ---------------- file records, scopes, ZIP ----------------
   Every loaded file becomes a record { name, path, dir, size, blob?,
   zip? }. BMS pairing searches the chart's own folder scope first, so
   same-named sounds in different song folders never get mixed up; the
   global pool is only a fallback for loose selections. ZIP entries are
   decompressed lazily (stored/deflate, in-browser) so an 856-keysound
   pack does not unpack everything up front. */
const allRecords = [];               // every record ever loaded (fallback pool)
const recordByPath = new Map();      // lower path -> record
const recordsByDir = new Map();      // dir -> records (scope lookups stay
                                     // O(folders), not O(all files) per song)
const IMG_EXT = /\.(jpg|jpeg|png|gif|webp|bmp)$/i;
const VIDEO_EXT = /\.(avi|mp4|mpg|mpeg|webm|mov|m4v)$/i;
const dirOf = path => {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
};
const baseOf = path => path.split(/[\\/]/).pop();
function makeRecord(name, path, blob, zipInfo){
  const key = path.toLowerCase();
  const prev = recordByPath.get(key);
  const lm = blob && blob.lastModified || 0;
  if (prev){
    /* the same file again (same size and modified time, or same zip CRC):
       keep the record and what was decoded from it, but read through the
       newly picked file from now on (an old File handle can become
       unreadable after the folder is picked again) */
    const same = blob
      ? !!prev.blob && prev.size === blob.size && (prev.lm || 0) === lm
      : !!prev.zip && prev.size === zipInfo.uncompSize && prev.zip.crc === zipInfo.crc;
    if (same){
      if (blob) prev.blob = blob; else prev.zip = zipInfo;
      return prev;
    }
    /* changed file: drop the old record so lookups find the new one */
    const i = allRecords.indexOf(prev);
    if (i >= 0) allRecords.splice(i, 1);
    const b = recordsByDir.get(prev.dir);
    if (b){ const j = b.indexOf(prev); if (j >= 0) b.splice(j, 1); }
  }
  const rec = { name, path, dir: dirOf(path),
                size: blob ? blob.size : zipInfo.uncompSize, lm,
                blob: blob || null, zip: zipInfo || null,
                _bytes: null, _url: null, _img: null };
  recordByPath.set(key, rec);
  allRecords.push(rec);
  const bucket = recordsByDir.get(rec.dir);
  if (bucket) bucket.push(rec); else recordsByDir.set(rec.dir, [rec]);
  return rec;
}
function rebuildRecordIndex(){
  recordsByDir.clear();
  for (const rec of allRecords){
    const bucket = recordsByDir.get(rec.dir);
    if (bucket) bucket.push(rec); else recordsByDir.set(rec.dir, [rec]);
  }
}
async function recordBytes(rec){
  if (rec._bytes) return rec._bytes;
  if (rec.blob) rec._bytes = new Uint8Array(await rec.blob.arrayBuffer());
  else rec._bytes = await zipEntryBytes(rec.zip);
  return rec._bytes;
}
async function recordBlob(rec){
  if (rec.blob) return rec.blob;
  const bytes = await recordBytes(rec);
  rec.blob = new Blob([bytes]);
  return rec.blob;
}
async function recordUrl(rec){
  if (!rec._url) rec._url = URL.createObjectURL(await recordBlob(rec));
  return rec._url;
}
async function recordImage(rec){
  if (!rec._img){
    rec._img = new Image();
    rec._img.src = await recordUrl(rec);
  }
  return rec._img;
}
/* records visible to a chart in `dir`: its own folder and subfolders */
function scopeRecords(dir){
  const out = [];
  if (!dir){
    for (const [d, arr] of recordsByDir)
      if (!d || !d.includes("/")) out.push(...arr);
    return out;
  }
  const prefix = dir + "/";
  for (const [d, arr] of recordsByDir)
    if (d === dir || d.startsWith(prefix)) out.push(...arr);
  return out;
}
/* is a record in `recDir` inside the pairing scope of a chart in `dir` */
const dirInScope = (recDir, dir) => dir
  ? (recDir === dir || recDir.startsWith(dir + "/"))
  : (!recDir || !recDir.includes("/"));
/* Tolerant filename matching: pairing follows the chart's internal
   references (#WAV/#BMP, PT sample list, OJN header), never assumes
   files share a name. Tiers: exact, case/full-half-width (NFKC),
   duplicate suffix "(1)", extension swap (wav/ogg/mp3), space /
   underscore / hyphen differences, and a unique ASCII/CJK skeleton
   match for encoding-mojibake names. Ambiguous matches are refused
   and reported as missing instead of guessed. */
function normalizeFileName(name){
  return baseOf(String(name || "")).normalize("NFKC").toLowerCase()
    .replace(/\s*\(\d+\)(?=\.[^.]+$)/, "")
    .replace(/\s*-\s*(複製|copy)(?=\.[^.]+$)/i, "")
    .trim();
}
const stemOf = name => normalizeFileName(name).replace(/\.[^.]+$/, "");
const looseStem = name => stemOf(name).replace(/[\s_\-]+/g, "");
const skeletonStem = name => stemOf(name).replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, "");
function findRecordEx(scope, dir, fileName){
  if (!fileName) return { rec: null, how: "" };
  const base = baseOf(fileName).toLowerCase();
  const rank = r => (r.dir === dir ? 0 : 1) + r.path.length / 100000;
  const pick = (cands, how) => {
    if (!cands.length) return null;
    cands.sort((x, y) => rank(x) - rank(y));
    return { rec: cands[0], how };
  };
  const media = r => AUDIO_EXT.test(r.name) || IMG_EXT.test(r.name) || VIDEO_EXT.test(r.name);
  let hit = pick(scope.filter(r => r.name.toLowerCase() === base), "exact");
  if (hit) return hit;
  const norm = normalizeFileName(fileName);
  hit = pick(scope.filter(r => normalizeFileName(r.name) === norm), "normalized");
  if (hit) return hit;
  const stem = stemOf(fileName);
  hit = pick(scope.filter(r => stemOf(r.name) === stem && media(r)), "extension-swap");
  if (hit) return hit;
  const loose = looseStem(fileName);
  if (loose) hit = pick(scope.filter(r => looseStem(r.name) === loose && media(r)), "loose");
  if (hit) return hit;
  const skel = skeletonStem(fileName);
  if (skel.length >= 2){
    const cands = scope.filter(r => skeletonStem(r.name) === skel && media(r));
    if (cands.length === 1) return { rec: cands[0], how: "skeleton" };
  }
  /* global fallback (loose selections loaded in separate batches) */
  hit = pick(allRecords.filter(r => r.name.toLowerCase() === base), "exact-global");
  if (hit) return hit;
  hit = pick(allRecords.filter(r => normalizeFileName(r.name) === norm), "normalized-global");
  if (hit) return hit;
  hit = pick(allRecords.filter(r => stemOf(r.name) === stem && AUDIO_EXT.test(r.name)),
             "extension-swap-global");
  if (hit) return hit;
  return { rec: null, how: "" };
}
function findRecord(scope, dir, fileName){
  return findRecordEx(scope, dir, fileName).rec;
}

function parseZipEntries(bytes, zipName){
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const scanFrom = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= scanFrom; i--){
    if (dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP（找不到中央目錄）");
  let count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  /* ZIP64 end record (more than 65535 files / past 4 GB) */
  if (eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50){
    const r = Number(dv.getBigUint64(eocd - 12, true));
    if (r + 56 <= bytes.length && dv.getUint32(r, true) === 0x06064b50){
      count = Number(dv.getBigUint64(r + 32, true));
      off = Number(dv.getBigUint64(r + 48, true));
    }
  }
  const entries = [];
  /* read every central entry until the signature stops (older exports
     wrote a 16-bit count that wrapped past 65535 files) */
  for (let n = 0; off + 46 <= bytes.length; n++){
    if (dv.getUint32(off, true) !== 0x02014b50) break;
    const flags = dv.getUint16(off + 8, true);
    const method = dv.getUint16(off + 10, true);
    let compSize = dv.getUint32(off + 20, true);
    let uncompSize = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    let localOff = dv.getUint32(off + 42, true);
    const nameBytes = bytes.subarray(off + 46, off + 46 + nameLen);
    /* zip64 extra field */
    let ex = off + 46 + nameLen;
    const exEnd = ex + extraLen;
    while (ex + 4 <= exEnd){
      const tag = dv.getUint16(ex, true), len = dv.getUint16(ex + 2, true);
      if (tag === 0x0001){
        let q = ex + 4;
        if (uncompSize === 0xFFFFFFFF){ uncompSize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (compSize === 0xFFFFFFFF){ compSize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (localOff === 0xFFFFFFFF){ localOff = Number(dv.getBigUint64(q, true)); }
      }
      ex += 4 + len;
    }
    const name = (flags & 0x800)
      ? new TextDecoder("utf-8").decode(nameBytes)
      : decodeTextBytes(nameBytes, "auto");
    const clean = name.replace(/\\/g, "/").replace(/^\/+/, "");
    if (clean && !clean.endsWith("/") && !clean.split("/").includes("..")){
      entries.push({ path: zipName + "/" + clean, name: baseOf(clean),
                     method, flags, compSize, uncompSize, localOff,
                     crc: dv.getUint32(off + 16, true), zipBytes: bytes });
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (!entries.length) throw new Error("ZIP 裡沒有可讀的檔案");
  return entries;
}
async function zipEntryBytes(info){
  if (info.flags & 1) throw new Error("ZIP 檔案有加密，無法解壓");
  const bytes = info.zipBytes;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(info.localOff, true) !== 0x04034b50)
    throw new Error("ZIP 項目損壞");
  const nameLen = dv.getUint16(info.localOff + 26, true);
  const extraLen = dv.getUint16(info.localOff + 28, true);
  const start = info.localOff + 30 + nameLen + extraLen;
  const comp = bytes.subarray(start, start + info.compSize);
  if (info.method === 0) return comp.slice();
  if (info.method !== 8)
    throw new Error("ZIP 壓縮方式 " + info.method + " 不支援（只支援 stored／deflate）");
  if (typeof DecompressionStream === "undefined")
    throw new Error("此瀏覽器不支援本機解壓（DecompressionStream），請先解開 ZIP 再選資料夾");
  const stream = new Blob([comp]).stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

