"use strict";
/* ---------------- S01: MOMO Score Manager — local official records ----------------
   IndexedDB "o2jam-scores" (v1), append-only runs + per-(chart, ruleset)
   summaries, written in ONE transaction per run.
   Identity layers:
     songId    the library entry id the run was played from (kept as alias)
     chartId   "c1:" + SHA-256 of the chart's canonical bytes: format namespace,
               every note's lane / time / duration / keysound id and the tempo
               map (BMS STOPs are its bpm-0 spans). Times fixed at 0.1 ms.
               Title, artist, file name, folder, cover and BGA are NOT part of
               it, so a rename (M01) or a different path / local vs cloud
               copy keeps the same chartId; a different difficulty or edited
               chart gets a different one.
     rulesetId everything that changes whether two scores are comparable:
               key mode, judge mode, keysound timing, lane ring, visibility
               ring, death rule, miss damage, engine rules version.
               Speed and offsets stay as run metadata only.
     runId     crypto.randomUUID() per run.
   Official-record eligibility (with U02): a run finished through
   finishGame(), never touched by autoplay (stats.usedAuto), not a 節拍測試
   (stats.beatTest). Quitting writes nothing. A death fail is kept as fail
   history; only clears can become the best score.
   Legacy: the old localStorage "o2jam-remake:records:v1" is copied once,
   untouched, into migrationMeta (raw backup) and the "legacy" store (one
   row per old key, so re-running can never multiply anything). Old rows are
   linked to a chartId only when that exact entry+chart is played again
   (alias), and are never turned into invented runs. The old store keeps
   being written as before (the song list still reads it) until S02 switches
   the read side over. */
const SCORE_DB = "o2jam-scores", SCORE_DB_VERSION = 1;
const CHART_ID_VERSION = "c1", RULESET_VERSION = "rs1", SCORE_SCHEMA = 1;
const SCORE_RULES_VERSION = 2;     /* = stats.run.rulesVersion in gameplay.js */
let scoreDbPromise = null;
function scoreDb(){
  if (scoreDbPromise) return scoreDbPromise;
  scoreDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined"){ reject(new Error("no IndexedDB")); return; }
    const req = indexedDB.open(SCORE_DB, SCORE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("runs")){
        const runs = db.createObjectStore("runs", { keyPath: "runId" });
        runs.createIndex("chartId", "chartId");
        runs.createIndex("rulesetId", "rulesetId");
        runs.createIndex("finishedAt", "finishedAt");
        runs.createIndex("chartRule", ["chartId", "rulesetId"]);
      }
      if (!db.objectStoreNames.contains("summaries")) db.createObjectStore("summaries", { keyPath: "key" });
      if (!db.objectStoreNames.contains("charts")) db.createObjectStore("charts", { keyPath: "chartId" });
      if (!db.objectStoreNames.contains("aliases")){
        const al = db.createObjectStore("aliases", { keyPath: "alias" });
        al.createIndex("chartId", "chartId");
      }
      if (!db.objectStoreNames.contains("legacy")) db.createObjectStore("legacy", { keyPath: "legacyKey" });
      if (!db.objectStoreNames.contains("syncQueue")) db.createObjectStore("syncQueue", { keyPath: "runId" });
      if (!db.objectStoreNames.contains("migrationMeta")) db.createObjectStore("migrationMeta", { keyPath: "key" });
    };
    req.onsuccess = () => {
      const db = req.result;
      /* another tab upgrading the database: let it, reopen on next use */
      db.onversionchange = () => { try{ db.close(); }catch(e){} scoreDbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
  scoreDbPromise.catch(() => { scoreDbPromise = null; });
  return scoreDbPromise;
}
const idbReq = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const idbDone = tx => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error || new Error("transaction failed"));
  tx.onabort = () => rej(tx.error || new Error("transaction aborted"));
});

