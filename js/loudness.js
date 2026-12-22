"use strict";
/* ---------------- 各歌音量一致 ----------------
   Songs come from three games and many authors, so their mixes differ by
   10 dB and more. The first time a chart is started its whole mix (BGM +
   every keysound) is added up once in memory and its
   loudness measured the ITU-R BS.1770 way (K-weighting, 400 ms blocks,
   −70 / −10 LU gates). One fixed gain per chart (songGain, between the
   volume control and the headroom) then brings it to the same level.
   It is a single number for the whole song: the balance between BGM and
   keysounds and the song's own loud / quiet parts are not touched, and
   the limiter never does the levelling: a boost stops where the peaks
   would reach it. Results are remembered in this browser. */
const LOUD_KEY = "o2jam-remake:loudness", LOUD_V = 1;
const LOUD_TARGET = -7;             /* LUFS of the raw mix, before the −12 dB headroom */
const LOUD_MAX_CUT = 14, LOUD_MAX_BOOST = 12;   /* dB */
const LOUD_PEAK_ROOM = 11;          /* raw-mix peak (dBFS) that still stays under the limiter */
let loudMap = new Map();
try{
  const o = JSON.parse(localStorage.getItem(LOUD_KEY) || "null");
  if (o && o.v === LOUD_V && Array.isArray(o.m)) loudMap = new Map(o.m.filter(x => Array.isArray(x) && isFinite(x[1]) && isFinite(x[2])).map(x => [x[0], [x[1], x[2]]]));
}catch(e){}
function loudSave(){
  while (loudMap.size > 3000) loudMap.delete(loudMap.keys().next().value);
  try{ localStorage.setItem(LOUD_KEY, JSON.stringify({ v: LOUD_V, m: [...loudMap].map(([k, v]) => [k, v[0], v[1]]) })); }catch(e){}
}
const loudKeyOf = (entry, ch) => entry && ch ? recordKey(entry, entry.charts.indexOf(ch)) : "";
function loudGainDb(m){
  if (!m) return 0;
  return Math.max(-LOUD_MAX_CUT, Math.min(LOUD_MAX_BOOST, LOUD_TARGET - m[0], Math.max(0, LOUD_PEAK_ROOM - m[1])));
}
/* gain of a chart: 1 when switched off, not measured yet, or a built-in song */
function loudGainOf(entry, ch){
  if (settings.levelSongs === false) return 1;
  return Math.pow(10, loudGainDb(loudMap.get(loudKeyOf(entry, ch))) / 20);
}
/* Mix a plan [{ time, buffer, vol, pan }] from … to (seconds) into two
   plain arrays, exactly as buildVoice() would (gain 0–1, linear balance,
   linear interpolation when a sample has another rate). Written out by
   hand because an OfflineAudioContext sums every scheduled source in
   every block: a song with thousands of keysounds took over 30 s there. */
