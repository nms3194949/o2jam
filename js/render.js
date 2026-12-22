"use strict";
/* ---------------- rendering (original skin layout) ---------------- */
function resize(){
  const r = stageWrap.getBoundingClientRect();
  const MAX_PIXELS = 2400000; /* per-frame fill cost scales with backing pixels */
  const dpr = Math.min(2, window.devicePixelRatio || 1,
    Math.sqrt(MAX_PIXELS / Math.max(1, r.width * r.height)));
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  layout.wCss = r.width; layout.h = r.height;
  layout.kbH = Math.max(88, Math.min(176, r.height * 0.185));
  layout.judgeY = r.height - layout.kbH;
  /* original: lane panel ~24.5% of window width; phones widen it for touch */
  if (r.width >= 1100) layout.laneAreaW = r.width * 0.245;
  else if (r.width >= 760) layout.laneAreaW = r.width * (0.245 + (1100 - r.width) / 340 * 0.10);
  else layout.laneAreaW = Math.min(r.width * 0.76, 430);
  layout.laneX = 2;
  layout.scale = layout.laneAreaW / 198;
  /* Horizontal bounds, all in lane scale k (Skin.xml Panel): lanes 0–198,
     right lane frame 198–204, keyboard panel 0–204 (its 6-px rim is the
     frame's foot), LIFE / pill column starts at x=204. Everything to the
     right (life column, dashboard, recording overlay) keys off panelR so
     the keyboard, JAM bar and score can never overlap the life bar. */
  layout.panelR = layout.laneX + 204 * layout.scale;
  layout.lifeX = layout.panelR;
  layout.lifeW = Math.max(22, Math.min(74, layout.laneAreaW * 0.21));
}
window.addEventListener("resize", resize);
const laneLeft = i => layout.laneX + LANE_X[i] * layout.scale;
const laneWidth = i => LANE_W[i] * layout.scale;
const laneCenter = i => laneLeft(i) + laneWidth(i) / 2;

function drawCover(img, x, y, w, h){
  if (!imgReady(img)) return;
  const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / s, sh = h / s;
  g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}
