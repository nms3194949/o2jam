"use strict";
/* ---------------- 雲端曲庫 (private R2 bucket behind Cloudflare Access) ----------------
   Layout in the bucket (written by the rclone upload kit):
     Music/<name>.ojn|ojm        D:\Mania\Music
     jupiter/<name>.ojn|ojm      D:\Mania\木星O2jam\Music (OJMs identical to a Music one
                                 are NOT uploaded; the index points those charts at Music/)
     BMS/<song folder>.zip       D:\Mania\BMS_整理, one zip per song folder (made by
                                 4_pack_bms.bat; the normal loader reads zips)
     o2jam-cloud-index.json      built in the browser from the local folders
   Flow: the index (a few MB) fills the song list with ☁ placeholders at once;
   picking a song downloads only its OJN + OJM, feeds them to the normal loader
   (so parsing, keysounds, preview, records… behave exactly as for local
   files) and keeps the downloaded bytes in the browser cache (Cache API,
   LRU, size cap) so the second time is as fast as local. Nothing is ever
   uploaded from the game; reads use the Access login cookie. */
const CLOUD_INDEX = "o2jam-cloud-index.json";
const CLOUD_CACHE = "o2jam-cloud-v1";
const CLOUD_META_KEY = "o2jam-remake:cloud-cache-meta";
const cloud = { index: null, status: "", loading: false, pending: new Map(),
                prog: new Map(), progPaint: 0 };
/* download progress shown in the song list row(s) of the song being fetched */
/* only the visible rows' progress bar / tag are touched (the whole list
   used to be rebuilt and re-sorted 8 times a second while downloading) */
function cloudSetProg(ids, frac, label){
  for (const id of ids) cloud.prog.set(id, { frac, label });
  const now = performance.now();
  if (frac >= 1 || frac === 0 || now - cloud.progPaint > 120){
    cloud.progPaint = now;
    if (typeof paintCloudProgress === "function") paintCloudProgress();
    else if (typeof renderLibrary === "function") renderLibrary();
  }
}
function cloudClearProg(ids){
  for (const id of ids) cloud.prog.delete(id);
  if (typeof paintCloudProgress === "function") paintCloudProgress();
}

const cloudBase = () => String(settings.cloudBase || "https://lib.momowinwin.com").replace(/\/+$/, "");
const cloudUrl = key => cloudBase() + "/" + key.split("/").map(encodeURIComponent).join("/");
const cloudLocalPrefix = folder => folder === "jupiter" ? "jp_" : "";

/* ---------- browser cache (Cache API, LRU by last use) ----------
   T03:
   - version: a file's cache entry is keyed by its URL plus the version
     the index gives for it (size + modified time from the PC that built
     the index). A re-uploaded file gets a new key, so the browser never
     plays a stale copy; the old copy is deleted. An older index without
     versions falls back to the plain URL and a size check.
   - one copy: a download is written straight into one buffer (no part
     list + joined copy), stored in the cache without another copy, and
     kept in memory (shared, LRU, CLOUD_MEM_MB) so the loader and every
     later slice read (lazy OJM, PAK samples) use it instead of reading
     the whole file out of the cache again.
   - the same URL is never downloaded twice at once.
   - cancel / retry: every download has an AbortController (✕ 取消下載
     stops them all); network errors, HTTP 5xx/429 and a stall of 30 s
     retry twice (2 s, 6 s); 401/403/404 and a cancel never retry.
   - quota: a full cache evicts down to half the cap and tries once more,
     then plays without caching. Cache and its size list are reconciled
     once per session (entries the browser dropped, orphans).
   - offline: when the download fails for a network reason, any cached
     copy of the same file (even an older version) is used instead. */
const CLOUD_MEM_MB = 256;
const cloudMem = new Map();      /* cache key → { buf, at } */
const cloudInflight = new Map(); /* cache key → { p, listeners:Set } */
const cloudDl = new Set();       /* active AbortControllers */
function cloudMeta(){ try { return JSON.parse(localStorage.getItem(CLOUD_META_KEY)) || {}; } catch (e) { return {}; } }
function cloudMetaSave(m){ try { localStorage.setItem(CLOUD_META_KEY, JSON.stringify(m)); } catch (e) {} }
function cloudCacheBytes(){ return Object.values(cloudMeta()).reduce((a, v) => a + (v.size || 0), 0); }
function cloudCacheKey(url, ver){ return ver ? url + (url.includes("?") ? "&" : "?") + "v=" + encodeURIComponent(ver) : url; }
async function cloudEvict(capOverride){
  const cap = capOverride != null ? capOverride : (Number(settings.cloudCacheMB) || 2048) * 1048576;
  const m = cloudMeta();
  let total = Object.values(m).reduce((a, v) => a + (v.size || 0), 0);
  if (total <= cap) return;
  const cache = await caches.open(CLOUD_CACHE);
  const gone = [];
  for (const [key, v] of Object.entries(m).sort((a, b) => a[1].at - b[1].at)){
    if (total <= cap * 0.9) break;
    await cache.delete(key); total -= v.size || 0; gone.push(key);
  }
  /* entries written while the deletes were awaited must survive: re-read
     the list and remove only what was deleted here */
  const now = cloudMeta();
  for (const k of gone) delete now[k];
  cloudMetaSave(now);
}
let cloudReconciled = false;
async function cloudReconcile(){
  if (cloudReconciled || typeof caches === "undefined") return;
  cloudReconciled = true;
  try{
    const cache = await caches.open(CLOUD_CACHE);
    const keys = new Set((await cache.keys()).map(r => r.url));
    const m = cloudMeta();
    let changed = false;
    for (const k of Object.keys(m)) if (!keys.has(k)){ delete m[k]; changed = true; }   /* dropped by the browser */
    for (const k of keys) if (!m[k]){ await cache.delete(k); }                          /* not in the size list */
    if (changed) cloudMetaSave(m);
  }catch(e){}
}
function cloudMemPut(key, buf){
  cloudMem.delete(key);
  cloudMem.set(key, { buf, at: performance.now() });
  let total = 0; for (const v of cloudMem.values()) total += v.buf.byteLength;
  for (const [k, v] of cloudMem){
    if (total <= CLOUD_MEM_MB * 1048576 || cloudMem.size <= 1) break;
    if (k === key) continue;
    cloudMem.delete(k); total -= v.buf.byteLength;
  }
}
function cloudMemGet(key){
  const v = cloudMem.get(key);
  if (!v) return null;
  cloudMem.delete(key); v.at = performance.now(); cloudMem.set(key, v);   /* most recent last */
  return v.buf;
}
function cloudIsNetErr(e){ return e && (e.name === "TypeError" || e.cloudRetry); }
function cloudAbortErr(){ const e = new Error("已取消下載"); e.name = "AbortError"; e.cloudCancel = true; return e; }
/* every running download stops (their songs report 已取消下載) */
function cloudCancelDownloads(){
  for (const ac of cloudDl){ try{ ac.abort(); }catch(e){} }
  cloudDl.clear();
  cloudRenderDl();
}
function cloudRenderDl(){
  const b = document.getElementById("cloudCancelBtn");
  if (b) b.hidden = !cloudDl.size;
}
/* cacheKey: also stream the download into the browser cache while it
   arrives (a tee of the response), so storing it later needs no copy of
   the whole file on the main thread. Returns { buf, putP }. */
