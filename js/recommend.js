"use strict";
/* ---------------- 推薦：依遊玩紀錄自動推薦歌曲 ----------------
   Everything here runs by itself; the player never collects or enters
   anything.

   1. Chart difficulty (推算難度) from the notes alone, never the labelled
      level: every note gets a weight (chord notes a little less, fast
      jacks and long-note releases more, notes played while other long
      notes are held more), the weighted notes per second around each
      note give a density curve, and the rating mixes its hardest 3 %,
      its hardest 25 % and its average, with small extras for tempo
      changes / STOPs and for long songs. The number reads roughly as
      "weighted notes per second at the hard parts".
      Local charts are rated in the background (a few ms at a time) and
      remembered across visits; ☁ songs carry the rating in the cloud
      index (index built from this version on).
   2. Skill (實力) from the player's own manual plays: official runs (S01,
      autoplay never counts) plus the history of old-format records. A
      clear with high accuracy counts as success, a clear with low
      accuracy as partial, a failed / life-zero run as failure; recent
      plays weigh more (by play order: half weight ~60 plays back, so a
      long break doesn't make old plays count less). The skill is the
      rating at which a play is a coin flip between those, fitted to all
      plays at once.
   3. Feedback: a chart the player keeps doing better (or worse) on than
      its rating predicts is moved down (or up), at most 25 %, so the
      ratings fit this player more as they play.
   4. 推薦 filter: 挑戰 (a little above the skill and not yet mastered),
      相近新歌 (never played, near the skill), 舒適 (a little below),
      未來目標 (71–85 %: playable after some progress).
      With no plays yet it starts from the easier third of the library
      and says so. */
const RECO_V = 2;   /* 2: long-note releases and holding counted where they happen */
const RECO_HIST_V = "2b";   /* version of what the history shows (rating formula + recoOutcome scale) */
const RECO_CACHE_KEY = "o2jam-remake:reco-ratings";
const recoModel = { ready: false, skill: null, conf: 0, plays: 0, cold: true, adj: new Map(), adjN: new Map(), at: 0, weakTag: null };
/* 升降紀錄: how each played chart's 推算 and the player's skill moved over
   time, so the change is visible (▲▼ in the list, history in the detail
   box and the 推薦 line). A point is added only when the shown value (one
   decimal) changes. Kept in this browser only; small and capped. */
const RECO_HIST_KEY = "o2jam-remake:reco-history";
let recoHist = { _v: 1, rv: RECO_HIST_V, charts: {}, skill: [] };
try{
  const h = JSON.parse(localStorage.getItem(RECO_HIST_KEY) || "null");
  /* a new formula (RECO_HIST_V) starts a clean history, so its one-time
     jump is not shown as the player getting better or worse */
  if (h && h._v === 1 && h.rv === RECO_HIST_V && h.charts && Array.isArray(h.skill)) recoHist = h;
}catch(e){}
function recoHistSave(){
  const keys = Object.keys(recoHist.charts);
  if (keys.length > 1500){   /* drop the charts whose last change is oldest */
    keys.sort((a, b) => recoHist.charts[a].at(-1)[0] - recoHist.charts[b].at(-1)[0]);
    for (const k of keys.slice(0, keys.length - 1200)) delete recoHist.charts[k];
  }
  try{ localStorage.setItem(RECO_HIST_KEY, JSON.stringify(recoHist)); }catch(e){}
}
const reco1 = v => Math.round(v * 10) / 10;
/* record the current values after a refresh; true if anything moved */
function recoHistRecord(now, byKey, skill){
  let changed = false;
  for (const [k, v] of byKey){
    const val = reco1(v.r * Math.exp(recoModel.adj.get(k) || 0));
    const pct = skill > 0 ? recoPctOf(val, skill) : null;   /* 對你的難度 then (results + skill, no pattern factor) */
    const list = recoHist.charts[k] || (recoHist.charts[k] = []);
    if (!list.length){
      list.push([v.first || now, reco1(v.r), skill > 0 ? recoPctOf(v.r, skill) : null]);   /* from the notes, before any feedback */
      changed = true;
    }
    const last = list.at(-1);
    if (Math.abs(last[1] - val) >= 0.05 || (pct != null && last[2] != null && Math.abs(last[2] - pct) >= 1)){
      list.push([now, val, pct]); changed = true;
      if (list.length > 9) list.splice(1, list.length - 9);   /* keep the first (original) point */
    }
  }
  if (skill > 0 && !recoModel.cold){
    const s = recoHist.skill, val = reco1(skill);
    if (!s.length || Math.abs(s.at(-1)[1] - val) >= 0.05){
      s.push([now, val, recoModel.plays]); changed = true;
      if (s.length > 30) s.splice(0, s.length - 30);
    }
  }
  if (changed) recoHistSave();
  return changed;
}
function recoKeyOf(entry, idx){
  return entry.cloudPending && typeof cloudRowRealKey === "function" ? cloudRowRealKey(entry, idx) : entry.id + ":" + idx;
}
/* { base, value, delta, n, hist } for a chart: base = from the notes,
   value = with this player's feedback, n = plays behind the feedback */
