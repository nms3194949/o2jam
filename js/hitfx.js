"use strict";
/* ---------------- hit zone visuals: key beams and hit FX ----------------
   All sizes are in skin pixels × layout.scale (= laneAreaW / 198, the
   playfield scale every other skin sprite uses), so FX scale with the
   window exactly like the lanes, notes and keyboard.
     Note_Click: atlas rows = Note_Click{N}_1, frames stored at 128 px
       (half of the original 256×256), CLICK_FRAMES[style] per row
     Long flare: longflare0–13 at their native 128×128
   Geometry and timing come from O2Mania Skin.xml (Flare_N and FlareLongN):
     Flare      256×256 skin px, origin (128,128) at x=FLARE_X[lane],
                y=480 (judge line +1), Draw_ColorAdd, 33.3 ms per frame
     FlareLong  128×128, origin (69,53) at x=FLARE_X[lane], y=510
                (judge line +31), Draw_ColorAdd, 33.3 ms per frame, loops */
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
function drawKeyBeam(beamOn){
  if (!imgReady(skin.main)) return;
  const { laneX, laneAreaW, judgeY } = layout;
  const spr = beamSprites();
  g.save();
  g.beginPath(); g.rect(laneX, 0, laneAreaW, judgeY); g.clip();     /* never spill onto other UI */
  /* additive: notes and held long notes stay visible under the beam */
  g.globalCompositeOperation = "lighter";
  g.globalAlpha = 1;
  for (let i = 0; i < 7; i++){
    if (!beamOn[i]) continue;
    const t = LANE_TYPE[i], h = judgeY * CA_SRC[t].h / 480;
    g.drawImage(spr[t], laneLeft(i), judgeY - h, laneWidth(i), h);
  }
  g.restore();
}

/* ---------- geometry helpers ---------- */
const FLARE_X = [18, 44, 69, 99, 129, 154, 179];   /* Skin.xml Flare*_0 / FlareLong* x */
const CLICK_PX = 128, LONG_PX = 128, FX_FRAME_MS = 33.3;
function clickFxRect(lane){
  const k = layout.scale, s = 256 * k;
  const cx = layout.laneX + FLARE_X[lane] * k, cy = layout.judgeY + 1 * k;
  return { x: cx - s / 2, y: cy - s / 2, s, cx, cy };
}
function longFxRect(lane){
  const k = layout.scale, s = 128 * k;
  const x = layout.laneX + (FLARE_X[lane] - 69) * k, y = layout.judgeY + (31 - 53) * k;
  return { x, y, s, cx: x + 64 * k, cy: y + 64 * k };
}

/* ---------- hit FX: always the top layer of the hit zone ---------- */
function drawHitFx(holdingLanes, fxStyle){
  const now = performance.now();
  const { laneX, laneAreaW } = layout;
  g.save();
  /* original screen ends at the keyboard's bottom edge (Panel keyboard
     y=600): FX may spill over the keys, never past them or the lane panel */
  g.beginPath(); g.rect(laneX, 0, laneAreaW, layout.judgeY + layout.kbH); g.clip();
  g.globalCompositeOperation = "lighter";
  g.globalAlpha = 1;
  if (imgReady(skin.longflare) && holdingLanes.length){
    const frame = Math.floor(now / FX_FRAME_MS) % 14;
    for (const lane of holdingLanes){
      const r = longFxRect(lane);
      g.drawImage(skin.longflare, frame * LONG_PX, 0, LONG_PX, LONG_PX, r.x, r.y, r.s, r.s);
    }
  }
  if (imgReady(skin.click)){
    const total = CLICK_FRAMES[fxStyle], dur = total * FX_FRAME_MS;
    flares = flares.filter(f => now - f.at < dur && now >= f.at - 5);
    for (const f of flares){
      const frame = Math.min(total - 1, Math.max(0, Math.floor((now - f.at) / FX_FRAME_MS)));
      const r = clickFxRect(f.lane);
      g.drawImage(skin.click, frame * CLICK_PX, fxStyle * CLICK_PX, CLICK_PX, CLICK_PX, r.x, r.y, r.s, r.s);
    }
  }
  g.restore();
}
function spawnHitFx(lane){ flares.push({ lane, at: performance.now() }); }
