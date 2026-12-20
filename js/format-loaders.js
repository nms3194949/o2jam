"use strict";
/* ---------------- format loaders (extensible registry) ---------------- */
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
/* Snapshot everything a load batch can mutate, so cancelling and
   choosing 捨棄 restores the library exactly as it was. Entry objects
   are replaced (not mutated) by upsertEntry, so keeping the old array
   is enough; BMS pairing mutates entries in place, but only entries
   from this batch or folders the batch touched, and re-pairing them
   after a restore is harmless (same records, same result). */
function snapshotLibraryState(){
  return {
    library: library.slice(),
    selected: selected ? { entry: selected.entry, chartIdx: selected.chartIdx } : null,
    pendingOjn: new Map(pendingOjn), pendingOjm: new Map(pendingOjm),
    pendingPt: new Map(pendingPt), pendingPak: new Map(pendingPak),
    bmsEntries: new Map(bmsEntries),
    allRecordsLen: allRecords.length,
    recordKeys: new Set(recordByPath.keys()),
    failed: new Map(fileIssues.failed),
    unsupported: new Map(fileIssues.unsupported),
    orphanOjms: orphanOjms.slice(), systemOjms: systemOjms.slice(),
    orphanPaks: orphanPaks.slice(),
    custom, entrySeq
  };
}
function restoreLibraryState(snap){
  library = snap.library;
  selected = snap.selected;
  const restoreMap = (target, source) => {
    target.clear();
    source.forEach((v, k) => target.set(k, v));
  };
  restoreMap(pendingOjn, snap.pendingOjn);
  restoreMap(pendingOjm, snap.pendingOjm);
  restoreMap(pendingPt, snap.pendingPt);
  restoreMap(pendingPak, snap.pendingPak);
  restoreMap(bmsEntries, snap.bmsEntries);
  allRecords.length = snap.allRecordsLen;
  for (const key of [...recordByPath.keys()])
    if (!snap.recordKeys.has(key)) recordByPath.delete(key);
  rebuildRecordIndex();
  fileIssues.failed = snap.failed;
  fileIssues.unsupported = snap.unsupported;
  orphanOjms = snap.orphanOjms;
  systemOjms = snap.systemOjms;
  orphanPaks = snap.orphanPaks;
  custom = snap.custom;
  entrySeq = snap.entrySeq;
  djmaxScoreCache.clear();
}
const zipDirCache = new Map(); /* name|size|mtime -> zip entries, so
                                  re-selecting the same pack skips the
                                  full-file read + directory parse */

