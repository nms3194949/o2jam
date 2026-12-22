"use strict";
/* ---------------- 遊玩分析（全部自動） ----------------
   From this version on every manual official run keeps its per-note
   judgements (chart index → lane, pattern, COOL/GOOD/BAD/MISS, timing in
   ms) in the "o2jam-analysis" database on this device (included in the
   成績備份 file, not in the cloud sync). The 📈 分析 tab
   reads them together with the S01 runs and works out, by itself:
   1. 早按／晚按: the judgement offset that would centre the player's
      hits, with a one-click 套用.
   2. 各軌 Miss 率: which lane (finger) misses most.
   3. 弱譜型: accuracy on chords, same-lane jacks, long notes (press and
      release), dense sections and notes near tempo changes / STOPs,
      against plain notes; the weakest one feeds the ★推薦 list
      (弱點練習 group).
   5. 手感狀態: how results move with the number of songs in a row and
      the time of day (from all official runs, also older ones); the
      result screen suggests a break when the current streak drops.
   6. Hi-Speed: results per speed setting (S01 runs keep it), with a
      one-click 套用 when another speed works better.
   7. 進步曲線: skill and same-difficulty accuracy over the plays.
   Results are compared with what the chart's 推算難度 predicts for the
   player's skill, so harder and easier songs can be compared. */
const ANA_W = { C: 1, G: 0.7, B: 0.3, M: 0 };
const ANA_TAGS = [
  [1, "和弦"], [2, "同軌連打"], [4, "長押（按下）"], [8, "長押（放開）"],
  [16, "高密度段"], [32, "變速／STOP 附近"]
];
const ANA_DETAIL_RUNS = 40;      /* per-note analysis uses the newest 40 runs */
const ANA_SESSION_GAP = 25 * 60000;

/* pattern bits of every note of a chart (chart sorted by time) */
function analysisNoteTags(notes, tempo){
  const n = notes.length, tags = new Uint8Array(n);
  if (!n) return tags;
  const laneLast = new Map();
  for (let i = 0; i < n; i++){
    const a = notes[i];
    if ((i > 0 && a.time - notes[i - 1].time < 0.012) || (i + 1 < n && notes[i + 1].time - a.time < 0.012)) tags[i] |= 1;
    const p = laneLast.get(a.lane);
    if (p != null && a.time - p < 0.2) tags[i] |= 2;
    laneLast.set(a.lane, a.dur > 0 ? a.time + a.dur : a.time);
    if (a.dur > 0.15) tags[i] |= 4;
  }
  /* dense: the 2 s around the note hold ≥ 1.4× the chart's median density (and ≥ 8/s) */
  const dens = new Float64Array(n);
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++){
    const t = notes[i].time;
    while (notes[lo].time < t - 1) lo++;
    while (hi < n && notes[hi].time <= t + 1) hi++;
    dens[i] = (hi - lo) / 2;
  }
  const med = Array.from(dens).sort((x, y) => x - y)[n >> 1];
  for (let i = 0; i < n; i++) if (dens[i] >= Math.max(8, med * 1.4)) tags[i] |= 16;
  /* within 2 s after a tempo change or a STOP */
  const tp = Array.isArray(tempo) ? tempo : [];
  const marks = [];
  for (let k = 1; k < tp.length; k++)
    if (Math.abs((tp[k].bpm || 0) - (tp[k - 1].bpm || 0)) > Math.max(1, 0.02 * (tp[k - 1].bpm || 0))) marks.push(tp[k].time);
  if (marks.length){
    let m = 0;
    for (let i = 0; i < n; i++){
      const t = notes[i].time;
      while (m + 1 < marks.length && marks[m + 1] <= t) m++;
      if (marks[m] <= t && t - marks[m] <= 2) tags[i] |= 32;
    }
  }
  return tags;
}
/* share of each pattern in a chart (for 弱點練習), cached on the chart */
function analysisChartProfile(ch){
  if (!ch || !ch.notes || !ch.notes.length) return null;
  if (ch._anaProfile && ch._anaProfile.n === ch.notes.length) return ch._anaProfile.f;
  let notes = ch.notes;
  for (let i = 1; i < notes.length; i++)
    if (notes[i].time < notes[i - 1].time){ notes = notes.slice().sort((a, b) => a.time - b.time || a.lane - b.lane); break; }
  const tags = analysisNoteTags(notes, ch.tempo), f = {};
  for (const [bit] of ANA_TAGS){
    let c = 0;
    if (bit === 8){ for (const nt of notes) if (nt.dur > 0.15) c++; }
    else for (const t of tags) if (t & bit) c++;
    f[bit] = c / notes.length;
  }
  Object.defineProperty(ch, "_anaProfile", { value: { n: ch.notes.length, f }, writable: true, configurable: true, enumerable: false });
  return f;
}

