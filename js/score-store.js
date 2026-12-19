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
    req.onsuccess = () => resolve(req.result);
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

/* ---- summaries ---- */
function runBrief(r){
  return { runId: r.runId, score: r.score, grade: r.grade, acc: r.acc, maxCombo: r.maxCombo, maxJam: r.maxJam,
           cool: r.cool, good: r.good, bad: r.bad, miss: r.miss, pillsUsed: r.pillsUsed,
           fc: r.fc, clear: r.clear, lifeZero: r.lifeZero, at: r.finishedAt };
}
/* strict ">" keeps the earlier run on a tie (stable, never flips) */
function summaryAdd(prev, r){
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
      cloudChartMatch: ctx.cloudChartId ? ctx.cloudChartId === chartId : null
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
setTimeout(() => { scoreMigrateLegacy(); }, 1500);