function recoChange(entry, idx){
  const base = recoRatingOf(entry, idx);
  if (base == null) return null;
  const k = recoKeyOf(entry, idx);
  const value = recoAdjusted(entry, idx);
  return { base: reco1(base), value, delta: reco1(value - reco1(base)), n: recoModel.adjN.get(k) || 0,
           hist: recoHist.charts[k] || [] };
}
/* the skill now and the last different value before it */
function recoSkillChange(){
  const s = recoHist.skill;
  if (!s.length) return null;
  const cur = s.at(-1), prev = s.length > 1 ? s.at(-2) : null;
  return { value: cur[1], prev: prev ? prev[1] : null, delta: prev ? reco1(cur[1] - prev[1]) : 0, hist: s };
}
/* "▲0.5" / "▼0.3" / "" as HTML; up = harder than the notes say (for this player) */
function recoArrowHtml(delta, small){
  if (!(Math.abs(delta) >= 0.1)) return "";
  const up = delta > 0;
  return '<span class="reco-delta ' + (up ? "up" : "down") + (small ? " small" : "") + '">' +
         (up ? "▲" : "▼") + Math.abs(delta).toFixed(1) + "</span>";
}
const recoDate = t => { const d = new Date(t); return (d.getMonth() + 1) + "/" + d.getDate(); };
let recoCache = {};
try{ recoCache = JSON.parse(localStorage.getItem(RECO_CACHE_KEY) || "{}") || {}; }catch(e){ recoCache = {}; }
if (recoCache._v !== RECO_V) recoCache = { _v: RECO_V };