/* ---- chart fingerprint ---- */
function chartCanonicalText(kind, ch){
  const q = v => Math.round((+v || 0) * 10000);          /* seconds → 0.1 ms */
  const notes = (ch.notes || []).map(n => [n.lane | 0, q(n.time), q(n.dur), String(n.sampleId == null ? "" : n.sampleId)]);
  notes.sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[2] - b[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0));
  const tempo = (ch.tempo || []).filter(p => isFinite(p.time) && isFinite(p.bpm))
    .map(p => [q(p.time), Math.round(p.bpm * 1000)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return "o2jam-chart|" + CHART_ID_VERSION + "|" + (kind || "?") +
         "|n" + notes.length + ":" + notes.map(n => n.join(",")).join(";") +
         "|t:" + tempo.map(t => t.join(",")).join(";");
}
async function sha256Hex(text){
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
/* custom/builtin charts are generated (not a file): namespaced so they never
   merge with a real chart */
async function computeChartId(kind, ch){
  if (!ch || !ch.notes || !ch.notes.length || !(crypto && crypto.subtle)) return null;
  const ck = CHART_ID_VERSION + "|" + kind + "|" + ch.notes.length;
  if (ch._chartIdCache && ch._chartIdCache.k === ck) return ch._chartIdCache.id;
  const id = CHART_ID_VERSION + ":" + await sha256Hex(chartCanonicalText(kind, ch));
  try{ Object.defineProperty(ch, "_chartIdCache", { value: { k: ck, id }, writable: true, configurable: true, enumerable: false }); }
  catch(e){}
  return id;
}
function rulesetOf(run, missDmg){
  const r = {
    keys: run.keys || "7K", judgeMode: run.judgeMode || "bpm", keyTiming: run.keyTiming || "press",
    ringLane: run.ringLane || "none", ringVis: run.ringVis || "none", death: !!run.death,
    missDmg: missDmg == null ? null : missDmg, rulesVersion: run.rulesVersion || 0
  };
  const id = RULESET_VERSION + "|" + [r.keys, r.judgeMode, r.keyTiming, r.ringLane, r.ringVis,
             r.death ? "death" : "nodeath", "miss" + r.missDmg, "rules" + r.rulesVersion].join("|");
  return { id, rules: r };
}
const legacyKeyOf = (entry, chartIdx) => entry.id + ":" + chartIdx;

/* ---- per-run context, started with the run ---- */
function scoreRunBegin(entry, ch, chartIdx, run, missDmg){
  const ctx = {
    runId: (crypto && crypto.randomUUID) ? crypto.randomUUID()
           : "r-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10),
    startedAt: Date.now(), songId: entry.id, kind: entry.kind, chartIdx,
    legacyKey: legacyKeyOf(entry, chartIdx), title: entry.title || "",
    displayTitle: typeof songDisplayTitle === "function" ? songDisplayTitle(entry) : entry.title || "",
    chartLabel: ch.label || "", level: ch.level || 0,
    /* the id the cloud index / .o2pack recorded for this chart, if any:
       checked against the id hashed from the chart actually played */
    cloudChartId: (entry.cloudChartIds && entry.cloudChartIds[chartIdx]) ||
                  (entry.packChartIds && entry.packChartIds[chartIdx]) || null,
    ruleset: rulesetOf(run || {}, missDmg), run: run ? { ...run } : null,
    chartIdPromise: null
  };
  ctx.chartIdPromise = computeChartId(entry.kind, ch).catch(() => null);
  return ctx;
}

/* ---- device id (S02/S03: which device a run came from) ---- */
let scoreDeviceIdCache = null;
async function scoreDeviceId(){
  if (scoreDeviceIdCache) return scoreDeviceIdCache;
  try{
    const db = await scoreDb();
    const tx = db.transaction("migrationMeta", "readwrite"), st = tx.objectStore("migrationMeta");
    const done = idbDone(tx);
    let row = await idbReq(st.get("device"));
    if (!row){
      row = { key: "device", deviceId: (crypto.randomUUID ? crypto.randomUUID() : "d-" + Date.now().toString(36) + Math.random().toString(36).slice(2)),
              createdAt: Date.now() };
      st.put(row);
    }
    await done;
    scoreDeviceIdCache = row.deviceId;
  }catch(e){ scoreDeviceIdCache = null; }
  return scoreDeviceIdCache;
}
/* ---- summaries ---- */
function runBrief(r){
  return { runId: r.runId, score: r.score, grade: r.grade, acc: r.acc, maxCombo: r.maxCombo, maxJam: r.maxJam,
           cool: r.cool, good: r.good, bad: r.bad, miss: r.miss, pillsUsed: r.pillsUsed,
           fc: r.fc, clear: r.clear, lifeZero: r.lifeZero, at: r.finishedAt };
}
/* strict ">" keeps the earlier run on a tie (stable, never flips) */
function summaryAdd(prev, r){
  if (r.deleted) return { s: prev, isNew: false };
  const s = prev ? JSON.parse(JSON.stringify(prev)) : {
    key: r.chartId + "|" + r.rulesetId, chartId: r.chartId, rulesetId: r.rulesetId, rules: r.rules,
    best: null, bestFail: null,
    life: { bestAcc: 0, bestCombo: 0, bestJam: 0, fcCount: 0, clearCount: 0, failCount: 0, plays: 0,
            firstPlayedAt: r.finishedAt, lastPlayedAt: r.finishedAt },
    v: SCORE_SCHEMA
  };
  const L = s.life;
  L.plays++; L.lastPlayedAt = r.finishedAt;
  L.bestAcc = Math.max(L.bestAcc, r.acc); L.bestCombo = Math.max(L.bestCombo, r.maxCombo);
  L.bestJam = Math.max(L.bestJam, r.maxJam);
  if (r.clear) L.clearCount++; else L.failCount++;
  if (r.fc) L.fcCount++;
  let isNew = false;
  if (r.clear){
    if (!s.best || r.score > s.best.score){ isNew = true; s.best = runBrief(r); }
  } else if (!s.bestFail || r.score > s.bestFail.score) s.bestFail = runBrief(r);
  return { s, isNew };
}

/* Rebuild one (chart, ruleset) summary from its runs (deleted runs skipped).
   Runs are the source of truth: imports, sync and deletes all go through
   here, so play counts are never added together. Same order every time
   (finishedAt, then runId), so ties resolve the same way. */
async function recomputeSummaryTx(tx, chartId, rulesetId){
  const runs = (await idbReq(tx.objectStore("runs").index("chartRule").getAll([chartId, rulesetId])))
    .filter(r => !r.deleted && r.valid !== false)
    .sort((a, b) => a.finishedAt - b.finishedAt || (a.runId < b.runId ? -1 : 1));
  const key = chartId + "|" + rulesetId;
  if (!runs.length){ tx.objectStore("summaries").delete(key); return null; }
  let s = null;
  for (const r of runs) s = summaryAdd(s, r).s;
  tx.objectStore("summaries").put(s);
  return s;
}
async function recomputeSummaries(pairs){
  const db = await scoreDb();
  const tx = db.transaction(["runs", "summaries"], "readwrite");
  const done = idbDone(tx);
  const out = [];
  for (const [c, r] of pairs) out.push(await recomputeSummaryTx(tx, c, r));
  await done;
  out.forEach((s, i) => { if (s) scoreIndexNote(s); else scoreIdx.sums.delete(pairs[i][0] + "|" + pairs[i][1]); });
  scoreIndexRebuildByChart();
  return out;
}
/* delete = tombstone (kept, never synced back to life by an older device) */
async function scoreDeleteRun(runId){
  const db = await scoreDb();
  const tx = db.transaction(["runs", "summaries", "syncQueue"], "readwrite");
  const done = idbDone(tx);
  const r = await idbReq(tx.objectStore("runs").get(runId));
  if (!r || r.deleted){ await done; return false; }
  r.deleted = true; r.deletedAt = Date.now();
  tx.objectStore("runs").put(r);
  tx.objectStore("syncQueue").put({ runId, at: r.deletedAt, state: "pending", op: "delete" });
  const s = await recomputeSummaryTx(tx, r.chartId, r.rulesetId);
  await done;
  if (s) scoreIndexNote(s); else scoreIdx.sums.delete(r.chartId + "|" + r.rulesetId);
  scoreIndexRebuildByChart();
  if (typeof scoreSyncSoon === "function") scoreSyncSoon();
  return true;
}

/* ---- in-memory read index for the song list (S02) ----
   summaries by key, best summary per chartId, legacyKey → chartId (from
   aliases + charts hashed in the background), legacy rows by legacyKey */
const scoreIdx = { ready: false, sums: new Map(), byChart: new Map(), keyChart: new Map(), legacy: new Map() };
function scoreIndexRebuildByChart(){
  scoreIdx.byChart.clear();
  for (const s of scoreIdx.sums.values()){
    const arr = scoreIdx.byChart.get(s.chartId);
    if (arr) arr.push(s); else scoreIdx.byChart.set(s.chartId, [s]);
  }
}
function scoreIndexNote(s, legacyKey, chartId){
  if (s){ scoreIdx.sums.set(s.key, s); scoreIndexRebuildByChart(); }
  if (legacyKey && chartId) scoreIdx.keyChart.set(legacyKey, chartId);
  if (typeof recoRefreshSoon === "function") recoRefreshSoon();   /* 推薦: a new play updates the skill */
}
async function scoreIndexLoad(){
  try{
    await scoreMigrateLegacy();
    const db = await scoreDb();
    const tx = db.transaction(["summaries", "aliases", "legacy"]);
    const [sums, aliases, legacy] = await Promise.all([
      idbReq(tx.objectStore("summaries").getAll()), idbReq(tx.objectStore("aliases").getAll()),
      idbReq(tx.objectStore("legacy").getAll())]);
    scoreIdx.sums = new Map(sums.map(s => [s.key, s]));
    scoreIndexRebuildByChart();
    for (const a of aliases) if (a.kind === "legacyKey" || a.kind === "songChart")
      scoreIdx.keyChart.set(a.kind === "legacyKey" ? a.alias : a.alias.replace(/^song:/, "").replace("#", ":"), a.chartId);
    scoreIdx.legacy = new Map(legacy.map(l => [l.legacyKey, l]));
    scoreIdx.ready = true;
    if (typeof bootMark === "function") bootMark("成績索引就緒");
    if (typeof recoRefreshSoon === "function") recoRefreshSoon();
    if (typeof renderLibrary === "function") renderLibrary();
    scoreIndexWarm();
  }catch(e){ scoreIdx.ready = false; }
}
/* hash every loaded chart in the background (a few per frame) so rows of
   songs never played since S01 still find their chart's records */
let scoreWarmBusy = false;
async function scoreIndexWarm(){
  if (scoreWarmBusy || typeof library === "undefined") return;
  scoreWarmBusy = true;
  try{
    let n = 0, found = 0;
    for (const entry of library.slice()){
      for (let i = 0; i < (entry.charts || []).length; i++){
        const key = entry.id + ":" + i;
        if (scoreIdx.keyChart.has(key)) continue;
        const ch = entry.charts[i];
        let id = null;
        if (ch && ch.notes && ch.notes.length) id = await computeChartId(entry.kind, ch).catch(() => null);
        else if (entry.cloudSong && entry.cloudSong.chartIds) id = entry.cloudSong.chartIds[i] || null;
        else if (entry.cloudBms) id = entry.cloudBms.chartId || null;
        else if (entry.cloudDj) id = entry.cloudDj.chartId || null;
        if (id){ scoreIdx.keyChart.set(key, id); if (scoreIdx.byChart.has(id)) found++; }
        if (++n % 25 === 0) await new Promise(r => setTimeout(r, 0));
      }
    }
    if (found && typeof renderLibrary === "function") renderLibrary();
  } finally { scoreWarmBusy = false; }
}
/* the ruleset the player would get right now for this chart */
function scoreCurrentRulesetId(entry, ch, keysHint){
  const keys = keysHint || (typeof chartKeyMode === "function" && chartKeyMode(entry, ch)) || "7K";
  const miss = typeof DIFFS !== "undefined" && DIFFS[settings.diff] ? DIFFS[settings.diff].missDmg : null;
  return rulesetOf({ keys, judgeMode: settings.judgeMode || "bpm",
    keyTiming: settings.keyTiming === "chart" ? "chart" : "press",
    ringLane: settings.ringLane || "none", ringVis: settings.ringVis || "none",
    death: !!settings.death, rulesVersion: SCORE_RULES_VERSION }, miss).id;
}
/* records for one list row. mode "current": the current ruleset only;
   "any": the best clear across rulesets (ties: earlier). Returns
   { chartId, summary, legacy } — summary null when not played (new system) */
/* ☁ rows (not downloaded yet) carry the chart ids from the cloud index
   and map to the id the downloaded song will have, so their best score,
   FC and old-format records show before the download */
function cloudRowChartId(entry, chartIdx){
  if (!entry || !entry.cloudPending) return null;
  if (entry.cloudSong && Array.isArray(entry.cloudSong.chartIds)) return entry.cloudSong.chartIds[chartIdx] || null;
  if (entry.cloudBms) return entry.cloudBms.chartId || null;
  if (entry.cloudDj) return entry.cloudDj.chartId || null;
  return null;
}
function cloudRowRealKey(entry, chartIdx){
  if (!entry || !entry.cloudPending) return null;
  if (entry.cloudSong){
    const s = entry.cloudSong, pre = s.folder === "jupiter" ? "jp_" : "";
    return "ojn:" + (pre + s.base).toLowerCase() + ":" + chartIdx;
  }
  if (entry.cloudBms) return "bms:" + (entry.cloudBms.pack + "/" + entry.cloudBms.chart).toLowerCase() + ":" + chartIdx;
  if (entry.cloudDj) return "djmax:" + ("cloud/" + entry.cloudDj.pt).toLowerCase() + ":" + chartIdx;
  return null;
}
function scoreForRow(entry, chartIdx, mode, keysHint){
  const key = entry.id + ":" + chartIdx, realKey = cloudRowRealKey(entry, chartIdx);
  const chartId = scoreIdx.keyChart.get(key) || (realKey && scoreIdx.keyChart.get(realKey)) ||
                  cloudRowChartId(entry, chartIdx) || null;
  const legacy = scoreIdx.legacy.get(key) || (realKey && scoreIdx.legacy.get(realKey)) || null;
  let summary = null;
  if (chartId){
    const list = scoreIdx.byChart.get(chartId) || [];
    if (mode === "any"){
      for (const s of list){
        if (!summary) { summary = s; continue; }
        const a = s.best ? s.best.score : -1, b = summary.best ? summary.best.score : -1;
        if (a > b || (a === b && s.best && summary.best && s.best.at < summary.best.at)) summary = s;
      }
    } else {
      const rid = scoreCurrentRulesetId(entry, entry.charts[chartIdx], keysHint);
      summary = list.find(s => s.rulesetId === rid) || null;
    }
  }
  return { chartId, summary, legacy, rulesets: chartId ? (scoreIdx.byChart.get(chartId) || []).length : 0 };
}

/* Save one official run. Resolves { ok, isNew, prev, summary, chartId,
   legacy } or { ok:false, error }. Never throws. */
async function scoreSaveRun(ctx, res){
  try{
    const chartId = await ctx.chartIdPromise;
    if (!chartId) return { ok: false, error: "無法計算譜面識別" };
    const db = await scoreDb();
    const finishedAt = Date.now();
    const r = {
      runId: ctx.runId, schema: SCORE_SCHEMA, chartId, rulesetId: ctx.ruleset.id, rules: ctx.ruleset.rules,
      songId: ctx.songId, kind: ctx.kind, legacyKey: ctx.legacyKey,
      title: ctx.title, displayTitle: ctx.displayTitle, chartLabel: ctx.chartLabel, level: ctx.level,
      score: res.score | 0, grade: res.grade, acc: +(+res.acc).toFixed(4), maxCombo: res.maxCombo | 0,
      maxJam: res.maxJam | 0, cool: res.cool | 0, good: res.good | 0, bad: res.bad | 0, miss: res.miss | 0,
      pillsUsed: res.pillsUsed | 0, lifeZero: !!res.lifeZero, clear: !!res.clear, fc: !!res.fc,
      notes: res.notes | 0, startedAt: ctx.startedAt, finishedAt, duration: Math.max(0, finishedAt - ctx.startedAt),
      meta: ctx.run ? { speed: ctx.run.speed, musicOffsetMs: ctx.run.musicOffsetMs, offsetMs: ctx.run.offsetMs } : null,
      valid: true, eligibility: "official",
      cloudChartId: ctx.cloudChartId || null,
      cloudChartMatch: ctx.cloudChartId ? ctx.cloudChartId === chartId : null,
      deviceId: await scoreDeviceId(), deleted: false
    };
    const tx = db.transaction(["runs", "summaries", "charts", "aliases", "legacy", "syncQueue"], "readwrite");
    const done = idbDone(tx);
    const sumStore = tx.objectStore("summaries"), chStore = tx.objectStore("charts");
    const [prevSum, chartRow, legacyRow] = await Promise.all([
      idbReq(sumStore.get(r.chartId + "|" + r.rulesetId)), idbReq(chStore.get(chartId)),
      idbReq(tx.objectStore("legacy").get(ctx.legacyKey))]);
    const { s, isNew } = summaryAdd(prevSum, r);
    tx.objectStore("runs").add(r);                        /* add: a duplicate runId fails, never overwrites */
    sumStore.put(s);
    const c = chartRow || { chartId, kind: ctx.kind, songIds: [], legacyKeys: [], titles: [], firstSeenAt: finishedAt };
    if (!c.songIds.includes(ctx.songId)) c.songIds.push(ctx.songId);
    if (!c.legacyKeys.includes(ctx.legacyKey)) c.legacyKeys.push(ctx.legacyKey);
    if (ctx.title && !c.titles.includes(ctx.title)) c.titles.push(ctx.title);
    c.displayTitle = ctx.displayTitle; c.chartLabel = ctx.chartLabel; c.level = ctx.level; c.lastSeenAt = finishedAt;
    chStore.put(c);
    tx.objectStore("aliases").put({ alias: ctx.legacyKey, chartId, kind: "legacyKey", at: finishedAt });
    tx.objectStore("aliases").put({ alias: "song:" + ctx.songId + "#" + ctx.chartIdx, chartId, kind: "songChart", at: finishedAt });
    if (legacyRow && !legacyRow.chartId){
      legacyRow.chartId = chartId; legacyRow.linkedAt = finishedAt;
      tx.objectStore("legacy").put(legacyRow);
    }
    tx.objectStore("syncQueue").put({ runId: r.runId, at: finishedAt, state: "pending" });
    await done;
    scoreIndexNote(s, ctx.legacyKey, chartId);
    if (typeof scoreSyncSoon === "function") scoreSyncSoon();            /* S03 */
    return { ok: true, isNew, prev: prevSum ? prevSum.best : null, summary: s, chartId, run: r,
             legacy: legacyRow ? legacyRow.record : null };
  }catch(e){
    return { ok: false, error: (e && (e.name === "QuotaExceededError" ? "儲存空間不足" : e.message)) || String(e) };
  }
}

/* ---- one-time legacy migration (idempotent: keyed rows, done flag) ---- */
async function scoreMigrateLegacy(){
  try{
    const db = await scoreDb();
    const meta0 = await idbReq(db.transaction("migrationMeta").objectStore("migrationMeta").get("legacy-v1"));
    if (meta0 && meta0.done) return meta0;
    let raw = null;
    try{ raw = localStorage.getItem(RECORDS_KEY); }catch(e){}
    let parsed = {};
    try{ parsed = JSON.parse(raw || "{}") || {}; }catch(e){ parsed = {}; }
    const tx = db.transaction(["migrationMeta", "legacy"], "readwrite");
    const done = idbDone(tx);
    const mm = tx.objectStore("migrationMeta"), lg = tx.objectStore("legacy");
    const backup = await idbReq(mm.get("legacy-v1-backup"));
    if (!backup) mm.put({ key: "legacy-v1-backup", source: RECORDS_KEY, raw: raw || "", at: Date.now() });
    let count = 0;
    for (const [legacyKey, rec] of Object.entries(parsed)){
      if (!rec || typeof rec !== "object") continue;
      const have = await idbReq(lg.get(legacyKey));
      if (!have) lg.put({ legacyKey, record: rec, chartId: null, comparable: false,
                          note: "v1/v2 舊格式，規則與逐場資料不完整，不與新規則直接比較", importedAt: Date.now() });
      count++;
    }
    const meta = { key: "legacy-v1", done: true, version: 1, count, at: Date.now() };
    mm.put(meta);
    await done;
    return meta;
  }catch(e){ return { done: false, error: String(e && e.message || e) }; }
}
/* read helpers (for S02 and for checking) */
async function scoreSummary(chartId, rulesetId){
  const db = await scoreDb();
  return idbReq(db.transaction("summaries").objectStore("summaries").get(chartId + "|" + rulesetId));
}
async function scoreStats(){
  const db = await scoreDb();
  const tx = db.transaction(["runs", "summaries", "legacy", "charts"]);
  const [runs, sums, legacy, charts] = await Promise.all(["runs", "summaries", "legacy", "charts"]
    .map(n => idbReq(tx.objectStore(n).count())));
  return { runs, summaries: sums, legacy, charts };
}
/* ---- S02 backup / restore ----
   JSON is the full, restorable backup (same run shape the S03 sync will
   send); CSV is for reading in a spreadsheet only. Import validates every
   field, merges by runId (the same backup imported twice changes nothing),
   never overwrites a different run with the same id (counted as conflict),
   applies deletions, adds old-format rows that are missing, then rebuilds
   the affected summaries from their runs. */
const SCORE_BACKUP_APP = "o2jam-scores";
async function scoreExportAll(){
  const db = await scoreDb();
  const tx = db.transaction(["runs", "legacy", "aliases", "charts"]);
  const [runs, legacy, aliases, charts] = await Promise.all(["runs", "legacy", "aliases", "charts"]
    .map(n => idbReq(tx.objectStore(n).getAll())));
  return { app: SCORE_BACKUP_APP, schema: SCORE_SCHEMA, exportedAt: new Date().toISOString(),
           deviceId: await scoreDeviceId(), chartIdVersion: CHART_ID_VERSION, rulesetVersion: RULESET_VERSION,
           runs, legacy, aliases, charts, details: await scoreLoadDetails(Infinity) };
}
/* one per-note detail from a backup file → clean object, or null */
function scoreValidateDetail(d){
  if (!d || typeof d !== "object" || typeof d.runId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(d.runId)) return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const num = (v, def) => typeof v === "number" && isFinite(v) ? v : def;
  if (!int(d.at, 1577836800000, Date.now() + 86400000)) return null;
  const n = typeof d.ks === "string" ? d.ks.length : 0;
  if (!n || n > 100000 || !/^[CGBM]+$/.test(d.ks)) return null;
  const arr = (a, ok) => Array.isArray(a) && a.length === n && a.every(ok);
  if (!arr(d.lanes, v => int(v, 0, 6)) || !arr(d.tags, v => int(v, 0, 255)) || !arr(d.dts, v => v === null || int(v, -999, 999))) return null;
  const mt = Array.isArray(d.mt) && d.mt.length <= n && d.mt.every(v => int(v, -60000, 7200000)) ? d.mt.slice() : null;
  return { runId: d.runId, at: d.at, chartId: typeof d.chartId === "string" && /^c1:[0-9a-f]{64}$/.test(d.chartId) ? d.chartId : null,
           legacyKey: typeof d.legacyKey === "string" ? d.legacyKey.slice(0, 600) : null,
           keys: typeof d.keys === "string" ? d.keys.slice(0, 8) : null, offsetMs: num(d.offsetMs, 0), speed: num(d.speed, 0),
           notes: int(d.notes, 0, 1000000) ? d.notes : n, acc: num(d.acc, 0), clear: !!d.clear,
           lanes: d.lanes.slice(), tags: d.tags.slice(), ks: d.ks, dts: d.dts.slice(), ...(mt ? { mt } : {}) };
}
/* add the details this device does not have; what it has is never changed */
async function scoreImportDetails(list){
  const res = { added: 0, invalid: 0 };
  if (!Array.isArray(list) || !list.length) return res;
  const db = await anaDb(), tx = db.transaction("runDetails", "readwrite"), done = idbDone(tx), st = tx.objectStore("runDetails");
  const have = new Set(await idbReq(st.getAllKeys()));
  for (const raw of list){
    const d = scoreValidateDetail(raw);
    if (!d){ res.invalid++; continue; }
    if (have.has(d.runId)) continue;
    have.add(d.runId); st.put(d); res.added++;
  }
  await done;
  return res;
}
const csvCell = v => {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csvOf = rows => "\ufeff" + rows.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
function scoreRunsCsv(data){
  const head = ["runId", "finishedAt", "title", "displayTitle", "chartLabel", "level", "chartId", "rulesetId",
    "score", "grade", "acc", "maxCombo", "maxJam", "cool", "good", "bad", "miss", "pillsUsed",
    "clear", "fc", "lifeZero", "deleted", "deviceId"];
  const rows = data.runs.slice().sort((a, b) => a.finishedAt - b.finishedAt).map(r => [
    r.runId, new Date(r.finishedAt).toISOString(), r.title, r.displayTitle, r.chartLabel, r.level, r.chartId, r.rulesetId,
    r.score, r.grade, r.acc, r.maxCombo, r.maxJam, r.cool, r.good, r.bad, r.miss, r.pillsUsed,
    r.clear ? 1 : 0, r.fc ? 1 : 0, r.lifeZero ? 1 : 0, r.deleted ? 1 : 0, r.deviceId || ""]);
  return csvOf([head].concat(rows));
}
function scoreSummaryCsv(data){
  const charts = new Map(data.charts.map(c => [c.chartId, c]));
  const sums = new Map();
  for (const r of data.runs.slice().sort((a, b) => a.finishedAt - b.finishedAt || (a.runId < b.runId ? -1 : 1))){
    const k = r.chartId + "|" + r.rulesetId;
    sums.set(k, summaryAdd(sums.get(k) || null, r).s);
  }
  const head = ["displayTitle", "chartLabel", "level", "chartId", "rules", "bestScore", "bestGrade", "bestAcc",
    "bestCombo", "plays", "clears", "fails", "fcCount", "firstPlayed", "lastPlayed"];
  const rows = [...sums.values()].filter(Boolean).map(s => {
    const c = charts.get(s.chartId) || {};
    return [c.displayTitle || (c.titles || [])[0] || "", c.chartLabel || "", c.level || "", s.chartId,
      typeof rulesetLabel === "function" ? rulesetLabel(s.rules) : s.rulesetId,
      s.best ? s.best.score : "", s.best ? s.best.grade : "", s.life.bestAcc, s.life.bestCombo,
      s.life.plays, s.life.clearCount, s.life.failCount, s.life.fcCount,
      new Date(s.life.firstPlayedAt).toISOString(), new Date(s.life.lastPlayedAt).toISOString()];
  });
  return csvOf([head].concat(rows));
}
/* returns the cleaned run, or a reason string */
function scoreValidateRun(r){
  if (!r || typeof r !== "object") return "不是物件";
  const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const isNum = (v, lo, hi) => typeof v === "number" && isFinite(v) && v >= lo && v <= hi;
  const str = (v, max) => typeof v === "string" && v.length <= max;
  if (!str(r.runId, 64) || !/^[A-Za-z0-9-]{8,64}$/.test(r.runId)) return "runId 格式不對";
  if (!str(r.chartId, 80) || !/^c1:[0-9a-f]{64}$/.test(r.chartId)) return "chartId 格式不對";
  if (!str(r.rulesetId, 200) || !r.rulesetId.startsWith(RULESET_VERSION + "|")) return "rulesetId 格式不對";
  const now = Date.now() + 86400000;
  if (!isInt(r.finishedAt, 1577836800000, now) || !isInt(r.startedAt == null ? r.finishedAt : r.startedAt, 1577836800000, now)) return "時間不合理";
  if (!isInt(r.score, 0, 100000000)) return "分數不合理";
  if (!isNum(r.acc, 0, 100)) return "準確率不合理";
  for (const k of ["maxCombo", "maxJam", "cool", "good", "bad", "miss", "pillsUsed"])
    if (!isInt(r[k] == null ? 0 : r[k], 0, 1000000)) return k + " 不合理";
  if (!["S", "A", "B", "C", "D", "F"].includes(r.grade)) return "評級不合理";
  for (const k of ["title", "displayTitle", "chartLabel", "songId", "legacyKey", "kind", "deviceId"])
    if (r[k] != null && !str(r[k], 600)) return k + " 太長";
  const rules = r.rules && typeof r.rules === "object" ? r.rules : null;
  return {
    runId: r.runId, schema: SCORE_SCHEMA, chartId: r.chartId, rulesetId: r.rulesetId, rules,
    songId: r.songId || null, kind: r.kind || null, legacyKey: r.legacyKey || null,
    title: r.title || "", displayTitle: r.displayTitle || r.title || "", chartLabel: r.chartLabel || "",
    level: isInt(r.level, 0, 1000) ? r.level : 0,
    score: r.score, grade: r.grade, acc: r.acc, maxCombo: r.maxCombo | 0, maxJam: r.maxJam | 0,
    cool: r.cool | 0, good: r.good | 0, bad: r.bad | 0, miss: r.miss | 0, pillsUsed: r.pillsUsed | 0,
    lifeZero: !!r.lifeZero, clear: !!r.clear, fc: !!r.fc, notes: isInt(r.notes, 0, 1000000) ? r.notes : 0,
    startedAt: r.startedAt == null ? r.finishedAt : r.startedAt, finishedAt: r.finishedAt,
    duration: isInt(r.duration, 0, 86400000) ? r.duration : 0,
    meta: r.meta && typeof r.meta === "object" ? { speed: +r.meta.speed || 0, musicOffsetMs: +r.meta.musicOffsetMs || 0, offsetMs: +r.meta.offsetMs || 0 } : null,
    valid: true, eligibility: "official",
    cloudChartId: typeof r.cloudChartId === "string" ? r.cloudChartId.slice(0, 80) : null,
    cloudChartMatch: typeof r.cloudChartMatch === "boolean" ? r.cloudChartMatch : null,
    deviceId: typeof r.deviceId === "string" ? r.deviceId.slice(0, 64) : null,
    deleted: !!r.deleted, deletedAt: r.deleted && isInt(r.deletedAt, 0, now) ? r.deletedAt : (r.deleted ? Date.now() : undefined)
  };
}
const runSig = r => JSON.stringify([r.runId, r.chartId, r.rulesetId, r.score, r.grade, r.acc, r.maxCombo, r.maxJam,
  r.cool, r.good, r.bad, r.miss, r.pillsUsed, !!r.clear, !!r.fc, r.finishedAt]);
async function scoreImport(data){
  if (!data || data.app !== SCORE_BACKUP_APP) throw new Error("這不是 o2jam 成績備份檔");
  if (data.schema !== SCORE_SCHEMA) throw new Error("備份格式版本 " + data.schema + " 不支援");
  if (!Array.isArray(data.runs)) throw new Error("備份檔裡沒有場次資料");
  const res = { added: 0, duplicate: 0, conflict: 0, deleted: 0, invalid: 0, reasons: [], legacyAdded: 0 };
  const clean = [];
  for (const raw of data.runs){
    const v = scoreValidateRun(raw);
    if (typeof v === "string"){ res.invalid++; if (res.reasons.length < 10) res.reasons.push(v); }
    else clean.push(v);
  }
  const db = await scoreDb();
  const tx = db.transaction(["runs", "legacy", "aliases", "charts", "syncQueue"], "readwrite");
  const done = idbDone(tx);
  const runs = tx.objectStore("runs"), pairs = new Map();
  for (const r of clean){
    const have = await idbReq(runs.get(r.runId));
    if (!have){
      runs.add(r); res.added++;
      tx.objectStore("syncQueue").put({ runId: r.runId, at: Date.now(), state: "pending" });
      pairs.set(r.chartId + "|" + r.rulesetId, [r.chartId, r.rulesetId]);
    } else if (runSig(have) === runSig(r)){
      if (r.deleted && !have.deleted){
        have.deleted = true; have.deletedAt = r.deletedAt || Date.now(); runs.put(have); res.deleted++;
        pairs.set(have.chartId + "|" + have.rulesetId, [have.chartId, have.rulesetId]);
      } else res.duplicate++;
    } else res.conflict++;                      /* same id, different content: keep ours */
  }
  for (const l of Array.isArray(data.legacy) ? data.legacy : []){
    if (!l || typeof l.legacyKey !== "string" || l.legacyKey.length > 600 || !l.record || typeof l.record !== "object") continue;
    const have = await idbReq(tx.objectStore("legacy").get(l.legacyKey));
    if (!have){ tx.objectStore("legacy").put({ legacyKey: l.legacyKey, record: l.record, chartId: typeof l.chartId === "string" ? l.chartId : null,
      comparable: false, note: l.note || "", importedAt: Date.now() }); res.legacyAdded++; }
  }
  for (const a of Array.isArray(data.aliases) ? data.aliases : []){
    if (!a || typeof a.alias !== "string" || a.alias.length > 700 || typeof a.chartId !== "string" || !/^c1:[0-9a-f]{64}$/.test(a.chartId)) continue;
    const have = await idbReq(tx.objectStore("aliases").get(a.alias));
    if (!have) tx.objectStore("aliases").put({ alias: a.alias, chartId: a.chartId, kind: a.kind === "songChart" ? "songChart" : "legacyKey", at: Date.now() });
  }
  for (const c of Array.isArray(data.charts) ? data.charts : []){
    if (!c || typeof c.chartId !== "string" || !/^c1:[0-9a-f]{64}$/.test(c.chartId)) continue;
    const have = await idbReq(tx.objectStore("charts").get(c.chartId));
    const arr = v => Array.isArray(v) ? v.filter(x => typeof x === "string" && x.length <= 600).slice(0, 50) : [];
    if (!have) tx.objectStore("charts").put({ chartId: c.chartId, kind: typeof c.kind === "string" ? c.kind : null,
      songIds: arr(c.songIds), legacyKeys: arr(c.legacyKeys), titles: arr(c.titles),
      displayTitle: typeof c.displayTitle === "string" ? c.displayTitle.slice(0, 600) : "",
      chartLabel: typeof c.chartLabel === "string" ? c.chartLabel.slice(0, 100) : "", level: Number.isInteger(c.level) ? c.level : 0,
      firstSeenAt: Date.now() });
  }
  await done;
  if (pairs.size) await recomputeSummaries([...pairs.values()]);
  await scoreIndexLoad();          /* aliases / legacy rows may have changed */
  const det = await scoreImportDetails(data.details);
  res.detailsAdded = det.added; res.detailsInvalid = det.invalid;
  if (res.added && typeof scoreSyncSoon === "function") scoreSyncSoon();
  return res;
}
setTimeout(() => { scoreIndexLoad(); }, 1200);

/* ---- 遊玩分析: per-note detail of one official run ----
   Kept in a database of its own ("o2jam-analysis"), so the score
   database's version never changes (an open older tab would block that);
   not part of the cloud sync; the 成績備份 file carries it (details). */
let anaDbPromise = null;
function anaDb(){
  if (anaDbPromise) return anaDbPromise;
  anaDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined"){ reject(new Error("no IndexedDB")); return; }
    const req = indexedDB.open("o2jam-analysis", 1);
    req.onupgradeneeded = () => {
      const d = req.result.createObjectStore("runDetails", { keyPath: "runId" });
      d.createIndex("at", "at");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
  anaDbPromise.catch(() => { anaDbPromise = null; });
  return anaDbPromise;
}
async function scoreSaveDetail(detail){
  try{
    const db = await anaDb();
    const tx = db.transaction("runDetails", "readwrite");
    const done = idbDone(tx);
    tx.objectStore("runDetails").put(detail);
    await done;
    return true;
  }catch(e){ return false; }
}
/* the newest `limit` details, newest first */
async function scoreLoadDetails(limit){
  try{
    const db = await anaDb();
    const tx = db.transaction("runDetails");
    const out = [];
    await new Promise((res, rej) => {
      const rq = tx.objectStore("runDetails").index("at").openCursor(null, "prev");
      rq.onsuccess = () => {
        const c = rq.result;
        if (!c || out.length >= limit){ res(); return; }
        out.push(c.value); c.continue();
      };
      rq.onerror = () => rej(rq.error);
    });
    return out;
  }catch(e){ return []; }
}