function drawScoreDigits(value, cx, cy, digitH){
  if (!imgReady(skin.font)) return;
  const str = String(Math.max(0, Math.floor(value)));
  const dw = digitH * 27 / 21;
  let x = cx - str.length * dw / 2;
  for (const ch of str){
    const d = ch.charCodeAt(0) - 48;
    g.drawImage(skin.font, 121 + 27 * (d % 5), 59 + 22 * Math.floor(d / 5), 27, 21,
                x, cy - digitH / 2, dw, digitH);
    x += dw;
  }
}
function draw(now){
  const { wCss: W, h: H, laneX, laneAreaW, judgeY, kbH, lifeX, lifeW } = layout;
  const style = settings.bgStyle;
  /* FX style (judge word / combo digits / Note_Click) is its own original
     skin set, independent of the background; -1 follows the background.
     The click/judge/combo atlases hold all 12 styles as rows. */
  const fxStyle = settings.fxStyle >= 0 ? settings.fxStyle : style;
  g.clearRect(0, 0, W, H);

  /* background: song BGA/cover when enabled, else 12 original styles */
  const tBg = (state === "playing" || state === "paused" || state === "finished")
    ? songTime() : -1;
  if (state === "playing") syncBga(tBg);
  const drewBga = drawBgaBackground(W, H, tBg);
  if (!drewBga){
    /* skin background: one whole picture, never tiled or mirrored */
    drawSkinBg(style, W, H);
  }

  const t = (state === "playing" || state === "paused") ? songTime() : -1;
  /* look-ahead (time a note is visible before the judge line) is fixed per
     speed and independent of the window's height. Calibrated against the
     old O2Mania recording of the same song: 1596 px field at 2710 px/s =
     589 ms visible; the remake showed 486 ms with 1.65/speed, so the
     constant is 1.65 × 589 / 486 ≈ 2.0. Judgement and audio are untouched. */
  const approach = LOOKAHEAD_S / settings.speed * playRate;   /* 段落練習: notes keep their speed on screen, only their spacing grows */
  const pxPerSec = judgeY / approach;
  const ts = t > -1 ? scrollOf(t) : t;           /* scroll position now (變速) */

  /* lane bed */
  const bed = g.createLinearGradient(0, 0, 0, judgeY);
  bed.addColorStop(0, "#05070a");
  bed.addColorStop(0.85, "#000000");
  bed.addColorStop(1, "#000000");
  g.fillStyle = bed;
  g.fillRect(laneX, 0, laneAreaW, judgeY);
  if (imgReady(skin.main)){
    g.drawImage(skin.main, 199, 1, 3, 160, laneX - 3, 0, 3, judgeY);
    const fw = layout.panelR - (laneX + laneAreaW);   /* = 6·k, fills up to the life column */
    /* top piece without the pill-slot ends baked into it (V07) */
    g.drawImage(laneFrameTopClean(), 0, 0, 9, 250, laneX + laneAreaW, 0, fw, judgeY * 0.52);
    g.drawImage(skin.main, 213, 1, 9, 230, laneX + laneAreaW, judgeY * 0.52, fw, judgeY * 0.48);
  }

  /* Key beams (channel-active): pressing a lane lights the whole lane
     with the original gradient sprite — white lanes yellow-green, blue
     lanes purple, space lane orange, brightest at the judgement line
     fading up. The original draws it at full strength, so 100% here is
     alpha 1 (the old 0.42 read far dimmer than the original video).
     Manual keys/touch light it while held; autoplay flashes it per hit
     and keeps it lit through holds. */
  const beamOn = new Array(7).fill(false);
  for (let i = 0; i < 7; i++)
    beamOn[i] = laneDown[i] || now < autoBeamUntil[i];
  if (settings.autoPlay && (state === "playing" || state === "paused"))
    for (const n of noteHoldList()){ perfScan.draw++; if (n.state === "holding") beamOn[n.lane] = true; }

  /* beat / measure lines (original track bar) */
  if (t > -1 && imgReady(skin.main) && !beatTest){
    const beats = chartData && chartData.beatTimes && chartData.beatTimes.length
      ? chartData.beatTimes : null;
    const drawLine = (bt, accent) => {
      const y = judgeY - (scrollOf(bt) - ts) * pxPerSec;
      if (y < 0 || y > judgeY) return;
      g.globalAlpha = accent ? 0.50 : 0.18;
      g.drawImage(skin.main, 225, accent ? 134 : 138, 188, 3, laneX, y - 1.5, laneAreaW, 3);
      g.globalAlpha = 1;
    };
    if (beats){
      for (const b of beats){
        if (b.time < t - 0.1) continue;
        if (b.time - t > approach + 0.2) break;
        drawLine(b.time, b.accent);
      }
    } else {
      const ae = activeEntry(), bpm = ae && ae.bpm > 0 ? ae.bpm : 120, spb = 60 / bpm;   /* the song being played, not the list selection */
      for (let b = Math.floor(t / spb); b < Math.floor(t / spb) + 14; b++)
        drawLine(b * spb, b % 4 === 0);
    }
  }

  /* Check bar + judgement line. The original skin sprite's gradient is
     near-black for most of its height, so at 60% alpha the judgement
     area read far darker than the original game. Draw the gradient
     explicitly at the original's measured brightness instead: about
     RGB(133,4,32) at the judgement line, RGB(47,5,17) a little above
     it, fading smoothly up to black over a thin band (~7.5% of the
     lane height). It stays under the notes (drawn next) and is
     translucent, so notes approaching the line remain clear. */
  {
    const checkH = judgeY * 0.075;
    const grad = g.createLinearGradient(0, judgeY - checkH, 0, judgeY);
    const stops = [
      [0.00,   0, 0,  0, 0.00],
      [0.35,  20, 2,  8, 0.35],
      [0.65,  55, 5, 20, 0.85],
      [0.85, 110, 5, 28, 0.92],
      [1.00, 145, 5, 35, 0.92]
    ];
    for (const [pos, r, gg, b, a] of stops)
      grad.addColorStop(pos, "rgba(" + r + "," + gg + "," + b + "," + a + ")");
    g.fillStyle = grad;
    g.fillRect(laneX, judgeY - checkH, laneAreaW, checkH);
  }
  if (imgReady(skin.main))
    g.drawImage(skin.main, 225, 134, 188, 3, laneX, judgeY - 1.5, laneAreaW, 3);

  /* notes (original sprites, square / round) */
  const noteFrame = Math.floor(now / 110) % 3;
  /* Hidden / Sudden / Dark: visibility by height (0 = top, 1 = judge line) */
  const ringVis = (state === "playing" || state === "paused") ? settings.ringVis : "none";
  const visAt = y => {
    const f = y / Math.max(1, judgeY);
    if (ringVis === "hidden") return f < 0.42 ? 1 : f > 0.66 ? 0 : 1 - (f - 0.42) / 0.24;
    if (ringVis === "sudden") return f < 0.34 ? 0 : f > 0.56 ? 1 : (f - 0.34) / 0.22;
    if (ringVis === "dark")   return f > 0.86 ? 1 : f > 0.74 ? 0.14 + 0.86 * (f - 0.74) / 0.12 : 0.14;
    return 1;
  };
  const drawNote = (lane, y, alpha) => {
    if (!imgReady(skin.main)) return;
    alpha = (alpha == null ? 1 : alpha) * visAt(y);
    if (alpha <= 0.01) return;
    const src = NOTE_SRC[LANE_TYPE[lane]];
    const v = (settings.noteStyle === 1 ? 171 : 142) + noteFrame * 8;
    const w = laneWidth(lane) * 0.98, h = Math.max(7, w * 0.17);
    g.globalAlpha = alpha == null ? 1 : alpha;
    g.drawImage(skin.main, src.u, v, src.w, 7, laneCenter(lane) - w / 2, y - h / 2, w, h);
    g.globalAlpha = 1;
  };
  const holdingLanes = [];
  /* Layer order follows O2Mania Skin.xml: Note → ChannelActive (beam) →
     LongNote → Flare. Tap notes are drawn first, then the key beams, then
     long notes (body, tail, head) on top, so a held body is never
     brightened by the additive beam. */
  const lnDraws = [];
  if ((state === "playing" || state === "paused") && !beatTest){
    /* T01: start at the first note that can still show, stop at the first
       one above the top of the screen when scroll positions only grow with
       the chart order (then every later note is higher still); notes held
       past that point are still drawn, in chart order */
    const noteVis = n => {
      if (n.state === "done") return 0;
      const headY = judgeY - ((n.sp ?? n.time) - ts) * pxPerSec;
      const tailY = n.dur ? judgeY - ((n.sq ?? n.time + n.dur) - ts) * pxPerSec : headY;
      if (n.state !== "holding" && (headY < -50 || tailY > judgeY + 30)) return headY < -50 ? -1 : 0;
      if (n.state === "holding") holdingLanes.push(n.lane);
      if (n.dur > 0){ lnDraws.push(n, headY, tailY); return 1; }
      if (headY > -30 && headY < judgeY + 24) drawNote(n.lane, headY, 1);
      return 1;
    };
    const stopAbove = noteIndexFor().spMono && pxPerSec > 0;
    let i = noteDrawStart(ts, judgeY, pxPerSec);
    for (; i < chart.length; i++){
      perfScan.draw++;
      if (noteVis(chart[i]) < 0 && stopAbove){ i++; break; }
    }
    if (i < chart.length)
      for (const n of noteHoldList()) if (n._i >= i){ perfScan.draw++; noteVis(n); }
  } else if (!beatTest){
    const et = (now - idleT0) / 1000;
    for (let i = 0; i < 7; i++){
      const speed = 0.14 + (i % 3) * 0.045;
      const yy = ((et * speed + i * 0.37) % 1.12) * judgeY;
      drawNote(i, yy, 0.55);
    }
  }

  /* key beams: above tap notes, the red check zone and the judgement line;
     below long notes, the keyboard, judgement sprites and hit FX */
  drawKeyBeam(beamOn);

  /* long notes: Skin.xml LongNote Part1 = rows 1–5 of the head frame
     stretched over the body (FullUV), drawn opaque at the lane's full
     note width; round style uses its 1-px row with alpha test, i.e.
     opaque wherever the sprite is. A missed / released long note keeps
     falling exactly like a live one (original behaviour). */
  for (let i = 0; i < lnDraws.length; i += 3){
    const n = lnDraws[i], headY = lnDraws[i + 1], tailY = lnDraws[i + 2];
    const top = Math.max(0, tailY);
    const bot = n.state === "holding" ? judgeY : Math.min(headY, judgeY + 24);
    if (bot > top && imgReady(skin.main)){
      const w = laneWidth(n.lane) * 0.98, bx = laneCenter(n.lane) - w / 2;
      const src = NOTE_SRC[LANE_TYPE[n.lane]];
      const round = settings.noteStyle === 1;
      const v = (round ? 174 : 143) + noteFrame * 8, vh = round ? 1 : 5;
      const body = (y0, y1, k) => {
        g.globalAlpha = k;
        g.drawImage(skin.main, src.u, v, src.w, vh, bx, y0, w, y1 - y0);
        if (round) g.drawImage(skin.main, src.u, v, src.w, vh, bx, y0, w, y1 - y0);
      };
      if (ringVis === "none") body(top, bot, 1);
      else {
        /* Hidden/Sudden/Dark: body faded slice by slice like the heads */
        const step = Math.max(6, judgeY / 40);
        for (let y0 = top; y0 < bot; y0 += step){
          const y1 = Math.min(bot, y0 + step + 0.5);
          const k = visAt((y0 + y1) / 2);
          if (k > 0.01) body(y0, y1, k);
        }
      }
      g.globalAlpha = 1;
    }
    if (tailY > -20 && tailY < judgeY) drawNote(n.lane, tailY, 1);
    if (n.state === "holding") drawNote(n.lane, judgeY);
    else if (headY > -30 && headY < judgeY + 24) drawNote(n.lane, headY, 1);
  }

  /* combo + judgement sprites (hidden during 節拍測試: autoplay judges itself) */
  if (stats && (state === "playing" || state === "paused") && !beatTest){
    const cx = laneX + laneAreaW / 2;
    if (stats.combo >= 2 && imgReady(skin.combo)){
      /* original: digits only, height ~24% of lane width, centred mid-panel */
      const str = String(stats.combo);
      let dh = laneAreaW * 0.38; /* glyph is ~55% of cell height */
      let dw = dh * 0.58;
      if (str.length * dw > laneAreaW * 0.88){ const k = laneAreaW * 0.88 / (str.length * dw); dh *= k; dw *= k; }
      let x = cx - str.length * dw / 2;
      const cy = judgeY * 0.47;
      g.globalCompositeOperation = "lighter";
      for (const ch of str){
        g.drawImage(skin.combo, (ch.charCodeAt(0) - 48) * 26, fxStyle * 64, 26, 64,
                    x, cy - dh / 2, dw, dh);
        x += dw;
      }
      g.globalCompositeOperation = "source-over";
    }
    const age = now - judgeFx.at;
    if (judgeFx.kind && age < 520 && imgReady(skin.judge)){
      const row = { COOL:0, GOOD:1, BAD:2, MISS:3 }[judgeFx.kind];
      const pop = age < 90 ? 0.86 + age / 90 * 0.18 : 1.04 - Math.min(1, (age - 90) / 160) * 0.04;
      const w = laneAreaW * 0.68 * pop, h = w * 48 / 128;
      g.globalAlpha = age > 380 ? 1 - (age - 380) / 140 : 1;
      g.globalCompositeOperation = "lighter";
      g.drawImage(skin.judge, row * 128, fxStyle * 48, 128, 48, cx - w / 2, judgeY * 0.65 - h / 2, w, h);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
    }
    if (outFx && now - outFx.at < 700 && settings.timingDisp !== "off")
      drawOutOfWindow(cx, judgeY * 0.65 + laneAreaW * 0.68 * 0.42, laneAreaW, outFx, now - outFx.at);
    if (judgeFx.kind && judgeFx.dt != null && age < 520) drawFastSlow(cx, judgeY * 0.65 + laneAreaW * 0.68 * 0.25, laneAreaW, judgeFx, age);
    if (settings.errorBar !== false && stats.errs && (state === "playing" || state === "paused"))
      drawErrorBar(cx, judgeY - Math.max(10, kbH * 0.07), laneAreaW * 0.62, stats, now);
    if (stats.jamCount > 0) drawJamCounter(cx, judgeY * 0.30, laneAreaW, stats.jamCount, now - stats.jamAt);
  }

  /* LIFE module (V07): one layout for shell, pill sockets, LIFE label and
     LED groove. The vector shell is cached (rebuilt on resize / DPR change
     only); pills and the V06 LifeBar frames are drawn on top each frame. */
  const lm = lifeModuleLayout();
  drawLifeShell(lm);
  if (stats && (state === "playing" || state === "paused" || state === "finished"))
    drawPills(lm, stats, now);
  const life = Math.max(0, Math.min(100, stats ? stats.life : 100));
  if (imgReady(skin.main)){
    /* same rect as before V07: src x 39–47 × y 36–336 of the 27×345 main2
       LIFE piece, segment top judgeY·0.36 */
    const m = lm.lifeMeterRect;
    const frac = Math.max(0, Math.min(1, life / 100));
    drawLifeMeter(m.x, m.y, m.w, m.h, frac, now, life < 30);
  }

  /* keyboard panel (original art) + JAM + score */
  if (imgReady(skin.main)){
    /* The panel sprite is 204 px wide but its keys sit at the SAME x as the
       198-px playfield lanes (keys at 5/34/55/84/115/144/165 vs lanes at
       5/33/55/83/115/143/165): it is the playfield plus a 6 px right rim.
       It used to be squeezed into laneAreaW (204 → 198) while the key-down
       sprites used /198, so a pressed key jumped right by up to ~5 px.
       Both now use the lane scale k; the rim overhangs by 6·k. Key-down
       sprite positions (x, y=7) were verified by overlaying each sprite on
       the panel art (exact fit at y = 7). */
    const k = layout.scale, ky = kbH / 120;
    g.drawImage(skin.main, 208, 366, 204, 120, laneX, judgeY, 204 * k, kbH);
    for (let i = 0; i < 7; i++){
      if (!beamOn[i]) continue;
      const s = KEYDOWN_SRC[i];
      g.drawImage(skin.main, s.u, s.v, s.w, s.h,
                  laneX + s.x * k, judgeY + 7 * ky, s.w * k, s.h * ky);
    }
    const jamFrac = Math.max(0, Math.min(1, stats ? stats.jam / 100 : 0));
    drawJamBar(laneX + 6 * k, judgeY + 56 * ky,
               191 * k, 12 * ky, jamFrac,
               !!stats && now - stats.jamAt < 450, now);
    /* Traditional label (baked-in simplified text removed from the sprite).
       On phones the full-width dashboard strip covers this score row, so
       skip it there instead of letting it ghost through the panel. */
    if (W >= 760){
      g.fillStyle = "#bdeaff";
      g.font = "900 " + Math.max(10, kbH * 0.10) + "px 'Noto Sans TC', sans-serif";
      g.textAlign = "left"; g.textBaseline = "middle";
      g.fillText("總分", laneX + 16 * layout.scale, judgeY + 97 / 120 * kbH);
      /* digits stay between the label and the accuracy %: sized for at
         least 6 digits so they do not change size while the score grows */
      const lblR = laneX + 16 * layout.scale + g.measureText("總分").width + 6;
      g.font = "800 " + Math.max(10, kbH * 0.09) + "px 'Noto Sans TC', sans-serif";
      const accL = laneX + laneAreaW - 8 - g.measureText("100.00%").width - 6;
      const score = stats ? stats.score : 0;
      const nDig = Math.max(6, String(Math.floor(score)).length);
      const dh = Math.min(kbH * 0.20, (accL - lblR) / nDig * 21 / 27);
      const half = nDig * dh * 27 / 21 / 2;
      drawScoreDigits(score, Math.max(lblR + half, Math.min(accL - half, laneX + laneAreaW / 2)),
                      judgeY + 97 / 120 * kbH, dh);
    }
    /* key labels on the piano keys */
    g.textAlign = "center";
    g.font = "900 " + Math.max(9, kbH * 0.085) + "px 'Noto Sans TC', sans-serif";
    g.textBaseline = "middle";
    for (let i = 0; i < 7; i++){
      g.fillStyle = LANE_TYPE[i] === 0 ? "rgba(10,60,90,.75)" : "rgba(255,255,255,.92)";
      /* centre each label on its own key sprite (same 198-unit space the
         key-down sprites are drawn in), in the lower part of the key */
      const s = KEYDOWN_SRC[i];
      const kx = laneX + (s.x + s.w / 2) * layout.scale;
      const ky = judgeY + (7 + s.h * 0.72) / 120 * kbH;
      const label = keyLabel(settings.keys[i]);
      const maxW = s.w / 198 * laneAreaW * 0.92;
      const tw = g.measureText(label).width;
      if (tw > maxW){
        g.save(); g.translate(kx, ky); g.scale(maxW / tw, 1);
        g.fillText(label, 0, 0); g.restore();
      } else g.fillText(label, kx, ky);
    }
    if (W >= 760){
      const acc = stats && stats.judged ? stats.weight / stats.judged * 100 : 100;
      g.fillStyle = "#dff4ff";
      g.font = "800 " + Math.max(10, kbH * 0.09) + "px 'Noto Sans TC', sans-serif";
      g.textAlign = "right";
      g.fillText(acc.toFixed(2) + "%", laneX + laneAreaW - 8, judgeY + 97 / 120 * kbH);
    }
  }

  /* bottom dashboard (original silver-blue instrument panel):
     time / TITLE / MAX COMBO / judgement counts.
     Phones: the lane takes most of the width, so the dashboard becomes a
     full-width bottom strip instead of squeezing right of the LIFE column.
     The EXIT button is DOM (right:10px, 104px wide / 78px on phones);
     reserve its whole footprint plus a gap so the panel never slides
     underneath it, and size the count columns for 4 tabular digits. */
  const narrow = W < 760;
  /* U03: the dashboard starts right of the V07 LIFE shell (one layout) */
  const barX = narrow ? 4 : lm.shellBounds.x + lm.shellBounds.w + 2;
  const barW = W - barX - (narrow ? 4 : 0);
  if (barW > 170){
    const barH = narrow ? 66 : Math.max(64, Math.min(kbH * 0.86, 132)), barY = H - barH;
    if (!narrow && imgReady(skin.main2)){
      const leftW = barW * 283 / 596;
      g.drawImage(skin.main2, 73, 1, 283, 91, barX, barY, leftW, barH);
      g.drawImage(skin.main2, 73, 93, 313, 91, barX + leftW, barY, barW - leftW, barH);
    }
    const exitReserve = narrow ? 92 : 122;
    const px = barX + (narrow ? 2 : 16);
    const pw = Math.max(120, barW - (px - barX) - exitReserve);
    const py = barY + barH * 0.10, ph = barH * 0.82;
    const grad = g.createLinearGradient(0, py, 0, py + ph);
    /* opaque on phones: the strip sits over the keyboard art and nothing
       underneath may show through behind the count digits */
    const ga = 1;   /* U03: opaque everywhere, no old TITLE art showing through */
    grad.addColorStop(0, "rgba(23,116,168," + ga + ")");
    grad.addColorStop(0.55, "rgba(8,64,104," + ga + ")");
    grad.addColorStop(1, "rgba(4,40,70," + ga + ")");
    g.fillStyle = grad;
    g.strokeStyle = "rgba(226,240,250,0.9)"; g.lineWidth = 1.5;
    g.beginPath();
    if (g.roundRect) g.roundRect(px, py, pw, ph, 12); else g.rect(px, py, pw, ph);
    g.fill(); g.stroke();
    g.textBaseline = "middle";
    /* Column layout: [time][TITLE][counts]. The counts block is
       measured first with a 4-digit sample in a monospace (tabular) font,
       so COOL/GOOD/BAD/MISS/MAX COMBO keep their width as numbers grow
       to 3–4 digits; the title takes whatever is left and truncates.
       If the panel is too narrow for all three, the count font shrinks
       (never the reserved digit width) and the title drops out first.
       Half-width desktop windows (compact): the time column is folded into
       the progress row and the counts use a smaller font, so the song
       title gets that room. */
    const mono = "ui-monospace, Menlo, Consolas, 'Noto Sans TC', monospace";
    const sans = "'Noto Sans TC', sans-serif";
    const fitFs = (text, maxW, base, family) => {
      let fs = base;
      g.font = "900 " + fs + "px " + family;
      const w = g.measureText(text).width;
      if (w > maxW) fs = Math.max(9, fs * maxW / w);
      g.font = "900 " + fs + "px " + family;
      return fs;
    };
    const pad = Math.max(8, Math.min(16, pw * 0.02));
    const compact = !narrow && pw < 640;
    const timeW = compact ? 0 : pw < 420 ? 42 : 62;
    const colGap = Math.max(10, pw * 0.02);
    const countSample = Math.max(8888, stats ? Math.max(stats.cool, stats.good, stats.bad, stats.miss) : 0);
    const maxSample = Math.max(8888, stats ? stats.maxCombo : 0);
    let countFs = Math.min(ph * (compact ? 0.18 : 0.23), 22);
    g.font = "900 " + countFs + "px " + mono;
    let countsW = (g.measureText("GOOD " + countSample).width + 6) * 2 + colGap;
    const availCounts = pw - pad * 2 - timeW - colGap * 2 - (narrow ? 0 : 120);
    if (countsW > availCounts){
      countFs = Math.max(10, countFs * availCounts / countsW);
      countsW = availCounts;
      g.font = "900 " + countFs + "px " + mono;
      const colW0 = (countsW - colGap) / 2;
      const need = g.measureText("GOOD " + countSample).width + 4;
      if (need > colW0) countFs = Math.max(9, countFs * colW0 / need);
    }
    const colW = (countsW - colGap) / 2;
    const countsX = px + pw - pad - countsW;
    const titleX = px + pad + (compact ? 0 : timeW + colGap);
    const titleW = countsX - colGap - titleX;
    /* time played (left column) */
    const fmtTime = sec => {
      sec = Math.max(0, Math.floor(sec));
      return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
    };
    const elapsed = (state === "playing" || state === "paused") ? Math.max(0, t) : 0;
    /* speed is no longer shown here (the speed dropdown at the top right
       is the one place for it); the left column is the time played */
    if (!compact){
      g.textAlign = "center";
      g.fillStyle = "#ffffff";
      fitFs(fmtTime(elapsed), timeW, Math.max(12, ph * 0.34), mono);
      g.fillText(fmtTime(elapsed), px + pad + timeW / 2, py + ph * 0.52);
    }
    /* TITLE + song title (centre, only when it fits without crowding counts) */
    if (titleW >= 56){
      g.textAlign = "left";
      g.fillStyle = "#bdeaff";
      g.font = "900 " + Math.max(9, ph * 0.17) + "px " + sans;
      /* compact: the time played takes the place of the TITLE label */
      const rowLbl = compact ? fmtTime(elapsed) : "TITLE";
      if (compact){ g.fillStyle = "#ffffff"; g.font = "900 " + Math.max(9, ph * 0.18) + "px " + mono; }
      g.fillText(rowLbl, titleX, py + ph * 0.20);
      /* song progress beside the title (like the original's countdown box):
         thin bar + time left. Replaces the old strip along the top edge. */
      if ((state === "playing" || state === "paused") && duration > 0){
        const lblW = g.measureText(compact ? "00:00" : "TITLE").width + 8;
        /* U03: say it is the time LEFT (the left column is time played) */
        const leftTxt = "剩 " + fmtTime(Math.max(0, duration - Math.max(0, t)));
        g.font = "900 " + Math.max(9, ph * 0.18) + "px " + mono;
        const remW = g.measureText("剩 00:00").width;
        const barX = titleX + lblW, barW = titleW - lblW - remW - 6;
        if (barW >= 24){
          const frac = Math.max(0, Math.min(1, t / duration));
          const barH = Math.max(3, ph * 0.07), barY = py + ph * 0.20 - barH / 2;
          g.fillStyle = "rgba(190,234,255,.22)";
          g.fillRect(barX, barY, barW, barH);
          const gr = g.createLinearGradient(barX, 0, barX + barW, 0);
          gr.addColorStop(0, "#35c4e8"); gr.addColorStop(1, "#f2c53d");
          g.fillStyle = gr;
          g.fillRect(barX, barY, barW * frac, barH);
          g.textAlign = "right"; g.fillStyle = "#8fe9ff";
          g.fillText(leftTxt, titleX + titleW, py + ph * 0.20);
          g.textAlign = "left";
        }
      }
      g.fillStyle = "#ffffff";
      /* U03: during a run (and on its result) show the song being played,
         not whatever is highlighted in the list */
      const inRunHud = state === "playing" || state === "paused" || state === "finished";
      const hudEntry = inRunHud && playEntry ? playEntry : selEntry();
      const hudChart = inRunHud && playEntry ? chartData : selChart();
      const ft = hudTitleFit(hudEntry ? songDisplayTitle(hudEntry) : "", titleW, ph, sans);
      g.font = "900 " + ft.fs + "px " + sans;
      ft.lines.forEach((ln, i) => g.fillText(ln, titleX,
        py + ph * 0.52 + (i - (ft.lines.length - 1) / 2) * ft.fs * 1.12));
      g.fillStyle = "#bdeaff";
      g.font = "800 " + Math.max(9, ph * 0.19) + "px " + sans;
      /* U02: AUTO PLAY (current state) and 不計分 (this run already used
         autoplay) are separate, amber, and never truncated away first */
      const subY = py + ph * 0.82, subMax = titleX + titleW;
      let subX = titleX;
      const subPiece = (txt, color) => {
        if (!txt || subX >= subMax - 4) return;
        g.fillStyle = color;
        let s2 = txt;
        while (s2.length > 2 && subX + g.measureText(s2).width > subMax) s2 = s2.slice(0, -1);
        g.fillText(s2, subX, subY);
        subX += g.measureText(s2).width;
      };
      const autoTag = settings.autoPlay ? "AUTO PLAY"
        : autoRunExcluded() ? "不計分（用過自動演奏）" : "";
      if (autoTag) subPiece(autoTag + "  ", settings.autoPlay ? "#ffd666" : "#f3c77a");
      /* secondary line: BPM · difficulty · key mode · play modifiers */
      const runCfg = inRunHud && stats && stats.run ? stats.run : null;
      const ringL = runCfg ? runCfg.ringLane : settings.ringLane;
      const ringV = runCfg ? runCfg.ringVis : settings.ringVis;
      const subParts = [];
      if (hudEntry) subParts.push(Math.round(hudEntry.bpm) + " BPM");
      if (hudChart && hudChart.label) subParts.push(hudChart.label + (hudChart.level ? " Lv." + hudChart.level : ""));
      if (hudEntry && hudChart && typeof chartKeyMode === "function"){
        /* cached on the chart: BMS key mode scans every note */
        let km = hudChart._hudKeyMode;
        if (!km){ km = chartKeyMode(hudEntry, hudChart) || "7K"; if (hudChart.notes && hudChart.notes.length) hudChart._hudKeyMode = km; }
        if (!(hudChart.label || "").includes(km)) subParts.push(km);
      }
      if (ringL === "mirror") subParts.push("Mirror"); else if (ringL === "random") subParts.push("Random");
      if (ringV && ringV !== "none") subParts.push({ hidden:"Hidden", sudden:"Sudden", dark:"Dark" }[ringV] || ringV);
      if (runCfg ? runCfg.death : settings.death) subParts.push("死亡判定開");
      /* too long for the line: smaller letters first, then whole items
         drop off the end (never half a word) */
      const subRoom = Math.max(0, subMax - subX);
      let subTxt = subParts.join(" · "), subW = g.measureText(subTxt).width;
      if (subW > subRoom){
        const fs0 = Math.max(9, ph * 0.19), fs1 = Math.max(9, fs0 * 0.78, fs0 * Math.min(1, subRoom / subW) * 0.99);
        g.font = "800 " + fs1 + "px " + sans;
        while (subParts.length > 1 && g.measureText(subTxt).width > subRoom){ subParts.pop(); subTxt = subParts.join(" · "); }
      }
      if (!(autoTag && g.measureText(subTxt).width > subRoom)) subPiece(subTxt, "#bdeaff");
    }
    /* MAX COMBO + counts (right): label left, number right-aligned in its
       reserved column, so digits grow leftwards into reserved space and
       can never reach the neighbouring column or the EXIT button. */
    const maxFs = fitFs("MAX COMBO " + maxSample, countsW, Math.min(ph * 0.25, 23), mono);
    g.fillStyle = "#ffffff";
    g.textAlign = "left";
    g.fillText("MAX COMBO", countsX, py + ph * 0.22);
    g.textAlign = "right";
    g.fillText(String(stats ? stats.maxCombo : 0), countsX + countsW, py + ph * 0.22);
    g.font = "900 " + countFs + "px " + mono;
    const drawCount = (label, val, colX, y, color) => {
      g.fillStyle = color;
      g.textAlign = "left";
      g.fillText(label, colX, y);
      g.textAlign = "right";
      g.fillText(String(val), colX + colW, y);
    };
    drawCount("COOL", stats ? stats.cool : 0, countsX, py + ph * 0.55, "#5ee7f5");
    drawCount("GOOD", stats ? stats.good : 0, countsX + colW + colGap, py + ph * 0.55, "#5ee08a");
    drawCount("BAD", stats ? stats.bad : 0, countsX, py + ph * 0.85, "#ffb04d");
    drawCount("MISS", stats ? stats.miss : 0, countsX + colW + colGap, py + ph * 0.85, "#e6edf2");
  }

  /* Hit explosion + long-note flare, drawn last so the keyboard panel
     and dashboard cannot clip them: the sprite centre sits exactly on
     the judgement line (judgeY), blooming at the note's hit point.
     Drawing these before the keyboard panel left only the top sliver
     visible above the keys. */
  drawHitFx(holdingLanes, fxStyle);

  /* countdown */
  if (state === "playing" && t < 0){
    g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "900 " + Math.min(96, laneAreaW * 0.26) + "px 'Noto Sans TC', sans-serif";
    g.fillStyle = "#ffffff";
    g.shadowColor = "rgba(20,140,200,.95)"; g.shadowBlur = 30;
    g.fillText(String(Math.ceil(-t)), laneX + laneAreaW / 2, judgeY * 0.46);
    g.shadowBlur = 0;
  }
  if (beatTest && (state === "playing" || state === "paused")) drawBeatTestHud(now);
  if (practice && (state === "playing" || state === "paused")) drawPracticeHud();
  else if (autoHint && (state === "playing" || state === "paused")) drawAutoHint(now);
  drawRecOverlay(now);
}
let lastProgressPct = -1;
/* dashboard song title: full size on one line → smaller on one line →
   two lines → two lines ending in …; measured once per title and size */