/* ---------- 1. chart rating ---------- */
function computeChartRating(ch){
  const src = ch && ch.notes;
  if (!src || !src.length) return null;
  let notes = src;
  for (let i = 1; i < src.length; i++)
    if (src[i].time < src[i - 1].time){ notes = src.slice().sort((a, b) => a.time - b.time || a.lane - b.lane); break; }
  const n = notes.length;
  if (n < 4) return 0.5;
  /* events: every press, and (v2) every long-note release at the moment it
     happens; ev = [time, weight] */
  const ev = [];
  const laneLast = new Map(), holdEnd = new Map(), tails = [];
  for (let i = 0; i < n; i++){
    const nt = notes[i], t = nt.time;
    let wi = 1;
    if (i > 0 && t - notes[i - 1].time < 0.012) wi = 0.85;              /* chord */
    const prev = laneLast.get(nt.lane);
    if (prev != null){ const g = Math.max(0, t - prev); if (g < 0.3) wi += 0.6 * (0.3 - g) / 0.3; }   /* jack (also right after a release) */
    let held = 0;
    for (const [lane, end] of holdEnd) if (lane !== nt.lane && end > t + 0.02) held++;
    wi += Math.min(0.75, 0.25 * held);                                      /* independence */
    if (nt.dur > 0.15){ holdEnd.set(nt.lane, t + nt.dur); tails.push([t + nt.dur, nt.lane]); }
    laneLast.set(nt.lane, nt.dur > 0 ? t + nt.dur : t);
    ev.push([t, wi]);
  }
  /* releases: 0.6 each, +0.3 when another press or release (other lane)
     is within 0.12 s, so the release has to be timed between them */
  if (tails.length){
    const marks = notes.map(nt => [nt.time, nt.lane]).concat(tails).sort((x, y) => x[0] - y[0]);
    let lo = 0;
    for (const [te, lane] of tails){
      while (lo < marks.length && marks[lo][0] < te - 0.12) lo++;
      let tight = false;
      for (let j = lo; j < marks.length && marks[j][0] <= te + 0.12; j++)
        if (marks[j][1] !== lane){ tight = true; break; }
      ev.push([te, 0.6 + (tight ? 0.3 : 0)]);
    }
    ev.sort((x, y) => x[0] - y[0]);
  }
  const m = ev.length;
  /* weighted events per second over the 2 s around each event, plus the
     load of holding: 0.6 per second for every lane held down then */
  const pre = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) pre[i + 1] = pre[i] + ev[i][1];
  let holdAt = null;
  if (tails.length){
    const STEP = 0.05, T0 = ev[0][0] - 1, cells = Math.ceil((ev[m - 1][0] + 1 - T0) / STEP) + 2;
    const diff = new Float64Array(cells + 1);
    for (const nt of notes) if (nt.dur > 0.15){
      const a = Math.max(0, Math.round((nt.time - T0) / STEP)), b = Math.min(cells, Math.round((nt.time + nt.dur - T0) / STEP));
      if (b > a){ diff[a] += 1; diff[b] -= 1; }
    }
    const cum = new Float64Array(cells + 1);   /* cum[k] = held-lane-seconds before cell k */
    let h = 0;
    for (let k = 0; k < cells; k++){ h += diff[k]; cum[k + 1] = cum[k] + h * STEP; }
    holdAt = t => {
      const a = Math.max(0, Math.min(cells, Math.round((t - 1 - T0) / STEP)));
      const b = Math.max(0, Math.min(cells, Math.round((t + 1 - T0) / STEP)));
      return (cum[b] - cum[a]) / 2;          /* average lanes held over the window */
    };
  }
  const dens = new Float64Array(m);
  let lo = 0, hi = 0;
  for (let i = 0; i < m; i++){
    const t = ev[i][0];
    while (ev[lo][0] < t - 1) lo++;
    while (hi < m && ev[hi][0] <= t + 1) hi++;
    dens[i] = (pre[hi] - pre[lo]) / 2 + (holdAt ? 0.6 * holdAt(t) : 0);
  }
  const sorted = Array.from(dens).sort((a, b) => b - a);
  const top = f => { const k = Math.max(1, Math.round(m * f)); let s = 0; for (let i = 0; i < k; i++) s += sorted[i]; return s / k; };
  let avg = 0; for (const d of dens) avg += d; avg /= m;
  let r = 0.55 * top(0.03) + 0.35 * top(0.25) + 0.10 * avg;
  /* tempo changes / STOPs make reading harder */
  const tp = Array.isArray(ch.tempo) ? ch.tempo : [];
  const t0 = notes[0].time, t1 = notes[n - 1].time;
  let changes = 0;
  for (let i = 1; i < tp.length; i++)
    if (tp[i].time >= t0 - 1 && tp[i].time <= t1 && Math.abs((tp[i].bpm || 0) - (tp[i - 1].bpm || 0)) > Math.max(1, 0.02 * (tp[i - 1].bpm || 0))) changes++;
  r *= 1 + Math.min(0.12, 0.01 * changes);
  /* stamina: long songs a little harder */
  r *= 1 + Math.min(0.08, Math.max(0, t1 - t0 - 60) / 1800);
  return Math.round(r * 10) / 10;
}
function recoChartRating(ch){
  if (!ch) return null;
  if (ch._recoRating && ch._recoRating.v === RECO_V && ch._recoRating.n === ch.notes.length) return ch._recoRating.r;
  const r = computeChartRating(ch);
  Object.defineProperty(ch, "_recoRating", { value: { v: RECO_V, n: ch.notes.length, r }, writable: true, configurable: true, enumerable: false });
  return r;
}
/* rating of a list row without computing (null = not rated yet) */
function recoRatingOf(entry, idx){
  if (!entry) return null;
  if (entry.cloudPending){
    if (entry.cloudSong && Array.isArray(entry.cloudSong.ratings)) return entry.cloudSong.ratings[idx] ?? null;
    if (entry.cloudBms && entry.cloudBms.rating != null) return entry.cloudBms.rating;
    if (entry.cloudDj && entry.cloudDj.rating != null) return entry.cloudDj.rating;
    const k = typeof cloudRowRealKey === "function" ? cloudRowRealKey(entry, idx) : null;
    const c = k && recoCache[k];
    return c ? c[0] : null;
  }
  const ch = entry.charts && entry.charts[idx];
  if (!ch) return null;
  if (ch._recoRating && ch._recoRating.v === RECO_V && ch._recoRating.n === ch.notes.length) return ch._recoRating.r;
  const c = recoCache[entry.id + ":" + idx];
  if (c && c[1] === ch.notes.length) return c[0];
  recoWarmSoon();
  return null;
}
/* rating with this player's feedback applied */
function recoAdjusted(entry, idx){
  const r = recoRatingOf(entry, idx);
  if (r == null) return null;
  const a = recoModel.adj.get(recoKeyOf(entry, idx)) || 0;
  return Math.round(r * Math.exp(a) * 10) / 10;
}

