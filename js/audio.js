"use strict";
/* ---------------- audio ---------------- */
let actx = null, master = null, keyGain = null, bgmGain = null, noiseBuf = null, masterLimiter = null, headroom = null, songGain = null;
/* fixed −12 dB mix headroom before the limiter (the player-facing option was removed) */
const MIX_HEADROOM_DB = -12;
const headroomGain = () => Math.pow(10, MIX_HEADROOM_DB / 20);
let recDest = null; /* recording tap: post-compressor, parallel to speakers */
let audioLatency = 0; /* seconds between scheduling and hearing (output path) */
function measureAudioLatency(){
  if (!actx) return 0;
  const v = actx.outputLatency || actx.baseLatency || 0;
  audioLatency = Math.max(0, Math.min(0.5, v));
  return audioLatency;
}
let liveSources = new Set();
let schedTimer = null, schedEvents = [], schedIdx = 0, customSource = null;
/* Play session: bumped on every start / quit / finish, so an async decode
   that completes after the song changed can never sound in the new one */
let playSession = 0;

function ensureAudio(){
  if (actx) return;
  actx = new (window.AudioContext || window.webkitAudioContext)();
  /* Output protection only. The old -14 dB / 6:1 compressor squashed the
     whole mix (it changed the music's dynamics and tone vs O2Mania). This
     only acts on overs near 0 dBFS so normal material passes untouched. */
  const comp = actx.createDynamicsCompressor();
  comp.threshold.value = -1; comp.knee.value = 0; comp.ratio.value = 20;
  comp.attack.value = 0.001; comp.release.value = 0.08;
  masterLimiter = comp;
  master = actx.createGain(); master.gain.value = settings.volume;
  /* Mix headroom: O2Jam songs are many full-scale samples summed at unity
     (WilliamTell HX peaks at +11.6 dBFS when rendered raw), so the sum
     must be lowered BEFORE the output stage or it clips / gets limited,
     which is what changed the tone. A fixed headroom keeps every song's
     internal balance exactly as authored. In front of it, songGain levels
     whole songs against each other (one number per chart, js/loudness.js). */
  headroom = actx.createGain(); headroom.gain.value = headroomGain();
  songGain = actx.createGain();
  master.connect(songGain); songGain.connect(headroom); headroom.connect(comp); comp.connect(actx.destination);
  /* same mix the speakers get (BGM + keysound), tapped for recording;
     a parallel branch, so speaker output is untouched */
  try{ recDest = actx.createMediaStreamDestination(); comp.connect(recDest); }
  catch(e){ recDest = null; }
  keyGain = actx.createGain(); keyGain.gain.value = settings.keyVol; keyGain.connect(master);
  bgmGain = actx.createGain(); bgmGain.gain.value = settings.bgmVol; bgmGain.connect(master);
  noiseBuf = actx.createBuffer(1, actx.sampleRate * 0.5, actx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i=0;i<d.length;i++) d[i] = Math.random()*2-1;
}
function trackSource(src){ liveSources.add(src); src.onended = () => liveSources.delete(src); }
function stopAllSources(){
  liveSources.forEach(s => { try{ s.stop(); }catch(e){} });
  liveSources.clear();
  if (schedTimer){ clearInterval(schedTimer); schedTimer = null; }
  customSource = null;
}
const midiHz = m => 440 * Math.pow(2, (m-69)/12);
function voice(freq, t, dur, type, vol, glideTo){
  const o = actx.createOscillator(), gn = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
  gn.gain.setValueAtTime(0, t);
  gn.gain.linearRampToValueAtTime(vol, t + 0.008);
  gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(gn); gn.connect(bgmGain || master);
  o.start(t); o.stop(t + dur + 0.05); trackSource(o);
}
function noiseHit(t, dur, vol, filterType, freq){
  const s = actx.createBufferSource(); s.buffer = noiseBuf;
  const f = actx.createBiquadFilter(); f.type = filterType; f.frequency.value = freq;
  const gn = actx.createGain();
  gn.gain.setValueAtTime(vol, t);
  gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(gn); gn.connect(bgmGain || master);
  s.start(t, Math.random()*0.2); s.stop(t + dur + 0.05); trackSource(s);
}
/* Sample lookup. OJN ids < 1000 are WAV/"codec 5" slots, >= 1000 are OGG
   slots (type % 8 > 3 adds 1000; M30 codec 0 stores 1000 + ref). Earlier
   versions fell back to the other bank whenever an id was missing; charts
   often reference ids that do not exist (O2Mania plays nothing there), so
   the fallback played unrelated samples (WilliamTell: will-03.ogg at 0:00). */