let hudTitleCache = { key: "" };
function hudTitleFit(title, maxW, ph, family){
  const key = title + "|" + maxW.toFixed(1) + "|" + ph.toFixed(1);
  if (hudTitleCache.key === key) return hudTitleCache;
  const set = fs => { g.font = "900 " + fs + "px " + family; };
  const wide = t => g.measureText(t).width;
  const big = Math.max(12, ph * 0.30), small = Math.max(11, ph * 0.21), two = Math.max(10, ph * 0.185);
  let fs = big, lines = [title];
  set(big);
  const w = wide(title);
  if (w > maxW){
    fs = big * maxW / w * 0.99;
    if (fs < small){
      fs = two; set(two);
      /* first line: as much as fits, broken at a space when there is one
         in its second half */
      const cut = (t, room) => { let n = t.length; while (n > 1 && wide(t.slice(0, n)) > room) n--; return n; };
      let n = cut(title, maxW);
      const sp = title.lastIndexOf(" ", n);
      if (n < title.length && sp > n / 2) n = sp;
      const a = title.slice(0, n).trim();
      let b = title.slice(n).trim();
      if (wide(b) > maxW) b = b.slice(0, cut(b, maxW - wide("…"))).trim() + "…";
      lines = b ? [a, b] : [a];
    }
  }
  hudTitleCache = { key, fs, lines, fonts: document.fonts ? document.fonts.status : "" };
  if (hudTitleCache.fonts === "loading") hudTitleCache.key = "";   /* web font still coming: measure again */
  return hudTitleCache;
}
let toastTimer = null;
function showToast(msg){
  const el = $("toastHud");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1500);
}

