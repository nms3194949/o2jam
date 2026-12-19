"use strict";
/* ---------------- hit zone visuals: key beams, hit FX, Visual Fidelity Lab ----------------
   All sizes are in skin pixels × layout.scale (= laneAreaW / 198, the
   playfield scale every other skin sprite uses), so FX scale with the
   window exactly like the lanes, notes and keyboard.
     Note_Click: 80×80 frames, CLICK_FRAMES[style] frames per style row
     Long flare: 64×64 frames, 14 frames
   Defaults (size 100% = native sprite size, centred on lane centre ×
   judgement line, 340 ms / 45 ms per frame) are a calibration starting
   point; they have NOT yet been measured against original footage. */
const fxLab = {
  on: false, paused: false, t: 0, last: 0, overlay: true,
  loop: false, loopMs: 700, loopLast: 0, lnMode: false,
  hold: new Array(7).fill(false), sel: 3
};
/* one clock for hit FX: real time in game, a pausable / steppable clock in the lab */
function fxClock(){
  const now = performance.now();
  if (!fxLab.on) return now;
  if (!fxLab.last) fxLab.last = now;
  if (!fxLab.paused) fxLab.t += now - fxLab.last;
  fxLab.last = now;
  return fxLab.t;
}
const FX_DEFAULTS = {
  fxSize: 1, fxPower: 1, clickDurMs: 340, clickOffX: 0, clickOffY: 0,
  lnSize: 1, lnPower: 1, lnFrameMs: 45, lnOffX: 0, lnOffY: 0, beamPower: 1
};
const FX_KEYS = Object.keys(FX_DEFAULTS);
const fxSet = k => (typeof settings[k] === "number" && isFinite(settings[k])) ? settings[k] : FX_DEFAULTS[k];

/* ---------- key beam (foreground layer) ----------
   Geometry follows O2Mania Skin.xml ChannelActive*: white-key beams
   (u425, 28×266) are drawn at native height anchored on the judge line
   (y=479, orgy=265 → 266/480 of the play area); blue and space beams
   (h=480, y=0) cover the full lane. Measured against the old O2Mania
   recording, white beams start ~45–54% down the lane and blue/space keep
   a dark ~RGB16 floor to the top.
   Each beam type is pre-rendered once into an offscreen canvas and given
   a vertical falloff (destination-in, offscreen only) so the faint upper
   floor fades out smoothly instead of hazing the lane; it is then drawn
   once with "lighter" — never stacked. */
const BEAM_FADE = 0.3;                  /* top 30% of each sprite fades in from 0 */
let beamCache = null, beamCacheImg = null;
function beamSprites(){
  if (beamCache && beamCacheImg === skin.main) return beamCache;
  beamCacheImg = skin.main;
  beamCache = CA_SRC.map(src => {
    const c = document.createElement("canvas");
    c.width = src.w; c.height = src.h;
    const x = c.getContext("2d");
    x.drawImage(skin.main, src.u, 1, src.w, src.h, 0, 0, src.w, src.h);
    const gr = x.createLinearGradient(0, 0, 0, src.h);
    gr.addColorStop(0, "rgba(0,0,0,0)");
    gr.addColorStop(BEAM_FADE, "rgba(0,0,0,1)");
    gr.addColorStop(1, "rgba(0,0,0,1)");
    x.globalCompositeOperation = "destination-in";
    x.fillStyle = gr; x.fillRect(0, 0, src.w, src.h);
    return c;
  });
  return beamCache;
}
function drawKeyBeam(beamOn, beamPower){
  if (!(beamPower > 0) || !imgReady(skin.main)) return;
  const { laneX, laneAreaW, judgeY } = layout;
  const spr = beamSprites();
  g.save();
  g.beginPath(); g.rect(laneX, 0, laneAreaW, judgeY); g.clip();     /* never spill onto other UI */
  /* additive: notes and held long notes stay visible under the beam */
  g.globalCompositeOperation = "lighter";
  g.globalAlpha = Math.min(1, beamPower);
  for (let i = 0; i < 7; i++){
    if (!beamOn[i]) continue;
    const t = LANE_TYPE[i], h = judgeY * CA_SRC[t].h / 480;
    g.drawImage(spr[t], laneLeft(i), judgeY - h, laneWidth(i), h);
  }
  g.restore();
}