/* Exact lookup only: an id the OJM does not contain is silent, as in
   O2Mania. Even the "other bank is empty" fallback was wrong: o2ma1093
   (公主新娘) is one 163 s OGG (id 1000) played as BGM, and its 1,700+
   notes reference ids 0–3 / 9 that do not exist. The fallback turned
   every note into another copy of the whole song (preview = noise, play
   = a wall of overlapping copies). */
function resolveSample(entry, id){
  if (!entry || !entry.samples || id == null) return null;
  return entry.samples.get(id) || null;
}
function playSample(sampleId, when, vol, pan, isKey, source, lane){
  const entry = activeEntry();
  if (!entry || !actx || sampleId == null) return false;
  if (actx.state === "suspended") actx.resume();
  const sample = resolveSample(entry, sampleId);
  if (!sample){ audioDebugLog(sampleId, null, when, when, vol, pan, isKey, source, "missing"); return false; }
  if (!sample.buffer){
    if (!sample._failed && typeof decodeSample === "function"){
      const sess = playSession;
      decodeSample(sample).then(() => {
        if (sess === playSession && activeEntry() === entry &&
            state === "playing" && actx.currentTime - when < 0.35){
          const h = playSample(sampleId, Math.max(when, actx.currentTime), vol, pan, isKey, source);
          /* a key press sounded late (its keysound was still decoding):
             same rules as on time, one voice per lane and the same sound
             cut when pressed again, so late copies don't pile up */
          if (h && isKey && (source === "press" || source === "stray") && lane != null &&
              typeof laneVoice !== "undefined"){
            if (laneVoice[lane]) fadeKeysound(laneVoice[lane], actx.currentTime);
            laneVoice[lane] = h;
            chokeKeysound(h);
          }
        }
      }).catch(() => {});
    }
    return false;
  }
  const dest = (isKey ? keyGain : bgmGain) || master;
  const { src, gn } = buildVoice(actx, sample.buffer, vol, pan, dest);
  src.start(when); trackSource(src);
  audioDebugLog(sampleId, sample, when, actx.currentTime, vol, pan, isKey, source, "ok");
  return { src, gn, when, sampleId };
}
/* One voice = buffer -> gain(volume) -> pan -> bus. Used by the live engine
   and by the offline renderer so both mix identically.
   Pan follows the DirectSound / FMOD convention O2Mania uses: centre is
   full level on both sides and panning only attenuates the far channel
   (linear), instead of Web Audio's equal-power StereoPanner which dropped
   every slightly-panned sound by up to 3 dB relative to centred ones. */
function buildVoice(ctx, buffer, vol, pan, dest){
  const src = ctx.createBufferSource(); src.buffer = buffer;
  const gn = ctx.createGain(); gn.gain.value = Math.max(0, Math.min(1, vol == null ? 1 : vol));
  src.connect(gn);
  const p = Math.max(-1, Math.min(1, pan || 0));
  if (!p) gn.connect(dest);
  else {
    const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
    const gl = ctx.createGain(), gr = ctx.createGain();
    gl.gain.value = p > 0 ? 1 - p : 1;
    gr.gain.value = p < 0 ? 1 + p : 1;
    if (buffer.numberOfChannels === 1){ gn.connect(gl); gn.connect(gr); }
    else { gn.connect(split); split.connect(gl, 0); split.connect(gr, 1); }
    gl.connect(merge, 0, 0); gr.connect(merge, 0, 1);
    merge.connect(dest);
  }
  return { src, gn };
}
/* Same-keysound choke (O2Jam / most BMS players): re-triggering a keysound
   cuts the still-ringing previous copy of that sample. Without it long
   samples (vocal phrases, pads) stacked on top of each other on every
   press and the song sounded like it had an echo/surround effect. Copies
   started within 30 ms of each other (chords) are left alone. */