/* ---- saving one run ---- */
function analysisSaveRun(ctx, res, log, chartArr, extra){
  try{
    if (!log || !log.length || !chartArr || !chartArr.length) return;
    const tags = analysisNoteTags(chartArr, chartData && chartData.tempo);
    const lanes = [], tg = [], dts = [], mt = [];
    let ks = "";
    for (const [i, k, dt, tail] of log){
      const nt = chartArr[i];
      if (!nt) continue;
      lanes.push(nt.lane);
      tg.push(tail ? 8 : tags[i] & ~8);
      ks += k;
      if (k === "M" || k === "B") mt.push(Math.round((nt.time + (tail ? nt.dur || 0 : 0)) * 1000));   /* where in the song: 段落練習 */
      dts.push(dt == null ? null : Math.max(-999, Math.min(999, dt)));
    }
    const run = ctx.run || {};
    scoreSaveDetail({ runId: ctx.runId, at: Date.now(), chartId: res.chartId || null, legacyKey: ctx.legacyKey,
                      keys: run.keys || null, offsetMs: run.offsetMs ?? settings.offsetMs, speed: run.speed ?? settings.speed,
                      notes: chartArr.length, acc: extra.acc, clear: extra.clear, lanes, tags: tg, ks, dts, mt })
      .then(() => analysisAfterRun());
  }catch(e){ /* analysis is optional: never disturb the result screen */ }
}