async function handleFiles(fileList, existingJob){
  /* items: FileList, File[], or [{ file, path }] from folder drop */
  const items = [...fileList].map(it => it && it.file
    ? it
    : { file: it, path: it.webkitRelativePath || it.name });
  if (!items.length){ if (existingJob) endJob(existingJob); return; }
  const job = existingJob || beginJob("load");
  if (!job) return; /* another job is running; toast already shown */
  const tick = makeYielder(job);
  const snapshot = snapshotLibraryState();
  const beforeIds = new Set(snapshot.library.map(e => e.id));
  let issueCount = 0, lastEntry = null, customFile = null, audioCount = 0;
  let zipCount = 0, processed = 0, totalFiles = items.length;
  let ojnTouched = false, djmaxNewPak = false, customLoaded = false;
  const djmaxNewPtPaths = new Set(), newBmsIds = new Set();
  const ojnTouchedBases = new Set();   /* only these OJN songs (and ones whose OJM pairing changes) are rebuilt */
  let skipped5k = 0; /* 5K charts are not offered (DJMAX and BMS) */
  const hasChartName = name => /\.(ojn|ojm|bms|bme|bml|pt|pak|zip|o2pack)$/i.test(name);
  const hasChart = items.some(it => hasChartName(it.file.name));

  /* Build library entries from whatever has parsed so far. Only the
     songs this batch can affect are re-paired: new BMS charts, BMS
     charts whose folder gained files, new DJMAX PTs (all PTs when a
     new PAK arrived), and OJN only when a new OJN/OJM was parsed. */
  const finalize = async () => {
    if (ojnTouched){
      setJobProgress(job, "配對 OJN／OJM…", 0.92);
      await rebuildOjnEntries(job, ojnTouchedBases);
    }
    const newDirs = new Set();
    for (let i = snapshot.allRecordsLen; i < allRecords.length; i++)
      newDirs.add(allRecords[i].dir);
    const toPair = [...bmsEntries.values()].filter(entry =>
      newBmsIds.has(entry.id) || !entry._pairedOnce ||
      [...newDirs].some(d => dirInScope(d, entry.dir || "")));
    let done = 0;
    for (const entry of toPair){
      throwIfCancelled(job);
      done++;
      setJobProgress(job, "配對音效與封面 " + done + " / " + toPair.length +
                     "：" + escapeHtml(entry.title),
                     0.92 + 0.05 * done / Math.max(1, toPair.length));
      await pairBmsSamples(entry);
      await tick();
    }
    if (djmaxNewPak || djmaxNewPtPaths.size){
      setJobProgress(job, "配對 DJMAX 譜面與音源…", 0.98);
      await rebuildDjmaxEntries(job, djmaxNewPak ? null : djmaxNewPtPaths);
    }
  };
  const selectLast = () => {
    /* a ☁ download (quiet job) never moves the selection: the player may
       have picked another song meanwhile; selectEntry / startGame select
       the downloaded song themselves when it is still the one picked */
    if (job.quiet) return;
    if (!lastEntry || !library.includes(lastEntry)){
      const dj = library.filter(e => e.kind === "djmax" && !beforeIds.has(e.id));
      if (dj.length) lastEntry = dj[dj.length - 1];
    }
    if ((!lastEntry || !library.includes(lastEntry)) && pendingOjn.size){
      const entries = library.filter(e => e.kind === "ojn" && !beforeIds.has(e.id));
      if (entries.length) lastEntry = entries[entries.length - 1];
    }
    if (lastEntry && library.includes(lastEntry)){
      const order = lastEntry.kind === "ojn" ? [1, 0, 2] : [0];
      const pick = order.find(d => lastEntry.charts[d] && lastEntry.charts[d].notes.length);
      if (pick !== undefined) selectEntry(lastEntry, pick);
    }
  };

  try{
    /* expand ZIPs into records first (entries stay compressed until used) */
    const records = [];
    for (let zi = 0; zi < items.length; zi++){
      const it = items[zi];
      throwIfCancelled(job);
      const path = it.path.replace(/\\/g, "/");
      if (/\.(zip|o2pack)$/i.test(it.file.name)){
        setJobProgress(job, "讀取 ZIP 目錄 " + (zi + 1) + " / " + items.length +
                       "：" + escapeHtml(it.file.name),
                       0.1 * zi / items.length);
        try{
          const cacheKey = it.file.name + "|" + it.file.size + "|" +
                           (it.file.lastModified || 0);
          let entries = zipDirCache.get(cacheKey);
          if (!entries){
            const bytes = new Uint8Array(await it.file.arrayBuffer());
            throwIfCancelled(job);
            entries = parseZipEntries(bytes,
              it.file.name.replace(/\.(zip|o2pack)$/i, ""));
            zipDirCache.set(cacheKey, entries);
          }
          entries.forEach(en => records.push(
            makeRecord(en.name, en.path, null, en)));
          zipCount++;
          fileIssues.failed.delete(it.file.name);
        }catch(err){
          if (isJobCancel(err)) throw err;
          issueCount++;
          fileIssues.failed.set(it.file.name, "「" + it.file.name + "」" + err.message);
        }
      } else {
        records.push(makeRecord(it.file.name, path, it.file, null));
      }
      await tick();
    }
    totalFiles = records.length;

    const pack = await loadUnifiedPacks(records, job, (done, total, title) =>
      setJobProgress(job, "載入統一曲包 " + done + " / " + total + "：" +
                     escapeHtml(title), 0.1 + 0.1 * done / Math.max(1, total)));
    if (pack.lastEntry) lastEntry = pack.lastEntry;

    /* read small chart files ahead, 8 at a time: disk/zip reads overlap
       with parsing instead of strictly one after another */
    const AHEAD = 8, prefetched = new Map();
    const wantsBytes = r => /\.(ojn|bms|bme|bml|pt)$/i.test(r.name) && !r._parsed;
    const prefetch = from => {
      for (let k = from; k < Math.min(records.length, from + AHEAD); k++){
        const r = records[k];
        if (!prefetched.has(k) && wantsBytes(r) && !pack.consumed.has(r.path)){
          const p = recordBytes(r); p.catch(() => {});
          prefetched.set(k, p);
        }
      }
    };
    const bytesOf = async (i, r) => {
      const p = prefetched.get(i);
      if (p){ prefetched.delete(i); return p; }
      return recordBytes(r);
    };
    for (let i = 0; i < records.length; i++){
      const rec = records[i];
      processed = i + 1;
      prefetch(i);
      throwIfCancelled(job);
      if (i === records.length - 1 || performance.now() - (handleFiles._lastUi || 0) > 100){
        handleFiles._lastUi = performance.now();
        setJobProgress(job, "已處理 " + processed + " / " + records.length +
                     "：" + escapeHtml(rec.path),
                     0.2 + 0.7 * processed / Math.max(1, records.length));
      }
      if (pack.consumed.has(rec.path)){ await tick(); continue; }
      const lower = rec.name.toLowerCase();
      try{
        fileIssues.failed.delete(rec.name);
        fileIssues.unsupported.delete(rec.name);
        if (lower.endsWith(".ojn")){
          /* already-parsed charts are not re-parsed on re-load */
          if (!rec._parsed || !pendingOjn.has(baseName(rec.name))){
            pendingOjn.set(baseName(rec.name),
              { fileName: rec.name,
                parsed: parseOjn((await bytesOf(i, rec)).buffer, settings.titleEncoding) });
            rec._parsed = true;
            rec._bytes = null; /* parsed charts/cover are kept; the raw file isn't needed */
            ojnTouched = true; ojnTouchedBases.add(baseName(rec.name));
          }
        } else if (lower.endsWith(".ojm")){
          if (!rec._parsed || !pendingOjm.has(baseName(rec.name))){
            /* lazy: the sample bank (often 5–30 MB each, GBs per folder) is read
               and decrypted only when the song is selected or played */
            const head = await recordHeadBytes(rec, 16);
            pendingOjm.set(baseName(rec.name),
              { fileName: rec.name, rec,
                parsed: { lazy: true, samples: new Map(), diagnostics: [],
                          signature: decodeLegacyString(head.subarray(0, 4)) } });
            rec._parsed = true;
            ojnTouched = true; ojnTouchedBases.add(baseName(rec.name));
          }
        } else if (/\.(bms|bme|bml)$/.test(lower)){
          const id = "bms:" + rec.path.toLowerCase();
          if (rec._parsed && bmsEntries.has(id)){
            lastEntry = bmsEntries.get(id);
          } else {
            const parsed = parseBms((await bytesOf(i, rec)).buffer, rec.name,
                                    settings.titleEncoding);
            if (bmsIs5kChart(parsed.charts[0] && parsed.charts[0].keyMode)){
              skipped5k++; rec._parsed = true; rec._bytes = null;
              library = library.filter(e => e.id !== id); bmsEntries.delete(id);
              await tick(); continue;
            }
            const entry = {
              id, kind: "bms",
              title: parsed.title, artist: parsed.artist,
              noter: parsed.artist, fileName: rec.name, dir: rec.dir,
              genre: parsed.genre, bpm: parsed.bpm, charts: parsed.charts,
              wavDefs: parsed.wavDefs, bmpDefs: parsed.bmpDefs,
              bgaEvents: parsed.bgaEvents, referencedIds: parsed.referencedIds,
              stageFile: parsed.stageFile, banner: parsed.banner,
              sourceBytes: parsed.sourceBytes, sourceFileName: parsed.sourceFileName,
              samples: new Map(), coverUrl: null, decoded: false,
              baseDiagnostics: parsed.diagnostics, diagnostics: parsed.diagnostics
            };
            bmsEntries.set(entry.id, entry);
            upsertEntry(entry);
            newBmsIds.add(entry.id);
            rec._parsed = true;
            lastEntry = entry;
          }
        } else if (lower.endsWith(".pt")){
          if (djIs5kChart(rec.name)){ skipped5k++; rec._parsed = true; await tick(); continue; }
          if (!rec._parsed || !pendingPt.has(rec.path)){
            const bytes = await bytesOf(i, rec);
            if (!detectPtHeader(bytes)) throw new Error("副檔名是 .pt，但檔頭不是 PTFF");
            const parsedPt = parsePt(bytes.buffer.slice(bytes.byteOffset,
                                                        bytes.byteOffset + bytes.byteLength),
                                     rec.name);
            rec._parsed = true;
            if (djIs5kChart(rec.name, parsedPt.mode)){ skipped5k++; await tick(); continue; }
            pendingPt.set(rec.path, { fileName: rec.name, dir: rec.dir, parsed: parsedPt });
            djmaxNewPtPaths.add(rec.path);
          }
        } else if (lower.endsWith(".pak")){
          if (!rec._parsed || !pendingPak.has(rec.path)){
            const bytes = await recordBytes(rec);
            pendingPak.set(rec.path, { fileName: rec.name, dir: rec.dir,
                                       pak: parsePak(bytes, rec.name) });
            rec._parsed = true;
            djmaxNewPak = true;
          }
        } else if (AUDIO_EXT.test(lower) || (rec.blob && rec.blob.type.startsWith("audio/"))){
          audioCount++;
          if (!hasChart && items.length === 1) customFile = rec.blob;
        } else if (IMG_EXT.test(lower) || VIDEO_EXT.test(lower) ||
                   /\.(txt|ini|xml)$/i.test(lower)){
          /* cover / BGA / readme: kept as records for pairing */
        } else if (!zipCount || records.length < 60){
          issueCount++;
          fileIssues.unsupported.set(rec.name,
            "「" + rec.name + "」是不支援的格式（支援 .ojn／.ojm、.bms／.bme、DJMAX .pt／.pak、.zip 與一般音樂檔）。");
        }
      }catch(err){
        if (isJobCancel(err)) throw err;
        issueCount++;
        fileIssues.failed.set(rec.name, "「" + rec.name + "」" + err.message);
      }
      await tick();
    }
    await finalize();
    if (customFile){
      await handleAudioFile(customFile, job);
      customLoaded = true;
    }
    selectLast();
    renderLibrary();
    refreshMenu();
    const summary = [];
    const ojnCount = library.filter(e => e.kind === "ojn").length;
    const bmsCount = library.filter(e => e.kind === "bms").length;
    const djCount = library.filter(e => e.kind === "djmax").length;
    if (ojnCount) summary.push("OJN 歌曲 " + ojnCount + " 首");
    if (bmsCount) summary.push("BMS 譜面 " + bmsCount + " 張");
    if (djCount) summary.push("DJMAX 譜面 " + djCount + " 張");
    if (zipCount) summary.push("ZIP " + zipCount + " 包");
    if (skipped5k) summary.push("略過 5K 譜面 " + skipped5k + " 張");
    if (customLoaded) summary.push("自動生譜 1 首");
    if (audioCount && hasChart) summary.push("音效檔 " + audioCount + " 個已配對");
    setLoaderInfo(
      summary.length
        ? '<span class="ok">✓ ' + summary.join("、") + "</span>，在歌單選難度後按開始演奏。"
        : (issueCount ? "載入完成，未配對／讀不到的檔案見下方摘要。" : ""),
      1);
  }catch(err){
    if (!isJobCancel(err)){
      /* unexpected failure: keep whatever loaded, stay operable */
      try{ await finalize(); }catch(e){ /* best effort */ }
      renderLibrary();
      refreshMenu();
      setLoaderInfo('<span class="err">✕ 載入中斷</span>：' +
        escapeHtml(err && err.message || String(err)) +
        "。已載入的部分保留在歌單。", 1);
    } else {
      /* Cancelled: finish pairing what already parsed, then let the
         user keep the partial load or roll the whole batch back.
         Cancelling again during this finalize discards everything. */
      job.cancelled = false;
      job.finalizing = true;
      syncJobUI();
      let finalizeOk = true;
      try{
        setJobProgress(job, "已取消，整理已載入部分…（再按取消則全部捨棄）", 0.95);
        await finalize();
      }catch(e2){ finalizeOk = false; }
      const newCount = library.filter(e => !beforeIds.has(e.id)).length;
      const changed = newCount > 0 || library.length !== snapshot.library.length;
      let keep = false;
      if (finalizeOk && changed){
        keep = await askKeepOrDiscard(job,
          "已取消載入（處理了 " + processed + " / " + totalFiles +
          " 個檔案）。已載入 " + newCount + " 首新歌，要保留還是捨棄這次載入？");
      }
      if (keep){
        selectLast();
        renderLibrary();
        refreshMenu();
        setLoaderInfo('<span class="ok">已取消載入，保留已載入的 ' + newCount +
          " 首新歌</span>（處理了 " + processed + " / " + totalFiles +
          " 個檔案）。歌單可正常使用。", 1);
      } else {
        restoreLibraryState(snapshot);
        renderLibrary();
        refreshMenu();
        setLoaderInfo("已取消載入" +
          (changed || !finalizeOk ? "並捨棄這次載入的內容，歌單恢復原狀" : "") +
          "。", 1);
      }
    }
  }finally{
    endJob(job);
  }
}