/* rate every loaded chart in the background, a few ms at a time */
let recoWarmTimer = null, recoWarmBusy = false, recoCacheDirty = false;
function recoWarmSoon(){
  if (recoWarmTimer || recoWarmBusy) return;
  recoWarmTimer = setTimeout(recoWarm, 300);
}
async function recoWarm(){
  recoWarmTimer = null;
  if (recoWarmBusy || typeof library === "undefined") return;
  recoWarmBusy = true;
  let did = 0, sliceStart = performance.now(), painted = performance.now();
  try{
    for (const entry of library.slice()){
      if (entry.cloudPending || !entry.charts) continue;
      for (let i = 0; i < entry.charts.length; i++){
        const ch = entry.charts[i];
        if (!ch || !ch.notes || !ch.notes.length) continue;
        if (ch._recoRating && ch._recoRating.v === RECO_V && ch._recoRating.n === ch.notes.length) continue;
        const key = entry.id + ":" + i;
        /* rated before (same chart size): reuse, don't recompute */
        const cached = recoCache[key];
        if (cached && cached[1] === ch.notes.length){
          Object.defineProperty(ch, "_recoRating", { value: { v: RECO_V, n: ch.notes.length, r: cached[0] }, writable: true, configurable: true, enumerable: false });
          continue;
        }
        const r = recoChartRating(ch);
        recoCache[key] = [r, ch.notes.length];
        const cid = typeof scoreIdx !== "undefined" && scoreIdx.keyChart.get(key);
        if (cid) recoCache["c:" + cid] = [r, ch.notes.length];
        recoCacheDirty = true; did++;
        if (performance.now() - sliceStart > 8){
          await new Promise(res => setTimeout(res, 0));
          sliceStart = performance.now();
          /* show progress in the list now and then (推算 column fills in) */
          if (sliceStart - painted > 6000 && state !== "playing" && !(typeof cloud !== "undefined" && cloud.prog.size) &&
              typeof renderLibrary === "function"){ painted = sliceStart; renderLibrary(); }
          if (state === "playing") await new Promise(res => setTimeout(res, 500));   /* stay out of the way of play */
        }
      }
    }
  } finally { recoWarmBusy = false; }
  if (did){
    recoSaveCache();
    recoRefreshSoon();
  }
}
function recoSaveCache(){
  if (!recoCacheDirty) return;
  recoCacheDirty = false;
  const keys = Object.keys(recoCache);
  if (keys.length > 30000){   /* keep the store small: drop the oldest half (insertion order) */
    for (const k of keys.slice(1, 15000)) delete recoCache[k];
  }
  try{ localStorage.setItem(RECO_CACHE_KEY, JSON.stringify(recoCache)); }catch(e){}
}
/* rating for a played chart that may not be loaded now */
function recoRatingByKey(key, chartId){
  if (key && typeof library !== "undefined"){
    const i = key.lastIndexOf(":");
    const id = key.slice(0, i), idx = +key.slice(i + 1);
    const entry = recoEntryById().get(id);
    if (entry && !entry.cloudPending && entry.charts[idx] && entry.charts[idx].notes.length) return recoChartRating(entry.charts[idx]);
  }
  const c = (key && recoCache[key]) || (chartId && recoCache["c:" + chartId]);
  if (c) return c[0];
  if (chartId && typeof cloud !== "undefined" && cloud.index) return recoCloudRatingByChartId(chartId);
  return null;
}
let recoEntryMap = null, recoEntryMapLen = -1, recoEntryMapLib = null;
function recoEntryById(){
  if (!recoEntryMap || recoEntryMapLib !== library || recoEntryMapLen !== library.length){
    recoEntryMap = new Map(library.map(e => [e.id, e]));
    recoEntryMapLib = library; recoEntryMapLen = library.length;
  }
  return recoEntryMap;
}
let recoCloudMap = null, recoCloudIdx = null;
function recoCloudRatingByChartId(cid){
  if (recoCloudIdx !== cloud.index){
    recoCloudIdx = cloud.index; recoCloudMap = new Map();
    for (const s of cloud.index.songs || [])
      (s.chartIds || []).forEach((id, i) => { if (id && s.ratings && s.ratings[i] != null) recoCloudMap.set(id, s.ratings[i]); });
    for (const b of cloud.index.bms || []) if (b.chartId && b.rating != null) recoCloudMap.set(b.chartId, b.rating);
    for (const d of cloud.index.djmax || []) if (d.chartId && d.rating != null) recoCloudMap.set(d.chartId, d.rating);
  }
  return recoCloudMap.get(cid) ?? null;
}