/* ---- computing ---- */
let anaLast = null, anaBusy = false;
async function analysisCompute(){
  if (typeof recoRefresh === "function" && !recoModel.ready) await recoRefresh();
  const [details, runsAll] = await Promise.all([scoreLoadDetails(ANA_DETAIL_RUNS), recoLoadRuns()]);
  const now = Date.now(), DAY = 86400000;
  const out = { at: now, runs: details.length, timing: null, lanes: null, patterns: null, weakTag: null, fatigue: null, speed: null };

  /* 1. timing */
  {
    let wsum = 0, isum = 0, hits = 0, early = 0, late = 0, sum = 0, sq = 0;
    details.forEach((d, rank) => {   /* newest first: weight by play order, halving every ~20 runs back */
      let s = 0, c = 0;
      d.dts.forEach((v, j) => { if (v != null && d.tags[j] !== 8 && Math.abs(v) <= 200){ s += v; c++; sq += v * v; if (v < -15) early++; else if (v > 15) late++; } });
      if (c < 20) return;
      hits += c; sum += s;
      const w = c * Math.pow(0.5, rank / 20);
      wsum += w; isum += w * ((d.offsetMs || 0) - s / c);
    });
    if (hits >= 100 && wsum > 0){
      const mean = sum / hits, sd = Math.sqrt(Math.max(0, sq / hits - mean * mean));
      const ideal = Math.max(-200, Math.min(200, Math.round(isum / wsum / 5) * 5));
      out.timing = { hits, mean, sd, early: early / hits, late: late / hits, ideal, delta: ideal - settings.offsetMs };
    }
  }
  /* 2. lanes */
  {
    const L = [];
    for (const d of details) d.lanes.forEach((ln, j) => {
      const x = L[ln] || (L[ln] = { n: 0, miss: 0, bad: 0, dt: 0, dn: 0 });
      x.n++;
      if (d.ks[j] === "M") x.miss++; else if (d.ks[j] === "B") x.bad++;
      const v = d.dts[j]; if (v != null && d.tags[j] !== 8){ x.dt += v; x.dn++; }
    });
    const rows = [];
    L.forEach((x, ln) => { if (x && x.n >= 30) rows.push({ lane: ln, n: x.n, missRate: x.miss / x.n, badRate: x.bad / x.n, meanDt: x.dn ? x.dt / x.dn : 0 }); });
    if (rows.length >= 2){
      const rates = rows.map(r => r.missRate).sort((a, b) => a - b), med = rates[rates.length >> 1];
      const worst = rows.reduce((a, b) => b.missRate > a.missRate ? b : a);
      out.lanes = { rows, worst: worst.missRate >= Math.max(0.02, med * 1.5) ? worst.lane : null };
    }
  }
  /* 3. patterns */
  {
    const acc = {}, cnt = {};
    let plainS = 0, plainN = 0;
    for (const d of details) d.tags.forEach((t, j) => {
      const w = ANA_W[d.ks[j]] ?? 0;
      if (!t){ plainS += w; plainN++; return; }
      for (const [bit] of ANA_TAGS) if (t & bit){ acc[bit] = (acc[bit] || 0) + w; cnt[bit] = (cnt[bit] || 0) + 1; }
    });
    if (plainN >= 50){
      const plain = plainS / plainN, rows = [];
      for (const [bit, name] of ANA_TAGS) if ((cnt[bit] || 0) >= 40)
        rows.push({ bit, name, n: cnt[bit], score: acc[bit] / cnt[bit], ratio: (acc[bit] / cnt[bit]) / Math.max(0.01, plain) });
      /* weak = at least 4 points below plain notes (the lowest such one) */
      const weak = rows.filter(r => plain - r.score >= 0.04).sort((a, b) => a.score - b.score)[0] || null;
      out.patterns = { plain, plainN, rows };
      out.weakTag = weak ? weak.bit : null;
    }
  }
  /* 對你的難度: how the player does on each pattern and lane, against the
     mix of the charts they played (that mix is already inside their skill,
     so only a chart with more or less of a pattern than usual moves) */
  {
    let heads = 0, tails = 0;
    const cntAll = {}, laneHeads = [];
    for (const d of details) d.tags.forEach((t, j) => {
      if (t === 8){ tails++; return; }
      heads++;
      for (const [bit] of ANA_TAGS) if (bit !== 8 && (t & bit)) cntAll[bit] = (cntAll[bit] || 0) + 1;
      const ln = d.lanes[j]; laneHeads[ln] = (laneHeads[ln] || 0) + 1;
    });
    const pers = { pat: [], lanes: null };
    if (heads >= 200 && out.patterns){
      for (const r of out.patterns.rows){
        const typical = r.bit === 8 ? tails / heads : (cntAll[r.bit] || 0) / heads;
        const gap = Math.max(-0.15, Math.min(0.15, out.patterns.plain - r.score));   /* + = weaker than plain notes */
        if (Math.abs(gap) >= 0.01) pers.pat.push({ bit: r.bit, name: r.name, typical, gap });
      }
    }
    if (heads >= 200 && out.lanes){
      const rows = out.lanes.rows;
      const tot = rows.reduce((s, r) => s + r.n, 0);
      const mean = rows.reduce((s, r) => s + r.missRate * r.n, 0) / Math.max(1, tot);
      const lh = rows.reduce((s, r) => s + (laneHeads[r.lane] || 0), 0);
      pers.lanes = { mean, rows: rows.map(r => ({ lane: r.lane, typical: (laneHeads[r.lane] || 0) / Math.max(1, lh), miss: r.missRate })) };
    }
    out.personal = pers.pat.length || pers.lanes ? pers : null;
  }
  /* 5. 手感 + 6. speed: residual = result − what 推算難度 predicts for this skill */
  const S = recoModel.skill;
  const res = [];
  if (S > 0){
    for (const r of runsAll){
      if (r.deleted || r.valid === false || (r.eligibility && r.eligibility !== "official")) continue;
      const rating = recoRatingByKey(r.legacyKey, r.chartId);
      if (!(rating > 0)) continue;
      res.push({ start: r.startedAt || r.finishedAt, end: r.finishedAt || r.startedAt,
                 resid: recoOutcome(r.acc, r.clear, r.lifeZero) - recoExpect(rating, S),
                 speed: r.meta && r.meta.speed });
    }
    res.sort((a, b) => a.start - b.start);
  }
  if (res.length >= 12){
    let pos = 0, prevEnd = -Infinity;
    for (const x of res){ pos = x.start - prevEnd > ANA_SESSION_GAP ? 1 : pos + 1; x.pos = pos; prevEnd = x.end; }
    const buckets = [[1, 3], [4, 6], [7, 9], [10, 14], [15, 9999]].map(([a, b]) => {
      const l = res.filter(x => x.pos >= a && x.pos <= b);
      return { a, b, n: l.length, mean: l.length ? l.reduce((s, x) => s + x.resid, 0) / l.length : null };
    });
    const base = buckets[0];
    let dropAt = null;
    for (const bk of buckets.slice(1)) if (base.n >= 5 && bk.n >= 5 && bk.mean < base.mean - 0.08){ dropAt = bk.a; break; }
    const hours = [];
    for (let h = 0; h < 24; h += 3){
      const l = res.filter(x => { const hh = new Date(x.start).getHours(); return hh >= h && hh < h + 3; });
      if (l.length >= 5) hours.push({ h, n: l.length, mean: l.reduce((s, x) => s + x.resid, 0) / l.length });
    }
    const best = hours.length >= 2 ? hours.reduce((a, b) => b.mean > a.mean ? b : a) : null;
    const worst = hours.length >= 2 ? hours.reduce((a, b) => b.mean < a.mean ? b : a) : null;
    out.fatigue = { buckets, dropAt, hours, best, worst: worst && best && best.mean - worst.mean >= 0.06 ? worst : null };
    /* 6. speed */
    const sp = new Map();
    for (const x of res) if (x.speed > 0){ const k = Math.round(x.speed * 2) / 2; const v = sp.get(k) || { n: 0, s: 0 }; v.n++; v.s += x.resid; sp.set(k, v); }
    const rows = [...sp].filter(([, v]) => v.n >= 4).map(([k, v]) => ({ speed: k, n: v.n, mean: v.s / v.n, shrunk: v.s / (v.n + 4) }))
      .sort((a, b) => a.speed - b.speed);
    if (rows.length >= 2){
      const bestS = rows.reduce((a, b) => b.shrunk > a.shrunk ? b : a);
      const cur = rows.find(r => r.speed === Math.round(settings.speed * 2) / 2);
      out.speed = { rows, best: bestS.speed,
                    suggest: bestS.speed !== settings.speed && (!cur || bestS.shrunk - cur.shrunk >= 0.04) ? bestS.speed : null };
    }
  }
  out.progress = analysisProgress(runsAll);
  anaLast = out;
  /* 3 → 推薦: the weakest pattern gets its own 弱點練習 group */
  if (typeof recoModel !== "undefined"){
    recoModel.weakTag = out.weakTag;
    const key = JSON.stringify(out.personal);
    if (key !== recoModel._persKey){
      recoModel._persKey = key; recoModel.personal = out.personal;
      if (typeof recoPersonalChanged === "function") recoPersonalChanged();
    }
  }
  return out;
}