let recHudSecond = -1;
/* UI chrome follows play state: compact toolbar while a song runs, and in
   fullscreen the top menu bar is hidden (Esc / pause brings it back) */
let chromeKey = "";
function syncPlayChrome(){
  const inPlay = state === "playing";
  const fsPlay = inPlay && !!document.fullscreenElement;
  const key = (inPlay ? "p" : "") + (fsPlay ? "f" : "");
  if (key === chromeKey) return;
  const fsChanged = fsPlay !== chromeKey.includes("f");
  chromeKey = key;
  document.body.classList.toggle("in-play", inPlay);
  document.body.classList.toggle("fs-play", fsPlay);
  if (fsChanged) resize();
}
/* U02: a run that used autoplay at any moment and is not a 節拍測試 */
function autoRunExcluded(){
  return !!stats && !!stats.usedAuto && !stats.beatTest &&
         (state === "playing" || state === "paused" || state === "finished");
}
/* AUTO PLAY chip (right HUD) + song-list checkbox highlight. Shows the REAL
   state: "AUTO PLAY" only while autoplay is on; after switching back to
   manual mid-run only a small "本場不計分" stays. Pulses twice (low rate)
   when autoplay turns on or a run starts with it on; never keeps flashing. */
let autoChromeKey = "";
function syncAutoChrome(){
  const chip = $("autoChip");
  if (!chip) return;
  const inRun = state === "playing" || state === "paused";
  const on = !!settings.autoPlay;
  const noRec = !on && inRun && autoRunExcluded();
  const key = (on ? "a" : "") + (noRec ? "n" : "") + (inRun ? "r" : "");
  if (key === autoChromeKey) return;
  const prev = autoChromeKey;
  autoChromeKey = key;
  chip.hidden = !on && !noRec;
  chip.classList.toggle("on", on);
  chip.classList.toggle("norec", noRec);
  chip.textContent = on ? "AUTO PLAY" : "本場不計分";
  chip.title = on ? "自動演奏中，本場不列入紀錄（點一下關閉自動演奏）"
                  : "這場用過自動演奏，結算不列入紀錄";
  chip.setAttribute("aria-pressed", on ? "true" : "false");
  const lab = $("autoPlayOn") && $("autoPlayOn").closest("label");
  if (lab) lab.classList.toggle("auto-on", on);
  if (on && (!prev.includes("a") || (inRun && !prev.includes("r")))){
    chip.classList.remove("pulse"); void chip.offsetWidth; chip.classList.add("pulse");
  }
}
/* "自動演奏已啟用 / AUTO PLAY" over the BGA at the start of a run (and when
   autoplay is switched on mid-run). Fades in 250 ms, out 450 ms, total
   AUTO_HINT_MS. Sits right of the LIFE column, above the dashboard; on
   narrow screens (no free area beside the lanes) a compact text-only line
   at the very top. Visual only: no audio, no change to timing. */