/* ---------- 2. skill + 3. feedback ---------- */
const recoExpect = (R, S) => 1 / (1 + Math.exp((R - S) / (0.12 * S + 0.4)));
/* success of one play: 1 = clear at 96 % or better, 0 = 84 % or less /
   failed; a run whose life hit zero (death rule off) counts a quarter.
   Calibrated on the player's real runs: with the older, milder scale
   (72–95 %) charts he survived only with the death rule off still showed
   as 輕鬆 / 挑戰, so the recommendations were too hard. */
const RECO_ACC_LO = 84, RECO_ACC_HI = 96;
function recoOutcome(acc, clear, lifeZero){
  if (!clear) return 0;
  const a = Math.max(0, Math.min(1, ((+acc || 0) - RECO_ACC_LO) / (RECO_ACC_HI - RECO_ACC_LO)));
  return lifeZero ? a * 0.25 : a;
}
function recoFitSkill(obs, adj){
  const R = o => o.r * Math.exp(adj.get(o.key) || 0);
  let minR = Infinity, maxR = 0;
  for (const o of obs){ const r = R(o); minR = Math.min(minR, r); maxR = Math.max(maxR, r); }
  /* two weak anchors keep the fit finite when every play is a clear (or a fail) */
  const all = obs.map(o => ({ r: R(o), a: o.a, w: o.w }));
  all.push({ r: maxR * 1.35 + 0.5, a: 0, w: 0.6 }, { r: Math.max(0.3, minR * 0.6), a: 1, w: 0.6 });
  const loss = S => { let L = 0; for (const o of all){ const d = o.a - recoExpect(o.r, S); L += o.w * d * d; } return L; };
  let best = 1, bestL = Infinity;
  for (let k = 0; k <= 240; k++){
    const S = 0.3 * Math.pow(60 / 0.3, k / 240);
    const L = loss(S);
    if (L < bestL){ bestL = L; best = S; }
  }
  let a = best / 1.03, b = best * 1.03;
  for (let it = 0; it < 30; it++){
    const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
    if (loss(m1) < loss(m2)) b = m2; else a = m1;
  }
  return (a + b) / 2;
}
async function recoLoadRuns(){
  if (typeof scoreDb !== "function") return [];
  try{
    const db = await scoreDb();
    const tx = db.transaction(["runs"]);
    return await idbReq(tx.objectStore("runs").getAll());
  }catch(e){ return []; }
}
let recoRefreshTimer = null, recoRefreshBusy = false;
function recoRefreshSoon(){
  if (recoRefreshTimer) return;
  recoRefreshTimer = setTimeout(recoRefresh, 600);
}
async function recoRefresh(){
  recoRefreshTimer = null;
  if (recoRefreshBusy){ recoRefreshSoon(); return; }
  recoRefreshBusy = true;
  try{
    const now = Date.now(), DAY = 86400000;
    const obs = [];
    const runTimes = new Map();   /* legacyKey → finishedAt of official runs (dedupe with the old records) */
    const runs = await recoLoadRuns();
    /* which formats the player actually plays (接下來可以試 follows it) */
    recoModel.kinds = {};
    for (const r of runs) if (!r.deleted && r.kind) recoModel.kinds[r.kind] = (recoModel.kinds[r.kind] || 0) + 1;
    for (const r of runs){
      if (r.deleted || r.valid === false || (r.eligibility && r.eligibility !== "official")) continue;
      const at = r.finishedAt || r.startedAt || now;
      if (r.legacyKey){ const l = runTimes.get(r.legacyKey) || []; l.push(at); runTimes.set(r.legacyKey, l); }
      const rating = recoRatingByKey(r.legacyKey, r.chartId);
      if (rating == null || !(rating > 0)) continue;
      obs.push({ key: r.legacyKey || ("c:" + r.chartId), r: rating, a: recoOutcome(r.acc, r.clear, r.lifeZero),
                 w: 1, at });
    }
    /* old-format records (before S01, and the same plays saved alongside) */
    if (typeof records === "object" && records){
      for (const [key, rec] of Object.entries(records)){
        if (!rec) continue;
        const rating = recoRatingByKey(key, null);
        if (rating == null || !(rating > 0)) continue;
        const hist = Array.isArray(rec.history) && rec.history.length ? rec.history
          : [{ acc: rec.acc, clear: rec.clear, at: rec.at }];
        const seen = runTimes.get(key) || [];
        for (const h of hist){
          const at = h.at || now;
          if (seen.some(t => Math.abs(t - at) < 15000)) continue;
          obs.push({ key, r: rating, a: recoOutcome(h.acc, h.clear !== false, false),
                     w: 0.7, at });
        }
      }
    }
    obs.sort((x, y) => y.at - x.at);
    /* weight by play order, not calendar days (he doesn't play every day):
       the newest play counts 1, halving every ~60 plays back. A long break
       changes nothing, and the first plays after it are a few among many,
       so they can't swing the skill on their own */
    const use = obs.slice(0, 400);
    use.forEach((o, rank) => { o.w *= Math.pow(0.5, rank / 60); });
    const adj = new Map();
    let skill = null, conf = 0;
    for (const o of use) conf += o.w;
    if (use.length){
      skill = recoFitSkill(use, adj);
      /* 3. feedback: charts consistently easier / harder than rated for this player */
      const byKey = new Map();
      for (const o of use){ const v = byKey.get(o.key) || { r: o.r, res: 0, w: 0, n: 0, first: o.at }; v.res += o.w * (o.a - recoExpect(o.r, skill)); v.w += o.w; v.n++; v.first = Math.min(v.first, o.at); byKey.set(o.key, v); }
      for (const [k, v] of byKey){
        if (!v.w) continue;
        const shrink = v.n / (v.n + 3);
        const a = Math.max(-0.25, Math.min(0.25, -0.35 * (v.res / v.w) * shrink));
        if (Math.abs(a) > 0.005) adj.set(k, a);
      }
      skill = recoFitSkill(use, adj);
      recoModel._byKey = byKey;
    }
    const adjN = new Map();
    if (recoModel._byKey) for (const [k, v] of recoModel._byKey) adjN.set(k, v.n);
    Object.assign(recoModel, { ready: true, skill, conf, plays: use.length, cold: !use.length || conf < 1.5, adj, adjN, at: now, lastAt: use.length ? use[0].at : 0 });
    if (recoModel._byKey && use.length) recoHistRecord(now, recoModel._byKey, skill);
    recoModel._byKey = null;
    if (recoModel.cold && !use.length) recoModel.skill = recoColdSkill();
    /* first time: let 遊玩分析 find the weak pattern for 弱點練習 */
    if (!recoModel.anaDone && typeof analysisCompute === "function"){
      recoModel.anaDone = true;
      analysisCompute().then(() => { if (typeof renderLibrary === "function") renderLibrary(); }).catch(() => {});
    }
    if (typeof renderLibrary === "function") renderLibrary();
    if (typeof nextPicksUpdate === "function") nextPicksUpdate();
  } finally { recoRefreshBusy = false; }
}
/* no plays yet: start from the easier third of the library */
function recoColdSkill(){
  const rs = [];
  for (const e of library) (e.charts || []).forEach((c, i) => { const r = recoRatingOf(e, i); if (r > 0) rs.push(r); });
  if (!rs.length) return null;
  rs.sort((a, b) => a - b);
  return rs[Math.floor(rs.length * 0.3)];
}