/* 7. 進步曲線, worked out again from all official runs (so it also covers
   the ones played before this page existed):
   - skill after each play, fitted to the plays up to then (recent ones
     weigh more), with today's chart ratings, so a change of the rating
     formula never shows up as progress;
   - accuracy on charts of similar 推算難度 (bands 4 wide), one dot per play
     and the average of the last 5. */
const ANA_BAND = 4;
function analysisProgress(runsAll){
  const l = [];
  for (const r of runsAll){
    if (r.deleted || r.valid === false || (r.eligibility && r.eligibility !== "official")) continue;
    const rating = recoRatingByKey(r.legacyKey, r.chartId);
    if (!(rating > 0)) continue;
    l.push({ at: r.finishedAt || r.startedAt, r: rating, acc: +r.acc || 0, a: recoOutcome(r.acc, r.clear, r.lifeZero),
             key: r.chartId, title: r.displayTitle || r.title || "", label: r.chartLabel || "" });
  }
  l.sort((x, y) => x.at - y.at);
  const none = new Map(), skill = [], MIN = 5;
  if (l.length >= MIN + 3){
    const pts = Math.min(60, l.length - MIN + 1), last = l.length - 1, seen = new Set();
    for (let k = 0; k < pts; k++){
      const i = Math.round(MIN - 1 + (last - MIN + 1) * (pts > 1 ? k / (pts - 1) : 1));
      if (seen.has(i)) continue;
      seen.add(i);
      const use = [];
      for (let j = Math.max(0, i - 79); j <= i; j++) use.push({ ...l[j], w: Math.pow(0.5, (i - j) / 15) });
      skill.push({ n: i + 1, at: l[i].at, v: recoFitSkill(use, none) });
    }
  }
  const bands = new Map();
  for (const x of l){ const b = Math.floor(x.r / ANA_BAND) * ANA_BAND; if (!bands.has(b)) bands.set(b, []); bands.get(b).push(x); }
  const rows = [...bands].filter(([, v]) => v.length >= 5).sort((a, b) => a[0] - b[0]).map(([lo, v]) => ({ lo, hi: lo + ANA_BAND,
    pts: v.map((x, i) => { const w = v.slice(Math.max(0, i - 4), i + 1); return { n: i + 1, at: x.at, v: x.acc, avg: w.reduce((s, y) => s + y.acc, 0) / w.length, title: x.title, label: x.label }; }) }));
  return { plays: l.length, skill, bands: rows };
}