function drawAutoHint(now){
  const age = now - autoHint.at;
  if (age < 0) return;
  if (age > AUTO_HINT_MS){ autoHint = null; return; }
  const a = Math.min(1, age / 250, (AUTO_HINT_MS - age) / 450);
  const { wCss: W, h: H, laneX, laneAreaW, lifeX, lifeW } = layout;
  const x0 = lifeX + lifeW + 10, x1 = W - 10, free = x1 - x0;
  const sans = "'Noto Sans TC', sans-serif";
  g.save();
  g.globalAlpha = Math.max(0, a);
  g.textAlign = "center"; g.textBaseline = "middle";
  if (free >= 220){
    const bw = Math.min(free, 460), cx = x0 + free / 2, cy = H * 0.40;
    const fs = Math.max(18, Math.min(40, bw * 0.085)), bh = fs * 2.9;
    g.fillStyle = "rgba(14,10,2,.72)";
    g.strokeStyle = "rgba(255,214,102,.85)"; g.lineWidth = 2;
    roundRectPath(cx - bw / 2, cy - bh / 2, bw, bh, Math.min(16, bh * 0.25));
    g.fill(); g.stroke();
    g.fillStyle = "#ffd666"; g.font = "900 " + fs.toFixed(1) + "px " + sans;
    g.shadowColor = "rgba(255,170,40,.55)"; g.shadowBlur = fs * 0.4;
    g.fillText("自動演奏已啟用", cx, cy - fs * 0.48);
    g.shadowBlur = 0;
    g.fillStyle = "#fff3cf"; g.font = "800 " + (fs * 0.52).toFixed(1) + "px " + sans;
    g.fillText("AUTO PLAY · 本場不列入紀錄", cx, cy + fs * 0.72);
  } else {
    const fs = Math.max(12, laneAreaW * 0.05), cx = laneX + laneAreaW / 2, cy = fs * 1.2;
    g.font = "900 " + fs.toFixed(1) + "px " + sans;
    g.lineJoin = "round"; g.lineWidth = Math.max(2, fs * 0.2);
    g.strokeStyle = "rgba(0,0,0,.85)"; g.strokeText("自動演奏已啟用 / AUTO PLAY", cx, cy);
    g.fillStyle = "#ffd666"; g.fillText("自動演奏已啟用 / AUTO PLAY", cx, cy);
  }
  g.restore();
}
function loop(now){
  if (!loop.booted){
    loop.booted = true;
    bootMark("開始畫第一個畫面");
    /* the frame is on screen once the browser has painted it */
    requestAnimationFrame(() => bootMark("第一個畫面已顯示"));
  }
  if (!loop.skinMarked && imgReady(skin.main) && imgReady(skin.judge) && imgReady(skin.life)){
    loop.skinMarked = true; bootMark("外觀圖就緒");
  }
  syncPlayChrome();
  syncAutoChrome();
  const p0 = performance.now();
  perfScan.update = 0; perfScan.draw = 0;
  updateNotes();
  const p1 = performance.now();
  draw(now);
  const p2 = performance.now();
  if (perf.on) perfFrame(now, p1 - p0, p2 - p1);
  if (recState && recState.mirror){
    const m = recState.mirror;
    m.ctx.drawImage(canvas, 0, 0, m.cvs.width, m.cvs.height);
  }
  /* FPS is shown only by the performance HUD (設定 → 開發者工具) */
  requestAnimationFrame(loop);
}

/* ---- vector LIFE / JAM meters ----------------------------------------
   Drawn as shapes instead of stretching the 11-px-wide skin strip, so they
   stay sharp at any window size / DPI. Edges snap to device pixels. */
function devSnap(v){
  const k = canvas.width / Math.max(1, layout.wCss);
  return Math.round(v * k) / k;
}
function roundRectPath(x, y, w, h, r){
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r); g.closePath();
}
/* LIFE meter = O2Mania Skin.xml LifeBar: a 10-frame sprite strip in
   main.png (u = 77 + 12·n, v = 1, 11×301), 33.3 ms per frame (skin.life
   holds clean copies of those frames from the original main.png). The glass
   LEDs and the bright sweep are baked into the frames, so the original
   material and its ~333 ms cycle (measured 300–333 ms in the old
   recording) come straight from the art. The fill is clipped from the
   bottom by the life fraction; below 30% the lit part pulses gently. */
const LIFE_FRAMES = 10, LIFE_FRAME_MS = 33.3;
function drawLifeMeter(x, y, w, h, frac, now, danger){
  x = devSnap(x); y = devSnap(y); w = devSnap(w); h = devSnap(h);
  g.save();
  g.fillStyle = "rgba(4,10,18,.92)";
  g.fillRect(x, y, w, h);
  if (frac > 0 && imgReady(skin.life)){
    const n = Math.floor(now / LIFE_FRAME_MS) % LIFE_FRAMES;
    const litH = devSnap(h * frac);
    g.beginPath(); g.rect(x, y + h - litH, w, litH); g.clip();
    if (danger) g.globalAlpha = 0.72 + 0.28 * (0.5 + 0.5 * Math.cos(now / 160));
    g.imageSmoothingEnabled = true;
    g.drawImage(skin.life, 11 * n, 0, 11, 301, x, y, w, h);
  }
  g.restore();
}
function drawJamBar(x, y, w, h, frac, active, now){
  x = devSnap(x); y = devSnap(y); w = devSnap(w); h = devSnap(h);
  const r = h / 2;
  g.save();
  roundRectPath(x, y, w, h, r);
  g.fillStyle = "rgba(2,18,28,.82)"; g.fill();
  g.strokeStyle = "rgba(150,230,255,.35)"; g.lineWidth = 1; g.stroke();
  const fw = Math.max(0, Math.min(1, frac)) * w;
  if (fw > 1){
    g.save();
    roundRectPath(x, y, w, h, r); g.clip();
    const grd = g.createLinearGradient(x, 0, x + w, 0);
    if (active){ grd.addColorStop(0, "#ffb02e"); grd.addColorStop(0.5, "#ffe066"); grd.addColorStop(1, "#fff6b0"); }
    else { grd.addColorStop(0, "#14e6a0"); grd.addColorStop(0.55, "#5cff6a"); grd.addColorStop(1, "#d6ff3a"); }
    g.fillStyle = grd;
    roundRectPath(x, y, fw, h, r); g.fill();
    if (active){                                         /* moving stripes while JAM ×2 runs */
      g.save(); roundRectPath(x, y, fw, h, r); g.clip();
      g.fillStyle = "rgba(255,255,255,.28)";
      const step = h * 1.6, off = (now / 18) % step;
      for (let sx = x - h * 2 + off; sx < x + fw + h; sx += step){
        g.beginPath(); g.moveTo(sx, y + h); g.lineTo(sx + h * 0.8, y + h);
        g.lineTo(sx + h * 1.6, y); g.lineTo(sx + h * 0.8, y); g.closePath(); g.fill();
      }
      g.restore();
    }
    const gloss = g.createLinearGradient(0, y, 0, y + h);  /* glassy highlight */
    gloss.addColorStop(0, "rgba(255,255,255,.65)"); gloss.addColorStop(0.45, "rgba(255,255,255,.12)");
    gloss.addColorStop(0.55, "rgba(255,255,255,0)"); gloss.addColorStop(1, "rgba(0,40,30,.18)");
    g.fillStyle = gloss; roundRectPath(x, y, fw, h, r); g.fill();
    const tip = g.createRadialGradient(x + fw, y + h / 2, 0, x + fw, y + h / 2, h * 1.4);
    tip.addColorStop(0, active ? "rgba(255,250,210,.95)" : "rgba(230,255,200,.9)");
    tip.addColorStop(1, "rgba(255,255,255,0)");
    g.globalCompositeOperation = "lighter";
    g.fillStyle = tip; g.fillRect(x + fw - h * 1.4, y - h, h * 2.8, h * 3);
    g.restore();
  }
  g.restore();
}

/* ---- skin backgrounds (Playing_BG1–12) ----
   Each scene has two pictures, both holding the complete original art:
   - wide  img/bg/NN.jpg       1920×1080, scene extended to the left/right
   - tall  img/bg/tall/NN.jpg  1292×2880, scene extended upwards/downwards
   One picture is drawn once, over everything right of the lane board; only
   the added parts are ever cropped, the original art stays whole. No
   mirroring, tiling or blurred fill.
   BG_CORE = [x0, x1, q]: where the original art sits in the wide picture,
   and its true width ratio (some wide pictures stretched the art sideways;
   it may be narrowed back down to q before anything is cropped).
   In every tall picture the art is x 140–1292, y 840–1840. */
const BG_CORE = [[331,1575,1], [107,1420,.89], [364,1504,1], [467,1573,.94],
  [192,1575,.88], [154,1813,.69], [296,1402,1], [0,1920,.67],
  [381,1348,1], [88,1436,.85], [323,1429,.97], [0,1920,.6]];
const BG_TALL = { W: 1292, H: 2880, x0: 140, x1: 1292, y0: 840, y1: 1840 };
/* backgrounds load on first use, so opening the page fetches and decodes
   only the one in use instead of all of them */
function skinBgImg(style, tall){
  const list = tall ? BG_TALL_DATA : BG_DATA, k = style + (tall ? "t" : "");
  if (!list[style]) return null;
  if (!skin.bgs[k]){
    const im = loadImg(list[style]);
    if (typeof bootMark === "function" && !skinBgImg.marked){
      skinBgImg.marked = true;
      im.addEventListener("load", () => bootMark("背景圖就緒"), { once: true });
    }
    skin.bgs[k] = im;
  }
  return skin.bgs[k];
}
/* which picture fits this window, and where it goes */
function skinBgFit(style, W, H){
  const v = bgaVisibleRegion(W, H);                 /* what the player sees */
  const left = Math.min(layout.lifeX, v.x), full = W - left;   /* painted area, incl. behind the LIFE shell */
  const [c0, c1, qMin] = BG_CORE[style];
  const s0 = H / 1080;
  const tall = v.w < (c1 - c0) * qMin * s0 * 0.98;  /* the art no longer fits side to side */
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  if (tall){
    const T = BG_TALL, s = Math.max(v.w / (T.x1 - T.x0), full / T.W, H / T.H);
    return { tall, w: T.W * s, h: T.H * s,
      x: clamp(v.x + v.w / 2 - (T.x0 + T.x1) / 2 * s, W - T.W * s, left),
      y: clamp(v.h / 2 - (T.y0 + T.y1) / 2 * s, H - T.H * s, 0) };
  }
  let s = s0, q = clamp(v.w / ((c1 - c0) * s0), qMin, 1);
  q = clamp(full / (1920 * s0), q, 1);
  if (1920 * s * q < full) s = full / (1920 * q);   /* very wide window: scale up, trim top/bottom */
  const w = 1920 * s * q, h = 1080 * s;
  return { tall, w, h, x: clamp(v.x + v.w / 2 - (c0 + c1) / 2 * s * q, W - w, left), y: (H - h) * 0.35 };
}
function drawSkinBg(style, W, H){
  const f = skinBgFit(style, W, H);
  const img = skinBgImg(style, f.tall);
  if (imgReady(img)) g.drawImage(img, f.x, f.y, f.w, f.h);
}