/* ---------- geometry helpers (shared by the game and the lab overlay) ---------- */
function clickFxRect(lane){
  const k = layout.scale, s = 80 * k * fxSet("fxSize");
  const cx = laneCenter(lane) + fxSet("clickOffX") * k, cy = layout.judgeY + fxSet("clickOffY") * k;
  return { x: cx - s / 2, y: cy - s / 2, s, cx, cy };
}
function longFxRect(lane){
  const k = layout.scale, s = 64 * k * fxSet("lnSize");
  const cx = laneCenter(lane) + fxSet("lnOffX") * k, cy = layout.judgeY + fxSet("lnOffY") * k;
  return { x: cx - s / 2, y: cy - s / 2, s, cx, cy };
}

/* ---------- hit FX: always the top layer of the hit zone ---------- */
function drawHitFx(holdingLanes, fxStyle){
  const now = fxClock();
  if (fxLab.on && state !== "playing" && state !== "paused"){
    holdingLanes = fxLab.lnMode ? fxLab.hold.map((h, i) => h ? i : -1).filter(i => i >= 0) : [];
    if (fxLab.loop && !fxLab.paused && now - fxLab.loopLast >= fxLab.loopMs){
      fxLab.loopLast = now;
      for (let i = 0; i < 7; i++) flares.push({ lane: i, at: now });
    }
  }
  const clickPower = fxSet("fxPower"), lnPower = fxSet("lnPower");
  if (lnPower > 0 && clickPower > 0 && imgReady(skin.longflare) && holdingLanes.length){
    const frame = Math.floor(now / Math.max(10, fxSet("lnFrameMs"))) % 14;
    g.save();
    g.globalCompositeOperation = "lighter";
    for (const lane of holdingLanes){
      const r = longFxRect(lane);
      g.globalAlpha = Math.min(1, lnPower);
      g.drawImage(skin.longflare, frame * 64, 0, 64, 64, r.x, r.y, r.s, r.s);
      if (lnPower > 1){
        g.globalAlpha = (lnPower - 1) * 0.85;
        g.drawImage(skin.longflare, frame * 64, 0, 64, 64, r.x, r.y, r.s, r.s);
      }
    }
    g.restore();
  }
  if (clickPower > 0 && imgReady(skin.click)){
    const dur = Math.max(60, fxSet("clickDurMs"));
    flares = flares.filter(f => now - f.at < dur && now >= f.at - 5);
    const total = CLICK_FRAMES[fxStyle];
    g.save();
    g.globalCompositeOperation = "lighter";
    for (const f of flares){
      const frame = Math.min(total - 1, Math.floor((now - f.at) / dur * total));
      const r = clickFxRect(f.lane);
      g.globalAlpha = Math.min(1, 0.85 * clickPower);
      g.drawImage(skin.click, frame * 80, fxStyle * 80, 80, 80, r.x, r.y, r.s, r.s);
      if (clickPower > 1){
        g.globalAlpha = (clickPower - 1) * 0.85;
        g.drawImage(skin.click, frame * 80, fxStyle * 80, 80, 80, r.x, r.y, r.s, r.s);
      }
    }
    g.restore();
  }
}
function spawnHitFx(lane){ flares.push({ lane, at: fxClock() }); }