/* ---------- 5. 對你的難度 0–100 % ----------
   pct = 100 × (1 − expected result) for this chart at the player's skill,
   the same curve the skill is fitted with: a chart as hard as the skill is
   50 %, harder ones go toward 100 %, easier ones toward 0 %.
   The rating used is: notes-only 推算 × this player's feedback on the chart
   (§3) × a personal factor from 📈 分析: for each pattern (和弦, 連打, 長押,
   高密度, 變速) the chart has more or less of than the charts the player
   usually plays, times how much weaker (or stronger) they are on it than on
   plain notes; the same for the lane they miss most. That factor moves the
   % by at most 20 points either way (and the rating by at most 20 %), and shrinks for charts the player has already played often (their
   own results there already say it). Each part is also shown as its effect
   in % points, so the detail box can say why. */
const RECO_BANDS = [[30, "輕鬆", "easy"], [50, "舒適", "comfort"], [70, "挑戰", "challenge"], [90, "很難", "hard"], [101, "打不過", "over"]];
const recoBand = p => RECO_BANDS.find(b => p < b[0]);
const recoPctOf = (R, S) => Math.max(0, Math.min(100, Math.round(100 * (1 - recoExpect(R, S)))));
const RECO_ROUGH_PLAYS = 12;        /* fewer plays than this: show 約 / grey */
let recoPersVer = 0;
const recoPctCache = new Map();
let recoPctStamp = "";
function recoPersonalChanged(){
  recoPersVer++;
  if (typeof renderLibrary === "function") renderLibrary();
}
/* lane share of a chart, cached on it */
function recoLaneShare(ch){
  if (ch._recoLanes && ch._recoLanes.n === ch.notes.length) return ch._recoLanes.s;
  const s = [];
  for (const nt of ch.notes) s[nt.lane] = (s[nt.lane] || 0) + 1;
  for (let i = 0; i < s.length; i++) s[i] = (s[i] || 0) / ch.notes.length;
  Object.defineProperty(ch, "_recoLanes", { value: { n: ch.notes.length, s }, writable: true, configurable: true, enumerable: false });
  return s;
}
const recoLaneName = ln => typeof keyLabel === "function" && settings.keys && settings.keys[ln] != null
  ? keyLabel(settings.keys[ln]) : String(ln + 1);
