"use strict";
/* ---------------- library ---------------- */
const pendingOjn = new Map(), pendingOjm = new Map();
const bmsEntries = new Map();          // fileName -> entry
const audioPool = new Map();           // lower filename -> File
const audioPoolStem = new Map();       // lower stem -> File
const fileIssues = { failed:new Map(), unsupported:new Map() }; // fileName -> message
let orphanOjms = [], systemOjms = [];  // unpaired .ojm file names / system .ojm file names
let issuePanelOpen = false, issueSig = "";
let songTab = "all", songScope = "all", sortKey = "title", sortDir = 1;
let scoreFilter = "all";        /* S02: all | unplayed | uncleared | unfc */
let currentRows = [], lastSelectedKey = "";
const favorites = new Set();           // "entryId:chartIdx", this session only
const ROW_H = 28;
let entrySeq = 0;
const baseName = name => name.replace(/\.[^.]+$/, "").toLowerCase();
const fileStem = name => baseName(name.split(/[\\/]/).pop());

function upsertEntry(entry){
  const idx = library.findIndex(e => e.id === entry.id);
  if (idx >= 0){
    entry.addedAt = library[idx].addedAt;
    library[idx] = entry;
    if (selected && selected.entry.id === entry.id) selected.entry = entry;
  } else {
    entry.addedAt = ++entrySeq;
    library.push(entry);
  }
  return entry;
}
function builtinEntries(){
  return TRACKS.map(tr => ({
    id: "builtin:" + tr.id, kind: "builtin", title: tr.title, artist: tr.desc,
    genre: { neon:"Dance", soda:"Funk", rain:"Techno", warm:"Etc" }[tr.id] || "Etc",
    noter: "內建示範", fileName: "內建",
    bpm: tr.bpm, track: tr, samples: new Map(), diagnostics: [], coverUrl: null,
    charts: [builtinChart(tr)]
  }));
}
function builtinChart(tr){
  return { label: DIFFS[settings.diff].name, level: 0,
           notes: buildBuiltinChart(tr, settings.diff), autoplay: [], beatTimes: [],
           duration: tr.beats * 60 / tr.bpm, headerDuration: tr.beats * 60 / tr.bpm };
}
const SYSTEM_OJM = new Set(["bgeffect","bgm","bgmwinter","event","o2planetnpc"]);
const stripDupSuffix = base => base.replace(/\s*\(\d+\)$/, "").replace(/\s*-\s*複製$/, "").trim();
const isSystemOjm = fileName => {
  const b = baseName(fileName);
  return SYSTEM_OJM.has(b) || /^o2planet/.test(b) || /^bgm(winter|summer|spring|autumn|fall)?$/.test(b);
};
/* Read + decrypt an OJN entry's OJM the first time it is needed. The parsed
   samples are copied into the Map the entry already holds, so every
   reference (entry.samples, rebuilds after an encoding change) stays valid. */