/* The right lane frame's top piece (main.png 203,1 9×250) carries the left
   ends of the five pill slots (src x 207–211, y 3–157). It is drawn at
   judgeY·0.52 while the pill bay is judgeY·0.36, so those ends never lined
   up with the slots and showed as stray hatched fragments. V07 draws its
   own sockets inside the LIFE column, so a cleaned copy fills that part of
   the frame with the plain silver of the row just below the slots (src
   y 160); the skin image itself is not changed. */
const lfClean = { src: null, cv: null };
function laneFrameTopClean(){
  if (!imgReady(skin.main)) return null;
  if (lfClean.src !== skin.main){
    const cv = document.createElement("canvas");
    cv.width = 9; cv.height = 250;
    const c = cv.getContext("2d");
    c.drawImage(skin.main, 203, 1, 9, 250, 0, 0, 9, 250);
    c.drawImage(skin.main, 207, 160, 5, 1, 4, 2, 5, 156);
    lfClean.src = skin.main; lfClean.cv = cv;
  }
  return lfClean.cv;
}
/* ---- V07 LIFE module: shell, pill sockets, LIFE label, LED groove ------
   The column right of the keyboard used to be two main2 pieces (37×213
   pill top + 27×345 LIFE strip) stretched to lifeW by different x/y
   ratios, so the stem stepped where they met, the hatched slots and the
   LIFE lettering blurred, and drawPills() worked out its own slot grid
   (lifeW/37, topH/213) on top of slots already baked into the art.
   Everything now comes from lifeModuleLayout(): the sockets, the pills and
   their flashes all use the same pillSlots[] rects; the shell is vector
   paths rendered once per size/DPR into an offscreen canvas; the LED
   groove keeps the exact rect the V06 meter used. The original skin art
   is untouched (main2 is still used by the dashboard). Horizontal bounds
   stay inside [lifeX, lifeX + lifeW] (lifeX = panelR, V05). */
const LIFE_MOD = {
  SLOT_CX: 0.36, SLOT_W: 0.58,          /* pill sockets: centre line, width (× lifeW) */
  STACK_END: 0.74,                      /* sockets end at 74% of the pill bay (orig. 157/213) */
  METER_X: 1.5 / 27, METER_W: 8 / 27,   /* V06 LED rect (src x 39–47 of 38+27) */
  METER_T: 36 / 345, METER_B: 336 / 345,
  PILL_ANGLE: -0.62                     /* capsule tilt, as before */
};
function lifeModuleLayout(){
  const { lifeW: w, judgeY, h: H } = layout;
  const x = devSnap(layout.lifeX);
  const topH = judgeY * 0.36, segH = Math.max(1, H - topH);
  const bayTop = Math.max(2, topH * 0.012), stackEnd = topH * LIFE_MOD.STACK_END;
  const pitch = (stackEnd - bayTop) / PILL_MAX;
  const gap = Math.max(2, pitch * 0.12);
  const sw = w * LIFE_MOD.SLOT_W, sh = Math.max(4, pitch - gap);
  const scx = x + w * LIFE_MOD.SLOT_CX;
  const pillSlots = [];
  for (let i = 0; i < PILL_MAX; i++)          /* i = 0 is the top socket */
    pillSlots.push({ x: scx - sw / 2, y: bayTop + gap / 2 + i * pitch, w: sw, h: sh,
                     r: Math.min(sw, sh) * 0.16 });
  const mT = topH + segH * LIFE_MOD.METER_T, mB = topH + segH * LIFE_MOD.METER_B;
  const lifeMeterRect = { x: layout.lifeX + w * LIFE_MOD.METER_X, y: mT,
                          w: w * LIFE_MOD.METER_W, h: mB - mT };
  /* LIFE: squared engraved letters in the silver band right of the groove,
     reading top to bottom with the letter tops facing outward (original) */
  const cap = w * 0.29, glyphs = LIFE_GLYPHS.reduce((s, gl) => s + gl.w, 0);
  const len = cap * (glyphs + LIFE_GLYPH_GAP * (LIFE_GLYPHS.length - 1));
  const lcx = x + w * 0.655, lcy = topH + segH * 0.50;
  const lifeLabelRect = { x: lcx - cap / 2, y: lcy - len / 2, w: cap, h: len };
  const footH = Math.max(4, segH * 0.03);
  return { x, w, H, topH, segH, footH, bayTop, stackEnd, gap,
           shellBounds: { x, y: 0, w, h: H }, pillSlots, lifeMeterRect, lifeLabelRect,
           key: [x, w, topH, H, canvas.width / Math.max(1, layout.wCss)].map(v => v.toFixed(2)).join() };
}
/* squared letter strokes in cap units (u along the word, v across) */
const LIFE_GLYPH_GAP = 0.26, LIFE_STROKE = 0.2;
const LIFE_GLYPHS = [
  { w: 0.62, r: s => [[0, 0, s, 1], [0, 1 - s, 0.62, s]] },                                  /* L */
  { w: 0.2,  r: s => [[0, 0, 0.2, 1]] },                                                     /* I */
  { w: 0.62, r: s => [[0, 0, s, 1], [0, 0, 0.62, s], [0, 0.5 - s / 2, 0.52, s]] },             /* F */
  { w: 0.62, r: s => [[0, 0, s, 1], [0, 0, 0.62, s], [0, 0.5 - s / 2, 0.52, s], [0, 1 - s, 0.62, s]] } /* E */
];
/* right outline of the shell, as points with vertical tangents at the
   extremes so the curve is C1-continuous from the pill bay to the foot */
function lifeShellPath(c, L){
  const { w, topH, segH, H, footH, stackEnd } = L;
  const X = f => w * f;                       /* cache space: x = 0 is lifeX */
  const yB = topH * 0.30, yN = topH + segH * 0.035;
  const yW1 = topH + segH * 0.28, yW2 = topH + segH * 0.72, yE = H - footH - segH * 0.03;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(X(0.84), 0);
  c.bezierCurveTo(X(0.875), topH * 0.08, X(0.91), topH * 0.18, X(0.91), yB);
  c.bezierCurveTo(X(0.91), stackEnd + topH * 0.10, X(0.50), yN - topH * 0.07, X(0.50), yN);
  c.bezierCurveTo(X(0.50), yN + segH * 0.07, X(0.90), yW1 - segH * 0.11, X(0.90), yW1);
  c.lineTo(X(0.90), yW2);
  c.bezierCurveTo(X(0.90), yW2 + segH * 0.10, X(0.70), yE - segH * 0.09, X(0.70), yE);
  c.lineTo(X(0.70), H - footH);
  c.lineTo(0, H - footH);
  c.closePath();
}
function rrPath(c, x, y, w, h, r){
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r); c.closePath();
}
/* inner shadow along a closed path: the outside region casts a blurred
   shadow inward (shadow offsets/blur are in device px, not transformed) */