/* rating multipliers from the player's weak / strong patterns and lanes */
function recoPersonalTerms(entry, idx, n){
  const P = recoModel.personal;
  if (!P || entry.cloudPending || typeof analysisChartProfile !== "function") return [];
  const ch = entry.charts && entry.charts[idx];
  if (!ch || !ch.notes || ch.notes.length < 20) return [];
  const f = analysisChartProfile(ch);
  if (!f) return [];
  const terms = [];
  for (const p of P.pat){
    const d = (f[p.bit] || 0) - p.typical;
    const m = d * p.gap * 3;
    if (Math.abs(m) < 0.005) continue;
    terms.push({ m, text: p.name + (d > 0 ? "多" : "少") + "（你" + (p.gap > 0 ? "較弱" : "較強") + "的型態）" });
  }
  if (P.lanes){
    const share = recoLaneShare(ch);
    let m = 0, top = null;
    for (const r of P.lanes.rows){
      const c = ((share[r.lane] || 0) - r.typical) * (r.miss - P.lanes.mean) * 6;
      m += c;
      if (!top || Math.abs(c) > Math.abs(top.c)) top = { c, r, d: (share[r.lane] || 0) - r.typical };
    }
    if (Math.abs(m) >= 0.005 && top)
      terms.push({ m, text: recoLaneName(top.r.lane) + " 軌音符" + (top.d > 0 ? "較多" : "較少") + "（你這軌" +
                            (top.r.miss > P.lanes.mean ? "常 miss" : "較穩") + "）" });
  }
  /* shrink for charts with own results, then cap the total at ±20 % */
  const k = 3 / (3 + (n || 0));
  let tot = 0;
  for (const t of terms){ t.m *= k; tot += t.m; }
  if (Math.abs(tot) > 0.2){ const sc = 0.2 / Math.abs(tot); for (const t of terms) t.m *= sc; }
  return terms;
}
/* { pct, pctBase, delta, band, reasons[{text, pts}], rough, R, base, S } or null */
function recoForYou(entry, idx){
  const S = recoModel.skill;
  if (!(S > 0) || !recoModel.plays) return null;
  const stamp = recoModel.at + ":" + recoPersVer + ":" + S;
  if (stamp !== recoPctStamp){ recoPctCache.clear(); recoPctStamp = stamp; }
  const k = recoKeyOf(entry, idx);
  const ck = k + "|" + (entry.cloudPending ? "c" : "l");
  if (recoPctCache.has(ck)) return recoPctCache.get(ck);
  const base = recoRatingOf(entry, idx);
  if (base == null) return null;            /* not rated yet: don't cache */
  const n = recoModel.adjN.get(k) || 0;
  const adjR = base * Math.exp(recoModel.adj.get(k) || 0);
  const terms = recoPersonalTerms(entry, idx, n);
  let m = terms.reduce((s, t) => s + t.m, 0);
  /* the weak-spot part moves the % by at most 20 points either way */
  if (m){
    const pAdj = 100 * (1 - recoExpect(adjR, S)), sc = 0.12 * S + 0.4;
    const target = Math.max(0.5, Math.min(99.5, pAdj + (m > 0 ? 20 : -20)));
    const Rlim = S + sc * Math.log(1 / (1 - target / 100) - 1);
    const mLim = Rlim / adjR - 1;
    if (m > 0 ? m > mLim : m < mLim){ const k2 = mLim / m; for (const t of terms) t.m *= k2; m = mLim; }
  }
  const R = adjR * (1 + m);
  const pct = recoPctOf(R, S), pctBase = recoPctOf(base, S), pctAdj = recoPctOf(adjR, S);
  const reasons = [];
  if (n && pctAdj !== pctBase) reasons.push({ text: "你在這首 " + n + " 場的成績", pts: pctAdj - pctBase });
  for (const t of terms){
    const pts = recoPctOf(adjR * (1 + t.m), S) - pctAdj;
    if (pts) reasons.push({ text: t.text, pts });
  }
  const out = { pct, pctBase, delta: pct - pctBase, band: recoBand(pct), reasons,
                rough: recoModel.plays < RECO_ROUGH_PLAYS, R, base: reco1(base), S };
  recoPctCache.set(ck, out);
  return out;
}
/* "▲8" / "▼5" (percentage points) as HTML */
function recoPctArrowHtml(delta, small){
  if (!(Math.abs(delta) >= 1)) return "";
  const up = delta > 0;
  return '<span class="reco-delta ' + (up ? "up" : "down") + (small ? " small" : "") + '">' +
         (up ? "▲" : "▼") + Math.abs(delta) + "</span>";
}