/* ---------- lab overlay: bounds, centres, judgement line, coordinates ---------- */
function drawFxLabOverlay(fxStyle){
  const { laneX, laneAreaW, judgeY, kbH } = layout;
  const k = layout.scale, ky = kbH / 120;
  g.save();
  g.lineWidth = 1;
  for (let i = 0; i < 7; i++){
    g.strokeStyle = "rgba(94,231,245,.55)";
    g.strokeRect(laneLeft(i) + .5, 0.5, laneWidth(i) - 1, judgeY - 1);
    g.setLineDash([4, 4]); g.strokeStyle = "rgba(255,255,255,.45)";
    g.beginPath(); g.moveTo(laneCenter(i), 0); g.lineTo(laneCenter(i), judgeY + kbH); g.stroke();
    g.setLineDash([]);
    const s = KEYDOWN_SRC[i];
    g.strokeStyle = i === fxLab.sel ? "#ffd23f" : "rgba(255,210,63,.45)";
    g.strokeRect(laneX + s.x * k, judgeY + 7 * ky, s.w * k, s.h * ky);
    if (i === fxLab.sel){
      const c = clickFxRect(i), l = longFxRect(i);
      g.strokeStyle = "#ff5ad1"; g.strokeRect(c.x, c.y, c.s, c.s);
      g.strokeStyle = "#7dff7a"; g.setLineDash([3, 3]); g.strokeRect(l.x, l.y, l.s, l.s); g.setLineDash([]);
      g.fillStyle = "#ff5ad1"; g.fillRect(c.cx - 2, c.cy - 2, 4, 4);
    }
  }
  g.strokeStyle = "#ffd23f"; g.beginPath(); g.moveTo(laneX, judgeY + .5); g.lineTo(laneX + laneAreaW, judgeY + .5); g.stroke();
  const c = clickFxRect(fxLab.sel), l = longFxRect(fxLab.sel), s = KEYDOWN_SRC[fxLab.sel];
  const lines = [
    "Visual Fidelity Lab　軌道 " + (fxLab.sel + 1) + (fxLab.paused ? "　⏸ 已暫停" : "") + "　FX 時鐘 " + fxLab.t.toFixed(0) + " ms",
    "skin 縮放 k = " + k.toFixed(3) + "（laneAreaW " + laneAreaW.toFixed(1) + " / 198）　判定線 y = " + judgeY.toFixed(1),
    "軌道 x " + laneLeft(fxLab.sel).toFixed(1) + "　寬 " + laneWidth(fxLab.sel).toFixed(1) + "　中心 " + laneCenter(fxLab.sel).toFixed(1),
    "Note_Click 80×80 → " + c.s.toFixed(1) + " px，中心 (" + c.cx.toFixed(1) + ", " + c.cy.toFixed(1) + ")，" + CLICK_FRAMES[fxStyle] + " 格 / " + fxSet("clickDurMs") + " ms",
    "長音光 64×64 → " + l.s.toFixed(1) + " px，中心 (" + l.cx.toFixed(1) + ", " + l.cy.toFixed(1) + ")，" + fxSet("lnFrameMs") + " ms/格",
    "按鍵圖 src(" + s.u + "," + s.v + " " + s.w + "×" + s.h + ") → (" + (laneX + s.x * k).toFixed(1) + ", " + (judgeY + 7 * ky).toFixed(1) + ") " + (s.w * k).toFixed(1) + "×" + (s.h * ky).toFixed(1)
  ];
  g.font = "700 11px ui-monospace, Menlo, Consolas, monospace";
  g.textAlign = "left"; g.textBaseline = "top";
  const bw = Math.max(...lines.map(t => g.measureText(t).width)) + 16;
  g.fillStyle = "rgba(5,15,30,.86)"; g.fillRect(laneX + 6, 6, bw, lines.length * 15 + 10);
  g.fillStyle = "#EDEFF5";
  lines.forEach((t, i) => g.fillText(t, laneX + 14, 11 + i * 15));
  g.restore();
}