/* after each saved run: refresh, and suggest a break when this streak drops */
async function analysisAfterRun(){
  if (anaBusy) return;
  anaBusy = true;
  try{
    const a = await analysisCompute();
    const el = document.getElementById("resultAdvice");
    if (!el) return;
    el.textContent = ""; el.hidden = true;
    if (state !== "finished") return;
    const S = recoModel.skill;
    if (!(S > 0)) return;
    const runs = (await recoLoadRuns()).filter(r => !r.deleted && r.valid !== false && (!r.eligibility || r.eligibility === "official"))
      .sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0));
    const streak = [];
    for (let i = runs.length - 1; i >= 0; i--){
      if (streak.length && (streak[streak.length - 1].startedAt || 0) - (runs[i].finishedAt || 0) > ANA_SESSION_GAP) break;
      streak.push(runs[i]);
    }
    streak.reverse();
    if (streak.length < 4) return;
    const resid = streak.map(r => { const rt = recoRatingByKey(r.legacyKey, r.chartId); return rt > 0 ? recoOutcome(r.acc, r.clear, r.lifeZero) - recoExpect(rt, S) : null; })
      .filter(v => v != null);
    if (resid.length < 4) return;
    const first = resid.slice(0, 3).reduce((s, v) => s + v, 0) / Math.min(3, resid.length);
    const last = resid.slice(-3).reduce((s, v) => s + v, 0) / 3;
    const known = a.fatigue && a.fatigue.dropAt;
    if (first - last >= 0.12 || (known && streak.length >= known && last < first - 0.05)){
      el.textContent = "已經連玩 " + streak.length + " 首，最近幾首比剛開始時下滑" +
        (known ? "（你通常從第 " + known + " 首開始下降）" : "") + "，建議休息一下再玩。";
      el.hidden = false;
    }
  } finally { anaBusy = false; }
}