/* ---------- 4. groups for the list ---------- */
/* pc = the 對你的難度 % each group aims at (closest first in the list) */
const RECO_GROUPS = { challenge: { name: "挑戰", order: 0, center: 1.07, pc: 60 },
                      practice: { name: "弱點練習", order: 1, center: 0.88, pc: 35 },
                      fresh: { name: "相近新歌", order: 2, center: 0.93, pc: 40 },
                      comfort: { name: "舒適", order: 3, center: 0.85, pc: 29 },
                      future: { name: "未來目標", order: 4, center: 1.2, pc: 76 } };
/* row: { entry, chartIdx, played, cleared, acc } → group key or null */
function recoGroupOf(row){
  const S = recoModel.skill;
  if (!(S > 0)) return null;
  /* by 對你的難度 %, which includes the player's weak spots (§5) */
  const fy = recoForYou(row.entry, row.chartIdx);
  if (!fy) return null;
  const p = fy.pct;
  const mastered = row.cleared && row.acc >= 95;
  /* 遊玩分析 found a weak pattern: charts full of it, a bit below the skill */
  const wt = recoModel.weakTag;
  if (wt && p >= 15 && p <= 50 && !row.entry.cloudPending && typeof analysisChartProfile === "function"){
    const f = analysisChartProfile(row.entry.charts[row.chartIdx]);
    if (f && f[wt] >= (wt === 32 ? 0.15 : 0.2)) return "practice";
  }
  if (!row.played && p >= 30 && p <= 50) return "fresh";
  if (p > 50 && p <= 70 && !mastered) return "challenge";
  if (p >= 20 && p < 38) return "comfort";
  if (p > 70 && p <= 85 && !mastered) return "future";
  return null;
}
function recoSummaryText(){
  if (!recoModel.ready) return "推薦：正在讀取遊玩紀錄…";
  if (!(recoModel.skill > 0)) return "推薦：曲庫的推算難度還在計算中…";
  const s = recoModel.skill.toFixed(1);
  if (!recoModel.plays)
    return "推薦：還沒有遊玩紀錄，先從曲庫偏易的歌開始（推算難度約 " + s + "），玩幾首後會自動校準。";
  const sc = recoSkillChange();
  const trend = sc && sc.prev != null && Math.abs(sc.delta) >= 0.1
    ? "（上次 " + sc.prev.toFixed(1) + "，" + (sc.delta > 0 ? "▲進步 " : "▼退步 ") + Math.abs(sc.delta).toFixed(1) + "）" : "";
  if (recoModel.cold)
    return "推薦：依 " + recoModel.plays + " 場紀錄推估實力約 " + s + trend + "（推算難度），紀錄還少，會越玩越準。";
  return "推薦：依最近 " + recoModel.plays + " 場紀錄，你目前的實力約 " + s + trend + "（推算難度），挑戰＝略高於實力、相近新歌＝沒玩過且難度相近、舒適＝略低、未來目標＝再進步一些就能打。";
}
