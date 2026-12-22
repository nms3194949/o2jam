"use strict";
/* ---------------- 段落練習 ----------------
   Pick a part of the chart and play it over and over at 70–100 % speed.
   Never counted: no record, no S01 run, no analysis, no skill.

   Clock: the whole engine keeps working in chart seconds. playRate says
   how many chart seconds pass per real second, so chart time T is heard at
   startAt + T / playRate (ctxAt). Judgement windows stay the same real
   milliseconds: they are scaled by playRate when compared in chart time.

   Music: everything that sounds by itself in the section (BGM events, the
   run-up's notes, sounds still ringing from before) is mixed into one
   buffer (mixPlan), which is time-stretched (WSOLA)
   so slowing down keeps the pitch. The player's own notes keep sounding
   from their key presses as usual. */
const PRAC_LEAD = 1.5;           /* real seconds of music before the first note */
const PRAC_TAIL = 0.5;           /* real seconds after the last one */
const PRAC_MIN = 2;              /* shortest section (chart seconds) */
let practicePending = null;      /* handed to startGame() */
const pracSel = { key: "", a: 0, b: 0, rate: 0.8 };
const pracMix = { key: "", buf: null, stretched: new Map() };   /* the last section only */
let pracLast = null;             /* { key, times[] }: misses of the last run played */

/* ---- time stretch ---- */
async function pracStretch(buf, rate){
  if (Math.abs(rate - 1) < 1e-3) return buf;
  const sr = buf.sampleRate, nCh = buf.numberOfChannels, inLen = buf.length;
  const N = Math.round(sr * 0.05) & ~1, H = N >> 1, seek = Math.round(sr * 0.007);
  const outLen = Math.ceil(inLen / rate) + N;
  const chs = [], outs = [];
  for (let c = 0; c < nCh; c++){ chs.push(buf.getChannelData(c)); outs.push(new Float32Array(outLen)); }
  const mono = new Float32Array(inLen + N * 2 + seek * 2);
  for (const d of chs) for (let i = 0; i < inLen; i++) mono[i] += d[i];
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  /* similarity of the next piece with how the last one would have gone on */
  const score = (p, q, step) => {
    let xy = 0, yy = 1e-9;
    for (let i = 0; i < H; i += step){ const y = mono[q + i]; xy += mono[p + i] * y; yy += y * y; }
    return xy / Math.sqrt(yy);
  };
  let prev = 0, at = performance.now();
  for (let o = 0, k = 0; o + N <= outLen; o += H, k++){
    /* the middle of each piece is what lands on time, so a beat is at most a few ms off */
    const want = Math.max(0, Math.round((o + H) * rate) - H);
    if (want >= inLen) break;
    let pos = want;
    if (k){
      const cont = prev + H;          /* natural continuation */
      const lo = Math.max(0, want - seek), hi = Math.min(inLen - 1, want + seek);
      let best = -Infinity;
      for (let q = lo; q <= hi; q += 6){ const s = score(cont, q, 6); if (s > best){ best = s; pos = q; } }
      const c0 = pos; best = -Infinity;
      for (let q = Math.max(lo, c0 - 6); q <= Math.min(hi, c0 + 6); q++){ const s = score(cont, q, 3); if (s > best){ best = s; pos = q; } }
    }
    for (let c = 0; c < nCh; c++){
      const d = chs[c], out = outs[c], n = Math.min(N, inLen - pos);
      for (let i = 0; i < n; i++) out[o + i] += d[pos + i] * (k || i >= H ? win[i] : 1);
    }
    prev = pos;
    if (performance.now() - at > 14){ await new Promise(r => setTimeout(r, 0)); at = performance.now(); }
  }
  const res = actx.createBuffer(nCh, outLen, sr);
  for (let c = 0; c < nCh; c++) res.copyToChannel(outs[c], c);
  return res;
}

/* ---- the section ---- */
const pracKeyOf = (entry, ch) => recordKey(entry, entry.charts.indexOf(ch));
const pracCan = (entry, ch) => !!(entry && ch && !entry.cloudPending && ch.notes.length &&
  (hasKeysounds(entry) || (entry.kind === "custom" && custom)));