/* ---------- lab controls ---------- */
function fxLabOpen(){
  if (state === "playing" || state === "paused"){ showToast("請先結束目前這首再開實驗室"); return; }
  fxLab.on = true; fxLab.paused = false; fxLab.last = 0; fxLab.t = 0; fxLab.hold.fill(false);
  flares = [];
  if (typeof closePanel === "function") closePanel();
  $("panel").classList.remove("open");
  $("menuOverlay").hidden = true;
  $("fxLabPanel").hidden = false;
  syncFxLabUI();
}
function fxLabClose(){
  fxLab.on = false; fxLab.hold.fill(false); flares = [];
  $("fxLabPanel").hidden = true;
  if (typeof refreshMenu === "function") refreshMenu();
  $("menuOverlay").hidden = false;
}
function fxLabTrigger(lanes){
  for (const i of lanes){ spawnHitFx(i); fxLab.sel = i; }
}
function fxLabStep(ms){ fxLab.paused = true; fxLab.t = Math.max(0, fxLab.t + ms); syncFxLabUI(); }
function syncFxLabUI(){
  const set = (id, v, txt) => { const el = $(id); if (el){ el.value = v; const o = $(id + "Val"); if (o) o.textContent = txt; } };
  set("labClickSize", Math.round(fxSet("fxSize") * 100), Math.round(fxSet("fxSize") * 100) + "%");
  set("labClickPower", Math.round(fxSet("fxPower") * 100), Math.round(fxSet("fxPower") * 100) + "%");
  set("labClickDur", fxSet("clickDurMs"), fxSet("clickDurMs") + " ms");
  set("labClickOffX", fxSet("clickOffX"), fxSet("clickOffX") + " px");
  set("labClickOffY", fxSet("clickOffY"), fxSet("clickOffY") + " px");
  set("labLnSize", Math.round(fxSet("lnSize") * 100), Math.round(fxSet("lnSize") * 100) + "%");
  set("labLnPower", Math.round(fxSet("lnPower") * 100), Math.round(fxSet("lnPower") * 100) + "%");
  set("labLnFrame", fxSet("lnFrameMs"), fxSet("lnFrameMs") + " ms");
  set("labLnOffY", fxSet("lnOffY"), fxSet("lnOffY") + " px");
  set("labBeam", Math.round(fxSet("beamPower") * 100), Math.round(fxSet("beamPower") * 100) + "%");
  const b = (id, on, a, z) => { const el = $(id); if (el){ el.textContent = on ? a : z; el.classList.toggle("on", !!on); } };
  b("labPause", fxLab.paused, "▶ 繼續", "⏸ 暫停");
  b("labLoop", fxLab.loop, "🔁 循環中", "🔁 循環");
  b("labLn", fxLab.lnMode, "長音符：開", "長音符：關");
  b("labOverlay", fxLab.overlay, "輔助線：開", "輔助線：關");
}
function fxExportJson(){
  const o = {}; for (const k of FX_KEYS) o[k] = fxSet(k);
  downloadText("o2jam-hitfx-" + new Date().toISOString().slice(0, 10) + ".json",
               JSON.stringify({ schema: "o2jam-hitfx", version: 1, fxStyle: settings.fxStyle, values: o }, null, 2), "application/json");
}
function fxImportJson(file){
  const rd = new FileReader();
  rd.onload = () => {
    try{
      const j = JSON.parse(rd.result), v = j.values || j;
      let n = 0;
      for (const k of FX_KEYS) if (typeof v[k] === "number" && isFinite(v[k])){ settings[k] = v[k]; n++; }
      applySettingsToUI(); syncFxLabUI();
      showToast("已匯入 " + n + " 項打擊區設定");
    }catch(e){ showToast("JSON 格式不正確"); }
  };
  rd.readAsText(file);
}
function fxResetDefaults(){
  for (const k of FX_KEYS) settings[k] = FX_DEFAULTS[k];
  applySettingsToUI(); syncFxLabUI();
}
function initFxLab(){
  const bindRange = (id, key, scale) => {
    const el = $(id); if (!el) return;
    el.addEventListener("input", () => {
      settings[key] = scale ? parseInt(el.value, 10) / scale : parseInt(el.value, 10);
      syncFxLabUI(); applySettingsToUI();
    });
  };
  bindRange("labClickSize", "fxSize", 100); bindRange("labClickPower", "fxPower", 100);
  bindRange("labClickDur", "clickDurMs"); bindRange("labClickOffX", "clickOffX"); bindRange("labClickOffY", "clickOffY");
  bindRange("labLnSize", "lnSize", 100); bindRange("labLnPower", "lnPower", 100);
  bindRange("labLnFrame", "lnFrameMs"); bindRange("labLnOffY", "lnOffY"); bindRange("labBeam", "beamPower", 100);
  $("fxLabPanel").addEventListener("click", e => {
    const b = e.target.closest("button[data-lab]"); if (!b) return;
    const a = b.dataset.lab;
    if (/^k\d$/.test(a)) fxLabTrigger([+a.slice(1)]);
    else if (a === "all") fxLabTrigger([0, 1, 2, 3, 4, 5, 6]);
    else if (a === "chord") fxLabTrigger([0, 3, 6]);
    else if (a === "pause"){ fxLab.paused = !fxLab.paused; fxLab.last = 0; }
    else if (a === "prev") fxLabStep(-1000 / 60);
    else if (a === "next") fxLabStep(1000 / 60);
    else if (a === "loop"){ fxLab.loop = !fxLab.loop; fxLab.loopLast = 0; }
    else if (a === "ln"){ fxLab.lnMode = !fxLab.lnMode; }
    else if (a === "overlay") fxLab.overlay = !fxLab.overlay;
    else if (a === "export") fxExportJson();
    else if (a === "import") $("labImportFile").click();
    else if (a === "reset") fxResetDefaults();
    else if (a === "close"){ fxLabClose(); return; }
    syncFxLabUI(); b.blur();
  });
  $("labImportFile").addEventListener("change", e => { if (e.target.files[0]) fxImportJson(e.target.files[0]); e.target.value = ""; });
}