async function cloudDownloadOnce(url, onProg, sizeHint, cacheKey){
  const ac = new AbortController();
  cloudDl.add(ac); cloudRenderDl();
  let stall = null;
  const arm = () => { clearTimeout(stall); stall = setTimeout(() => { ac.stalled = true; ac.abort(); }, 30000); };
  try{
    arm();
    const res = await fetch(url, { credentials: "include", cache: "no-store", signal: ac.signal });
    if (!res.ok){
      const e = new Error("HTTP " + res.status + "：" + url.split("/").pop());
      if (res.status >= 500 || res.status === 429) e.cloudRetry = true;
      throw e;
    }
    let putP = null;
    if (cacheKey && typeof caches !== "undefined" && res.body){
      try{
        const copy = res.clone();
        putP = caches.open(CLOUD_CACHE).then(c => c.put(cacheKey, copy));
        putP.catch(() => {});
      }catch(e){ putP = null; }
    }
    const total = Number(res.headers.get("content-length")) || sizeHint || 0;
    if (!(res.body && res.body.getReader)){ const b = await res.arrayBuffer(); if (onProg) onProg(b.byteLength, b.byteLength); return { buf: b, putP }; }
    const reader = res.body.getReader();
    let out = total > 0 ? new Uint8Array(total) : null, parts = out ? null : [], got = 0;
    for (;;){
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      if (out && got + value.byteLength > out.byteLength){
        /* longer than announced: grow once (rare) */
        const bigger = new Uint8Array(Math.max(out.byteLength * 2, got + value.byteLength));
        bigger.set(out.subarray(0, got)); out = bigger;
      }
      if (out) out.set(value, got); else parts.push(value);
      got += value.byteLength;
      if (onProg) onProg(got, total);
    }
    if (!out){
      out = new Uint8Array(got); let o = 0;
      for (const pt of parts){ out.set(pt, o); o += pt.byteLength; }
      return { buf: out.buffer, putP };
    }
    return { buf: got === out.byteLength ? out.buffer : out.buffer.slice(0, got), putP };
  }catch(e){
    if (ac.signal.aborted && !ac.stalled) throw cloudAbortErr();
    if (ac.stalled){ const s = new Error("下載停住超過 30 秒：" + url.split("/").pop()); s.cloudRetry = true; throw s; }
    throw e;
  }finally{
    clearTimeout(stall);
    cloudDl.delete(ac); cloudRenderDl();
  }
}
async function cloudCacheStore(key, url, ver, buf, putP){
  if (typeof caches === "undefined") return;
  let streamed = false;
  if (putP){ try{ await putP; streamed = true; }catch(e){ streamed = false; } }
  const put = async () => {
    const cache = await caches.open(CLOUD_CACHE);
    /* already streamed in while downloading: nothing to copy */
    if (!streamed) await cache.put(key, new Response(buf, { headers: { "content-type": "application/octet-stream" } }));
    const m = cloudMeta();
    /* older versions of the same file are dropped */
    for (const [k, v] of Object.entries(m))
      if (k !== key && (v.url || k) === url){ try{ await cache.delete(k); }catch(e){} delete m[k]; }
    m[key] = { size: buf.byteLength, at: Date.now(), url, ver: ver || null };
    cloudMetaSave(m);
  };
  try{ await put(); }
  catch(e){
    streamed = false;
    /* quota: make room (half the cap) and try once more, else just play */
    try{
      await cloudEvict((Number(settings.cloudCacheMB) || 2048) * 1048576 * 0.5);
      await put();
    }catch(e2){ return; }
  }
  cloudEvict().catch(() => {});
}
async function cloudCacheMatch(key, url, expectSize, anyVersion){
  if (typeof caches === "undefined") return null;
  try{
    const cache = await caches.open(CLOUD_CACHE);
    let k = key, hit = await cache.match(k, { ignoreVary: true });
    if (!hit && anyVersion){
      /* offline: any cached copy of this file */
      const m = cloudMeta();
      const alt = Object.entries(m).filter(([kk, v]) => (v.url || kk) === url).sort((a, b) => b[1].at - a[1].at)[0];
      if (alt){ k = alt[0]; hit = await cache.match(k, { ignoreVary: true }); }
    }
    if (!hit) return null;
    const buf = await hit.arrayBuffer();
    if (!anyVersion && expectSize && buf.byteLength !== expectSize){
      /* different size than the index says: stale copy */
      try{ await cache.delete(k); }catch(e){}
      const m = cloudMeta(); delete m[k]; cloudMetaSave(m);
      return null;
    }
    const m = cloudMeta(); m[k] = Object.assign(m[k] || { url, ver: null }, { size: buf.byteLength, at: Date.now() }); cloudMetaSave(m);
    return buf;
  }catch(e){ return null; }
}
/* opts: { ver, size } from the index */
async function cloudFetchFull(url, onProg, opts){
  opts = opts || {};
  try { url = new URL(url).href; } catch (e) {}   /* same spelling as the cache's own keys */
  const key = cloudCacheKey(url, opts.ver);
  const mem = cloudMemGet(key);
  if (mem && (!opts.size || mem.byteLength === opts.size)){ if (onProg) onProg(mem.byteLength, mem.byteLength); return mem; }
  const fl = cloudInflight.get(key);
  if (fl){ if (onProg) fl.listeners.add(onProg); return fl.p; }
  const listeners = new Set(onProg ? [onProg] : []);
  const prog = (g, t) => { for (const f of listeners) try{ f(g, t); }catch(e){} };
  const p = (async () => {
    cloudReconcile().catch(() => {});
    let buf = await cloudCacheMatch(key, url, opts.size, false);
    if (!buf){
      let lastErr = null, putP = null;
      for (let attempt = 0; attempt < 3; attempt++){
        if (attempt) await new Promise(r => setTimeout(r, attempt === 1 ? 2000 : 6000));
        try{ const d = await cloudDownloadOnce(url, prog, opts.size, key); buf = d.buf; putP = d.putP; break; }
        catch(e){
          lastErr = e;
          if (e.cloudCancel || !cloudIsNetErr(e)) break;
        }
      }
      if (!buf){
        if (lastErr && !lastErr.cloudCancel && cloudIsNetErr(lastErr)){
          const old = await cloudCacheMatch(key, url, 0, true);
          if (old){ showToast("☁ 連不上雲端，先用之前下載的版本"); buf = old; }
        }
        if (!buf) throw lastErr || new Error("下載失敗");
      } else await cloudCacheStore(key, url, opts.ver, buf, putP);
    }
    cloudMemPut(key, buf);
    return buf;
  })();
  cloudInflight.set(key, { p, listeners });
  try { return await p; }
  finally { cloudInflight.delete(key); }
}
async function cloudClearCache(){
  try { await caches.delete(CLOUD_CACHE); } catch (e) {}
  cloudMetaSave({});
  cloudMem.clear();
  renderCloudUI();
}

