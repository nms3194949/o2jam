"use strict";
/* ---------------- input ---------------- */
window.addEventListener("keydown", e => {
  if (listeningLane >= 0){
    e.preventDefault();
    /* function keys are shortcuts (speed, start, back, record, background,
       fullscreen, reload) and are handled before the lanes: a lane bound
       to one could never be pressed in play */
    const RESERVED = ["F1", "F2", "F5", "F6", "F7", "F8", "F9", "F11"];
    if (RESERVED.includes(e.code) || RESERVED.includes(e.key)){
      showToast((e.key || e.code) + " 是快捷鍵，不能設成軌道鍵，請按別的鍵（Esc 取消）");
      return;                      /* still waiting for a key */
    }
    if (e.code !== "Escape"){
      const dup = settings.keys.indexOf(e.code);
      if (dup >= 0 && dup !== listeningLane) settings.keys[dup] = settings.keys[listeningLane];
      settings.keys[listeningLane] = e.code;
    }
    listeningLane = -1;
    applySettingsToUI();
    return;
  }
  /* Function-key shortcuts run BEFORE the form-field guard below and in
     the capture phase (see listener registration): if focus was left in
     the speed slider / search box, F1/F2 used to be swallowed there and
     speed never changed. preventDefault here is also what stops the
     browser opening its help page on F1, whenever
     the browser lets the page see the key at all. Match e.key as well
     as e.code for keyboards/drivers that report only one of them. */
  const isFn = name => e.code === name || e.key === name;
  /* F5 is left to the browser (reload page) */
  if (isFn("F1") || isFn("F2") || isFn("F6") || isFn("F7") || isFn("F8") || isFn("F9") || isFn("F11")){
    e.preventDefault();
    if (isFn("F1")) setSpeed(settings.speed - 0.5, true);
    else if (isFn("F2")) setSpeed(settings.speed + 0.5, true);
    else if (!e.repeat){
      if (isFn("F6")) startGame();
      else if (isFn("F7")){ if (state === "playing" || state === "paused" || state === "finished") quitToMenu(true); }
      else if (isFn("F8")) toggleRecording();
      else if (isFn("F9")) cycleBg();
      else if (isFn("F11")) toggleFullscreen();
    }
    return;
  }
  if (e.code === "Escape" && activeJob){
    e.preventDefault();
    cancelActiveJob();
    return;
  }
  const tag = (e.target && e.target.tagName) || "";
  /* only text-entry fields swallow shortcuts; sliders/checkboxes left
     focused after adjusting must not eat [ ] , . etc. during play */
  const inputType = tag === "INPUT" ? (e.target.type || "text") : "";
  const isTextField = tag === "TEXTAREA" || tag === "SELECT" ||
    (e.target && e.target.isContentEditable) ||
    ["text","search","password","email","url","tel","number"].includes(inputType);
  if (isTextField){
    if (e.code !== "Escape") return;
    e.target.blur();
  }
  if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
  if (e.altKey && !e.repeat){
    const menuKey = { KeyF:"file", KeyV:"view", KeyP:"play", KeyB:"bg",
                      KeyO:"sound", KeyS:"settings", KeyH:"help" }[e.code];
    if (menuKey){ e.preventDefault(); toggleMenu(menuKey); return; }
  }
  const laneKey = settings.keys.indexOf(e.code);
  /* Backup speed keys for when the browser/OS eats F1 (help) entirely:
     [ / - slow down, ] / = speed up. Work in song select and mid-song,
     repeat allowed; a lane remapped onto one of these keys wins, and
     typing in a form field never reaches here (guard above). */
  const speedDown = e.code === "BracketLeft" || e.code === "Minus" ||
                    e.code === "NumpadSubtract" || e.key === "[" || e.key === "-";
  const speedUp = e.code === "BracketRight" || e.code === "Equal" ||
                  e.code === "NumpadAdd" || e.key === "]" || e.key === "=" || e.key === "+";
  if (laneKey < 0 && !e.altKey && !e.ctrlKey && !e.metaKey && (speedDown || speedUp)){
    e.preventDefault();
    setSpeed(settings.speed + (speedUp ? 0.5 : -0.5), true);
    return;
  }
  /* music offset trim while playing: , = music later, . = music earlier */
  if (laneKey < 0 && !e.altKey && !e.ctrlKey && !e.metaKey &&
      (e.code === "Comma" || e.code === "Period" || e.key === "," || e.key === ".")){
    e.preventDefault();
    setMusicOffset(settings.musicOffsetMs +
      ((e.code === "Period" || e.key === ".") ? 5 : -5), true);
    return;
  }
  /* volume keys (repeat allowed); lane keys take precedence if remapped onto 4/5 */
  if (laneKey < 0 && (e.code === "Digit4" || e.code === "Numpad4")){
    setKeyVol(settings.keyVol + (e.shiftKey ? -0.05 : 0.05)); return;
  }
  if (laneKey < 0 && (e.code === "Digit5" || e.code === "Numpad5")){
    setBgmVol(settings.bgmVol + (e.shiftKey ? -0.05 : 0.05)); return;
  }
  if (e.repeat) return;
  if (laneKey >= 0 && state === "playing"){ pressLane(laneKey, e.timeStamp); return; }
  if ((e.code === "ArrowDown" || e.code === "ArrowUp" ||
       e.code === "PageDown" || e.code === "PageUp") &&
      (state === "idle" || state === "finished")){
    moveSelection(e.code === "ArrowDown" ? 1 : e.code === "ArrowUp" ? -1 :
                  e.code === "PageDown" ? 10 : -10);
    return;
  }
  if (e.code === "Escape"){
    if (!$("helpOverlay").hidden){ $("helpOverlay").hidden = true; updateReopenBtn(); return; }
    if (closeMenus()) return;
    if ($("panel").classList.contains("open") && state !== "playing"){ closePanelMobile(); return; }
    if (!$("practiceOverlay").hidden){ practiceClose(); return; }
    /* a visible card closes first, state untouched (pause stays paused) */
    for (const id of ["pauseOverlay","resultOverlay","menuOverlay"])
      if (!$(id).hidden){ dismissOverlay(id); return; }
    if (state === "playing") pauseGame();
    else if (state === "paused" || state === "finished") quitToMenu(true);
    else reopenOverlay(); /* idle + dismissed: Esc toggles the card back */
    return;
  }
  if (e.code === "KeyP"){
    if (state === "playing") pauseGame();
    else if (state === "paused") resumeGame();
    return;
  }
  if (e.code === "KeyR" && (state === "playing" || state === "paused" || state === "finished")){
    startGame(); return;
  }
  if ((e.code === "Enter" || e.code === "NumpadEnter") && state === "paused"){
    resumeGame(); return;
  }
  if (e.code === "Enter" && !$("practiceOverlay").hidden){ practiceStart(); return; }
  if (e.code === "Enter" && (state === "idle" || state === "finished")){
    startGame(); return;
  }
  if (laneKey >= 0) pressLane(laneKey, e.timeStamp);
}, true); /* capture: menus/inputs can't swallow shortcuts before we see them */
window.addEventListener("keyup", e => {
  const lane = settings.keys.indexOf(e.code);
  if (lane >= 0) releaseLane(lane, e.timeStamp);
});
const pointerLane = new Map();
function laneFromEvent(e){
  const r = canvas.getBoundingClientRect();
  const px = e.clientX - r.left - layout.laneX;
  let best = 0, bestDist = Infinity;
  for (let i = 0; i < 7; i++){
    const c = (LANE_X[i] + LANE_W[i] / 2) * layout.scale;
    const d = Math.abs(px - c);
    if (d < bestDist){ bestDist = d; best = i; }
  }
  return best;
}
canvas.addEventListener("pointerdown", e => {
  e.preventDefault();
  /* keep keyboard focus on the stage so F1/F2/[ ] reach the game */
  try{ canvas.focus({ preventScroll:true }); }catch(err){}
  const lane = laneFromEvent(e);
  pointerLane.set(e.pointerId, lane);
  try{ canvas.setPointerCapture(e.pointerId); }catch(err){}
  pressLane(lane, e.timeStamp);
});
function pointerEnd(e){
  const lane = pointerLane.get(e.pointerId);
  if (lane !== undefined){
    pointerLane.delete(e.pointerId);
    if (![...pointerLane.values()].includes(lane)) releaseLane(lane, e.timeStamp);
  }
}
canvas.addEventListener("pointerup", pointerEnd);
canvas.addEventListener("pointercancel", pointerEnd);
canvas.addEventListener("contextmenu", e => e.preventDefault());
function dropHeldInput(){
  /* keyup never arrives while the window is unfocused: forget held lanes so a
     long note can't be scored as held through the pause */
  laneDown.fill(false);
  pointerLane.clear();
}
window.addEventListener("blur", () => { dropHeldInput(); if (state === "playing") pauseGame(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden){ dropHeldInput(); if (state === "playing") pauseGame(); }
});