function ensureOjmLoaded(entry){
  const item = entry && entry.kind === "ojn" ? entry.ojmItem : null;
  if (!item || !item.parsed || !item.parsed.lazy) return Promise.resolve(false);
  if (item._loading) return item._loading;
  item._loading = (async () => {
    try{
      const bytes = await recordBytes(item.rec);
      const parsed = parseOjm(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      parsed.samples.forEach((s, id) => item.parsed.samples.set(id, s));
      item.parsed.signature = parsed.signature;
      item.parsed.diagnostics = parsed.diagnostics || [];
      item.parsed.lazy = false;
      for (const e of library) if (e.ojmItem === item){
        e.ojmSignature = parsed.signature;
        e.diagnostics = e.diagnostics.concat(item.parsed.diagnostics);
        e.decoded = false;
      }
      return true;
    }catch(err){
      item.parsed.lazy = false;
      for (const e of library) if (e.ojmItem === item)
        e.diagnostics = e.diagnostics.concat(["OJM「" + item.fileName + "」讀取失敗：" + err.message]);
      return false;
    }finally{ item._loading = null; }
  })();
  return item._loading;
}
/* onlyBases (optional): the OJN/OJM base names a load just touched. Only
   those songs, plus any song whose OJM pairing changed, are rebuilt; the
   rest keep their entries (and everything cached on them). Without it
   every OJN song is rebuilt (e.g. after changing the title encoding). */
async function rebuildOjnEntries(job, onlyBases){
  const tick = makeYielder(job);
  const usedOjm = new Set();
  const assignment = new Map(); // ojn base -> ojm item
  const ojmByBase = new Map();
  for (const [base, item] of pendingOjm) ojmByBase.set(base, item);
  const claim = (ojnBase, ojmBase) => {
    const item = ojmByBase.get(ojmBase);
    if (!item || usedOjm.has(item) || assignment.has(ojnBase)) return false;
    assignment.set(ojnBase, item); usedOjm.add(item); return true;
  };
  // pass 1: exact name / name recorded inside the OJN
  for (const [base, item] of pendingOjn){
    if (claim(base, base)) continue;
    const recorded = item.parsed.header.ojmFile;
    if (recorded) claim(base, baseName(recorded));
  }
  // pass 2: duplicate-download suffix, e.g. o2ma1007(1).ojm -> o2ma1007.ojn
  for (const [base, item] of pendingOjn){
    await tick();
    if (assignment.has(base)) continue;
    claim(base, stripDupSuffix(base));
    if (!assignment.has(base)){
      for (const [ojmBase, ojmItem] of pendingOjm){
        if (!usedOjm.has(ojmItem) && stripDupSuffix(ojmBase) === stripDupSuffix(base)){
          assignment.set(base, ojmItem); usedOjm.add(ojmItem); break;
        }
      }
    }
    if (!assignment.has(base) && item.parsed.header.ojmFile)
      claim(base, stripDupSuffix(baseName(item.parsed.header.ojmFile)));
  }
  // pass 3: tolerant name match (case / full-half-width / dup suffix /
  // loose separators), then unique-candidate inference
  for (const [base, item] of pendingOjn){
    await tick();
    if (assignment.has(base)) continue;
    const wanted = [base, item.parsed.header.ojmFile ? baseName(item.parsed.header.ojmFile) : ""]
      .filter(Boolean);
    for (const [ojmBase, ojmItem] of pendingOjm){
      if (usedOjm.has(ojmItem)) continue;
      if (wanted.some(w => normalizeFileName(w + ".ojm") === normalizeFileName(ojmBase + ".ojm") ||
                           looseStem(w) === looseStem(ojmBase))){
        assignment.set(base, ojmItem); usedOjm.add(ojmItem); break;
      }
    }
  }
  {
    const needy = [...pendingOjn.keys()].filter(b => !assignment.has(b));
    const free = [...pendingOjm.values()].filter(it => !usedOjm.has(it) && !isSystemOjm(it.fileName));
    if (needy.length === 1 && free.length === 1){
      assignment.set(needy[0], free[0]); usedOjm.add(free[0]);
    }
  }
  /* id → index, so each song is found without scanning the whole library
     (a cloud download used to rebuild every OJN song with two scans each) */
  const idxOf = new Map();
  library.forEach((e, i) => idxOf.set(e.id, i));
  let dropTutorial = false;
  const upsertFast = entry => {
    const i = idxOf.get(entry.id);
    if (i != null && library[i] && library[i].id === entry.id){
      entry.addedAt = library[i].addedAt;
      library[i] = entry;
      if (selected && selected.entry.id === entry.id) selected.entry = entry;
    } else { upsertEntry(entry); idxOf.set(entry.id, library.indexOf(entry)); }
  };
  for (const [base, item] of pendingOjn){
    await tick();
    /* the client's built-in 新手教學 chart: not a song, never listed */
    if (/^tutorial$/i.test(base)){ dropTutorial = true; continue; }
    const ojmItem = assignment.get(base) || null;
    const pi = idxOf.get("ojn:" + base);
    const prev = pi != null && library[pi] && library[pi].id === "ojn:" + base ? library[pi] : null;
    if (onlyBases && prev && !onlyBases.has(base) && (prev.ojmItem || null) === ojmItem) continue;   /* unchanged */
    const { header, charts, coverBytes, diagnostics } = item.parsed;
    const text = header.rawText
      ? decodeTextGroup(header.rawText, settings.titleEncoding) : header;
    const sameOjm = prev && ojmItem && prev.ojmName === ojmItem.fileName &&
                    prev.samples === ojmItem.parsed.samples;
    const coverUrl = prev && prev.coverUrl ? prev.coverUrl
      : (coverBytes && coverBytes.length > 100
          ? URL.createObjectURL(new Blob([coverBytes], { type:"image/jpeg" })) : null);
    const coverImg = prev && prev.coverImg ? prev.coverImg : null;
    const entry = {
      id: "ojn:" + base, kind: "ojn",
      title: text.title || item.fileName.replace(/\.[^.]+$/, ""), textEncoding: text.encoding,
      artist: text.artist, noter: text.noter, bpm: header.bpm,
      genre: GENRE_NAMES[header.genre] || "Etc",
      ojnName: item.fileName, fileName: item.fileName,
      ojmName: ojmItem ? ojmItem.fileName : null,
      ojmRecorded: header.ojmFile || "",
      ojmSignature: ojmItem ? ojmItem.parsed.signature : null,
      samples: ojmItem ? ojmItem.parsed.samples : new Map(),
      ojmItem,
      decoded: sameOjm ? prev.decoded : false,
      decodeFailed: sameOjm ? prev.decodeFailed : 0,
      coverUrl, coverImg,
      charts: charts.map((c, d) => ({ ...c, label: DIFF_CODES[d] })),
      diagnostics: [...diagnostics, ...(ojmItem ? ojmItem.parsed.diagnostics : [])]
    };
    entry.charts.forEach(c => {
      if (!c.notes.length)
        entry.diagnostics.push(c.label + " 難度音符數為 0（header 記載 " +
          c.headerNoteCount + "），該難度無法遊玩。");
    });
    upsertFast(entry);
  }
  if (dropTutorial) library = library.filter(e => !/^ojn:tutorial$/i.test(e.id));
  orphanOjms = []; systemOjms = [];
  for (const item of pendingOjm.values()){
    if (usedOjm.has(item)) continue;
    if (isSystemOjm(item.fileName)) systemOjms.push(item.fileName);
    else orphanOjms.push(item.fileName);
  }
}

async function pairBmsSamples(entry){
  const scope = scopeRecords(entry.dir || "");
  const samples = new Map(), missing = [], inferred = [];
  const referenced = entry.referencedIds || new Set(entry.wavDefs.keys());
  for (const id of referenced){
    const fileName = entry.wavDefs.get(id);
    if (!fileName) continue; /* undefined id already in diagnostics */
    const { rec, how } = findRecordEx(scope, entry.dir || "", fileName);
    if (rec){
      samples.set(id, { kind:"record", record: rec, name: fileName });
      if (how !== "exact" && rec.name.toLowerCase() !== baseOf(fileName).toLowerCase())
        inferred.push(fileName + " → " + rec.name);
    } else missing.push(fileName);
  }
  /* single-BGM charts: if exactly one audio file sits in the folder,
     it is the BGM even when the referenced name differs completely */
  if (missing.length === 1 && referenced.size === 1){
    const folderAudio = scope.filter(r => r.dir === (entry.dir || "") && AUDIO_EXT.test(r.name));
    if (folderAudio.length === 1){
      const id = [...referenced][0];
      samples.set(id, { kind:"record", record: folderAudio[0], name: missing[0] });
      inferred.push(missing[0] + " → " + folderAudio[0].name + "（同資料夾唯一音檔推斷）");
      missing.length = 0;
    }
  }
  entry.inferredMatches = inferred;
  const oldSamples = entry.samples;
  if (oldSamples) samples.forEach((s, id) => {
    const old = oldSamples.get(id);
    if (old && old.buffer && old.record === s.record) s.buffer = old.buffer;
  });
  entry.samples = samples;
  entry.decoded = samples.size > 0 && [...samples.values()].every(s => s.buffer);
  entry.missingSamples = missing;
  entry.referencedCount = referenced.size;

  /* cover: #STAGEFILE / #BANNER first, then a folder JPG/PNG */
  let coverRec = null;
  for (const name of [entry.stageFile, entry.banner]){
    if (name && IMG_EXT.test(name)){
      coverRec = findRecord(scope, entry.dir || "", name);
      if (coverRec) break;
    }
  }
  const folderImages = scope.filter(r => r.dir === (entry.dir || "") && IMG_EXT.test(r.name));
  if (!coverRec && folderImages.length){
    coverRec = folderImages.slice().sort((a, b) => {
      const score = r => /cover|stage|banner|jacket|封面/i.test(r.name) ? 0 : 1;
      return score(a) - score(b) || b.size - a.size;
    })[0];
  }

  /* BGA: #BMP images by channel, a BMP/folder video, else the cover.
     Video choice probes AVI codecs: a playable MP4/WebM in the same
     folder beats an unplayable AVI (VP7 & friends), while a playable
     AVI the chart references still wins. */
  const images = new Map(), imageRecs = new Map();
  const oldImages = entry.bga && entry.bga.images;
  let videoRec = null, videoStart = 0, referencedVideo = null;
  const referencedVideos = [];
  for (const [id, fileName] of (entry.bmpDefs || new Map())){
    const rec = findRecord(scope, entry.dir || "", fileName);
    if (!rec) continue;
    if (VIDEO_EXT.test(rec.name)){
      if (!referencedVideos.includes(rec)) referencedVideos.push(rec);
      if (!referencedVideo){
        referencedVideo = rec;
        const ev = (entry.bgaEvents || []).find(e => e.bmpId === id);
        videoStart = ev ? ev.time : 0;
      }
    } else if (IMG_EXT.test(rec.name)){
      /* decode lazily on first play; keep frames already decoded */
      imageRecs.set(id, rec);
      if (oldImages && oldImages.has(id)) images.set(id, oldImages.get(id));
    }
  }
  const folderVideos = scope.filter(r => r.dir === (entry.dir || "") && VIDEO_EXT.test(r.name));
  const videoCandidates = [...new Set([...referencedVideos, ...folderVideos])];
  let chosenAviInfo = null, bypassed = null;
  if (videoCandidates.length){
    const hasNative = videoCandidates.some(r => /\.(mp4|m4v|webm|mov)$/i.test(r.name));
    const hasAvi = videoCandidates.some(r => /\.avi$/i.test(r.name));
    if (hasNative && hasAvi){
      const chosen = await chooseVideoRec(videoCandidates, referencedVideo);
      videoRec = chosen.rec;
      chosenAviInfo = chosen.info;
      if (referencedVideo && videoRec !== referencedVideo)
        bypassed = { rec: referencedVideo,
                     info: referencedVideo._aviInfo || null,
                     altRec: videoRec };
    } else if (hasNative){
      const rank = r => /\.(mp4|m4v|webm)$/i.test(r.name) ? 2
        : /\.mov$/i.test(r.name) ? 1 : 0;
      videoRec = (referencedVideo && rank(referencedVideo) === 2)
        ? referencedVideo
        : videoCandidates.slice()
            .sort((a, b) => rank(b) - rank(a) || b.size - a.size)[0];
      if (referencedVideo && videoRec !== referencedVideo)
        bypassed = { rec: referencedVideo,
                     info: referencedVideo._aviInfo || null,
                     altRec: videoRec };
    } else {
      videoRec = referencedVideo ||
        videoCandidates.slice().sort((a, b) => b.size - a.size)[0];
      chosenAviInfo = videoRec._aviInfo || null;
    }
    if (!referencedVideo) videoStart = 0; /* convention BGA starts with the song */
  }
  /* cover decodes on first display (ensureCoverUrl/entryCoverImg);
     keep the already-materialised cover when it is the same file */
  const oldBga = entry.bga;
  const sameCover = !!(coverRec && oldBga && oldBga.coverRec === coverRec);
  const coverImg = sameCover ? oldBga.coverImg : null;
  if (!sameCover) entry.coverUrl = null;
  entry.bga = (coverRec || videoRec || images.size)
    ? { coverRec, coverImg, videoRec, videoStart, aviInfo: chosenAviInfo,
        bypassed, events: entry.bgaEvents || [], images, imageRecs }
    : null;
  entry.bgaLabel = videoRec ? "影片 BGA（" + videoRec.name + "）" +
      (bypassed && bypassed.info
        ? "，原 AVI " + aviShortLabel(bypassed.info) + " 不可播已改用此檔" : "")
    : images.size ? "圖片 BGA（" + images.size + " 張）"
    : coverRec ? "封面背景（" + coverRec.name + "）" : "";
  entry.diagnostics = entry.baseDiagnostics.slice();
  entry._bgaDiagKeys = null;   /* diagnostics were reset: video errors may be reported again */
  entry._pairedOnce = true;
}

/* DJMAX: pair each PT with the PAK whose sample names cover it best
   (same folder first), so ai_5k/ai_7kMX etc. share AI_3_xola.pak */
const pendingPt = new Map();   // path -> { fileName, dir, parsed }
const pendingPak = new Map();  // path -> { fileName, dir, pak }
let orphanPaks = [];
const djmaxScoreCache = new Map(); /* pt|pak|ptCount -> sample hit count */
async function rebuildDjmaxEntries(job, onlyPaths){
  const tick = makeYielder(job);
  const usedPaks = new Set();
  /* MX charts omit some sound-table entries their notes still reference;
     sibling PTs of the same song share index->filename, so fill gaps
     from the union of loaded PTs */
  const unionSounds = new Map();
  for (const item of pendingPt.values())
    item.parsed.sounds.forEach((name, id) => {
      if (!unionSounds.has(id)) unionSounds.set(id, name);
    });
  /* main pak + its add-on paks (ai_0001.pak …) form one sound set */
  const pakItems = [...pendingPak.values()];
  pakItems.forEach(p => {
    if (!p.ids){ p.ids = djPakSongIds(p.pak.files); p.name = p.fileName; }
  });
  const groups = djGroupPaks(pakItems);
  for (const [main, addons] of groups){
    const sig = addons.map(a => a.dir + "/" + a.fileName).join("|");
    if (main._addonSig === sig && main._combo) { main._addons = addons; continue; }
    main._addons = addons; main._addonSig = sig;
    /* name -> { pak, rec }: main pak first, add-ons only fill names it lacks */
    const combo = new Map(), norm = new Map();
    for (const part of [main].concat(addons)){
      part.pak.files.forEach(f => {
        const k = f.name.toLowerCase();
        if (!combo.has(k)) combo.set(k, { pak: part.pak, rec: f, addon: part !== main });
        const nk = normalizeFileName(f.name), st = "stem:" + stemOf(f.name);
        if (!norm.has(nk)) norm.set(nk, { pak: part.pak, rec: f, addon: part !== main });
        if (!norm.has(st)) norm.set(st, { pak: part.pak, rec: f, addon: part !== main });
      });
    }
    main._combo = combo; main._comboNorm = norm;
  }
  for (const [path, item] of pendingPt){
    await tick();
    if (onlyPaths && !onlyPaths.has(path)) continue;
    const { parsed } = item;
    let best = null, bestScore = -1;
    for (const pakItem of groups.keys()){
      /* hit counts are cached: re-pairing after each batch used to
         rescan every PT x PAK x sample combination from scratch */
      const cacheKey = path + "|" + pakItem.dir + "/" + pakItem.fileName +
                       "|" + pakItem._addonSig + "|" + pendingPt.size;
      let hit = djmaxScoreCache.get(cacheKey);
      if (hit === undefined){
        hit = 0;
        for (const id of parsed.referencedIds){
          const name = parsed.sounds.get(id) || unionSounds.get(id);
          if (name && pakItem._combo.has(baseOf(name).toLowerCase())) hit++;
        }
        djmaxScoreCache.set(cacheKey, hit);
      }
      const score = hit + (pakItem.dir === item.dir ? 100000 : 0);
      if (score > bestScore){ bestScore = score; best = pakItem; }
    }
    const samples = new Map(), missing = [];
    let fromAddon = 0;
    if (best){
      usedPaks.add(best);
      best._addons.forEach(a => usedPaks.add(a));
      for (const id of parsed.referencedIds){
        const name = parsed.sounds.get(id) || unionSounds.get(id);
        if (!name){ missing.push("sample #" + id + "（PT 未定義）"); continue; }
        const hitRec = best._combo.get(baseOf(name).toLowerCase()) ||
                       best._comboNorm.get(normalizeFileName(name)) ||
                       best._comboNorm.get("stem:" + stemOf(name));
        if (hitRec){
          samples.set(id, { kind:"pak", pak: hitRec.pak, pakRec: hitRec.rec, name });
          if (hitRec.addon) fromAddon++;
        }
        else missing.push(name);
      }
    }
    const prev = library.find(e => e.id === "djmax:" + path.toLowerCase());
    const entry = {
      id: "djmax:" + path.toLowerCase(), kind: "djmax",
      title: parsed.title, artist: "DJMAX", noter: "DJMAX PT",
      fileName: item.fileName, genre: "DJMAX", bpm: parsed.bpm,
      charts: parsed.charts, samples, decoded: false,
      referencedCount: parsed.referencedIds.size,
      missingSamples: missing, pakName: best ? best.fileName : null,
      pakAddons: best ? best._addons.map(a => a.fileName) : [], addonSamples: fromAddon,
      coverUrl: prev ? prev.coverUrl : null, bga: prev ? prev.bga : null,
      _trimCover: !!(prev && prev._trimCover),
      bgaLabel: prev ? prev.bgaLabel : "",
      baseDiagnostics: parsed.diagnostics, diagnostics: parsed.diagnostics.slice()
    };
    if (prev && prev.samples) samples.forEach((s, id) => {
      const old = prev.samples.get(id);
      if (old && old.buffer && old.pakRec === s.pakRec) s.buffer = old.buffer;
    });
    entry.decoded = samples.size > 0 && [...samples.values()].every(s => s.buffer);
    /* DJMAX Online animated BGA (.vcq + .vce clips inside the pak) */
    if (best && typeof djBgaSetup === "function"){
      entry.djBga = prev && prev.djBga && prev.djBga.pak === best.pak ? prev.djBga : djBgaSetup(entry, best.pak);
    }
    if (best && !entry.coverUrl){
      /* eyecatch art as cover + static BGA background */
      const eye = best.pak.files
        .filter(f => /eyecatch/i.test(f.path) && IMG_EXT.test(f.name))
        .sort((a, b) => {
          const score = f => /_nm\.|_hd\./i.test(f.name) ? 0 : /minieyecatch/i.test(f.path) ? 2 : 1;
          return score(a) - score(b) || b.uncompSize - a.uncompSize;
        })[0] || best.pak.files.find(f => /\/BGA\//i.test(f.path) && IMG_EXT.test(f.name));
      if (eye){
        try{
          const data = extractPakFile(best.pak, eye);
          const url = URL.createObjectURL(new Blob([data],
            { type: /\.png$/i.test(eye.name) ? "image/png" : "image/jpeg" }));
          entry.coverUrl = url;
          entry._trimCover = true; /* padded texture: cropped on first display */
          const img = new Image(); img.src = url;
          entry.bga = { coverRec: null, coverImg: img, videoRec: null,
                        videoStart: 0, events: [], images: new Map() };
          entry.bgaLabel = "Eyecatch 背景（" + eye.name + "）";
        }catch(e){ /* cover is optional */ }
      }
    }
    upsertEntry(entry);
  }
  if (!onlyPaths){
    orphanPaks = [...pendingPak.values()]
      .filter(p => !usedPaks.has(p)).map(p => p.fileName);
  } else {
    const usedNames = new Set();
    library.filter(e => e.kind === "djmax" && e.pakName).forEach(e => {
      usedNames.add(e.pakName); (e.pakAddons || []).forEach(n => usedNames.add(n));
    });
    orphanPaks = [...pendingPak.values()]
      .filter(p => !usedNames.has(p.fileName)).map(p => p.fileName);
  }
}
function selectEntry(entry, chartIdx){
  if (entry && entry.cloudPending){
    /* ☁ placeholder: download this song, then select the real entry.
       The loader itself selects the last chart it read, so the user's
       pick is remembered separately (cloud.want) */
    selected = { entry, chartIdx: chartIdx || 0 };
    cloud.want = entry;
    renderLibrary(); refreshMenu();
    cloudMaterialize(entry).then(real => {
      if (cloud.want === entry){ cloud.want = null; selectEntry(real, chartIdx); }
      else renderLibrary();
    }).catch(() => {});
    return;
  }
  /* picking any other song cancels "select the ☁ song when it arrives"
     (downloads no longer select what they loaded, so this is always the player) */
  if (typeof cloud !== "undefined") cloud.want = null;
  selected = { entry, chartIdx: chartIdx || 0 };
  if (entry.kind === "ojn") settings.diff = DIFF_KEYS[selected.chartIdx] || settings.diff;
  syncDiffSeg();
  if (state === "idle" || state === "finished") quitToMenu();
  renderLibrary();
  refreshMenu();
  /* start reading this song's OJM while the player looks at it */
  if (entry.ojmItem && entry.ojmItem.parsed && entry.ojmItem.parsed.lazy)
    ensureOjmLoaded(entry).then(() => { if (selected && selected.entry === entry) renderLibrary(); });
  schedulePreview(entry, selChart());
}
function rowTier(entry, chartIdx){
  if (entry.kind === "ojn") return DIFF_KEYS[chartIdx] || "normal";
  if (entry.kind === "bms"){
    const label = (entry.charts[chartIdx] || {}).label || "";
    if (label === "BEGINNER") return "easy";
    if (label === "HYPER" || label === "ANOTHER" || label === "INSANE") return "hard";
    return "normal";
  }
  if (entry.kind === "djmax"){
    const label = (entry.charts[chartIdx] || {}).label || "";
    return /EZ/.test(label) ? "easy" : /HD|MX/.test(label) ? "hard" : "normal";
  }
  return settings.diff;
}
function buildRows(){
  const rows = [];
  for (const entry of library){
    entry.charts.forEach((ch, chartIdx) => {
      rows.push({
        entry, chartIdx, chart: ch, tier: rowTier(entry, chartIdx),
        title: songDisplayTitle(entry), rawTitle: entry.title || "", level: ch.level || 0,
        keyMode: chartKeyMode(entry, ch),
        score: null,        /* S02: filled below from the official records */
        /* missing genre/artist shows 「—」; a BMS genre of literal
           "Etc" and placeholder artists (Who???) count as missing,
           while OJN's real Etc category stays */
        genre: (entry.kind === "bms" && /^etc\.?$/i.test(entry.genre || ""))
          ? "—" : entry.genre || "—",
        noter: cleanBmsField(entry.noter || entry.artist || "", "artist") || "—",
        file: entry.fileName || entry.ojnName || "—",
        key: entry.id + ":" + chartIdx,
        /* 推薦: difficulty computed from the notes, with this player's feedback */
        rating: typeof recoAdjusted === "function" ? recoAdjusted(entry, chartIdx) : null,
        ratingBase: typeof recoRatingOf === "function" ? recoRatingOf(entry, chartIdx) : null,
        /* 對你的難度 0–100 % (null until there is a skill from plays) */
        forYou: typeof recoForYou === "function" ? recoForYou(entry, chartIdx) : null
      });
      /* S02 record columns (new records first, old-format as a fallback) */
      const r = rows[rows.length - 1];
      const sc = typeof rowScore === "function" ? rowScore(entry, chartIdx, r.keyMode || "7K") : null;
      const s = sc && sc.summary;
      if (s){
        r.score = s.best ? s.best.score : null; r.acc = s.life.bestAcc; r.plays = s.life.plays;
        r.recent = s.life.lastPlayedAt || 0; r.played = true; r.cleared = !!s.best; r.fc = s.life.fcCount > 0;
      } else {
        const lg = getRecord(entry, chartIdx);
        r.legacyScore = lg ? lg.score : null;
        r.acc = lg ? lg.acc : -1; r.plays = 0; r.recent = lg ? lg.at || 0 : 0;
        r.played = !!lg; r.cleared = !!(lg && (lg.clear || (lg.best && lg.best.clear))); r.fc = !!(lg && recFc(lg));
      }
    });
  }
  return rows;
}
const SONG_COLLATOR = new Intl.Collator("zh-Hant", { numeric: true });
let pctHidden = 0;   /* rows hidden by the % filter only because they have no % yet */
function pctFilterNote(){
  const lo = settings.pctMin, hi = settings.pctMax;
  if (lo == null && hi == null) return "";
  if (!(typeof recoModel !== "undefined" && recoModel.skill > 0 && recoModel.plays > 0))
    return "難度% 篩選要等有遊玩紀錄、算出你的實力後才會生效。";
  const a = lo != null && hi != null ? Math.min(lo, hi) + "–" + Math.max(lo, hi) + "%" : lo != null ? lo + "% 以上" : hi + "% 以下";
  return "只顯示對你的難度 " + a + (pctHidden ? "（另有 " + pctHidden + " 列還沒有百分比，先隱藏）" : "") + "。";
}
function filteredRows(){
  const query = $("searchInput").value.trim().toLowerCase();
  /* M01: 簡體 or 正體 typed → same song (display + original title both searched) */
  const queryTw = query ? normalizeSearchQuery(query) : "";
  const tiers = new Set([...document.querySelectorAll(".diff-filter:checked")].map(el => el.value));
  /* 推算 % range (low > high is read as the two swapped) */
  let pLo = settings.pctMin, pHi = settings.pctMax;
  if (pLo != null && pHi != null && pLo > pHi) [pLo, pHi] = [pHi, pLo];
  const pctOn = (pLo != null || pHi != null) && typeof recoModel !== "undefined" && recoModel.skill > 0 && recoModel.plays > 0;
  pctHidden = 0;
  let rows = buildRows().filter(r => {
    if (songTab === "o2jam" && r.entry.kind !== "ojn") return false;
    if (songTab === "bms" && r.entry.kind !== "bms") return false;
    if (songTab === "djmax" && r.entry.kind !== "djmax") return false;
    if (songScope === "fav" && !favorites.has(r.key)) return false;
    if (!tiers.has(r.tier)) return false;
    if (!settings.show5k && chartKeyMode(r.entry, r.chart) === "5K") return false;
    /* S02 record filters */
    if (scoreFilter === "unplayed" && r.played) return false;
    if (scoreFilter === "uncleared" && (!r.played || r.cleared)) return false;
    if (scoreFilter === "unfc" && (!r.cleared || r.fc)) return false;
    if (scoreFilter.startsWith("rec")){
      r.reco = typeof recoGroupOf === "function" ? recoGroupOf(r) : null;
      if (!r.reco) return false;
      if (scoreFilter !== "rec" && scoreFilter !== "rec-" + r.reco) return false;
    }
    if (query){
      const hay = (r.title + " " + r.rawTitle + " " + (r.entry.artist || "") + " " + r.noter + " " +
                   r.genre + " " + r.file).toLowerCase();
      if (!hay.includes(query) && !hay.includes(queryTw)) return false;
    }
    if (pctOn){
      if (!r.forYou){ pctHidden++; return false; }      /* no % yet: hidden while a range is set */
      if ((pLo != null && r.forYou.pct < pLo) || (pHi != null && r.forYou.pct > pHi)) return false;
    }
    return true;
  });
  /* one shared collator (localeCompare with a locale builds one per call,
     which made sorting thousands of rows slow) */
  const cmpText = (a, b) => SONG_COLLATOR.compare(String(a), String(b));
  /* level 0 = unmarked (e.g. BMS #PLAYLEVEL 0): always sorts last in
     level order, either direction, never as the easiest chart */
  const levelCmp = (a, b) => (!a.level && !b.level) ? 0
    : !a.level ? 1 : !b.level ? -1 : a.level - b.level;
  /* 推薦 view: groups in order (挑戰, 相近新歌, 舒適), closest to each
     group's target difficulty first */
  if (scoreFilter.startsWith("rec") && typeof RECO_GROUPS !== "undefined" && recoModel.skill > 0){
    const S = recoModel.skill;
    rows.sort((a, b) => {
      const ga = RECO_GROUPS[a.reco], gb = RECO_GROUPS[b.reco];
      const pa = a.forYou ? a.forYou.pct : 50, pb = b.forYou ? b.forYou.pct : 50;
      return ga.order - gb.order || Math.abs(pa - ga.pc) - Math.abs(pb - gb.pc);
    });
    return rows;
  }
  rows.sort((a, b) => {
    if ((sortKey === "level" || (sortKey === "tier" && a.tier === b.tier)) &&
        (!a.level) !== (!b.level))
      return !a.level ? 1 : -1;
    let c = 0;
    if (sortKey === "title") c = cmpText(a.title, b.title);
    else if (sortKey === "tier") c = TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || levelCmp(a, b);
    else if (sortKey === "level") c = levelCmp(a, b);
    else if (sortKey === "genre") c = cmpText(a.genre, b.genre);
    else if (sortKey === "noter") c = cmpText(a.noter, b.noter);
    else if (sortKey === "file") c = cmpText(a.file, b.file);
    /* S02: never-played rows sort after played ones in either direction */
    else if (sortKey === "score" || sortKey === "acc" || sortKey === "plays" || sortKey === "recent" || sortKey === "rating"){
      const v = r => sortKey === "rating" ? (r.forYou ? r.forYou.pct : r.rating)
                   : sortKey === "score" ? (r.score != null ? r.score : r.legacyScore != null ? r.legacyScore : null)
                   : sortKey === "acc" ? (r.played ? r.acc : null)
                   : sortKey === "plays" ? (r.played ? r.plays : null) : (r.recent || null);
      const va = v(a), vb = v(b);
      if ((va == null) !== (vb == null)) return va == null ? 1 : -1;
      c = (va || 0) - (vb || 0);
    }
    if (!c) c = cmpText(a.title, b.title) || TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
    return c * sortDir;
  });
  return rows;
}
const fmtTime = sec => {
  sec = Math.max(0, Math.round(sec || 0));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
};
let titleMeasureCtx = null;
function measureTitleText(text){
  if (!titleMeasureCtx)
    titleMeasureCtx = document.createElement("canvas").getContext("2d");
  titleMeasureCtx.font = '700 12.5px "Noto Sans TC", sans-serif';
  return titleMeasureCtx.measureText(text).width;
}
function applyColWidths(){
  /* 4 widths = saved before the score column existed: insert its default */
  if (Array.isArray(settings.colWidths) && settings.colWidths.length === 4)
    settings.colWidths = settings.colWidths.slice(0, 3).concat([64], settings.colWidths.slice(3));
  /* 5 widths = before the 推算 (computed difficulty) column */
  if (Array.isArray(settings.colWidths) && settings.colWidths.length === 5)
    settings.colWidths = settings.colWidths.slice(0, 3).concat([38], settings.colWidths.slice(3));
  /* 推算 shows a % chip with ▲/▼ and how much: keep that column wide enough */
  if (Array.isArray(settings.colWidths) && settings.colWidths.length === 6 && settings.colWidths[3] < 64)
    settings.colWidths[3] = 64;
  if (Array.isArray(settings.colWidths) && settings.colWidths.length === 6)
    document.documentElement.style.setProperty("--col-template",
      settings.colWidths.map(w => Math.round(w) + "px").join(" "));
  else
    document.documentElement.style.removeProperty("--col-template");
}
/* detail box: 推算 now, how far it moved from the notes' own rating and
   why, the recent changes, and the player's skill with its last move */
function ratingDetailHtml(entry, idx){
  const c = recoChange(entry, idx);
  if (!c) return "";
  const fy = typeof recoForYou === "function" ? recoForYou(entry, idx) : null;
  if (fy){
    let h = "對你的難度：<b>" + (fy.rough ? "約 " : "") + fy.pct + "%</b>" +
            '<span class="reco-band band-' + fy.band[2] + '">' + fy.band[1] + "</span>" + recoPctArrowHtml(fy.delta, false) + "<br>";
    h += '<span class="reco-why">譜面推算 ' + fy.base.toFixed(1) + "、你的實力 " + fy.S.toFixed(1) + " → " + fy.pctBase + "%" +
         fy.reasons.map(x => "；" + escapeHtml(x.text) + ' <b class="' + (x.pts > 0 ? "pos" : "neg") + '">' + (x.pts > 0 ? "+" : "") + x.pts + "%</b>").join("") +
         (fy.rough ? "（紀錄 " + recoModel.plays + " 場，還在校準）" : "") +
         (entry.cloudPending ? "（雲端歌曲下載後才看得出型態）" : "") + "</span><br>";
    if (c.hist.length > 1 && c.hist.some(p => p[2] != null)){
      const pts = c.hist.filter(p => p[2] != null).slice(-5);
      h += '<span class="reco-hist">變化：' + pts.map((p, i) => {
        const prev = i ? pts[i - 1][2] : null;
        const cls = prev == null ? "" : p[2] > prev ? " up" : p[2] < prev ? " down" : "";
        return '<span class="rh-pt' + cls + '">' + recoDate(p[0]) + " " + p[2] + "%</span>";
      }).join(" → ") + "</span><br>";
    }
    const sc = recoSkillChange();
    h += "你的實力：<b>" + recoModel.skill.toFixed(1) + "</b>" +
         (sc && sc.prev != null ? recoArrowHtml(sc.delta, false) + '<span class="reco-why">（上次 ' + sc.prev.toFixed(1) + "）</span>" : "") + "<br>";
    return h;
  }
  let h = "推算難度：<b>" + c.value.toFixed(1) + "</b>" + recoArrowHtml(c.delta, false);
  if (Math.abs(c.delta) >= 0.1)
    h += '<span class="reco-why">（譜面本身 ' + c.base.toFixed(1) + "，依你在這首的 " + c.n + " 場成績" +
         (c.delta > 0 ? "上修：對你比較難" : "下修：對你比較容易") + "）</span>";
  h += "<br>";
  if (c.hist.length > 1){
    const pts = c.hist.slice(-5);
    h += '<span class="reco-hist">變化：' + pts.map((p, i) => {
      const prev = i ? pts[i - 1][1] : (c.hist.length > pts.length ? c.hist[c.hist.length - pts.length - 1][1] : null);
      const cls = prev == null ? "" : p[1] > prev ? " up" : p[1] < prev ? " down" : "";
      return '<span class="rh-pt' + cls + '">' + recoDate(p[0]) + " " + p[1].toFixed(1) + "</span>";
    }).join(" → ") + "</span><br>";
  }
  if (recoModel.skill > 0 && recoModel.plays){
    const sc = recoSkillChange();
    h += "你的實力：<b>" + recoModel.skill.toFixed(1) + "</b>" +
         (sc && sc.prev != null ? recoArrowHtml(sc.delta, false) + '<span class="reco-why">（上次 ' + sc.prev.toFixed(1) + "）</span>" : "") +
         "　這首約是你實力的 " + Math.round(c.value / recoModel.skill * 100) + "%<br>";
  }
  return h;
}
/* 推算 cell: the value, plus ▲/▼ and how far your plays moved it from the
   rating the notes alone give (red ▲ = harder for you, green ▼ = easier) */
function ratingCell(r){
  if (r.rating == null) return '<span class="c-rating" title="推算難度計算中">…</span>';
  const fy = r.forYou;
  if (fy){
    /* 對你的難度 %: colour by band, ▲▼ = points your results and weak spots
       moved it from what the notes alone would give */
    const tip = "對你的難度" + (fy.rough ? "約 " : " ") + fy.pct + "%（" + fy.band[1] + "）。譜面推算 " + fy.base.toFixed(1) +
      "，你的實力 " + fy.S.toFixed(1) + (fy.reasons.length
        ? "；" + fy.reasons.map(x => x.text + " " + (x.pts > 0 ? "+" : "") + x.pts + "%").join("；") : "") +
      (fy.rough ? "。紀錄還少，還在校準" : "") + "。點歌看原因與變化。";
    return '<span class="c-rating pct band-' + fy.band[2] + (fy.rough ? " rough" : "") + '" title="' + escapeHtml(tip) + '">' +
      fy.pct + "%" + recoPctArrowHtml(fy.delta, true) + "</span>";
  }
  const base = r.ratingBase != null ? Math.round(r.ratingBase * 10) / 10 : r.rating;
  const d = Math.round((r.rating - base) * 10) / 10;
  const moved = Math.abs(d) >= 0.1;
  const tip = moved
    ? "推算難度 " + r.rating.toFixed(1) + "：譜面本身算出 " + base.toFixed(1) + "，依你的成績" +
      (d > 0 ? "上修 " + d.toFixed(1) + "（對你比較難）" : "下修 " + (-d).toFixed(1) + "（對你比較容易）") + "。點歌看變化紀錄。"
    : "推算難度 " + r.rating.toFixed(1) + "（依譜面音符計算，會依你的成績微調）";
  return '<span class="c-rating' + (moved ? (d > 0 ? " up" : " down") : "") + '" title="' + tip + '">' +
    r.rating.toFixed(1) + (moved && typeof recoArrowHtml === "function" ? recoArrowHtml(d, true) : "") + "</span>";
}
function renderTableRows(){
  const vp = $("tableViewport"), spacer = $("tableSpacer");
  if (!currentRows.length){
    spacer.style.height = "auto";
    const tiers = document.querySelectorAll(".diff-filter:checked").length;
    spacer.innerHTML = '<div class="table-empty">' + (
      songTab === "djmax"
        ? "還沒有 DJMAX 譜面：把 .pt 譜面與同組 .pak 一起選取（多張 .pt 可共用一個 .pak），就會出現在這裡。"
        : songScope === "fav" ? "收藏夾是空的。在右側詳細資訊按「加入收藏夾」，歌曲就會出現在這裡。"
        : !tiers ? "請至少勾選一種難度（簡單／普通／困難）。"
        : "沒有符合的歌曲。載入 OJN／OJM、BMS 或音樂檔後會出現在這裡，或清除搜尋再試。") + "</div>";
    return;
  }
  spacer.style.height = currentRows.length * ROW_H + "px";
  const start = Math.max(0, Math.floor(vp.scrollTop / ROW_H) - 8);
  const end = Math.min(currentRows.length,
    Math.ceil((vp.scrollTop + vp.clientHeight) / ROW_H) + 8);
  const selKey = selected ? selected.entry.id + ":" + selected.chartIdx : "";
  const titleColW = (document.querySelector("#tableHead button") || {})
    .clientWidth || 240;
  let html = "";
  for (let i = start; i < end; i++){
    const r = currentRows[i];
    const media = entryMedia(r.entry);
    const badgeW = (favorites.has(r.key) ? 15 : 0) +
      (media.video ? 21 : 0) + (media.imageBga ? 31 : 0) +
      (media.cover ? 21 : 0) + (r.keyMode === "5K" ? 27 : 0) + (r.reco ? 40 : 0);
    const avail = Math.max(50, titleColW - 12 - badgeW);
    const textW = measureTitleText(r.title);
    const fontPx = textW <= avail ? 12.5
      : Math.max(9.5, Math.floor(12.5 * avail / textW * 2) / 2);
    const scaledW = textW * fontPx / 12.5;
    const overflow = scaledW - avail;
    const marquee = overflow > 3
      ? ' marquee" style="font-size:' + fontPx + 'px;--marquee-shift:-' +
        Math.ceil(overflow + 6) + 'px;--marquee-dur:' +
        Math.max(2.5, (overflow + 6) / 26).toFixed(1) + 's'
      : '" style="font-size:' + fontPx + 'px';
    const dl = r.entry.cloudPending && typeof cloud !== "undefined" ? cloud.prog.get(r.entry.id) : null;
    html += '<div class="trow song-row' + (r.key === selKey ? " selected" : "") +
      (r.chart.notes.length || r.entry.cloudPending ? "" : " disabled") + (dl ? " cloud-dl" : "") + '" data-i="' + i +
      '" style="top:' + i * ROW_H + 'px' + (dl ? ';--dl:' + Math.round(dl.frac * 100) + '%' : "") +
      '" role="row" aria-selected="' + (r.key === selKey) + '">' +
      (dl ? '<span class="cloud-dl-tag">☁ ' + dl.label + (dl.label === "下載中" ? " " + Math.round(dl.frac * 100) + "%" : "") + "</span>" : "") +
      '<span class="c-title" title="' + escapeHtml(r.title) + '">' +
        (favorites.has(r.key) ? '<span class="fav-star">★</span>' : "") +
        mediaTagsHtml(r.entry) +
        (r.keyMode === "5K" ? '<span class="keymode-tag" title="5K 譜面：音符在中間五軌 D F Space J K">5K</span>' : "") +
        (r.reco && typeof RECO_GROUPS !== "undefined" ? '<span class="reco-tag reco-' + r.reco + '">' + RECO_GROUPS[r.reco].name + "</span>" : "") +
        recordTagHtml(r.entry, r.chartIdx, r.keyMode || "7K") +
        '<span class="title-clip"><span class="title-text' + marquee + '">' +
        escapeHtml(r.title) + "</span></span></span>" +
      '<span class="diff-' + r.tier + '">' + DIFFS[r.tier].name + "</span>" +
      '<span class="c-level"' +
        (!r.level && r.entry.kind === "bms" ? ' title="未標等級（#PLAYLEVEL 為 0 或缺失）"' : "") +
        ">" + (r.level || "—") + "</span>" +
      /* 推算: difficulty computed from the notes (… while it is being rated) */
      ratingCell(r) +
      /* S02: best score; 「—」= no clear yet, gray = old-format record */
      (r.score != null ? '<span class="c-score">' + r.score.toLocaleString() + "</span>"
        : r.legacyScore != null ? '<span class="c-score legacy" title="舊格式紀錄（規則不明）">' + r.legacyScore.toLocaleString() + "</span>"
        : '<span class="c-score none" title="' + (r.played ? "還沒通關" : "還沒玩過") + '">—</span>') +
      '<span title="' + escapeHtml(r.file) + '">' + escapeHtml(r.file) + "</span></div>";
  }
  spacer.innerHTML = html;
}
/* ☁ download progress on the rows on screen, without rebuilding the list */
function paintCloudProgress(){
  const spacer = $("tableSpacer");
  if (!spacer || typeof cloud === "undefined") return;
  for (const el of spacer.querySelectorAll(".song-row[data-i]")){
    const r = currentRows[+el.dataset.i];
    if (!r) continue;
    const dl = r.entry.cloudPending ? cloud.prog.get(r.entry.id) : null;
    el.classList.toggle("cloud-dl", !!dl);
    if (dl) el.style.setProperty("--dl", Math.round(dl.frac * 100) + "%");
    else el.style.removeProperty("--dl");
    let tag = el.querySelector(".cloud-dl-tag");
    if (dl){
      const txt = "☁ " + dl.label + (dl.label === "下載中" ? " " + Math.round(dl.frac * 100) + "%" : "");
      if (!tag){ tag = document.createElement("span"); tag.className = "cloud-dl-tag"; el.insertBefore(tag, el.firstChild); }
      if (tag.textContent !== txt) tag.textContent = txt;
    } else if (tag) tag.remove();
  }
}
function renderDetail(){
  const entry = selEntry(), ch = selChart();
  ensureCoverUrl(entry);
  const cover = $("detailCover"), empty = $("detailCoverEmpty");
  cover.classList.toggle("fit-contain", !!(entry && entry.kind === "djmax"));
  if (entry && entry.coverUrl){ cover.src = entry.coverUrl; cover.hidden = false; empty.hidden = true; }
  else {
    cover.hidden = true; empty.hidden = false;
    empty.textContent = entry && entry.kind === "djmax" ? "🎧" : entry && entry.kind === "bms" ? "🎹" : entry && entry.kind === "custom" ? "🎵" : "💿";
  }
  if (!entry || !ch){ $("detailInfo").innerHTML = ""; if (typeof renderScoreDetail === "function") renderScoreDetail(null); return; }
  const tier = rowTier(entry, selected.chartIdx);
  const kindName = { ojn:"O2JAM", bms:"BMS", djmax:"DJMAX", builtin:"內建示範", custom:"自動生譜" }[entry.kind];
  const audioInfo = entry.kind === "ojn"
    ? (entry.ojmName ? "音源：" + escapeHtml(entry.ojmSignature || "") + " · " +
        (entry.ojmItem && entry.ojmItem.parsed && entry.ojmItem.parsed.lazy
          ? "選曲時載入" : entry.samples.size + " samples")
                     : "音源：無 OJM（節拍器伴奏）")
    : entry.kind === "bms"
      ? "音效：" + entry.samples.size + " / " + (entry.referencedCount || entry.wavDefs.size) +
        (entry.missingSamples && entry.missingSamples.length ? "（缺 " + entry.missingSamples.length + "）" : "")
      : entry.kind === "djmax"
        ? "音效：" + entry.samples.size + " / " + (entry.referencedCount || 0) +
          (entry.pakName ? "（" + escapeHtml(entry.pakName) +
            (entry.pakAddons && entry.pakAddons.length ? "＋附加包 " + entry.pakAddons.length + " 個" : "") + "）" : "（缺 .pak）") +
          (entry.missingSamples && entry.missingSamples.length ? "（缺 " + entry.missingSamples.length + "）" : "")
        : "";
  const media = entryMedia(entry);
  const mediaParts = [];
  if (media.video){
    const vRec = media.bga.videoRec;
    const vInfo = media.bga.aviInfo || vRec._aviInfo || null;
    if (/\.avi$/i.test(vRec.name) && !vInfo && !entry._aviDetailProbe){
      entry._aviDetailProbe = true;
      probeAviRecord(vRec).then(info => {
        media.bga.aviInfo = info;
        if (selEntry() === entry) renderDetail();
      });
    }
    let vLabel = "影片 BGA（" + escapeHtml(vRec.name);
    if (vInfo && vInfo.ok){
      const play = aviPlayability(vInfo);
      vLabel += "・" + escapeHtml(aviShortLabel(vInfo)) +
        (vInfo.width ? " " + vInfo.width + "×" + vInfo.height : "") +
        (play === "no" ? "・不可播，建議轉 MP4"
         : play === "maybe" ? "・編碼支援未定" : "");
    }
    vLabel += "）";
    if (media.bga.bypassed && media.bga.bypassed.info)
      vLabel += "；原 AVI " +
        escapeHtml(aviShortLabel(media.bga.bypassed.info)) +
        " 不可播，已改用此檔";
    mediaParts.push(vLabel);
  }
  if (media.imageBga)
    mediaParts.push("圖片 BGA（" + bgaImageCount(media.bga) + " 張）");
  if (media.djAnim)
    mediaParts.push("DJMAX 動畫 BGA（" + (entry.djBga ? entry.djBga.clipCount : entry.djAnimClips) + " 段）");
  if (media.cover)
    mediaParts.push("封面圖" + (media.bga && media.bga.coverRec
      ? "（" + escapeHtml(media.bga.coverRec.name) + "）"
      : entry.kind === "djmax" ? "（eyecatch）" : ""));
  const mediaInfo = mediaParts.length
    ? "媒體：" + mediaParts.join("・") + "<br>" : "";
  const keyMode = chartKeyMode(entry, ch);
  const laneInfo = keyMode === "5K"
    ? "軌道：<b>5K</b>（中間五軌 D F Space J K" +
      (ch.notes.some(n => n.lane === 0) ? "＋刮盤軌 S" : "") + "）<br>"
    : keyMode === "7K" ? "軌道：<b>7K</b><br>" : "";
  $("detailInfo").innerHTML =
    '<div class="d-title">' + escapeHtml(songDisplayTitle(entry)) + "</div>" +
    (cleanBmsField(entry.artist || "", "artist") &&
     cleanBmsField(entry.artist || "", "artist") !== entry.noter
       ? escapeHtml(cleanBmsField(entry.artist || "", "artist")) + "<br>" : "") +
    "難度：<b>" + DIFFS[tier].name + "</b>（" + escapeHtml(ch.label) + "）<br>" +
    laneInfo +
    "等級：<b>" + (ch.level || (entry.kind === "bms" ? "—（未標等級）" : "—")) +
    "</b>　音符：<b>" + ch.notes.length + "</b><br>" +
    (typeof recoChange === "function" ? ratingDetailHtml(entry, selected.chartIdx) : "") +
    "BPM：<b>" + Math.round(entry.bpm) + "</b>　時間：<b>" + fmtTime(ch.headerDuration || ch.duration) + "</b><br>" +
    "流派：" + escapeHtml((entry.kind === "bms" && /^etc\.?$/i.test(entry.genre || ""))
      ? "—" : entry.genre || "—") + "<br>" +
    "製作：" + escapeHtml(cleanBmsField(entry.noter || entry.artist || "", "artist") || "—") + "<br>" +
    "檔案：" + escapeHtml(entry.fileName || entry.ojnName || "—") + "（" + kindName + "）" +
    (mediaInfo || audioInfo ? "<br>" + mediaInfo + audioInfo : "");
  const favKey = entry.id + ":" + selected.chartIdx;
  $("favBtn").textContent = favorites.has(favKey) ? "★ 已在收藏夾（移除）" : "☆ 加入收藏夾";
  $("detailStartBtn").disabled = !ch.notes.length;
  if (typeof renderScoreDetail === "function") renderScoreDetail(entry, selected.chartIdx);   /* S02 */
}
function collectIssues(){
  const unpaired = orphanOjms.map(n =>
    "「" + n + "」沒有配對的 .ojn，請把同名 .ojn 一起選取。");
  const failed = [...fileIssues.failed.values()];
  for (const e of library){
    if (e.kind === "ojn" && !e.ojmName)
      unpaired.push("「" + (e.fileName || e.title) + "」找不到配對的 .ojm" +
        (e.ojmRecorded ? "（OJN 記載的音源檔名：" + e.ojmRecorded + "）" : "") +
        "，將以節拍器伴奏遊玩。請把同名 .ojm 一起選取。");
    if (e.kind === "bms" && e.missingSamples && e.missingSamples.length)
      unpaired.push("「" + e.title + "」缺少 " + e.missingSamples.length + " 個音效檔（" +
        e.missingSamples.slice(0, 10).join("、") + (e.missingSamples.length > 10 ? "…" : "") +
        "），譜面照常判定、缺的音不會出聲。請把 BMS 同資料夾的音效一起選取。");
    if (e.kind === "djmax" && !e.pakName)
      unpaired.push("「" + e.fileName + "」找不到配對的 .pak，請把同組 .pak 一起選取（多張 .pt 可共用一個 .pak）。");
    if (e.kind === "djmax" && e.missingSamples && e.missingSamples.length)
      unpaired.push("「" + e.title + "」在 .pak 裡缺 " + e.missingSamples.length + " 個音效（" +
        e.missingSamples.slice(0, 10).join("、") + (e.missingSamples.length > 10 ? "…" : "") + "）。");
    (e.diagnostics || []).forEach(d => failed.push("「" + e.title + "」" + d));
  }
  orphanPaks.forEach(n =>
    unpaired.push("「" + n + "」沒有配對的 .pt 譜面，請把同組 .pt 一起選取。"));
  return {
    unpaired,
    failed,
    unsupported: [...fileIssues.unsupported.values()],
    system: systemOjms.map(n => "「" + n + "」是原版系統 BGM／音效檔，本來就沒有對應的 .ojn，已略過。")
  };
}
function renderIssues(){
  const g = collectIssues();
  const problemCount = g.unpaired.length + g.failed.length + g.unsupported.length;
  const loaded = library.filter(e => e.kind !== "builtin").length;
  const summary = $("issueSummary"), detail = $("issueDetail");
  if (!problemCount && !g.system.length){
    summary.hidden = true; detail.hidden = true; issueSig = ""; return;
  }
  summary.hidden = false;
  $("issueSummaryText").textContent =
    "已載入 " + loaded + " 首" +
    (problemCount ? "，" + problemCount + " 個檔案未配對／讀不到" : "") +
    (g.system.length ? "，系統檔案略過 " + g.system.length + " 個" : "") + "。";
  $("issueToggle").textContent = issuePanelOpen ? "收合明細" : "查看明細";
  detail.hidden = !issuePanelOpen;
  const sig = [g.unpaired, g.failed, g.unsupported, g.system]
    .map(a => a.length + ":" + (a[0] || "") + ":" + (a[a.length - 1] || "")).join("|");
  if (sig === issueSig) return;
  issueSig = sig;
  const group = (title, items, cls, open) => !items.length ? "" :
    '<details class="' + cls + '"' + (open ? " open" : "") + "><summary>" + title +
    '<span class="cnt">' + items.length + "</span></summary><ul>" +
    items.slice(0, 400).map(m => "<li>" + escapeHtml(m) + "</li>").join("") +
    (items.length > 400 ? "<li>…還有 " + (items.length - 400) + " 項</li>" : "") +
    "</ul></details>";
  detail.innerHTML =
    group("未配對", g.unpaired, "", true) +
    group("解析失敗", g.failed, "", !g.unpaired.length) +
    group("不支援格式", g.unsupported, "", false) +
    group("系統檔案（已略過）", g.system, "sys", false);
}
function renderLibrary(){
  const vp = $("tableViewport");
  const keepScroll = vp.scrollTop;
  currentRows = filteredRows();
  document.querySelectorAll("#tableHead button").forEach((b, i) => {
    b.innerHTML = escapeHtml(b.dataset.label) +
      (b.dataset.sort === sortKey ? (sortDir > 0 ? " ▲" : " ▼") : "") +
      '<span class="col-resize" data-col="' + i +
      '" title="拖拉調整欄寬，雙擊重設"></span>';
  });
  const songs = new Set(currentRows.map(r => r.entry.id)).size;
  $("songCount").textContent = (scoreFilter.startsWith("rec") && typeof recoSummaryText === "function" ? recoSummaryText() + " " : "") +
    pctFilterNote() +
    "共 " + songs + " 首 · " + currentRows.length +
    " 列（同一首歌每個難度一列）。點欄位標題排序，雙擊列開始演奏；拖拉欄位右緣調整欄寬（雙擊分隔線重設），長標題會縮小字體，選中或停留時捲動顯示全文。";
  const selKey = selected ? selected.entry.id + ":" + selected.chartIdx : "";
  const selIdx = currentRows.findIndex(r => r.key === selKey);
  if (selIdx >= 0 && selKey !== lastSelectedKey){
    const top = selIdx * ROW_H;
    if (top < vp.scrollTop || top + ROW_H > vp.scrollTop + vp.clientHeight)
      vp.scrollTop = Math.max(0, top - vp.clientHeight / 2);
  } else vp.scrollTop = keepScroll;
  lastSelectedKey = selKey;
  renderTableRows();
  renderDetail();
  renderIssues();
}
function moveSelection(delta){
  if (!currentRows.length) return;
  const selKey = selected ? selected.entry.id + ":" + selected.chartIdx : "";
  let idx = currentRows.findIndex(r => r.key === selKey);
  idx = idx < 0 ? (delta > 0 ? 0 : currentRows.length - 1)
                : Math.max(0, Math.min(currentRows.length - 1, idx + delta));
  const r = currentRows[idx];
  if (r) selectEntry(r.entry, r.chartIdx);
}

function setLoaderInfo(html, progress){
  $("loaderInfo").innerHTML = html;
  const wrap = $("loadProgressWrap");
  if (progress == null){ wrap.style.display = "none"; }
  else {
    wrap.style.display = "block";
    $("loadProgress").style.width = Math.round(progress * 100) + "%";
    if (progress >= 1)
      setTimeout(() => { if (!activeJob) wrap.style.display = "none"; }, 600);
  }
}
function setPackInfo(html, progress){
  $("packInfo").innerHTML = html;
  const wrap = $("packProgressWrap");
  if (progress == null){ wrap.style.display = "none"; }
  else {
    wrap.style.display = "block";
    $("packProgress").style.width = Math.round(progress * 100) + "%";
    if (progress >= 1)
      setTimeout(() => { if (!activeJob) wrap.style.display = "none"; }, 600);
  }
}