const keyVoices = new Map();          /* sample key -> live handles */
const voiceKey = id => typeof id === "number" && id >= 1000 ? id - 1000 : id; /* OJM ogg/plain fallback */
function chokeKeysound(h){
  const k = voiceKey(h.sampleId);
  h.session = playSession;
  let list = keyVoices.get(k);
  if (!list){ list = []; keyVoices.set(k, list); }
  /* cut every copy that started earlier (chord copies within 30 ms stay);
     a copy scheduled later than this one is left alone */
  for (let i = list.length - 1; i >= 0; i--){
    const p = list[i];
    if (h.when - p.when > 0.03){ fadeKeysound(p, h.when); list.splice(i, 1); }
  }
  list.push(h);
  h.src.addEventListener("ended", () => {
    const l = keyVoices.get(k); if (!l) return;
    const i = l.indexOf(h); if (i >= 0) l.splice(i, 1);
    if (!l.length) keyVoices.delete(k);
  });
}
function clearKeyVoices(){ keyVoices.clear(); }
function fadeKeysound(h, at){
  if (!h || !actx) return;
  const t = Math.max(at == null ? 0 : at, actx.currentTime);
  try {
    h.gn.gain.cancelScheduledValues(t);
    h.gn.gain.setTargetAtTime(0, t, 0.012);
    h.src.stop(t + 0.08);
  } catch (e) {}
}
function playEvent(ev, t){
  if (ev.kind === "sample"){ playSample(ev.sampleId, t, ev.vol, ev.pan, false, "bgm"); return; }
  if (ev.kind === "click"){ voice(ev.accent ? 1568 : 1046, t, 0.055, "sine", ev.accent ? 0.16 : 0.09); return; }
  const tr = activeEntry() && activeEntry().track;
  if (ev.kind === "kick"){ voice(150, t, 0.16, "sine", 0.85, 46); }
  else if (ev.kind === "snare"){ noiseHit(t, 0.13, 0.34, "bandpass", 1900); voice(196, t, 0.07, "triangle", 0.16); }
  else if (ev.kind === "hat"){ noiseHit(t, ev.open ? 0.16 : 0.045, ev.open ? 0.16 : 0.11, "highpass", 7800); }
  else if (ev.kind === "bass"){ voice(midiHz(ev.midi), t, ev.dur, "triangle", 0.34); voice(midiHz(ev.midi)*2, t, ev.dur*0.7, "sine", 0.08); }
  else if (ev.kind === "pad"){
    ev.midis.forEach(m => {
      const o = actx.createOscillator(), gn = actx.createGain(), f = actx.createBiquadFilter();
      o.type = "sawtooth"; o.frequency.value = midiHz(m);
      f.type = "lowpass"; f.frequency.value = 1150;
      gn.gain.setValueAtTime(0, t);
      gn.gain.linearRampToValueAtTime(0.045, t + 0.25);
      gn.gain.setValueAtTime(0.045, t + ev.dur - 0.2);
      gn.gain.linearRampToValueAtTime(0, t + ev.dur);
      o.connect(f); f.connect(gn); gn.connect(bgmGain || master);
      o.start(t); o.stop(t + ev.dur + 0.05); trackSource(o);
    });
  }
  else if (ev.kind === "lead"){
    voice(midiHz(ev.midi), t, 0.34, tr ? tr.wave : "sawtooth", 0.16);
    voice(midiHz(ev.midi)*2, t, 0.18, "sine", 0.05);
  }
}
function schedulerTick(){
  if (!actx) return;
  /* Lookahead scheduling on the AudioContext clock: every BGM/autoplay
     event is started at exactly startAt + event.time (0 ms schedule
     error; the max() only rescues events after a >250 ms frame stall).
     Output latency is compensated in songTime(), not here, so the
     heard beat lands on the judgement line. */
  const ahead = actx.currentTime + 0.25;
  while (schedIdx < schedEvents.length && startAt + schedEvents[schedIdx].time < ahead){
    const ev = schedEvents[schedIdx++];
    const target = startAt + ev.time;
    if (target < actx.currentTime && typeof perfNoteLateAudio === "function")
      perfNoteLateAudio(actx.currentTime - target);
    playEvent(ev, Math.max(target, actx.currentTime));
  }
}
function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
/* ---------------- deterministic RNG ---------------- */
function mulberry32(seed){
  let a = seed >>> 0;
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ---------------- chart generation: built-in ---------------- */
function buildBuiltinChart(track, diffKey){
  const D = DIFFS[diffKey], rnd = mulberry32(track.seed * 7 + diffKey.length * 131);
  const spb = 60 / track.bpm, step = spb / 2, totalSteps = track.beats * 2;
  const notes = [], busyUntil = new Array(7).fill(-1);
  let lane = 3, lastNoteStep = -10;
  for (let s = 4; s < totalSteps - 2; s++){
    const beatPos = s % 2 === 0, barPos = s % 8 === 0;
    let p = D.density * (barPos ? 1.25 : beatPos ? 1.05 : 0.78);
    if (s - lastNoteStep >= 4) p = Math.max(p, 0.92);           // avoid long empty gaps
    if (rnd() > p) continue;
    // melodic walk
    const jump = [0,1,1,2,2,3][Math.floor(rnd()*6)] * (rnd() < 0.5 ? -1 : 1);
    lane = Math.max(0, Math.min(6, lane + jump));
    if (busyUntil[lane] >= s) lane = (lane + 3) % 7;
    if (busyUntil[lane] >= s) continue;
    const isHold = rnd() < D.hold && s < totalSteps - 8;
    const durSteps = isHold ? 2 + Math.floor(rnd()*3) : 0;
    notes.push({ time: s*step, lane, dur: durSteps*step });
    if (isHold) busyUntil[lane] = s + durSteps;
    lastNoteStep = s;
    // chord note on strong beats
    if (barPos && rnd() < D.chord){
      const l2 = (lane + (rnd() < 0.5 ? 2 : 4)) % 7;
      if (busyUntil[l2] < s) notes.push({ time: s*step, lane: l2, dur: 0 });
    }
    // 16th ornament
    if (rnd() < D.sixteenth && s + 1 < totalSteps - 2){
      const l3 = Math.max(0, Math.min(6, lane + (rnd() < 0.5 ? -1 : 1)));
      if (busyUntil[l3] < s) notes.push({ time: (s + 0.5)*step, lane: l3, dur: 0 });
    }
  }
  notes.sort((a,b) => a.time - b.time);
  return notes;
}
function buildBuiltinEvents(track, notes){
  const spb = 60 / track.bpm, ev = [];
  for (let b = 0; b < track.beats; b++){
    const t = b * spb, bar = Math.floor(b / 4), chord = track.chords[bar % track.chords.length];
    ev.push({ time:t, kind:"kick" });
    if (b % 4 === 1 || b % 4 === 3) ev.push({ time:t, kind:"snare" });
    ev.push({ time:t + spb/2, kind:"hat", open: b % 4 === 3 });
    ev.push({ time:t, kind:"hat" });
    const bassPat = [0,0,12,0, 0,10,12,0][b % 8];
    ev.push({ time:t, kind:"bass", midi: track.root + chord + bassPat, dur: spb*0.46 });
    ev.push({ time:t + spb/2, kind:"bass", midi: track.root + chord + (b % 2 ? 7 : 0), dur: spb*0.4 });
    if (b % 4 === 0){
      ev.push({ time:t, kind:"pad", dur: spb*4,
        midis:[0,3,7].map(i => track.root + 12 + chord + i) });
    }
  }
  notes.forEach(n => {
    const bar = Math.floor(n.time / spb / 4);
    const chord = track.chords[bar % track.chords.length];
    ev.push({ time:n.time, kind:"lead", midi: track.root + 24 + chord + SCALE[n.lane] });
  });
  ev.sort((a,b) => a.time - b.time);
  return ev;
}

/* ---------------- custom audio analysis ---------------- */
function analyzeBuffer(buffer){
  const sr = buffer.sampleRate, len = buffer.length;
  const mono = new Float32Array(len);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++){
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < len; i++) mono[i] += d[i] / buffer.numberOfChannels;
  }
  // energy envelope at 100 Hz via prefix sums
  const hop = Math.max(1, Math.round(sr / 100));
  const frames = Math.floor(len / hop);
  const prefix = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) prefix[i+1] = prefix[i] + mono[i]*mono[i];
  const energy = new Float32Array(frames), onset = new Float32Array(frames);
  for (let f = 0; f < frames; f++){
    const a = f*hop, b = Math.min(len, a + hop*2);
    energy[f] = Math.sqrt((prefix[b]-prefix[a]) / Math.max(1, b-a));
  }
  for (let f = 0; f < frames; f++){
    const prev = energy[Math.max(0, f-3)];
    onset[f] = Math.max(0, Math.log(energy[f] + 1e-5) - Math.log(prev + 1e-5));
  }
  return { mono, sr, energy, onset, duration: buffer.duration };
}
function estimateBPM(analysis){
  const { onset } = analysis;               // 100 Hz
  const maxF = Math.min(onset.length, 9000); // first 90 s
  let mean = 0; for (let i=0;i<maxF;i++) mean += onset[i]; mean /= maxF;
  let best = { bpm:120, score:-Infinity };
  for (let bpm = 70; bpm <= 190; bpm += 0.5){
    const lag = Math.round(6000 / bpm);      // frames per beat
    let score = 0, n = 0;
    for (let mult = 1; mult <= 4; mult++){
      const L = lag * mult; if (L >= maxF) break;
      let s = 0;
      for (let i = 0; i + L < maxF; i += 2) s += (onset[i]-mean) * (onset[i+L]-mean);
      score += s / mult; n++;
    }
    // gentle preference for the 90–160 range to avoid octave errors
    const prior = 1 - Math.abs(Math.log2(bpm/122)) * 0.22;
    score *= prior;
    if (score > best.score) best = { bpm, score };
  }
  return Math.round(best.bpm * 10) / 10;
}
function bandPowers(mono, sr, t){
  const freqs = [110,220,440,880,1760,3520,7040];
  const N = 1024, start = Math.floor(t * sr);
  return freqs.map(f => {
    const w = 2*Math.PI*f/sr, cw = Math.cos(w), coeff = 2*cw;
    let s0 = 0, s1 = 0, s2 = 0;
    for (let i = 0; i < N; i++){
      const x = (start+i < mono.length ? mono[start+i] : 0) * (0.5 - 0.5*Math.cos(2*Math.PI*i/N));
      s0 = x + coeff*s1 - s2; s2 = s1; s1 = s0;
    }
    return Math.log10(s1*s1 + s2*s2 - coeff*s1*s2 + 1e-9);
  });
}
function buildCustomChart(analysis, bpm, offsetSec, diffKey){
  const D = DIFFS[diffKey];
  const step = 60 / bpm / 2;                       // eighth-note grid
  const { energy, onset, mono, sr, duration: dur } = analysis;
  const cand = [];
  for (let t = offsetSec + step*2; t < dur - 0.4; t += step){
    const f = Math.round(t * 100);
    let score = 0;
    for (let k = -4; k <= 4; k++){
      const idx = f + k;
      if (idx >= 0 && idx < onset.length) score = Math.max(score, onset[idx] * (1 - Math.abs(k)*0.09));
    }
    let sustain = 0, cnt = 0;
    for (let k = 0; k < Math.round(step*200); k += 4){
      const idx = f + k;
      if (idx < energy.length){ sustain += energy[idx]; cnt++; }
    }
    sustain = cnt ? sustain/cnt : 0;
    const beatBoost = (Math.round((t-offsetSec)/step) % 2 === 0) ? 1.12 : 1;
    cand.push({ time:t, score: score*beatBoost + sustain*0.35, sustain });
  }
  const perSec = { easy:1.15, normal:1.95, hard:2.75 }[diffKey];
  const quota = Math.min(cand.length, Math.round(dur * perSec));
  const minGap = diffKey === "easy" ? step*2 : step;
  const picked = [];
  cand.slice().sort((a,b) => b.score - a.score).forEach(c => {
    if (picked.length >= quota) return;
    if (c.score < 0.06) return;
    if (picked.some(p => Math.abs(p.time - c.time) < minGap - 1e-6)) return;
    picked.push(c);
  });
  picked.sort((a,b) => a.time - b.time);
  if (!picked.length) return [];

  // lane from spectral balance, normalized per band so lanes spread out
  const bands = picked.map(c => bandPowers(mono, sr, c.time));
  const medians = [];
  for (let b = 0; b < 7; b++){
    const col = bands.map(r => r[b]).sort((x,y) => x-y);
    medians[b] = col[Math.floor(col.length/2)];
  }
  const rnd = mulberry32(9871 + Math.round(bpm*10) + diffKey.length);
  const sustainMed = picked.map(c => c.sustain).sort((x,y) => x-y)[Math.floor(picked.length/2)] || 0.01;
  const notes = [], busyUntil = new Array(7).fill(-1);
  const laneUse = new Array(7).fill(0);
  let prevLane = 3, runSame = 0;
  picked.forEach((c, i) => {
    let lane = 0, bestV = -Infinity;
    for (let b = 0; b < 7; b++){
      // spectral balance, penalized by overuse so all seven lanes get played
      const v = bands[i][b] - medians[b] + (b === 3 ? 0.12 : 0)
              - (laneUse[b] / Math.max(1, i)) * 1.6
              - (b === prevLane ? 0.18 : 0);
      if (v > bestV){ bestV = v; lane = b; }
    }
    if (lane === prevLane && ++runSame >= 3){ lane = (lane + (rnd() < 0.5 ? 5 : 2)) % 7; runSame = 0; }
    if (busyUntil[lane] > c.time){
      const alt = [1,-1,2,-2,3,-3].map(d => lane+d).find(l => l>=0 && l<7 && busyUntil[l] <= c.time);
      if (alt === undefined) return;
      lane = alt;
    }
    const next = picked[i+1];
    const gapAfter = next ? next.time - c.time : step*4;
    const wantHold = c.sustain > sustainMed * 1.02 && gapAfter >= step*2 && rnd() < D.hold * 2.6;
    const holdDur = wantHold ? Math.min(gapAfter - step*0.5, step*4) : 0;
    laneUse[lane]++;
    notes.push({ time:c.time, lane, dur:holdDur });
    if (holdDur) busyUntil[lane] = c.time + holdDur;
    prevLane = lane;
    // strong downbeat chord on hard
    if (diffKey === "hard" && Math.round((c.time-offsetSec)/step) % 8 === 0 && rnd() < 0.3){
      const l2 = (lane + 3) % 7;
      if (busyUntil[l2] <= c.time) notes.push({ time:c.time, lane:l2, dur:0 });
    }
  });
  notes.sort((a,b) => a.time - b.time);
  return notes;
}