/* ---- the 📈 分析 tab ---- */
/* one line over plays (x = play order). opts: { line: p => value, dots, unit, dec } */
function anaLineChart(pts, opts){
  const W = 520, H = 170, L = 40, R = 52, T = 14, B = 24;
  const line = opts.line, vals = pts.map(line).concat(opts.dots ? pts.map(p => p.v) : []);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(opts.minSpan || 1, hi - lo) * 0.12, mid = (hi + lo) / 2, half = Math.max((opts.minSpan || 1) / 2, (hi - lo) / 2) + pad;
  lo = mid - half; hi = mid + half;
  if (opts.max != null && hi > opts.max){ hi = opts.max; }
  const raw = (hi - lo) / 5, mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 5, 10].map(k => k * mag).find(v => v >= raw);
  const x = i => L + (pts.length > 1 ? i / (pts.length - 1) : 1) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const day = at => { const d = new Date(at); return (d.getMonth() + 1) + "/" + d.getDate(); };
  let s = "";
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step)
    s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '" stroke="rgba(150,180,210,.18)"/><text x="' + (L - 6) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end">' + v.toFixed(step < 1 ? 1 : 0) + opts.unit + "</text>";
  if (opts.dots) pts.forEach((p, i) => { s += '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(p.v).toFixed(1) + '" r="3" fill="rgba(79,180,255,.38)"/>'; });
  s += '<polyline fill="none" stroke="#4fb4ff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="' + pts.map((p, i) => x(i).toFixed(1) + "," + y(line(p)).toFixed(1)).join(" ") + '"/>';
  const e = pts.length - 1, ev = line(pts[e]);
  s += '<circle cx="' + x(e).toFixed(1) + '" cy="' + y(ev).toFixed(1) + '" r="4" fill="#4fb4ff" stroke="#0c152a" stroke-width="2"/><text class="val" x="' + (x(e) + 8).toFixed(1) + '" y="' + (y(ev) + 4).toFixed(1) + '">' + ev.toFixed(opts.dec) + opts.unit + "</text>";
  s += '<text x="' + L + '" y="' + (H - 6) + '">' + day(pts[0].at) + '</text><text x="' + (W - R) + '" y="' + (H - 6) + '" text-anchor="end">' + day(pts[e].at) + "</text>";
  const box = document.createElement("div"); box.className = "ana-chart";
  box.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + escapeHtml(opts.label) + '">' + s + '<line class="cur" y1="' + T + '" y2="' + (H - B) + '" stroke="rgba(233,209,138,.7)" hidden/></svg><div class="ana-tip" hidden></div>';
  const svg = box.querySelector("svg"), cur = box.querySelector(".cur"), tip = box.querySelector(".ana-tip");
  cur.style.display = "none";
  svg.addEventListener("pointermove", ev => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * W;
    const i = Math.max(0, Math.min(e, Math.round((px - L) / (W - L - R) * e))), p = pts[i];
    cur.setAttribute("x1", x(i)); cur.setAttribute("x2", x(i)); cur.style.display = "";
    tip.innerHTML = opts.tip(p); tip.hidden = false;
    tip.style.left = Math.max(20, Math.min(80, x(i) / W * 100)) + "%"; tip.style.top = (y(line(p)) / H * 100) + "%";
  });
  svg.addEventListener("pointerleave", () => { cur.style.display = "none"; tip.hidden = true; });
  return box;
}
let anaBandSel = null;
function anaRenderProgress(host, pr){
  host.innerHTML = "<h3>進步曲線</h3>";
  const p = html => { const el = document.createElement("p"); el.innerHTML = html; host.appendChild(el); };
  if (pr.skill.length < 3){ p('<span class="hint">需要至少 8 場正式成績才畫得出來（目前 ' + pr.plays + " 場可以用）。</span>"); return; }
  const day = at => { const d = new Date(at); return (d.getMonth() + 1) + "/" + d.getDate(); };
  const first = pr.skill[0], last = pr.skill.at(-1), diff = last.v - first.v;
  p("<b>實力</b>：現在 " + last.v.toFixed(1) + "，" + (Math.abs(diff) < 0.3 ? "跟剛開始差不多" : "比剛開始" + (diff > 0 ? "高 " : "低 ") + Math.abs(diff).toFixed(1)) + "（共 " + pr.plays + " 場）。");
  host.appendChild(anaLineChart(pr.skill, { line: q => q.v, unit: "", dec: 1, minSpan: 2, label: "實力隨場次的變化",
    tip: q => "第 " + q.n + " 場（" + day(q.at) + "）<br>實力 <b>" + q.v.toFixed(1) + "</b>" }));
  if (!pr.bands.length){ p('<span class="hint">同一個難度範圍玩滿 5 場後，會再畫同難度的準確率。</span>'); return; }
  let b = pr.bands.find(z => z.lo === anaBandSel) || pr.bands.reduce((m, z) => z.pts.length > m.pts.length ? z : m);
  p("<b>同難度準確率</b>：線是最近 5 場平均，點是每一場。");
  const row = document.createElement("div"); row.className = "ana-bands"; row.setAttribute("role", "group"); row.setAttribute("aria-label", "推算難度範圍");
  for (const z of pr.bands){
    const bt = document.createElement("button"); bt.type = "button"; bt.textContent = "推算 " + z.lo + "–" + z.hi + "（" + z.pts.length + " 場）";
    bt.classList.toggle("selected", z === b);
    bt.addEventListener("click", () => { anaBandSel = z.lo; anaRenderProgress(host, pr); });
    row.appendChild(bt);
  }
  host.appendChild(row);
  host.appendChild(anaLineChart(b.pts, { line: q => q.avg, dots: true, unit: "%", dec: 1, minSpan: 4, max: 100.5, label: "同難度準確率隨場次的變化",
    tip: q => "第 " + q.n + " 場（" + day(q.at) + "）" + escapeHtml(String(q.title).slice(0, 24)) + "<br>準確率 <b>" + q.v.toFixed(1) + "%</b>・5 場平均 " + q.avg.toFixed(1) + "%" }));
}
const anaPct = v => (v * 100).toFixed(1) + "%";
const anaBar = (frac, cls) => '<span class="ana-bar"><span class="' + (cls || "") + '" style="width:' + Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%"></span></span>';
async function renderAnalysis(){
  const box = document.getElementById("anaBox");
  if (!box) return;
  box.innerHTML = '<p class="hint">分析中…</p>';
  let a;
  try{ a = await analysisCompute(); }catch(e){ box.innerHTML = '<p class="hint">分析失敗：' + escapeHtml(String(e && e.message || e)) + "</p>"; return; }
  const parts = [];
  const need = '<p class="hint">從這版開始會自動記錄每顆音符的判定，再玩幾首（手動、正式成績）就會出現。</p>';
  /* 1 */
  let h = "<h3>早按／晚按</h3>";
  if (a.timing){
    const t = a.timing, m = Math.round(t.mean);
    h += "<p>最近 " + a.runs + " 場、" + t.hits + " 次擊中：平均 <b>" + (m > 0 ? "+" : "") + m + " ms</b>（" +
      (Math.abs(m) < 6 ? "大致準時" : m > 0 ? "偏晚" : "偏早") + "），穩定度 ±" + Math.round(t.sd) + " ms；太早 " + anaPct(t.early) + "、太晚 " + anaPct(t.late) + "。</p>";
    if (Math.abs(t.delta) >= 5)
      h += '<p>建議判定偏移 <b>' + (t.ideal > 0 ? "+" : "") + t.ideal + ' ms</b>（目前 ' + (settings.offsetMs > 0 ? "+" : "") + settings.offsetMs +
        ' ms）。<button class="regen-btn ana-apply" id="anaApplyOffset" type="button">套用 ' + (t.ideal > 0 ? "+" : "") + t.ideal + " ms</button></p>";
    else h += "<p>目前的判定偏移 " + (settings.offsetMs > 0 ? "+" : "") + settings.offsetMs + " ms 已經合適，不用調。</p>";
  } else h += need;
  parts.push(h);
  /* 2 */
  h = "<h3>各軌 Miss 率</h3>";
  if (a.lanes){
    const maxR = Math.max(0.05, ...a.lanes.rows.map(r => r.missRate));
    h += '<div class="ana-lanes">' + a.lanes.rows.map(r =>
      '<div class="ana-lane' + (r.lane === a.lanes.worst ? " weak" : "") + '"><b>' + escapeHtml(typeof keyLabel === "function" ? keyLabel(settings.keys[r.lane]) : String(r.lane + 1)) +
      "</b>" + anaBar(r.missRate / maxR, r.lane === a.lanes.worst ? "weak" : "") + "<span>" + anaPct(r.missRate) +
      '</span><small>' + (Math.abs(r.meanDt) >= 6 ? (r.meanDt > 0 ? "晚 " : "早 ") + Math.abs(Math.round(r.meanDt)) + " ms" : "準時") + "</small></div>").join("") + "</div>";
    h += a.lanes.worst != null
      ? "<p>漏最多的是 <b>" + escapeHtml(typeof keyLabel === "function" ? keyLabel(settings.keys[a.lanes.worst]) : String(a.lanes.worst + 1)) + "</b> 那軌，可以多注意那根手指。</p>"
      : "<p>各軌差不多，沒有特別弱的手指。</p>";
  } else h += need;
  parts.push(h);
  /* 3 */
  h = "<h3>弱譜型</h3>";
  if (a.patterns){
    h += "<p>一般音符的得分率 " + anaPct(a.patterns.plain) + "（COOL 算 100%、GOOD 70%、BAD 30%、MISS 0）。</p>";
    h += '<div class="ana-lanes">' + a.patterns.rows.map(r =>
      '<div class="ana-lane wide' + (r.bit === a.weakTag ? " weak" : "") + '"><b>' + r.name + "</b>" + anaBar(r.score, r.bit === a.weakTag ? "weak" : "") +
      "<span>" + anaPct(r.score) + "</span><small>" + r.n + " 顆</small></div>").join("") + "</div>";
    h += a.weakTag
      ? "<p>最弱的是 <b>" + ANA_TAGS.find(x => x[0] === a.weakTag)[1] + "</b>。歌單「★ 推薦：弱點練習」會挑這種音符多、難度適中的歌。</p>"
      : "<p>各種譜型都跟一般音符差不多，沒有明顯弱點。</p>";
  } else h += need;
  parts.push(h);
  /* 5 */
  h = "<h3>手感狀態</h3>";
  if (a.fatigue){
    const f = a.fatigue;
    h += "<p>" + (f.dropAt ? "連玩到第 <b>" + f.dropAt + "</b> 首左右開始明顯下滑，" + "連玩超過時結算畫面會提醒你休息。"
      : "連玩多首時表現沒有明顯下滑。") + "</p>";
    if (f.best){
      const hr = x => x.h + "–" + (x.h + 3) + " 點";
      h += "<p>打最好的時段：<b>" + hr(f.best) + "</b>" + (f.worst ? "；最差：" + hr(f.worst) : "") + "。</p>";
    }
  } else h += "<p class=\"hint\">需要至少 12 場正式成績（含以前玩的），玩幾天後會出現。</p>";
  parts.push(h);
  /* 6 */
  h = "<h3>Hi-Speed</h3>";
  if (a.speed){
    h += '<div class="ana-lanes">' + a.speed.rows.map(r =>
      '<div class="ana-lane' + (r.speed === a.speed.best ? " good" : "") + '"><b>×' + r.speed.toFixed(1) + "</b>" +
      anaBar(0.5 + r.mean, r.speed === a.speed.best ? "good" : "") + "<span>" + (r.mean >= 0 ? "+" : "") + Math.round(r.mean * 100) + "</span><small>" + r.n + " 場</small></div>").join("") + "</div>";
    h += a.speed.suggest
      ? '<p>×' + a.speed.suggest.toFixed(1) + ' 時你打得最好（目前 ×' + settings.speed.toFixed(1) + '）。<button class="regen-btn ana-apply" id="anaApplySpeed" type="button">改成 ×' + a.speed.suggest.toFixed(1) + "</button></p>"
      : "<p>目前的速度 ×" + settings.speed.toFixed(1) + " 就很合適。</p>";
    h += '<p class="hint">數字是「比推算難度預期好多少」，0 是剛好符合預期。</p>';
  } else h += "<p class=\"hint\">需要用兩種以上的速度各玩 4 場以上才比得出來。</p>";
  parts.push(h);
  box.innerHTML = '<div id="anaProgress"></div>' + parts.join("");
  anaRenderProgress(document.getElementById("anaProgress"), a.progress);
  const ao = document.getElementById("anaApplyOffset");
  if (ao) ao.addEventListener("click", () => {
    settings.offsetMs = a.timing.ideal;
    $("offsetRange").value = settings.offsetMs;
    $("offsetVal").textContent = (settings.offsetMs > 0 ? "+" : "") + settings.offsetMs + " ms";
    if (typeof saveStoredState === "function") saveStoredState();
    showToast("判定偏移已改成 " + (settings.offsetMs > 0 ? "+" : "") + settings.offsetMs + " ms");
    renderAnalysis();
  });
  const as = document.getElementById("anaApplySpeed");
  if (as) as.addEventListener("click", () => {
    setSpeed(a.speed.suggest, true);
    if (typeof saveStoredState === "function") saveStoredState();
    renderAnalysis();
  });
}