/* chart time the music starts at / the loop ends at */
function pracRange(cfg){
  const { ch, a, b, rate } = cfg;
  let end = b;
  for (const n of ch.notes) if (n.time >= a && n.time < b) end = Math.max(end, n.time + (n.dur || 0));
  return { from: a - PRAC_LEAD * rate, to: end + PRAC_TAIL * rate };
}
async function pracMusic(cfg){
  const { entry, ch, a, b, rate } = cfg, from = a - PRAC_LEAD, { to: end } = pracRange({ ...cfg, rate: 1 });
  const key = [pracKeyOf(entry, ch), a.toFixed(3), b.toFixed(3)].join("|");
  if (pracMix.key !== key){
    const plan = [];
    const add = (e, buffer) => { if (buffer) plan.push({ time: e.time, buffer, vol: e.vol, pan: e.pan }); };
    if (hasKeysounds(entry)){
      const get = id => { const s = id == null ? null : resolveSample(entry, id); return s && s.buffer; };
      for (const e of ch.autoplay) if (e.time < end) add(e, get(e.sampleId));
      for (const n of ch.notes) if (n.time < a || (n.time >= b && n.time < end)) add(n, get(n.sampleId));
    } else add({ time: 0, vol: 1, pan: 0 }, custom.buffer);
    const sr = actx.sampleRate, { L, R } = await mixPlan(plan, from, end, sr), buf = actx.createBuffer(2, L.length, sr);
    buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
    Object.assign(pracMix, { key, buf, stretched: new Map([[1, buf]]) });
  }
  if (!pracMix.stretched.has(rate)) pracMix.stretched.set(rate, await pracStretch(pracMix.buf, rate));
  return { buffer: pracMix.stretched.get(rate), from };
}
function pracDrop(){ pracMix.key = ""; pracMix.buf = null; pracMix.stretched = new Map(); }

/* one round: fresh notes, fresh counts, music from the run-up */
function practiceRound(first){
  const p = practice, r = pracRange(p);
  if (!first){
    if (p.voice){ fadeKeysound(p.voice); p.voice = null; }
    p.last = pracResult();
    if (!p.best || p.last.acc > p.best.acc) p.best = p.last;
    p.round++;
    playSession++; clearKeyVoices();
  }
  chart = p.base.map(n => ({ ...n, state: "pending" }));
  stats = freshStats(); stats.practice = true; stats.run = p.run;
  judgeFx = { kind: null, at: -1e9, dt: null }; outFx = null;
  laneMissedAt.fill(-1e9); laneVoice.fill(null); lastMissSongTime = -99;
  p.end = r.to;
  startAt = actx.currentTime + (first ? 0.6 : 0.15) - r.from / playRate;
  const v = buildVoice(actx, p.music.buffer, 1, 0, bgmGain || master);
  const at = ctxAt(r.from);
  /* the mix starts PRAC_LEAD chart seconds early; a slower round needs less of it */
  v.src.start(at, Math.max(0, (r.from - p.music.from) / playRate));
  v.gn.gain.setValueAtTime(0, at); v.gn.gain.linearRampToValueAtTime(1, at + 0.4);
  trackSource(v.src);
  p.voice = { ...v, when: at };
  if (!first && typeof bgaState !== "undefined" && bgaState && bgaState.avi) prepareBga(p.entry, p.ch);
}
function pracResult(){
  return { acc: stats.judged ? stats.weight / stats.judged * 100 : 0, miss: stats.miss + stats.bad, combo: stats.maxCombo };
}
function practiceStart(){
  const entry = selEntry(), ch = selChart();
  if (!pracCan(entry, ch)) return;
  practicePending = { entry, ch, a: pracSel.a, b: pracSel.b, rate: pracSel.rate };
  $("practiceOverlay").hidden = true;
  startGame();
}
/* pause card → change the section or the speed */
function practiceAdjust(){
  const p = practice;
  if (!p) return;
  quitToMenu();
  if (selEntry() !== p.entry || selChart() !== p.ch) selectEntry(p.entry, p.entry.charts.indexOf(p.ch));
  practiceOpen();
}

/* ---- play HUD: round, speed, this round and the last one ---- */
function drawPracticeHud(){
  const { laneX, laneAreaW, judgeY } = layout, p = practice;
  const cx = laneX + laneAreaW / 2, fs = Math.max(11, Math.min(17, laneAreaW * 0.042)), y = judgeY * 0.045;
  const r = x => x.acc.toFixed(1) + "%・失誤 " + x.miss;
  g.save();
  g.textAlign = "center"; g.textBaseline = "middle";
  g.fillStyle = "rgba(5,20,40,.72)";
  g.fillRect(laneX + 6, y - fs, laneAreaW - 12, fs * (p.last ? 3.6 : 2.1));
  g.font = "900 " + fs.toFixed(1) + "px 'Noto Sans TC', sans-serif"; g.fillStyle = "#E9D18A";
  g.fillText("段落練習 " + Math.round(playRate * 100) + "%　第 " + p.round + " 輪　失誤 " + (stats.miss + stats.bad), cx, y + fs * 0.1);
  if (p.last){
    g.font = "700 " + (fs * 0.9).toFixed(1) + "px 'Noto Sans TC', sans-serif"; g.fillStyle = "#EDEFF5";
    g.fillText("上一輪 " + r(p.last) + (p.best && p.best !== p.last ? "　最好 " + r(p.best) : ""), cx, y + fs * 1.6);
  }
  g.restore();
}