async function mixPlan(plan, from, to, rate){
  const len = Math.ceil(Math.max(0.1, to - from) * rate), L = new Float32Array(len), R = new Float32Array(len);
  let used = 0, at = performance.now();
  for (const p of plan){
    const b = p.buffer;
    if (!b || p.time >= to) continue;
    const step = b.sampleRate / rate;
    let o = Math.round((p.time - from) * rate), src = 0;
    if (o < 0){ src = -o * step; o = 0; }
    if (src >= b.length) continue;
    used++;
    const v = Math.max(0, Math.min(1, p.vol == null ? 1 : p.vol)), pan = Math.max(-1, Math.min(1, p.pan || 0));
    const gl = v * (pan > 0 ? 1 - pan : 1), gr = v * (pan < 0 ? 1 + pan : 1);
    const a = b.getChannelData(0), c = b.numberOfChannels > 1 ? b.getChannelData(1) : a;
    const n = Math.min(len - o, Math.floor((b.length - 1 - src) / step) + 1);
    if (Number.isInteger(step)){
      let q = Math.round(src);
      for (let k = 0; k < n && q < a.length; k++, q += step){ L[o + k] += a[q] * gl; R[o + k] += c[q] * gr; }
    } else for (let k = 0; k < n; k++){
      const x = src + k * step, q = x | 0, f = x - q, e = q + 1 < a.length ? q + 1 : q;
      L[o + k] += (a[q] + (a[e] - a[q]) * f) * gl; R[o + k] += (c[q] + (c[e] - c[q]) * f) * gr;
    }
    if (performance.now() - at > 14){ await new Promise(r => setTimeout(r, 0)); at = performance.now(); }
  }
  return { L, R, used };
}
/* RBJ biquads: +4 dB shelf above 1.5 kHz and a 38 Hz high-pass (≈ K-weighting) */
function loudCoef(type, f0, rate){
  const w = 2 * Math.PI * f0 / rate, c = Math.cos(w), s = Math.sin(w);
  if (type === "hp"){
    const al = s / (2 * 0.5), a0 = 1 + al;
    return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0];
  }
  const A = Math.pow(10, 4 / 40), al = s / 2 * Math.SQRT2, q = 2 * Math.sqrt(A) * al;
  const a0 = (A + 1) - (A - 1) * c + q;
  return [A * ((A + 1) + (A - 1) * c + q) / a0, -2 * A * ((A - 1) + (A + 1) * c) / a0, A * ((A + 1) + (A - 1) * c - q) / a0,
          2 * ((A - 1) - (A + 1) * c) / a0, ((A + 1) - (A - 1) * c - q) / a0];
}
/* [LUFS, peak dBFS] of a plan, or null for silence */
async function loudMeasurePlan(plan, from, to){
  /* every second sample is enough (44.1 → 22.05 kHz) and halves the work */
  const src = plan.find(p => p.buffer);
  if (!src) return null;
  const rate = src.buffer.sampleRate / Math.max(1, Math.round(src.buffer.sampleRate / 22050));
  const { L, R, used } = await mixPlan(plan, from, to, rate);
  if (!used) return null;
  const hop = Math.round(rate * 0.1), sq = new Float64Array(Math.floor(L.length / hop));
  const h = loudCoef("sh", 1500, rate), p = loudCoef("hp", 38, rate);
  let peak = 0;
  for (const d of [L, R]){
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let b = 0, i = 0; b < sq.length; b++){
      let e = 0;
      for (const end = i + hop; i < end; i++){
        const x = d[i], ab = x < 0 ? -x : x;
        if (ab > peak) peak = ab;
        const y = h[0] * x + h[1] * x1 + h[2] * x2 - h[3] * y1 - h[4] * y2;
        const z = p[0] * y + p[1] * y1 + p[2] * y2 - p[3] * z1 - p[4] * z2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z;
        e += z * z;
      }
      sq[b] += e / hop;
    }
    await new Promise(r => setTimeout(r, 0));
  }
  const bl = [];
  for (let i = 0; i + 4 <= sq.length; i++) bl.push((sq[i] + sq[i + 1] + sq[i + 2] + sq[i + 3]) / 4);
  const lufs = v => -0.691 + 10 * Math.log10(v), mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  let g = bl.filter(v => v > 0 && lufs(v) > -70);
  if (!g.length) return null;
  const rel = lufs(mean(g)) - 10;
  g = g.filter(v => lufs(v) > rel);
  return [+lufs(mean(g)).toFixed(2), +(20 * Math.log10(Math.max(1e-5, peak))).toFixed(2)];
}
function loudPlan(entry, ch){
  if (entry.kind === "custom") return custom && custom.buffer ? [{ time: 0, buffer: custom.buffer, vol: 1, pan: 0 }] : [];
  if (!hasKeysounds(entry)) return [];
  const plan = [];
  for (const list of [ch.autoplay, ch.notes]) for (const e of list){
    if (e.sampleId == null) continue;
    const s = resolveSample(entry, e.sampleId);
    if (s && s.buffer) plan.push({ time: e.time, buffer: s.buffer, vol: e.vol, pan: e.pan });
  }
  return plan;
}
/* measure once (samples must be decoded); never throws */
async function loudEnsure(entry, ch){
  const key = loudKeyOf(entry, ch);
  if (settings.levelSongs === false || !key || loudMap.has(key)) return;
  try{
    const plan = loudPlan(entry, ch);
    if (!plan.length) return;
    const end = Math.min(600, plan.reduce((m, p) => Math.max(m, p.time + p.buffer.duration), 1));
    const m = await loudMeasurePlan(plan, Math.min(0, plan.reduce((a, p) => Math.min(a, p.time), 0)), end);
    if (m){ loudMap.set(key, m); loudSave(); }
  }catch(e){ /* not measured: the song plays at its own level */ }
}
function loudApply(entry, ch){
  if (songGain) songGain.gain.value = entry ? loudGainOf(entry, ch) : 1;
  loudInfo();
}
function loudInfo(){
  const el = $("loudInfo");
  if (!el) return;
  const e = (state === "playing" || state === "paused") ? playEntry : selEntry(), c = e === playEntry && chartData ? chartData : selChart();
  const m = loudMap.get(loudKeyOf(e, c));
  el.textContent = settings.levelSongs === false ? "已關閉：每首用原本的音量。"
    : m ? "目前這首原始響度 " + m[0].toFixed(1) + " LUFS，自動" + (loudGainDb(m) >= 0 ? "調大 " : "調小 ") + Math.abs(loudGainDb(m)).toFixed(1) + " dB。"
    : "每首第一次開始時自動量一次，之後記住。";
}