function innerShade(c, pathFn, color, blur, ox, oy, dpr, big){
  c.save();
  pathFn(); c.clip();
  c.shadowColor = color; c.shadowBlur = blur * dpr;
  c.shadowOffsetX = ox * dpr; c.shadowOffsetY = oy * dpr;
  pathFn();
  c.rect(-big, -big, big * 3, big * 3);
  c.fillStyle = "#000";
  c.fill("evenodd");
  c.restore();
}
const lifeModCache = { key: "", dpr: 1, shell: null, socket: null, pill: null };
function lifeModCanvas(wCss, hCss, dpr){
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.ceil(wCss * dpr)); cv.height = Math.max(1, Math.ceil(hCss * dpr));
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cv, c };
}
function buildLifeShell(L, dpr){
  const { w, H, x: ox } = L;
  const { cv, c } = lifeModCanvas(w, H, dpr);
  const px = 1 / dpr, big = Math.max(w, H);
  const shell = () => lifeShellPath(c, L);
  /* body: brushed silver, lit from the upper left like the skin art */
  c.save();
  c.shadowColor = "rgba(0,0,0,.55)"; c.shadowBlur = 2.5 * dpr;
  c.shadowOffsetX = 1.2 * dpr; c.shadowOffsetY = 0.6 * dpr;
  shell();
  const body = c.createLinearGradient(0, 0, w * 0.92, 0);
  body.addColorStop(0, "#b4bac2"); body.addColorStop(0.16, "#dde1e6");
  body.addColorStop(0.42, "#f2f4f6"); body.addColorStop(0.72, "#d4d8dd");
  body.addColorStop(1, "#9ea5ae");
  c.fillStyle = body; c.fill();
  c.restore();
  const sheen = c.createLinearGradient(0, 0, 0, H);      /* faint vertical sheen */
  sheen.addColorStop(0, "rgba(255,255,255,.18)"); sheen.addColorStop(0.35, "rgba(255,255,255,0)");
  sheen.addColorStop(0.75, "rgba(0,0,0,0)"); sheen.addColorStop(1, "rgba(0,0,0,.10)");
  c.save(); shell(); c.clip(); c.fillStyle = sheen; c.fillRect(0, 0, w, H); c.restore();
  /* thickness: shade inside the outer curve, light inside the upper-left */
  innerShade(c, shell, "rgba(40,46,58,.55)", Math.max(2, w * 0.07), -Math.max(1.5, w * 0.035), 0, dpr, big);
  innerShade(c, shell, "rgba(255,255,255,.75)", 1.5, 1, 1, dpr, big);
  /* outline */
  shell();
  c.lineJoin = "round";
  c.strokeStyle = "rgba(38,42,50,.95)"; c.lineWidth = Math.max(1, w / 60); c.stroke();

  /* pill sockets: recessed metal wells, hatch kept fine and low-contrast */
  for (const s of L.pillSlots){
    const sx = s.x - ox, sy = s.y, sw = s.w, sh = s.h, r = s.r;
    const rim = Math.max(1, Math.min(sw, sh) * 0.06);
    rrPath(c, sx - px, sy + px, sw + 2 * px, sh + px, r + px);      /* lip highlight below */
    c.fillStyle = "rgba(255,255,255,.85)"; c.fill();
    rrPath(c, sx, sy, sw, sh, r);
    c.fillStyle = "#3a3e45"; c.fill();
    const ix = sx + rim, iy = sy + rim, iw = sw - 2 * rim, ih = sh - 2 * rim, ir = Math.max(0, r - rim);
    const well = () => rrPath(c, ix, iy, iw, ih, ir);
    well();
    const wg = c.createLinearGradient(0, iy, 0, iy + ih);
    wg.addColorStop(0, "#5f646c"); wg.addColorStop(1, "#767b83");
    c.fillStyle = wg; c.fill();
    c.save(); well(); c.clip();
    const per = Math.max(3.2, iw / 6.5), sw2 = per * 0.42;
    c.fillStyle = "rgba(205,212,222,.2)";
    for (let t = -ih; t < iw + ih; t += per){                       /* "/" stripes */
      c.beginPath();
      c.moveTo(ix + t, iy + ih); c.lineTo(ix + t + sw2, iy + ih);
      c.lineTo(ix + t + sw2 + ih, iy); c.lineTo(ix + t + ih, iy); c.closePath(); c.fill();
    }
    c.restore();
    innerShade(c, well, "rgba(0,0,0,.7)", Math.max(1.5, ih * 0.12), 0, Math.max(1, ih * 0.06), dpr, big);
  }

  /* LED groove housing around the V06 meter rect */
  const m = L.lifeMeterRect;
  const gp = Math.max(1.2, w * 0.03);
  const gx = m.x - ox - gp, gy = m.y - gp * 1.4, gw = m.w + gp * 2, gh = m.h + gp * 2.4;
  const groove = () => rrPath(c, gx, gy, gw, gh, gw * 0.42);
  rrPath(c, gx - px, gy + px, gw + 2 * px, gh + px, gw * 0.42);
  c.fillStyle = "rgba(255,255,255,.8)"; c.fill();
  groove(); c.fillStyle = "#2d3138"; c.fill();
  rrPath(c, gx + gp * 0.45, gy + gp * 0.45, gw - gp * 0.9, gh - gp * 0.9, (gw - gp) * 0.42);
  c.fillStyle = "#151a22"; c.fill();
  innerShade(c, groove, "rgba(0,0,0,.8)", Math.max(1.5, gw * 0.12), Math.max(0.8, gw * 0.05), 0, dpr, big);

  /* LIFE lettering: debossed (light lip below/right, dark letter) */
  const lb = L.lifeLabelRect, cap = lb.w;
  const word = c2 => {
    c2.beginPath();
    let u = 0;
    for (const gl of LIFE_GLYPHS){
      for (const [a, b, rw, rh] of gl.r(LIFE_STROKE))
        c2.rect((u + a) * cap, (b - 0.5) * cap, rw * cap, rh * cap);
      u += gl.w + LIFE_GLYPH_GAP;
    }
  };
  const lcx = lb.x - ox + lb.w / 2, lcy = lb.y;
  for (const [dx, dy, col] of [[0.8 * px + w * 0.008, 0.8 * px + w * 0.008, "rgba(255,255,255,.9)"],
                               [0, 0, "#7d838c"]]){
    c.save();
    c.translate(lcx + dx, lcy + dy);
    c.rotate(Math.PI / 2);
    word(c); c.fillStyle = col; c.fill();
    c.restore();
  }
  c.save();                                                           /* inner shadow in the letters */
  c.translate(lcx, lcy); c.rotate(Math.PI / 2);
  word(c); c.clip();
  c.rotate(-Math.PI / 2);
  c.fillStyle = "rgba(40,44,52,.45)";
  c.fillRect(-cap, -cap * 0.2, cap * 0.6 + cap, lb.h + cap * 0.4);
  c.restore();

  /* foot plate */
  const fy = H - L.footH, fw = w * 0.94;
  const fg = c.createLinearGradient(0, fy, 0, H);
  fg.addColorStop(0, "#a8aeb6"); fg.addColorStop(0.35, "#868c95"); fg.addColorStop(1, "#5b616a");
  rrPath(c, 0, fy, fw, L.footH + 2, Math.min(3, L.footH * 0.4));
  c.fillStyle = fg; c.fill();
  c.strokeStyle = "rgba(38,42,50,.95)"; c.lineWidth = Math.max(1, w / 60); c.stroke();
  c.fillStyle = "rgba(255,255,255,.55)"; c.fillRect(1, fy + px, fw - 3, px);
  return cv;
}
/* backing plate for an occupied socket (one size for all five) */
function buildPillSocket(L, dpr){
  const s = L.pillSlots[0];
  const { cv, c } = lifeModCanvas(s.w, s.h, dpr);
  const rim = Math.max(1, Math.min(s.w, s.h) * 0.06), pad = rim + Math.max(0.8, Math.min(s.w, s.h) * 0.04);
  const x = pad, y = pad, w = s.w - 2 * pad, h = s.h - 2 * pad, r = Math.max(0, s.r - pad * 0.7);
  const plate = () => rrPath(c, x, y, w, h, r);
  plate();
  const pg = c.createLinearGradient(0, y, 0, y + h);
  pg.addColorStop(0, "#33475f"); pg.addColorStop(0.5, "#1f3047"); pg.addColorStop(1, "#142234");
  c.fillStyle = pg; c.fill();
  const cg = c.createRadialGradient(x + w / 2, y + h * 0.55, 0, x + w / 2, y + h * 0.55, Math.max(w, h) * 0.6);
  cg.addColorStop(0, "rgba(130,180,240,.28)"); cg.addColorStop(1, "rgba(130,180,240,0)");
  c.fillStyle = cg; c.fill();
  innerShade(c, plate, "rgba(0,0,0,.65)", Math.max(1.2, h * 0.1), 0, Math.max(0.8, h * 0.05), dpr, s.w + s.h);
  plate();
  c.strokeStyle = "rgba(160,205,255,.42)"; c.lineWidth = Math.max(0.8, 1 / dpr); c.stroke();
  return cv;
}
/* the capsule itself, supersampled ×2 into a socket-sized sprite. Size: the
   tilted capsule's end caps just clear the socket's inner padding. */
function pillSize(s){
  const th = Math.abs(LIFE_MOD.PILL_ANGLE), ca = Math.cos(th), sa = Math.sin(th), q = 0.42;
  const pad = Math.max(2, Math.min(s.w, s.h) * 0.1);
  const L = Math.min((s.w - 2 * pad) / ((1 - q) * ca + q), (s.h - 2 * pad) / ((1 - q) * sa + q));
  return { L, T: L * q };
}
function buildPill(Lm, dpr){
  const s = Lm.pillSlots[0], ps = pillSize(s);
  const ss = dpr * 2;
  const { cv, c } = lifeModCanvas(s.w, s.h, ss);
  const L = ps.L, T = ps.T, r = T / 2;
  c.translate(s.w / 2, s.h / 2);
  c.rotate(LIFE_MOD.PILL_ANGLE);
  const cap = () => rrPath(c, -L / 2, -T / 2, L, T, r);
  c.save();                                                  /* contact shadow on the plate */
  c.shadowColor = "rgba(0,0,0,.55)"; c.shadowBlur = Math.max(1.5, T * 0.25) * ss;
  c.shadowOffsetY = Math.max(0.8, T * 0.12) * ss;
  cap(); c.fillStyle = "#8a1020"; c.fill();
  c.restore();
  c.save(); cap(); c.clip();
  let gr = c.createLinearGradient(0, -T / 2, 0, T / 2);
  gr.addColorStop(0, "#ff9ba8"); gr.addColorStop(0.28, "#f2384f");
  gr.addColorStop(0.7, "#c4142e"); gr.addColorStop(1, "#7a0a1b");
  c.fillStyle = gr; c.fillRect(-L / 2, -T / 2, L / 2, T);
  gr = c.createLinearGradient(0, -T / 2, 0, T / 2);
  gr.addColorStop(0, "#ffffff"); gr.addColorStop(0.35, "#f4f7fa");
  gr.addColorStop(0.75, "#d3dae3"); gr.addColorStop(1, "#97a3b2");
  c.fillStyle = gr; c.fillRect(0, -T / 2, L / 2, T);
  const ends = c.createLinearGradient(-L / 2, 0, L / 2, 0);   /* rounded ends read as 3-D */
  ends.addColorStop(0, "rgba(0,0,0,.28)"); ends.addColorStop(0.16, "rgba(0,0,0,0)");
  ends.addColorStop(0.84, "rgba(0,0,0,0)"); ends.addColorStop(1, "rgba(0,0,0,.22)");
  c.fillStyle = ends; c.fillRect(-L / 2, -T / 2, L, T);
  c.fillStyle = "rgba(60,20,30,.45)";                         /* seam */
  c.fillRect(-Math.max(0.5, T * 0.04), -T / 2, Math.max(1, T * 0.08), T);
  c.fillStyle = "rgba(255,255,255,.62)";                      /* gloss */
  rrPath(c, -L / 2 + r * 0.55, -T / 2 + T * 0.13, L - r * 1.1, T * 0.2, T * 0.1); c.fill();
  c.restore();
  cap(); c.strokeStyle = "rgba(50,10,20,.6)"; c.lineWidth = Math.max(0.7, T * 0.06); c.stroke();
  return { cv, w: s.w, h: s.h };
}
function lifeModAssets(L){
  if (lifeModCache.key !== L.key){
    const dpr = canvas.width / Math.max(1, layout.wCss);
    lifeModCache.key = L.key; lifeModCache.dpr = dpr;
    lifeModCache.shell = buildLifeShell(L, dpr);
    lifeModCache.socket = buildPillSocket(L, dpr);
    lifeModCache.pill = buildPill(L, dpr);
  }
  return lifeModCache;
}
function drawLifeShell(L){
  const a = lifeModAssets(L);
  const dpr = canvas.width / Math.max(1, layout.wCss);
  g.drawImage(a.shell, L.x, 0, a.shell.width / dpr, a.shell.height / dpr);
}
/* pills fill from the bottom socket up and are used from the top, as before;
   the gain pop and the use flash stay inside their own socket */