/* ---- the setup card ---- */
let pracInfo = null;   /* { dur, dens[], miss[] (per second), missRuns } */
const pracTime = t => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
async function pracLoadInfo(entry, ch){
  let dur = 1;
  for (const n of ch.notes) dur = Math.max(dur, n.time + (n.dur || 0));
  dur = Math.ceil(dur + 0.5);
  const dens = new Float32Array(dur), miss = new Float32Array(dur);
  for (const n of ch.notes) if (n.time >= 0) dens[Math.min(dur - 1, Math.floor(n.time))]++;
  const key = pracKeyOf(entry, ch);
  let runs = 0;
  const put = ts => { runs++; for (const t of ts) if (t >= 0 && t < dur) miss[Math.floor(t)]++; };
  /* saved runs of this chart (up to 5); the last run also when it is not saved */
  const saved = (await scoreLoadDetails(200)).filter(d => d.legacyKey === key && Array.isArray(d.mt)).slice(0, 5);
  for (const d of saved) put(d.mt.map(x => x / 1000));
  if (!saved.length && pracLast && pracLast.key === key) put(pracLast.times);
  return { key, dur, dens, miss, runs };
}
/* the window of `len` seconds holding most of arr */
function pracBestWindow(arr, len){
  let best = -1, at = 0;
  for (let i = 0; i <= Math.max(0, arr.length - len); i++){
    let s = 0;
    for (let j = i; j < Math.min(arr.length, i + len); j++) s += arr[j];
    if (s > best){ best = s; at = i; }
  }
  return { at, sum: best };
}
function pracPick(kind){
  if (!pracInfo) return;
  const len = Math.min(12, pracInfo.dur);
  const w = pracBestWindow(kind === "miss" ? pracInfo.miss : pracInfo.dens, len);
  pracSel.a = w.at; pracSel.b = Math.min(pracInfo.dur, w.at + len);
  pracRender();
}
async function practiceOpen(){
  const entry = selEntry(), ch = selChart();
  if (!pracCan(entry, ch)){
    showToast(entry && entry.cloudPending ? "請等這首下載完再練習" : "這首不能用段落練習");
    return;
  }
  if (state === "playing" || state === "paused") quitToMenu();
  $("menuOverlay").hidden = true; $("resultOverlay").hidden = true;
  stopPreview(); closePanelMobile();
  pracInfo = await pracLoadInfo(entry, ch);
  const fresh = pracSel.key !== pracInfo.key;
  pracSel.key = pracInfo.key;
  $("pracSong").textContent = songDisplayTitle(entry) + " · " + ch.label + (ch.level ? " Lv." + ch.level : "");
  $("practiceOverlay").hidden = false;
  const missed = pracInfo.miss.some(v => v > 0);
  $("pracPickMiss").disabled = !missed;
  if (fresh) pracPick(missed ? "miss" : "dens"); else pracRender();
  updateReopenBtn();
}
function pracRender(){
  const i = pracInfo;
  if (!i) return;
  pracSel.a = Math.max(0, Math.min(i.dur - PRAC_MIN, pracSel.a));
  pracSel.b = Math.max(pracSel.a + PRAC_MIN, Math.min(i.dur, pracSel.b));
  const { a, b, rate } = pracSel;
  for (const [id, v] of [["pracFrom", a], ["pracTo", b]]){ $(id).max = i.dur; $(id).value = v; }
  let notes = 0, miss = 0;
  for (const n of selChart().notes) if (n.time >= a && n.time < b) notes++;
  for (let s = Math.floor(a); s < b; s++) miss += i.miss[s] || 0;
  $("pracInfo").textContent = pracTime(a) + " – " + pracTime(b) + "（" + Math.round(b - a) + " 秒、" + notes + " 個音符" +
    (i.runs ? "、最近 " + i.runs + " 場失誤 " + miss + " 次" : "") + "）";
  $("pracFromVal").textContent = pracTime(a); $("pracToVal").textContent = pracTime(b);
  $("pracStartBtn").disabled = !notes;
  document.querySelectorAll("#pracRateSeg button").forEach(x => x.classList.toggle("selected", +x.dataset.rate === rate));
  const c = $("pracMap"), w = Math.max(200, c.clientWidth || 400), h = 84, dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = w * dpr; c.height = h * dpr;
  const x = c.getContext("2d");
  x.scale(dpr, dpr);
  const sx = w / i.dur, top = Math.max(1, ...i.dens), mTop = Math.max(1, ...i.miss);
  x.fillStyle = "rgba(79,180,255,.16)"; x.fillRect(a * sx, 0, (b - a) * sx, h);
  for (let s = 0; s < i.dur; s++){
    const on = s + 1 > a && s < b, dh = i.dens[s] / top * (h - 26);
    x.fillStyle = on ? "#4fb4ff" : "rgba(130,160,190,.45)";
    x.fillRect(s * sx, h - dh, Math.max(1, sx - 0.6), dh);
    if (i.miss[s]){ const mh = 4 + i.miss[s] / mTop * 16; x.fillStyle = "#ff7a59"; x.fillRect(s * sx, 0, Math.max(2, sx - 0.6), mh); }
  }
  x.fillStyle = "#E9D18A"; x.fillRect(a * sx - 1, 0, 2, h); x.fillRect(b * sx - 1, 0, 2, h);
}
(function bindPractice(){
  $("practiceBtn").addEventListener("click", e => { e.currentTarget.blur(); practiceOpen(); });
  $("resultPracticeBtn").addEventListener("click", e => { e.currentTarget.blur(); if (selEntry() !== playEntry && playEntry) selectEntry(playEntry, Math.max(0, playEntry.charts.indexOf(chartData))); pracSel.key = ""; practiceOpen(); });
  $("pauseAdjustBtn").addEventListener("click", e => { e.currentTarget.blur(); practiceAdjust(); });
  $("pracStartBtn").addEventListener("click", e => { e.currentTarget.blur(); practiceStart(); });
  $("pracBackBtn").addEventListener("click", e => { e.currentTarget.blur(); practiceClose(); });
  $("pracPickMiss").addEventListener("click", () => pracPick("miss"));
  $("pracPickHard").addEventListener("click", () => pracPick("dens"));
  $("pracPickAll").addEventListener("click", () => { pracSel.a = 0; pracSel.b = pracInfo.dur; pracRender(); });
  $("pracFrom").addEventListener("input", e => { pracSel.a = Math.min(+e.target.value, pracSel.b - PRAC_MIN); pracRender(); });
  $("pracTo").addEventListener("input", e => { pracSel.b = Math.max(+e.target.value, pracSel.a + PRAC_MIN); pracRender(); });
  $("pracRateSeg").addEventListener("click", e => { const b = e.target.closest("button"); if (b){ pracSel.rate = +b.dataset.rate; pracRender(); } });
  /* drag on the map: near an edge moves it, anywhere else marks a new part */
  const c = $("pracMap");
  let drag = null;
  const at = e => { const r = c.getBoundingClientRect(); return Math.max(0, Math.min(pracInfo.dur, (e.clientX - r.left) / r.width * pracInfo.dur)); };
  c.addEventListener("pointerdown", e => {
    if (!pracInfo) return;
    const t = at(e), near = pracInfo.dur * 0.02;
    drag = Math.abs(t - pracSel.a) < near ? { fix: pracSel.b } : Math.abs(t - pracSel.b) < near ? { fix: pracSel.a } : { fix: t };
    c.setPointerCapture(e.pointerId); e.preventDefault();
  });
  c.addEventListener("pointermove", e => {
    if (!drag) return;
    const t = Math.round(at(e) * 2) / 2, f = Math.round(drag.fix * 2) / 2;
    if (Math.abs(t - f) < 0.5) return;
    pracSel.a = Math.min(t, f); pracSel.b = Math.max(t, f, pracSel.a + PRAC_MIN);
    pracRender();
  });
  const end = () => { drag = null; };
  c.addEventListener("pointerup", end); c.addEventListener("pointercancel", end);
})();
function practiceClose(){
  $("practiceOverlay").hidden = true;
  if (state === "finished") setOverlayHidden("resultOverlay", false);
  else { setOverlayHidden("menuOverlay", false); refreshMenu(); }
}
