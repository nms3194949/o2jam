"use strict";
/* ---------------- unified library pack (.o2pack) ----------------
   Export: one folder per song (來源/歌名) with manifest.json,
   chart.json (all difficulties), audio/sample_NNN.* keysounds/BGM in
   their original encoding, cover and BGA files. The pack is a plain
   ZIP (stored entries, UTF-8 names) the game can load back directly.
   Original files are never modified. */
const packEntries = () => library.filter(e =>
  e.kind === "ojn" || e.kind === "bms" || e.kind === "djmax");
const sanitizeFolder = name => (String(name || "未命名")
  .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
  .replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 60) || "未命名");
function packPreviewData(){
  const entries = packEntries();
  const seen = new Map(), dups = [];
  for (const e of entries){
    const key = e.title.toLowerCase().replace(/\s+/g, "") + "|" +
      e.charts.map(c => c.label + ":" + c.notes.length).join(",");
    if (seen.has(key)) dups.push(e.title + "（" + e.fileName + "）");
    else seen.set(key, e);
  }
  const missing = entries.filter(e =>
    (e.missingSamples && e.missingSamples.length) ||
    (e.kind === "djmax" && !e.pakName) ||
    (e.kind === "ojn" && !e.ojmName));
  return { entries, dups, missing };
}
async function renderPackPreview(){
  const job = beginJob("preview");
  if (!job) return;
  try{
  const { entries, dups, missing } = packPreviewData();
  const box = $("exportPreview");
  if (!entries.length){
    box.innerHTML = "還沒有可匯出的歌曲。先載入 OJN／OJM、BMS 資料夾／zip 或 DJMAX .pt + .pak。";
    box.hidden = false;
    return;
  }
  /* probe AVI BGA codecs so unplayable videos are marked in the
     preview; batched a few at a time with progress + cancel instead
     of firing every probe at once */
  const aviEntries = entries.filter(e => e.bga && e.bga.videoRec &&
    /\.avi$/i.test(e.bga.videoRec.name) && !e.bga.videoRec._aviInfo);
  if (aviEntries.length){
    let probed = 0;
    const queue = aviEntries.slice();
    const worker = async () => {
      while (queue.length){
        throwIfCancelled(job);
        const e = queue.shift();
        e.bga.aviInfo = await probeAviRecord(e.bga.videoRec);
        probed++;
        setJobProgress(job, "檢查影片 BGA 編碼 " + probed + " / " +
                       aviEntries.length + "：" + escapeHtml(e.title),
                       probed / aviEntries.length);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    throwIfCancelled(job);
  } else {
    setJobProgress(job, "整理匯出清單…（共 " + entries.length + " 首）", 0.5);
    await yieldToUI();
    throwIfCancelled(job);
  }
  const videoInfoOf = e => e.bga && e.bga.videoRec
    ? (e.bga.aviInfo || e.bga.videoRec._aviInfo || null) : null;
  const unplayableVideos = entries.filter(e => {
    const info = videoInfoOf(e);
    return info && aviPlayability(info) === "no";
  });
  const maybeVideos = entries.filter(e => {
    const info = videoInfoOf(e);
    return info && aviPlayability(info) === "maybe";
  });
  const byKind = { ojn:0, bms:0, djmax:0 };
  entries.forEach(e => byKind[e.kind]++);
  let html = "<b>共 " + entries.length + " 首</b>（O2JAM " + byKind.ojn +
    "、BMS " + byKind.bms + "、DJMAX " + byKind.djmax + "），" +
    entries.reduce((a, e) => a + e.charts.length, 0) + " 張譜面。";
  if (missing.length){
    html += "<br>⚠ " + missing.length + " 首有缺檔（匯出會照常進行，缺的音效不會包含，請確認）：";
    html += "<ul>" + missing.slice(0, 12).map(e => {
      const detail = e.kind === "djmax" && !e.pakName ? "缺 .pak"
        : e.kind === "ojn" && !e.ojmName ? "缺 .ojm（" + escapeHtml(e.ojmRecorded || "同名") + "）"
        : "缺 " + (e.missingSamples || []).length + " 個：" +
          (e.missingSamples || []).slice(0, 6).map(escapeHtml).join("、") +
          ((e.missingSamples || []).length > 6 ? "…" : "");
      return "<li>" + escapeHtml(e.title) + "：" + detail + "</li>";
    }).join("") + "</ul>";
  }
  const inferredEntries = entries.filter(e => e.inferredMatches && e.inferredMatches.length);
  if (inferredEntries.length){
    html += "<br>容錯配對（參照檔名與實際檔名不同，已對上）：<ul>" +
      inferredEntries.slice(0, 12).map(e =>
        "<li>" + escapeHtml(e.title) + "：" +
        e.inferredMatches.slice(0, 4).map(escapeHtml).join("、") +
        (e.inferredMatches.length > 4 ? "…共 " + e.inferredMatches.length + " 個" : "") +
        "</li>").join("") + "</ul>";
  }
  if (unplayableVideos.length){
    html += "<br>⚠ " + unplayableVideos.length +
      " 首的影片 BGA 編碼瀏覽器不可播（匯出會照常包含原檔，之後仍不可播，建議先轉 H.264 MP4 放同資料夾再匯出）：";
    html += "<ul>" + unplayableVideos.slice(0, 12).map(e => {
      const info = videoInfoOf(e);
      return "<li>" + escapeHtml(e.title) + "：" +
        escapeHtml(e.bga.videoRec.name) + "（" +
        escapeHtml(aviDescribe(info)) + "）不可播</li>";
    }).join("") + "</ul>";
  }
  if (maybeVideos.length){
    html += "<br>影片 BGA 編碼支援未定 " + maybeVideos.length +
      " 首（WebCodecs 視瀏覽器而定）：" +
      maybeVideos.slice(0, 8).map(e =>
        escapeHtml(e.title) + "（" +
        escapeHtml(aviShortLabel(videoInfoOf(e))) + "）").join("、");
  }
  if (dups.length)
    html += "<br>⚠ 疑似重複 " + dups.length + " 首：" +
      dups.slice(0, 8).map(escapeHtml).join("、") + (dups.length > 8 ? "…" : "");
  html += "<ul>" + entries.slice(0, 60).map(e => {
    const vInfo = videoInfoOf(e);
    const vTag = e.bga && e.bga.videoRec
      ? "；影片：" + escapeHtml(e.bga.videoRec.name) +
        (vInfo && vInfo.ok
          ? "（" + escapeHtml(aviShortLabel(vInfo)) +
            (aviPlayability(vInfo) === "no" ? " 不可播"
             : aviPlayability(vInfo) === "maybe" ? " 支援未定" : "") + ")"
          : "") +
        (e.bga.bypassed && e.bga.bypassed.info
          ? "，原 AVI " + escapeHtml(aviShortLabel(e.bga.bypassed.info)) +
            " 不可播已改用此檔" : "")
      : "";
    return "<li>" + escapeHtml(e.title) + "（" +
    e.charts.map(c => escapeHtml(c.label) +
      (chartKeyMode(e, c) === "5K" ? " 5K" : "") +
      (c.level ? " Lv." + c.level
               : e.kind === "bms" ? " 未標等級" : "") +
      " " + c.notes.length + " 音符").join("／") +
    vTag + "）</li>";
  }).join("") +
    (entries.length > 60 ? "<li>…還有 " + (entries.length - 60) + " 首</li>" : "") + "</ul>";
  box.innerHTML = html;
  box.hidden = false;
  setPackInfo('<span class="ok">✓ 預覽完成</span>，共 ' + entries.length +
              " 首。確認無誤後按「匯出統一曲包」。", 1);
  }catch(err){
    if (isJobCancel(err))
      setPackInfo("已取消曲庫整理預覽，歌單不受影響。", 1);
    else
      setPackInfo('<span class="err">✕ 預覽失敗</span>：' +
                  escapeHtml(err && err.message || String(err)), 1);
  }finally{
    endJob(job);
  }
}
function wavFileBytes(sample){
  const { channels, sampleRate, bitsPerSample } = sample.wav;
  const data = sample.data;
  const out = new Uint8Array(44 + data.length);
  const dv = new DataView(out.buffer);
  const put = (off, str) => { for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i); };
  put(0, "RIFF"); dv.setUint32(4, 36 + data.length, true); put(8, "WAVE");
  put(12, "fmt "); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, channels || 1, true);
  dv.setUint32(24, sampleRate || 44100, true);
  const bytesPer = Math.max(1, Math.round((bitsPerSample || 16) / 8));
  dv.setUint32(28, (sampleRate || 44100) * (channels || 1) * bytesPer, true);
  dv.setUint16(32, (channels || 1) * bytesPer, true);
  dv.setUint16(34, bitsPerSample || 16, true);
  put(36, "data"); dv.setUint32(40, data.length, true);
  out.set(data, 44);
  return out;
}
async function sampleExportBytes(sample){
  if (sample.kind === "record")
    return { bytes: await recordBytes(sample.record),
             ext: (sample.record.name.match(/\.([^.]+)$/) || [])[1] || "bin" };
  if (sample.kind === "pak")
    return { bytes: extractPakFile(sample.pak, sample.pakRec),
             ext: (sample.pakRec.name.match(/\.([^.]+)$/) || [])[1] || "ogg" };
  if (sample.kind === "file")
    return { bytes: new Uint8Array(await sample.file.arrayBuffer()),
             ext: (sample.file.name.match(/\.([^.]+)$/) || [])[1] || "bin" };
  if (sample.kind === "wav") return { bytes: wavFileBytes(sample), ext: "wav" };
  return { bytes: sample.data, ext: sample.kind === "ogg" ? "ogg" : "bin" };
}
/* minimal ZIP writer (stored, UTF-8 filenames), streamed into Blob parts */
function makeZipWriter(){
  const parts = [], central = [];
  let offset = 0;
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) |
                   Math.floor(now.getSeconds() / 2)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) |
                   ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  return {
    async add(name, bytes, compress){
      let method = 0, stored = bytes;
      if (compress && typeof CompressionStream !== "undefined" && bytes.length > 1024){
        try{
          const stream = new Blob([bytes]).stream()
            .pipeThrough(new CompressionStream("deflate-raw"));
          const packed = new Uint8Array(await new Response(stream).arrayBuffer());
          if (packed.length < bytes.length){ method = 8; stored = packed; }
        }catch(e){ /* stored fallback */ }
      }
      const nameBytes = enc.encode(name);
      const crc = crc32(bytes);
      const head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true);
      head.setUint16(4, 20, true);
      head.setUint16(6, 0x800, true); /* UTF-8 names */
      head.setUint16(8, method, true);
      head.setUint16(10, dosTime, true);
      head.setUint16(12, dosDate, true);
      head.setUint32(14, crc, true);
      head.setUint32(18, stored.length, true);
      head.setUint32(22, bytes.length, true);
      head.setUint32(26, nameBytes.length, true);
      parts.push(new Uint8Array(head.buffer), nameBytes, stored);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x800, true);
      cen.setUint16(10, method, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, stored.length, true);
      cen.setUint32(24, bytes.length, true);
      cen.setUint16(28, nameBytes.length, true);
      /* ZIP64: an entry starting past 4 GB keeps its offset in an extra field */
      let extra = new Uint8Array(0);
      if (offset > 0xFFFFFFFF){
        const x = new DataView(new ArrayBuffer(12));
        x.setUint16(0, 0x0001, true); x.setUint16(2, 8, true);
        x.setBigUint64(4, BigInt(offset), true);
        extra = new Uint8Array(x.buffer);
        cen.setUint16(4, 45, true); cen.setUint16(6, 45, true);
        cen.setUint16(30, extra.length, true);
        cen.setUint32(42, 0xFFFFFFFF, true);
      } else cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), nameBytes, extra);
      offset += 30 + nameBytes.length + stored.length;
    },
    finish(){
      const cenSize = central.reduce((a, p) => a + p.length, 0);
      const count = central.length / 3;
      /* ZIP64 end records when there are more than 65535 files or the
         archive passes 4 GB (the plain record only has 16/32-bit fields) */
      const z64 = count > 0xFFFF || offset > 0xFFFFFFFF || cenSize > 0xFFFFFFFF;
      const tail = [];
      if (z64){
        const r = new DataView(new ArrayBuffer(56));
        r.setUint32(0, 0x06064b50, true);
        r.setBigUint64(4, 44n, true);
        r.setUint16(12, 45, true); r.setUint16(14, 45, true);
        r.setBigUint64(24, BigInt(count), true);
        r.setBigUint64(32, BigInt(count), true);
        r.setBigUint64(40, BigInt(cenSize), true);
        r.setBigUint64(48, BigInt(offset), true);
        const loc = new DataView(new ArrayBuffer(20));
        loc.setUint32(0, 0x07064b50, true);
        loc.setBigUint64(8, BigInt(offset + cenSize), true);
        loc.setUint32(16, 1, true);
        tail.push(new Uint8Array(r.buffer), new Uint8Array(loc.buffer));
      }
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true);
      end.setUint16(8, Math.min(count, 0xFFFF), true);
      end.setUint16(10, Math.min(count, 0xFFFF), true);
      end.setUint32(12, Math.min(cenSize, 0xFFFFFFFF), true);
      end.setUint32(16, Math.min(offset, 0xFFFFFFFF), true);
      return new Blob([...parts, ...central, ...tail, new Uint8Array(end.buffer)],
                      { type: "application/zip" });
    }
  };
}
async function exportLibraryPack(){
  const { entries } = packPreviewData();
  if (!entries.length){ renderPackPreview(); return; }
  const job = beginJob("export");
  if (!job) return;
  const tick = makeYielder(job);
  try{
  const zip = makeZipWriter();
  const usedFolders = new Set();
  /* each song folder is self-contained (its own audio/cover/BGA), so
     a single folder can be taken out and loaded on its own; identical
     files are only de-duplicated within the same folder */
  const relFrom = (folder, fullPath) =>
    fullPath.startsWith(folder + "/") ? fullPath.slice(folder.length + 1)
                                      : "../../" + fullPath;
  const sourceName = { ojn:"O2JAM", bms:"BMS", djmax:"DJMAX" };
  let done = 0;
  for (const entry of entries){
    throwIfCancelled(job);
    setJobProgress(job, "已匯出 " + done + " / " + entries.length +
                   " 首，處理中：" + escapeHtml(entry.title),
                   done / entries.length);
    await tick(true); /* let progress paint + cancel land */
    let folder = sourceName[entry.kind] + "/" + sanitizeFolder(entry.title);
    if (usedFolders.has(folder.toLowerCase())){
      let n = 2;
      while (usedFolders.has((folder + " (" + n + ")").toLowerCase())) n++;
      folder = folder + " (" + n + ")";
    }
    usedFolders.add(folder.toLowerCase());
    const exportedFiles = new Map(); /* per-folder dedupe only */
    const sampleMap = {};
    await ensureOjmLoaded(entry);
    const ids = [...entry.samples.keys()]
      .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric:true }));
    let seq = 0;
    for (const id of ids){
      const sample = entry.samples.get(id);
      const dedupeKey = sample.record || sample.pakRec || sample.file || null;
      if (dedupeKey && exportedFiles.has(dedupeKey)){
        sampleMap[String(id)] = relFrom(folder, exportedFiles.get(dedupeKey));
        continue;
      }
      try{
        const { bytes, ext } = await sampleExportBytes(sample);
        const name = "audio/sample_" + String(++seq).padStart(3, "0") + "." +
                     ext.toLowerCase().replace(/[^a-z0-9]/g, "");
        await zip.add(folder + "/" + name, bytes, ext.toLowerCase() === "wav");
        sampleMap[String(id)] = name;
        if (dedupeKey) exportedFiles.set(dedupeKey, folder + "/" + name);
      }catch(e){
        if (isJobCancel(e)) throw e;
        /* missing sample: manifest notes it below */
      }
      if (seq % 20 === 0){
        throwIfCancelled(job);
        setJobProgress(job, "已匯出 " + done + " / " + entries.length +
                       " 首，處理中：" + escapeHtml(entry.title) +
                       "（音效 " + seq + " / " + ids.length + "）",
                       (done + seq / Math.max(1, ids.length)) / entries.length);
        await tick();
      }
    }
    let coverName = null;
    try{
      let coverBytes = null, coverExt = "jpg";
      if (entry.bga && entry.bga.coverRec){
        coverBytes = await recordBytes(entry.bga.coverRec);
        coverExt = (entry.bga.coverRec.name.match(/\.([^.]+)$/) || [])[1] || "jpg";
      } else if (entry.coverUrl){
        coverBytes = new Uint8Array(await (await fetch(entry.coverUrl)).arrayBuffer());
      }
      const coverKey = entry.bga && entry.bga.coverRec;
      if (coverKey && exportedFiles.has(coverKey)){
        coverName = relFrom(folder, exportedFiles.get(coverKey));
      } else if (coverBytes && coverBytes.length){
        coverName = "cover." + coverExt.toLowerCase().replace(/[^a-z0-9]/g, "");
        await zip.add(folder + "/" + coverName, coverBytes);
        if (coverKey) exportedFiles.set(coverKey, folder + "/" + coverName);
      }
    }catch(e){}
    const bgaInfo = { video: null, videoStart: 0, images: {} };
    if (entry.bga){
      bgaInfo.videoStart = entry.bga.videoStart || 0;
      if (entry.bga.videoRec){
        try{
          if (exportedFiles.has(entry.bga.videoRec)){
            bgaInfo.video = relFrom(folder, exportedFiles.get(entry.bga.videoRec));
          } else {
            const ext = (entry.bga.videoRec.name.match(/\.([^.]+)$/) || [])[1] || "mp4";
            bgaInfo.video = "bga/video." + ext.toLowerCase().replace(/[^a-z0-9]/g, "");
            await zip.add(folder + "/" + bgaInfo.video, await recordBytes(entry.bga.videoRec));
            exportedFiles.set(entry.bga.videoRec, folder + "/" + bgaInfo.video);
          }
        }catch(e){ bgaInfo.video = null; }
      }
      if (entry.bga.imageRecs){
        for (const [id, rec] of entry.bga.imageRecs){
          try{
            const ext = (rec.name.match(/\.([^.]+)$/) || [])[1] || "jpg";
            const name = "bga/img_" + id + "." + ext.toLowerCase().replace(/[^a-z0-9]/g, "");
            await zip.add(folder + "/" + name, await recordBytes(rec));
            bgaInfo.images[id] = name;
          }catch(e){}
        }
      }
    }
    const chartJson = {
      format: "o2chart", version: 1,
      charts: entry.charts.map(c => ({
        label: c.label, level: c.level || 0,
        keyMode: chartKeyMode(entry, c) || "7K", duration: c.duration,
        headerDuration: c.headerDuration || c.duration, trimSec: c.trimSec || 0,
        notes: c.notes, autoplay: c.autoplay, beatTimes: c.beatTimes || [],
        tempo: c.tempo || [],          /* BPM changes / STOPs (scroll + S01 chart id) */
        scratch: !!c.scratch,
        bgaEvents: c.bgaEvents || entry.bgaEvents || []
      }))
    };
    /* S01 chart fingerprints, computed from the same charts written above */
    const packChartIds = await Promise.all(entry.charts.map(c =>
      typeof computeChartId === "function" ? computeChartId(entry.kind, c).catch(() => null) : null));
    if (typeof titleNormReady === "function") await titleNormReady();   /* display titles below */
    const manifest = {
      format: "o2pack", version: 2,       /* v2 adds optional fields only; v1 packs still load */
      title: entry.title, artist: entry.artist || "", genre: entry.genre || "",
      /* M01: original title above stays as-is; these are for display/search */
      ...(typeof titleMetaFields === "function" ? titleMetaFields(entry.title, entry.textEncoding) : {}),
      textEncoding: entry.textEncoding || null, songId: entry.id,
      bpm: entry.bpm, sourceKind: entry.kind, sourceFile: entry.fileName || "",
      noter: entry.noter || "",
      /* level keeps the original value (0 = unmarked, e.g. BMS
         #PLAYLEVEL 0) with an explicit note instead of a fake level */
      charts: entry.charts.map(c => ({ label: c.label, level: c.level || 0,
                                        keyMode: chartKeyMode(entry, c) || "7K",
                                        ...(c.level ? {} : { levelNote: entry.kind === "bms"
                                          ? "未標等級（原始 #PLAYLEVEL 為 0 或缺失）"
                                          : "未標等級" }),
                                        notes: c.notes.length,
                                        chartId: packChartIds[entry.charts.indexOf(c)] || null,
                                        duration: Math.round(c.duration) })),
      samples: sampleMap, cover: coverName, bga: bgaInfo,
      missing: entry.missingSamples || []
    };
    const enc = new TextEncoder();
    await zip.add(folder + "/chart.json", enc.encode(JSON.stringify(chartJson)), true);
    await zip.add(folder + "/manifest.json", enc.encode(JSON.stringify(manifest, null, 2)), true);
    done++;
  }
  throwIfCancelled(job);
  const blob = zip.finish();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "o2jam-library-" + entries.length + "songs.o2pack";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
  setPackInfo('<span class="ok">✓ 已匯出統一曲包</span> ' + entries.length +
    " 首（" + (blob.size / 1048576).toFixed(1) + " MB）。之後把 .o2pack 拖進來就能直接載入。", 1);
  }catch(err){
    /* cancelled export: the half-built zip is simply dropped, no
       partial file is ever downloaded */
    if (isJobCancel(err))
      setPackInfo("已取消匯出，未下載任何檔案，歌單不受影響。", 1);
    else
      setPackInfo('<span class="err">✕ 匯出失敗</span>：' +
                  escapeHtml(err && err.message || String(err)), 1);
  }finally{
    endJob(job);
  }
}
/* load unified packs found among records; returns consumed record paths */
async function loadUnifiedPacks(records, job, onProgress){
  const tick = makeYielder(job);
  const consumed = new Set();
  const manifests = records.filter(r => r.name.toLowerCase() === "manifest.json");
  const byPath = new Map(records.map(r => [r.path, r]));
  let lastEntry = null, done = 0;
  for (const man of manifests){
    throwIfCancelled(job);
    try{
      const manifest = JSON.parse(new TextDecoder().decode(await recordBytes(man)));
      if (manifest.format !== "o2pack") continue;
      const dir = man.dir;
      const kind0 = ["ojn", "bms", "djmax"].includes(manifest.sourceKind)
        ? manifest.sourceKind : "bms";
      const inPack = dir ? scopeRecords(dir)
        : records.filter(r => !r.dir);
      /* same pack re-selected: entry already built, just consume */
      const existing = man._parsed &&
        library.find(e => e.id === kind0 + ":pack:" + dir.toLowerCase());
      if (existing){
        lastEntry = existing;
        inPack.forEach(r => consumed.add(r.path));
        done++;
        if (onProgress) onProgress(done, manifests.length, manifest.title || man.path);
        await tick();
        continue;
      }
      /* a pack at the top level (manifest not in a folder) has dir "" */
      const byRel = new Map(inPack.map(r => [dir ? r.path.slice(dir.length + 1) : r.path, r]));
      const resolveRel = rel => {
        if (!rel) return null;
        if (byRel.has(rel)) return byRel.get(rel);
        const parts = (dir + "/" + rel).split("/");
        const out = [];
        for (const part of parts){
          if (part === "..") out.pop();
          else if (part && part !== ".") out.push(part);
        }
        return byPath.get(out.join("/")) || null;
      };
      const chartRec = byRel.get("chart.json");
      if (!chartRec) continue;
      const chartJson = JSON.parse(new TextDecoder().decode(await recordBytes(chartRec)));
      const samples = new Map();
      for (const [id, rel] of Object.entries(manifest.samples || {})){
        const rec = resolveRel(rel);
        if (rec) samples.set(isNaN(Number(id)) || id.trim() === "" ? id : Number(id),
                             { kind:"record", record: rec, name: rec.name });
      }
      /* BMS sample ids are 2-char strings; DJMAX/OJN numeric */
      if (manifest.sourceKind === "bms"){
        const fixed = new Map();
        samples.forEach((v, k) => fixed.set(String(k).padStart(2, "0").toUpperCase(), v));
        samples.clear(); fixed.forEach((v, k) => samples.set(k, v));
      }
      const charts = chartJson.charts.map(c => ({
        label: c.label, level: c.level || 0, keyMode: c.keyMode || null,
        notes: c.notes,
        autoplay: c.autoplay, beatTimes: c.beatTimes || [],
        ...(Array.isArray(c.tempo) && c.tempo.length ? { tempo: c.tempo } : {}),
        ...(c.scratch ? { scratch: true } : {}),
        bgaEvents: c.bgaEvents || [], trimSec: c.trimSec || 0,
        duration: c.duration, headerDuration: c.headerDuration || c.duration
      }));
      const coverRec = resolveRel(manifest.cover);
      const bga = manifest.bga || {};
      const videoRec = resolveRel(bga.video);
      /* BGA frames + cover decode lazily on display/play, not here */
      const images = new Map(), imageRecs = new Map();
      for (const [id, rel] of Object.entries(bga.images || {})){
        const rec = resolveRel(rel);
        if (rec) imageRecs.set(id, rec);
      }
      const kind = ["ojn", "bms", "djmax"].includes(manifest.sourceKind)
        ? manifest.sourceKind : "bms";
      const entry = {
        id: kind + ":pack:" + dir.toLowerCase(), kind, packed: true,
        title: manifest.title, artist: manifest.artist, noter: manifest.noter || manifest.artist,
        textEncoding: manifest.textEncoding || undefined, packSongId: manifest.songId || null,
        packChartIds: (manifest.charts || []).map(c => c && c.chartId || null),
        fileName: manifest.sourceFile || man.path, dir,
        genre: manifest.genre || "", bpm: manifest.bpm || 120,
        charts, samples, decoded: false,
        referencedCount: samples.size,
        missingSamples: manifest.missing || [],
        wavDefs: new Map([...samples.keys()].map(k => [k, ""])),
        pakName: kind === "djmax" ? "統一曲包" : null,
        ojmName: kind === "ojn" ? "統一曲包" : null,
        coverUrl: null,
        bga: (coverRec || videoRec || imageRecs.size) ? {
          coverRec, coverImg: null,
          videoRec, videoStart: bga.videoStart || 0,
          events: charts[0] ? charts[0].bgaEvents : [], images, imageRecs
        } : null,
        bgaLabel: videoRec ? "影片 BGA（統一曲包）"
          : imageRecs.size ? "圖片 BGA（統一曲包）"
          : coverRec ? "封面背景（統一曲包）" : "",
        baseDiagnostics: [], diagnostics: []
      };
      upsertEntry(entry);
      man._parsed = true;
      lastEntry = entry;
      inPack.forEach(r => consumed.add(r.path));
      done++;
      if (onProgress) onProgress(done, manifests.length, entry.title);
    }catch(e){
      if (isJobCancel(e)) throw e;
      fileIssues.failed.set(man.path, "「" + man.path + "」統一曲包讀取失敗：" + e.message);
    }
    await tick();
  }
  return { consumed, lastEntry };
}