/* A Blob stand-in the normal loader can read: size / name / slice /
   arrayBuffer. Reads use the downloaded copy kept in memory (or the
   cache), so every request stays a simple GET of the whole object (no
   Range preflight through Access) without re-reading it per slice. */
class RemoteBlob {
  constructor(url, total, name, start, end, ver){
    this.url = url; this.total = total; this.name = name; this.ver = ver || null;
    this.start = start || 0; this.end = end == null ? total : end;
  }
  get size(){ return this.end - this.start; }
  get type(){ return "application/octet-stream"; }
  slice(a, b){
    const s = Math.max(0, a || 0), e = b == null ? this.size : Math.min(this.size, b);
    return new RemoteBlob(this.url, this.total, this.name, this.start + s, this.start + Math.max(s, e), this.ver);
  }
  async arrayBuffer(){
    const buf = await cloudFetchFull(this.url, null, { ver: this.ver, size: this.total });
    return (this.start === 0 && this.end >= buf.byteLength) ? buf : buf.slice(this.start, this.end);
  }
}

/* ---------- index → ☁ placeholders in the song list ---------- */
async function cloudConnect(){
  if (cloud.loading) return;
  cloud.loading = true; cloud.status = "連線中…"; renderCloudUI();
  try{
    const res = await fetch(cloudUrl(CLOUD_INDEX), { credentials: "include", cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const idx = await res.json();
    if (!idx || !Array.isArray(idx.songs)) throw new Error("索引格式不正確");
    cloudDrop5k(idx);
    const dups = cloudDropDuplicates(idx);
    cloud.index = idx;
    const added = cloudAddPlaceholders(idx);
    cloud.status = "已連線：雲端 O2Jam " + idx.songs.length + " 首、DJMAX " + (idx.djmax || []).length + " 譜、BMS " + (idx.bms || []).length + " 譜，新增 " + added + " 首到歌單（本機已有的不重複列出）" +
      (dups ? "；木星版與原始曲庫重複的 " + dups + " 首已下架" : "");
    renderLibrary(); refreshMenu();
    bootMark("雲端曲庫連線完成");
  }catch(e){
    cloud.status = "無法連線（" + (e && e.message || e) + "）。如果還沒登入，先按「登入」，登入後再按「連線」。";
  }finally{
    cloud.loading = false; renderCloudUI();
  }
}
/* 5K charts are not offered: dropped from any index (also one built
   before the rule), so they are neither listed nor downloaded */
function cloudDrop5k(idx){
  if (Array.isArray(idx.bms)) idx.bms = idx.bms.filter(b => !bmsIs5kChart(b.keyMode));
  if (Array.isArray(idx.djmax)) idx.djmax = idx.djmax.filter(d => !djIs5kChart(d.pt, d.mode));
  return idx;
}
/* 木星 songs that are the same song as one in the player's own Music
   folder (usually only the title was translated, e.g. [国服]…) are not
   offered; the Music one stays. "Same" means every difficulty's chart
   fingerprint (all notes, times, keysounds, tempo) is already in Music,
   or practically the same chart is there (cloudNearSame: same tempo, note
   counts within 1.5 %, 推算 within 0.4 for every difficulty). A version
   with a really different chart (harder SHD / LN …) stays listed. Copies inside
   木星 itself are reduced to one, preferring a title without a [tag].
   Works on any index, uploaded files are not touched. Records follow the
   chart fingerprint by themselves; favourites are moved to the kept song.
   Returns how many songs were dropped. */
function cloudNearSame(j, m){
  if (!j.ratings || !m.ratings || !j.notes || !m.notes || !m.chartIds || Math.abs(j.bpm - m.bpm) > 0.1) return false;
  const exact = i => !!j.chartIds[i] && j.chartIds[i] === m.chartIds[i];
  const near = i => exact(i) || (j.ratings[i] != null && m.ratings[i] != null &&
    Math.abs(j.notes[i] - m.notes[i]) <= Math.max(2, m.notes[i] * 0.015) &&
    Math.abs(j.ratings[i] - m.ratings[i]) <= 0.4);
  if (!near(1) || !near(2)) return false;
  /* only the easy chart differs and it is an easier one: nothing new */
  return near(0) || (exact(1) && exact(2) && j.ratings[0] != null && m.ratings[0] != null && j.ratings[0] <= m.ratings[0]);
}
function cloudDropDuplicates(idx){
  const idsOf = s => (s.chartIds || []).filter(Boolean);
  const own = new Map();                         /* chartId → { s, i } in Music */
  for (const s of idx.songs) if (s.folder === "Music")
    (s.chartIds || []).forEach((id, i) => { if (id && !own.has(id)) own.set(id, { s, i }); });
  const music = idx.songs.filter(s => s.folder === "Music");
  const drop = new Map();                        /* dropped song → chartId → { s, i } */
  const groups = new Map();
  for (const s of idx.songs){
    if (s.folder !== "jupiter") continue;
    const ids = idsOf(s);
    if (!ids.length) continue;
    if (ids.every(id => own.has(id))){ drop.set(s, id => own.get(id)); continue; }
    const near = music.find(m => cloudNearSame(s, m));
    if (near){ drop.set(s, id => ({ s: near, i: s.chartIds.indexOf(id) })); continue; }
    const k = s.chartIds.join();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  for (const g of groups.values()){
    if (g.length < 2) continue;
    const keep = g.find(s => !/^\s*\[/.test(s.title || "")) || g[0];
    for (const s of g) if (s !== keep) drop.set(s, id => ({ s: keep, i: keep.chartIds.indexOf(id) }));
  }
  if (!drop.size) return 0;
  for (const [s, find] of drop)
    (s.chartIds || []).forEach((id, i) => {
      for (const key of ["cloud:" + s.folder + "/" + s.base + ":" + i,
                         "ojn:" + (cloudLocalPrefix(s.folder) + s.base).toLowerCase() + ":" + i]){
        if (!favorites.has(key)) continue;
        const to = id && find(id);
        if (!to) continue;
        favorites.delete(key);
        favorites.add("cloud:" + to.s.folder + "/" + to.s.base + ":" + to.i);
      }
    });
  idx.songs = idx.songs.filter(s => !drop.has(s));
  return drop.size;
}
function cloudAddPlaceholders(idx){
  library = library.filter(e => !e.cloudPending);
  const have = new Set(library.map(e => e.id));
  let n = 0;
  const haveBms = [...have].filter(id => id.startsWith("bms:"));
  for (const b of idx.bms || []){
    const rel = (b.pack + "/" + b.chart).toLowerCase();
    if (haveBms.some(id => id === "bms:" + rel || id.endsWith("/" + rel))) continue;
    library.push({
      id: "cloud:BMS/" + b.pack + "/" + b.chart, kind: "bms", cloudPending: true, cloudBms: b,
      title: b.title || b.pack, artist: b.artist || "", noter: b.artist || "", bpm: b.bpm || 0,
      genre: b.genre || "", fileName: "☁ BMS/" + b.pack + "/" + b.chart.split("/").pop(),
      samples: new Map(), wavDefs: new Map(), bmpDefs: new Map(), decoded: false, diagnostics: [],
      charts: [{ label: b.label || "", level: b.level || 0, keyMode: b.keyMode || "7K",
                 notes: [], autoplay: [], beatTimes: [], headerNoteCount: b.notes || 0 }],
      addedAt: Date.now()
    });
    n++;
  }
  const unhex = s => new Uint8Array((s.match(/../g) || []).map(x => parseInt(x, 16)));
  const haveDj = [...have].filter(id => id.startsWith("djmax:"));
  for (const d of idx.djmax || []){
    const ptName = d.pt.split("/").pop().toLowerCase();
    if (haveDj.some(id => id.endsWith("/" + ptName) || id === "djmax:" + ptName)) continue;
    /* title / difficulty from the file name with the current rules, so
       naming fixes apply to an older index too */
    if (typeof djmaxNameInfo === "function"){
      const ni = djmaxNameInfo(d.pt);
      d.title = ni.title;
      const mode = ni.mode || d.mode || "";
      d.label = (mode + (ni.diffTag ? " " + ni.diffTag : "")).trim() || d.label;
      d.mode = mode || d.mode; d.level = ni.level || d.level || 0;
    }
    library.push({
      id: "cloud:" + d.pt, kind: "djmax", cloudPending: true, cloudDj: d,
      title: d.title || ptName, artist: "DJMAX", noter: "DJMAX PT", bpm: d.bpm || 0, genre: "DJMAX",
      fileName: "☁ " + d.pt, samples: new Map(), missingSamples: [], referencedCount: 0,
      pakName: d.pak ? d.pak.split("/").pop() : null, decoded: false, diagnostics: [], djAnimClips: d.anim || 0,
      charts: [{ label: d.label || "", level: d.level || 0, keyMode: d.mode || "", notes: [], autoplay: [],
                 beatTimes: [], headerNoteCount: d.notes || 0 }],
      addedAt: Date.now()
    });
    n++;
  }
  for (const s of idx.songs){
    if (/^tutorial$/i.test(s.base)) continue;
    /* titles are re-decoded from the raw header bytes with the current
       encoding detector / manual setting, so detector fixes apply
       without rebuilding the index */
    if (s.raw){
      try{
        const d = decodeTextGroup({ title: unhex(s.raw[0]), artist: unhex(s.raw[1]), noter: unhex(s.raw[2]) },
                                  settings.titleEncoding);
        s.title = d.title || s.title; s.artist = d.artist; s.noter = d.noter;
        s._enc = d.encoding;          /* M01: same language hint as the real entry */
      }catch(e){}
    }
    const localId = "ojn:" + (cloudLocalPrefix(s.folder) + s.base).toLowerCase();
    if (have.has(localId) || have.has("ojn:" + s.base.toLowerCase()) && s.folder === "Music") continue;
    library.push({
      id: "cloud:" + s.folder + "/" + s.base, kind: "ojn", cloudPending: true, cloudSong: s,
      title: s.title || s.base, artist: s.artist || "", noter: s.noter || "", bpm: s.bpm || 0,
      textEncoding: s._enc, genre: GENRE_NAMES[s.genre] || "Etc",
      fileName: "☁ " + s.folder + "/" + s.base + ".ojn", ojnName: s.base + ".ojn",
      samples: new Map(), decoded: false, diagnostics: [],
      charts: (s.levels || [0, 0, 0]).map((lv, d) => ({
        label: DIFF_CODES[d], level: lv, notes: [], autoplay: [], beatTimes: [],
        headerNoteCount: (s.notes || [])[d] || 0
      })),
      addedAt: Date.now()
    });
    n++;
  }
  return n;
}
/* download this song's OJN + OJM and run them through the normal loader */
/* run the normal loader without jumping to the 匯入 tab */
/* one load job at a time: a second cloud song picked while the first is
   still loading waits its turn instead of failing (and waits for any
   other load job the player started) */
let cloudLoadChain = Promise.resolve();
function cloudLoadQuiet(items){
  const run = async () => {
    for (let i = 0; activeJob && i < 1500; i++) await new Promise(r => setTimeout(r, 200));
    const job = beginJob("load", { quiet: true });
    if (!job) throw new Error("另一個載入工作進行中，請稍候再選");
    await handleFiles(items, job);
  };
  const p = cloudLoadChain.then(run, run);
  cloudLoadChain = p.catch(() => {});
  return p;
}
/* a BMS song folder is one zip: download it, let the zip loader expand it
   (every chart in the folder becomes a real entry), then drop the
   folder's placeholders */
async function cloudMaterializeBms(ph){
  const b = ph.cloudBms, key = "pack:" + b.pack;
  if (!cloud.pending.has(key)){
    const p = (async () => {
      const ids = library.filter(e => e.cloudPending && e.cloudBms && e.cloudBms.pack === b.pack).map(e => e.id);
      const url = cloudUrl(b.zip);
      try{
        cloudSetProg(ids, 0, "下載中");
        const buf = await cloudFetchFull(url, (got, total) =>
          cloudSetProg(ids, total ? got / total : 0, "下載中"), { ver: b.zipVer, size: b.zipSize });
        cloudSetProg(ids, 1, "載入中");
        await cloudLoadQuiet([{ file: new RemoteBlob(url, buf.byteLength, b.pack + ".zip", 0, null, b.zipVer),
                                path: "cloud/BMS/" + b.pack + ".zip" }]);
        library = library.filter(e => !(e.cloudPending && e.cloudBms && e.cloudBms.pack === b.pack));
      } finally { cloudClearProg(ids); }
    })();
    cloud.pending.set(key, p);
    p.catch(() => {}).finally(() => cloud.pending.delete(key));
  }
  try { await cloud.pending.get(key); }
  catch (e){ showToast(e && e.cloudCancel ? "☁ 已取消下載" : "☁ 下載失敗：" + (e && e.message || e)); throw e; }
  const rel = (b.pack + "/" + b.chart).toLowerCase();
  const real = library.find(e => e.id === "bms:" + rel)
            || library.find(e => e.kind === "bms" && !e.cloudPending && e.id.endsWith("/" + rel));
  if (!real) throw new Error("載入後找不到這個譜面");
  return real;
}
/* a DJMAX song = its .pak + every .pt paired with that pak (sibling PTs
   also fill sound-table gaps of MX charts); one download for the group */
async function cloudMaterializeDj(ph){
  const d = ph.cloudDj, group = (cloud.index.djmax || []).filter(x => x.pak && x.pak === d.pak);
  const parts = d.pak ? group : [d];
  const key = "dj:" + (d.pak || d.pt);
  if (!cloud.pending.has(key)){
    const p = (async () => {
      const ids = library.filter(e => e.cloudPending && e.cloudDj &&
        (d.pak ? e.cloudDj.pak === d.pak : e.cloudDj.pt === d.pt)).map(e => e.id);
      const files = parts.map(x => ({ key: x.pt, size: x.ptSize || 0, ver: x.ptVer }));
      if (d.pak) files.push({ key: d.pak, size: d.pakSize || 0, ver: d.pakVer });
      /* add-on paks of the song (ai_0001.pak …), in indexes built from 20261218-26 on */
      (d.pakAddons || []).forEach(a => files.push({ key: a.key, size: a.size || 0, ver: a.ver }));
      const total = files.reduce((a, f) => a + f.size, 0) || 1, got = new Map();
      try{
        cloudSetProg(ids, 0, "下載中");
        for (const f of files){
          const buf = await cloudFetchFull(cloudUrl(f.key), n => {
            got.set(f.key, n);
            let s = 0; got.forEach(v => { s += v; });
            cloudSetProg(ids, Math.min(1, s / total), "下載中");
          }, { ver: f.ver, size: f.size });
          f.size = buf.byteLength;
        }
        cloudSetProg(ids, 1, "載入中");
        await cloudLoadQuiet(files.map(f => ({ file: new RemoteBlob(cloudUrl(f.key), f.size, f.key.split("/").pop(), 0, null, f.ver),
                                               path: "cloud/" + f.key })));
        library = library.filter(e => !(e.cloudPending && ids.includes(e.id)));
      } finally { cloudClearProg(ids); }
    })();
    cloud.pending.set(key, p);
    p.catch(() => {}).finally(() => cloud.pending.delete(key));
  }
  try { await cloud.pending.get(key); }
  catch (e){ showToast(e && e.cloudCancel ? "☁ 已取消下載" : "☁ 下載失敗：" + (e && e.message || e)); throw e; }
  const want = "djmax:" + ("cloud/" + d.pt).toLowerCase(), ptName = d.pt.split("/").pop().toLowerCase();
  const real = library.find(e => e.id === want)
            || library.find(e => e.kind === "djmax" && !e.cloudPending && e.id.endsWith("/" + ptName));
  if (!real) throw new Error("載入後找不到這個譜面");
  return real;
}
/* S01: keep the index's chart ids on the real entry; the run compares them
   with the chart id computed from the downloaded chart (cloudChartMatch) */
function cloudKeepChartIds(real, ids){
  if (real && Array.isArray(ids) && ids.some(Boolean)) real.cloudChartIds = ids.slice();
  return real;
}
async function cloudMaterialize(ph){
  if (!ph || !ph.cloudPending) return ph;
  if (ph.cloudBms) return cloudMaterializeBms(ph).then(r => cloudKeepChartIds(r, [ph.cloudBms.chartId]));
  if (ph.cloudDj) return cloudMaterializeDj(ph).then(r => cloudKeepChartIds(r, [ph.cloudDj.chartId]));
  if (cloud.pending.has(ph.id)) return cloud.pending.get(ph.id);
  const s = ph.cloudSong, pre = cloudLocalPrefix(s.folder);
  const p = (async () => {
    const ojnName = pre + s.base + ".ojn", ojmName = pre + s.base + ".ojm";
    const items = [{ file: new RemoteBlob(cloudUrl(s.ojn), s.ojnSize, ojnName, 0, null, s.ojnVer), path: "cloud/" + s.folder + "/" + ojnName }];
    if (s.ojm) items.push({ file: new RemoteBlob(cloudUrl(s.ojm), s.ojmSize, ojmName, 0, null, s.ojmVer), path: "cloud/" + s.folder + "/" + ojmName });
    /* fetch both files first (into the cache) so the row can show progress */
    const ids = [ph.id], sizes = [s.ojnSize || 0, s.ojm ? s.ojmSize || 0 : 0];
    const totalAll = sizes[0] + sizes[1] || 1, got = [0, 0];
    const onProg = k => (n, total) => {
      got[k] = n; if (!sizes[k] && total) sizes[k] = total;
      cloudSetProg(ids, Math.min(1, (got[0] + got[1]) / (sizes[0] + sizes[1] || totalAll)), "下載中");
    };
    try{
      cloudSetProg(ids, 0, "下載中");
      await cloudFetchFull(cloudUrl(s.ojn), onProg(0), { ver: s.ojnVer, size: s.ojnSize });   /* fail early with a clear message */
      if (s.ojm) await cloudFetchFull(cloudUrl(s.ojm), onProg(1), { ver: s.ojmVer, size: s.ojmSize });
      cloudSetProg(ids, 1, "載入中");
      await cloudLoadQuiet(items);
    } finally { cloudClearProg(ids); }
    const real = library.find(e => e.id === "ojn:" + (pre + s.base).toLowerCase())
              || library.find(e => e.id === "ojn:" + pre + s.base);
    if (!real) throw new Error("載入後找不到這首歌");
    library = library.filter(e => e !== ph);
    return cloudKeepChartIds(real, s.chartIds);
  })();
  cloud.pending.set(ph.id, p);
  try { return await p; }
  catch (e){ showToast(e && e.cloudCancel ? "☁ 已取消下載" : "☁ 下載失敗：" + (e && e.message || e)); throw e; }
  finally { cloud.pending.delete(ph.id); }
}

/* ---------- index builder (run once on the PC that has D:\Mania) ---------- */
async function sha1Hex(buf){
  const h = await crypto.subtle.digest("SHA-1", buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function listOjFiles(dir){
  const out = new Map();
  for await (const [name, h] of dir.entries()){
    if (h.kind !== "file" || !/\.(ojn|ojm)$/i.test(name)) continue;
    out.set(name.toLowerCase(), { name, handle: h, file: await h.getFile() });
  }
  return out;
}
/* index fields shared with S01 / M01; missing helpers just leave them out */
async function cloudChartIdOf(kind, ch){
  try{ return typeof computeChartId === "function" ? await computeChartId(kind, ch) : null; }catch(e){ return null; }
}
function cloudTitleMeta(raw, hint){
  return typeof titleMetaFields === "function" ? titleMetaFields(raw, hint) : {};
}
/* T03: a file's version in the index = size + last-modified time; it
   changes whenever the file is replaced, and costs no hashing */
const cloudFileVer = f => f ? f.size.toString(36) + "-" + Math.round(f.lastModified || 0).toString(36) : null;
async function cloudBuildIndexFrom(root, onProgress){
  /* display titles go into the index: wait for the 簡→繁 converter */
  if (typeof titleNormReady === "function") await titleNormReady();
  const folders = [];
  for await (const [name, h] of root.entries()){
    if (h.kind !== "directory") continue;
    if (name.toLowerCase() === "music") folders.push({ tag: "Music", dir: h });
    else if (/o2jam$/i.test(name)){
      for await (const [n2, h2] of h.entries())
        if (h2.kind === "directory" && n2.toLowerCase() === "music") folders.push({ tag: "jupiter", dir: h2 });
    }
  }
  let bmsRoot = null, djRoot = null;
  for await (const [name, h] of root.entries()){
    if (h.kind !== "directory") continue;
    if (!bmsRoot && /^bms/i.test(name)) bmsRoot = h;
    if (!djRoot && /^djmax$/i.test(name)) djRoot = h;
  }
  const music = folders.find(f => f.tag === "Music");
  if (!music) throw new Error("這個資料夾裡找不到 Music 子資料夾，請選 D:\\Mania");
  const lists = {};
  for (const f of folders) lists[f.tag] = await listOjFiles(f.dir);
  /* content-identical detection (same rule as the upload filter): equal size, then SHA-1 */
  const bySize = new Map();
  for (const it of lists.Music.values()){
    const k = it.file.size; if (!bySize.has(k)) bySize.set(k, []); bySize.get(k).push(it);
  }
  const hashCache = new Map();
  const hashOf = async it => {
    if (!hashCache.has(it)) hashCache.set(it, await sha1Hex(await it.file.arrayBuffer()));
    return hashCache.get(it);
  };
  const identicalInMusic = async it => {
    for (const m of bySize.get(it.file.size) || []) if (await hashOf(m) === await hashOf(it)) return m;
    return null;
  };
  const songs = [];
  let done = 0, total = 0, dupOjm = 0, dupSong = 0;
  for (const f of folders) for (const n of lists[f.tag].keys()) if (n.endsWith(".ojn")) total++;
  for (const f of folders){
    for (const it of lists[f.tag].values()){
      if (!it.name.toLowerCase().endsWith(".ojn")) continue;
      done++; if (onProgress && done % 25 === 0) onProgress(done, total);
      const base = it.name.replace(/\.ojn$/i, "");
      if (/^tutorial$/i.test(base)) continue;            /* 新手教學, not a song */
      if (f.tag === "jupiter" && await identicalInMusic(it)){ dupSong++; continue; }
      let parsed;
      try { parsed = parseOjn(await it.file.arrayBuffer(), settings.titleEncoding); }
      catch (e){ continue; }
      const h = parsed.header;
      const text = h.rawText ? decodeTextGroup(h.rawText, settings.titleEncoding) : h;
      const ojmIt = lists[f.tag].get(base.toLowerCase() + ".ojm");
      let ojm = null, ojmSize = 0, ojmVer = null;
      if (ojmIt){
        const same = f.tag === "jupiter" ? await identicalInMusic(ojmIt) : null;
        if (same){ ojm = "Music/" + same.name; ojmSize = same.file.size; ojmVer = cloudFileVer(same.file); dupOjm++; }
        else { ojm = f.tag + "/" + ojmIt.name; ojmSize = ojmIt.file.size; ojmVer = cloudFileVer(ojmIt.file); }
      }
      const hex = u => [...(u || [])].map(b => b.toString(16).padStart(2, "0")).join("");
      songs.push({
        folder: f.tag, base, ojn: f.tag + "/" + it.name, ojnSize: it.file.size, ojm, ojmSize,
        ojnVer: cloudFileVer(it.file), ojmVer,
        raw: h.rawText ? [hex(h.rawText.title), hex(h.rawText.artist), hex(h.rawText.noter)] : null,
        title: text.title || base, artist: text.artist || "", noter: text.noter || "",
        bpm: Math.round(h.bpm * 100) / 100, genre: h.genre,
        levels: h.levels, notes: parsed.charts.map(c => c.notes.length),
        /* index v4 (optional fields, older indexes still load): S01 chart
           fingerprints per difficulty + M01 display title */
        songId: "ojn:" + cloudLocalPrefix(f.tag) + base, textEncoding: text.encoding || null,
        chartIds: await Promise.all(parsed.charts.map(c => cloudChartIdOf("ojn", c))),
        /* 推薦: computed difficulty per chart, shown before download */
        ratings: parsed.charts.map(c => typeof computeChartRating === "function" ? computeChartRating(c) : null),
        ...cloudTitleMeta(text.title || base, text.encoding)
      });
    }
  }
  const skipped5k = [];
  const bms = bmsRoot ? await cloudScanBms(bmsRoot, onProgress, skipped5k) : [];
  const djmax = djRoot ? await cloudScanDjmax(djRoot, onProgress, skipped5k) : [];
  return { version: 4, chartIdVersion: typeof CHART_ID_VERSION !== "undefined" ? CHART_ID_VERSION : null,
           generated: new Date().toISOString(), songs, bms, djmax,
           stats: { songs: songs.length, bmsCharts: bms.length, djmaxCharts: djmax.length,
                    djmaxPaks: new Set(djmax.map(d => d.pak).filter(Boolean)).size,
                    djmaxAnimPaks: new Set(djmax.filter(d => d.anim > 0).map(d => d.pak)).size,
                    bmsPacks: new Set(bms.map(b => b.pack)).size, skipped5k: skipped5k.length,
                    jupiterOjmUsingMusic: dupOjm, jupiterDuplicateCharts: dupSong } };
}
/* every chart file under each top-level song folder of BMS_整理; the
   folder becomes BMS/<folder>.zip (zip entry paths are relative to it) */
async function cloudScanBms(bmsRoot, onProgress, skipped5k = []){
  const out = [];
  const walk = async (dir, rel, pack) => {
    for await (const [name, h] of dir.entries()){
      const r = rel ? rel + "/" + name : name;
      if (h.kind === "directory"){ await walk(h, r, pack); continue; }
      if (!/\.(bms|bme|bml)$/i.test(name)) continue;
      try{
        const file = await h.getFile();
        const p = parseBms(await file.arrayBuffer(), name, settings.titleEncoding);
        const ch = p.charts[0] || {};
        if (bmsIs5kChart(ch.keyMode)){ skipped5k.push("BMS_整理/" + pack + "/" + r); continue; }
        out.push({ pack, chart: r, zip: "BMS/" + pack + ".zip",
                   title: p.title, artist: p.artist || "", genre: p.genre || "",
                   bpm: Math.round((p.bpm || 0) * 100) / 100, level: ch.level || 0,
                   label: ch.label || "", keyMode: ch.keyMode || "", notes: (ch.notes || []).length,
                   songId: "bms:" + (pack + "/" + r).toLowerCase(), chartId: await cloudChartIdOf("bms", ch),
                   rating: typeof computeChartRating === "function" ? computeChartRating(ch) : null,
                   ...cloudTitleMeta(p.title, null) });
        if (onProgress && out.length % 10 === 0) onProgress(out.length, "BMS");
      }catch(e){ /* unreadable chart: skip */ }
    }
  };
  /* T03: a pack's zip version = a short hash over every file's path,
     size and modified time in the folder (any change rebuilds the zip) */
  const packVer = async dir => {
    const parts = [];
    const w = async (d, rel) => {
      for await (const [n, h] of d.entries()){
        const r = rel ? rel + "/" + n : n;
        if (h.kind === "directory") await w(h, r);
        else { const f = await h.getFile(); parts.push(r + ":" + f.size + ":" + Math.round(f.lastModified || 0)); }
      }
    };
    await w(dir, "");
    parts.sort();
    const h = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(parts.join("\n")));
    return [...new Uint8Array(h)].slice(0, 8).map(b => b.toString(16).padStart(2, "0")).join("");
  };
  for await (const [name, h] of bmsRoot.entries())
    if (h.kind === "directory"){
      const from = out.length;
      await walk(h, "", name);
      if (out.length > from){
        let ver = null;
        try { ver = await packVer(h); } catch (e){}
        for (let i = from; i < out.length; i++) out[i].zipVer = ver;
      }
    }
  return out;
}
/* DJMAX folder (uploaded as DJMAX/<relative path>): pair every .pt with
   the .pak that holds most of its sounds, exactly like the loader does */
async function cloudScanDjmax(djRoot, onProgress, skipped5k = []){
  const pts = [], paks = [];
  const walk = async (dir, rel) => {
    for await (const [name, h] of dir.entries()){
      const r = rel ? rel + "/" + name : name;
      if (h.kind === "directory"){ await walk(h, r); continue; }
      if (/\.pt$/i.test(name)){
        if (djIs5kChart(name)) skipped5k.push("DJMAX/" + r); else pts.push({ rel: r, h });
      }
      else if (/\.pak$/i.test(name)) paks.push({ rel: r, h });
    }
  };
  await walk(djRoot, "");
  const parsed = [], union = new Map();
  for (const it of pts){
    try{
      const file = await it.h.getFile();
      const p = parsePt(await file.arrayBuffer(), file.name);
      if (djIs5kChart(file.name, p.mode)){ skipped5k.push("DJMAX/" + it.rel); continue; }
      p.sounds.forEach((nm, id) => { if (!union.has(id)) union.set(id, nm); });
      /* keep only what the index needs: the notes of thousands of charts
         held until the end made the scan slower and slower */
      const c0 = p.charts[0];
      const keep = { title: p.title, label: p.label, mode: p.mode, bpm: p.bpm, sounds: p.sounds, referencedIds: p.referencedIds,
                     level: (c0 || {}).level || 0, notes: (c0 && c0.notes || []).length,
                     chartId: c0 ? await cloudChartIdOf("djmax", c0) : null,
                     rating: c0 && typeof computeChartRating === "function" ? computeChartRating(c0) : null };
      parsed.push({ it, size: file.size, ver: cloudFileVer(file), p: keep });
      if (onProgress && parsed.length % 50 === 0) onProgress(parsed.length, "DJMAX 譜面");
    }catch(e){ /* unreadable PT: skip */ }
  }
  const pakSets = [];
  let k = 0;
  for (const it of paks){
    try{
      const file = await it.h.getFile();
      /* only the file table is read, not the sounds (was the slow part) */
      const pak = typeof parsePakHeaders === "function" ? await parsePakHeaders(file)
                : parsePak(new Uint8Array(await file.arrayBuffer()), file.name);
      pakSets.push({ rel: it.rel, name: file.name, size: file.size, ver: cloudFileVer(file), names: new Set(pak.byBase.keys()),
                     ids: djPakSongIds(pak.files),
                     anim: pak.files.some(f => /\.vcq$/i.test(f.name)) ? pak.files.filter(f => /\.vce$/i.test(f.name)).length : 0,
                     dir: it.rel.split("/").slice(0, -1).join("/") });
    }catch(e){ /* not a readable XIP pak */ }
    if (onProgress && ++k % 10 === 0) onProgress(k, "DJMAX 音效包 /" + paks.length);
  }
  /* a main pak and its add-on paks (ai_0001.pak …) count as one sound set,
     exactly like the loader */
  const groups = djGroupPaks(pakSets), mains = [...groups.keys()];
  for (const m of mains){
    m.addons = groups.get(m);
    if (m.addons.length){
      m.names = new Set(m.names);
      m.addons.forEach(a => a.names.forEach(n => m.names.add(n)));
    }
  }
  const out = [];
  for (const { it, size, ver, p } of parsed){
    const dir = it.rel.split("/").slice(0, -1).join("/");
    let best = null, bestScore = -1;
    for (const pk of mains){
      let hit = 0;
      for (const id of p.referencedIds){
        const nm = p.sounds.get(id) || union.get(id);
        if (nm && pk.names.has(baseOf(nm).toLowerCase())) hit++;
      }
      const score = hit + (pk.dir === dir ? 100000 : 0) * (hit > 0 ? 1 : 0);
      if (hit > 0 && score > bestScore){ bestScore = score; best = pk; }
    }
    out.push({ pt: "DJMAX/" + it.rel, ptSize: size, ptVer: ver,
               pak: best ? "DJMAX/" + best.rel : null, pakSize: best ? best.size : 0, pakVer: best ? best.ver : null, anim: best ? best.anim : 0,
               pakAddons: best && best.addons.length ? best.addons.map(a => ({ key: "DJMAX/" + a.rel, size: a.size, ver: a.ver })) : undefined,
               title: p.title, label: p.label, mode: p.mode, level: p.level,
               bpm: Math.round((p.bpm || 0) * 100) / 100,
               notes: p.notes,
               songId: "djmax:" + it.rel.split("/").pop().toLowerCase(),
               chartId: p.chartId,
               rating: p.rating,
               ...cloudTitleMeta(p.title, null) });
  }
  return out;
}
async function cloudBuildIndex(){
  if (typeof window.showDirectoryPicker !== "function"){ showToast("產生索引需要 Chrome 或 Edge"); return; }
  let root;
  try { root = await window.showDirectoryPicker({ id: "o2jam-mania-root", mode: "readwrite" }); }
  catch (e){ return; }
  $("cloudInfo").textContent = "掃描中…";
  try{
    const idx = await cloudBuildIndexFrom(root, (d, t) => { $("cloudInfo").textContent = typeof t === "string" ? "讀取 " + t + " " + d : "讀取譜面 " + d + " / " + t; });
    const fh = await root.getFileHandle(CLOUD_INDEX, { create: true });
    const w = await fh.createWritable(); await w.write(JSON.stringify(idx)); await w.close();
    $("cloudInfo").textContent = "索引完成：O2Jam " + idx.songs.length + " 首、DJMAX " + idx.stats.djmaxPaks + " 首（" + idx.stats.djmaxCharts + " 譜，有動畫 " + (idx.stats.djmaxAnimPaks || 0) + " 首）、BMS " + idx.stats.bmsPacks + " 首（" + idx.stats.bmsCharts + " 譜）、略過 5K 譜面 " + (idx.stats.skipped5k || 0) + " 張（木星譜面改用 Music 音樂 " + idx.stats.jupiterOjmUsingMusic +
      " 首、與 Music 完全相同而略過 " + idx.stats.jupiterDuplicateCharts + " 首）。已存成 " + root.name + "\\" + CLOUD_INDEX +
      "，執行 3_upload_index.bat 上傳後按「連線」。";
  }catch(e){
    $("cloudInfo").textContent = "產生索引失敗：" + (e && e.message || e);
  }
}

/* ---------- UI ---------- */
function renderCloudUI(){
  const el = $("cloudStatus"); if (!el) return;
  el.textContent = cloud.status || (cloud.index ? "" : "尚未連線");
  const mb = cloudCacheBytes() / 1048576;
  $("cloudCacheInfo").textContent = "瀏覽器裡的雲端歌曲快取約 " + (mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)) +
    " MB，上限 " + (Number(settings.cloudCacheMB) || 2048) + " MB（超過時刪掉最久沒玩的）";
}
function initCloudUI(){
  $("cloudBaseInput").value = cloudBase();
  $("cloudBaseInput").addEventListener("change", e => { settings.cloudBase = e.target.value.trim(); });
  $("cloudConnectBtn").addEventListener("click", e => { e.currentTarget.blur(); cloudConnect(); });
  $("cloudLoginBtn").addEventListener("click", e => { e.currentTarget.blur(); window.open(cloudUrl(CLOUD_INDEX), "_blank", "noopener"); });
  $("cloudIndexBtn").addEventListener("click", e => { e.currentTarget.blur(); cloudBuildIndex(); });
  $("cloudClearBtn").addEventListener("click", e => { e.currentTarget.blur(); cloudClearCache(); showToast("已清除雲端歌曲快取"); });
  const cancelBtn = document.getElementById("cloudCancelBtn");
  if (cancelBtn) cancelBtn.addEventListener("click", e => { e.currentTarget.blur(); cloudCancelDownloads(); });
  $("cloudAutoOn").checked = !!settings.cloudAuto;
  $("cloudAutoOn").addEventListener("change", e => { settings.cloudAuto = e.target.checked; });
  $("cloudCacheSel").value = String(settings.cloudCacheMB || 2048);
  $("cloudCacheSel").addEventListener("change", e => { settings.cloudCacheMB = parseInt(e.target.value, 10) || 2048; cloudEvict().then(renderCloudUI); });
  renderCloudUI();
  if (settings.cloudAuto) setTimeout(cloudConnect, 800);
}