function drawPills(L, st, now){
  const a = lifeModAssets(L);
  const gained = now - st.pillAt, used = now - st.pillUsedAt;
  for (let k = 0; k < PILL_MAX; k++){
    const s = L.pillSlots[PILL_MAX - 1 - k];          /* k-th pill → socket from bottom */
    if (k >= st.pills){
      if (k === st.pills && used < 320){              /* just consumed: white flash */
        g.save();
        roundRectPath(s.x, s.y, s.w, s.h, s.r); g.clip();
        g.fillStyle = "rgba(255,255,255," + (0.75 * (1 - used / 320)).toFixed(3) + ")";
        g.fillRect(s.x, s.y, s.w, s.h);
        g.restore();
      }
      continue;
    }
    g.drawImage(a.socket, s.x, s.y, a.socket.width / a.dpr, a.socket.height / a.dpr);
    const isNew = k === st.pills - 1 && gained < 500;
    const pop = isNew ? 1 + 0.14 * Math.sin(Math.min(1, gained / 500) * Math.PI) : 1;
    const pw = a.pill.w * pop, ph = a.pill.h * pop;
    g.save();
    roundRectPath(s.x, s.y, s.w, s.h, s.r); g.clip();
    g.drawImage(a.pill.cv, s.x + (s.w - pw) / 2, s.y + (s.h - ph) / 2, pw, ph);
    if (isNew){
      const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      const gl = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(s.w, s.h) * 0.7);
      gl.addColorStop(0, "rgba(255,230,160," + (0.8 * (1 - gained / 500)).toFixed(3) + ")");
      gl.addColorStop(1, "rgba(255,230,160,0)");
      g.globalCompositeOperation = "lighter";
      g.fillStyle = gl; g.fillRect(s.x, s.y, s.w, s.h);
    }
    g.restore();
  }
}
/* ---- 節拍測試 HUD over the (empty) lanes ---- */
function drawBeatTestHud(now){
  const { laneX, laneAreaW, judgeY } = layout;
  const cx = laneX + laneAreaW / 2;
  const r = beatTestStats(beatTest);
  g.save();
  g.textAlign = "center"; g.textBaseline = "middle";
  const fs = Math.max(12, laneAreaW * 0.045);
  g.fillStyle = "rgba(5,20,40,.78)";
  g.fillRect(laneX + 8, judgeY * 0.16, laneAreaW - 16, fs * 6.2);
  g.fillStyle = "#E9D18A"; g.font = "900 " + (fs * 1.15).toFixed(1) + "px 'Noto Sans TC', sans-serif";
  g.fillText("節拍測試：跟著音樂，每一拍敲一下任一鍵", cx, judgeY * 0.16 + fs * 1.1);
  g.fillStyle = "#EDEFF5"; g.font = "800 " + fs.toFixed(1) + "px 'Noto Sans TC', sans-serif";
  g.fillText("已敲 " + r.n + " 下" + (r.ok ? "　平均 " + (r.meanMs > 0 ? "+" : "") + r.meanMs + " ms　±" + r.sdMs + " ms" : "（敲滿 10 下開始計算）"),
             cx, judgeY * 0.16 + fs * 2.7);
  if (r.ok) g.fillText("建議音樂偏移 " + (r.suggest > 0 ? "+" : "") + r.suggest + " ms（目前 " + settings.musicOffsetMs + "）",
                       cx, judgeY * 0.16 + fs * 4.2);
  g.fillStyle = "#AAB2BF"; g.font = "700 " + (fs * 0.85).toFixed(1) + "px 'Noto Sans TC', sans-serif";
  g.fillText("Esc 結束測試，結果會保留在設定裡", cx, judgeY * 0.16 + fs * 5.4);
  /* last tap */
  const age = now - beatTest.lastAt;
  if (age < 600){
    const ms = Math.round(beatTest.last * 1000);
    g.globalAlpha = 1 - age / 600;
    g.font = "italic 900 " + (fs * 1.6).toFixed(1) + "px 'Noto Sans TC', sans-serif";
    g.fillStyle = Math.abs(ms) < 25 ? "#5ee7f5" : ms > 0 ? "#ff9d4d" : "#5fc8ff";
    g.fillText((ms > 0 ? "+" : "") + ms + " ms", cx, judgeY * 0.62);
  }
  g.restore();
}
/* ---- press outside the judgement window: "太早 -230ms" / "太晚 +210ms" ---- */
function drawOutOfWindow(cx, cy, laneAreaW, fx, age){
  const ms = Math.round(fx.dt * 1000), late = ms > 0;
  const size = Math.max(11, laneAreaW * 0.05);
  g.save();
  g.globalAlpha = age > 500 ? 1 - (age - 500) / 200 : 1;
  g.textAlign = "center"; g.textBaseline = "middle";
  g.font = "900 " + size.toFixed(1) + "px 'Noto Sans TC', sans-serif";
  const label = (late ? "太晚 +" : "太早 ") + ms + "ms（判定外）";
  g.lineJoin = "round"; g.lineWidth = Math.max(2, size * 0.18);
  g.strokeStyle = "rgba(0,0,0,.85)"; g.strokeText(label, cx, cy);
  g.fillStyle = late ? "#ff7a59" : "#8fb8ff";
  g.fillText(label, cx, cy);
  g.restore();
}
/* ---- FAST / SLOW under the judgement (signed ms, + = late) ---- */
function drawFastSlow(cx, cy, laneAreaW, fx, age){
  const mode = settings.timingDisp || "gb";
  if (mode === "off") return;
  if (mode === "gb" && fx.kind === "COOL") return;
  const ms = Math.round(fx.dt * 1000);
  if (Math.abs(ms) < 3 && fx.kind === "COOL") return;
  const late = ms > 0;
  const size = Math.max(11, laneAreaW * 0.055);
  g.save();
  g.globalAlpha = age > 380 ? 1 - (age - 380) / 140 : 1;
  g.textAlign = "center"; g.textBaseline = "middle";
  g.font = "italic 900 " + size.toFixed(1) + "px 'Noto Sans TC', sans-serif";
  const label = (late ? "SLOW +" : "FAST ") + (late ? ms : ms) + "ms";
  g.lineJoin = "round"; g.lineWidth = Math.max(2, size * 0.18);
  g.strokeStyle = "rgba(0,0,0,.85)"; g.strokeText(label, cx, cy);
  g.fillStyle = late ? "#ff9d4d" : "#5fc8ff";
  g.fillText(label, cx, cy);
  g.restore();
}
/* ---- hit-error bar: last 24 hits as ticks + running mean ---- */
const ERR_COLORS = { COOL:"#5ee7f5", GOOD:"#5ee08a", BAD:"#ffb04d" };
function drawErrorBar(cx, cy, w, stats, now){
  const win = JW.BAD;
  const x0 = cx - w / 2, px = s => cx + Math.max(-1, Math.min(1, s / win)) * w / 2;
  const h = 4;
  g.save();
  g.globalAlpha = 0.55;
  g.fillStyle = "rgba(255,176,77,.55)"; g.fillRect(x0, cy - h / 2, w, h);
  g.fillStyle = "rgba(94,224,138,.7)";  g.fillRect(px(-JW.GOOD), cy - h / 2, px(JW.GOOD) - px(-JW.GOOD), h);
  g.fillStyle = "rgba(94,231,245,.85)"; g.fillRect(px(-JW.COOL), cy - h / 2, px(JW.COOL) - px(-JW.COOL), h);
  g.globalAlpha = 1;
  g.fillStyle = "#ffffff"; g.fillRect(Math.round(cx) - 1, cy - 7, 2, 14);
  const errs = stats.errs, n = errs.length, from = Math.max(0, n - 24);
  for (let i = from; i < n; i++){
    const e = errs[i];
    const fade = (i - from + 1) / (n - from);
    g.globalAlpha = 0.25 + 0.75 * fade;
    g.fillStyle = ERR_COLORS[e.k] || "#fff";
    g.fillRect(Math.round(px(e.dt)) - 1, cy - 9, 2, 18);
  }
  if (n >= 5){
    let sum = 0; for (const e of errs) sum += e.dt;
    const mx = px(sum / n);
    g.globalAlpha = 1; g.fillStyle = "#ffffff";
    g.beginPath(); g.moveTo(mx, cy - 11); g.lineTo(mx - 5, cy - 18); g.lineTo(mx + 5, cy - 18); g.closePath(); g.fill();
  }
  g.restore();
}
/* ---- "×N JAM" counter above the combo (pops when a JAM is gained) ---- */
function drawJamCounter(cx, cy, laneAreaW, n, age){
  const pop = age < 260 ? 1 + 0.28 * (1 - age / 260) : 1;
  const size = Math.max(14, laneAreaW * 0.085) * pop;
  g.save();
  g.textAlign = "center"; g.textBaseline = "middle";
  g.font = "italic 900 " + size.toFixed(1) + "px 'Noto Sans TC', sans-serif";
  const label = "×" + n + " JAM";
  const gr = g.createLinearGradient(0, cy - size / 2, 0, cy + size / 2);
  gr.addColorStop(0, "#fff7c2"); gr.addColorStop(0.45, "#ffd23f"); gr.addColorStop(1, "#ff8a1f");
  g.lineJoin = "round";
  g.lineWidth = Math.max(2, size * 0.14);
  g.strokeStyle = "rgba(70,25,0,.9)";
  g.strokeText(label, cx, cy);
  g.fillStyle = gr;
  g.fillText(label, cx, cy);
  if (age < 260){
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 0.5 * (1 - age / 260);
    g.fillStyle = "#fff3b0"; g.fillText(label, cx, cy);
  }
  g.restore();
}
