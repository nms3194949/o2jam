"use strict";
/* ---------------- 接下來可以試 ----------------
   Three songs to play next, picked from the player's own plays, shown on
   the result screen and above the song list (no filter to open):
     穩穩過    a bit below the skill: good accuracy is within reach
     挑戰      about at the skill: hard but playable now
     未來目標  still too hard; says how much more skill it takes
   All three use 對你的難度 % (recoForYou in recommend.js). Songs never
   played come first; the format (O2Jam / BMS / DJMAX) follows what the
   player usually plays. The picks stay the same until another run is
   saved (the skill may have moved) or 換一批 is pressed. A click opens
   the song's start card; ☁ songs download when it starts. */
const NEXT_SLOTS = [
  { key: "steady",    name: "穩穩過",   lo: 24, hi: 42, aim: 33 },
  { key: "challenge", name: "挑戰",     lo: 48, hi: 65, aim: 56 },
  { key: "future",    name: "未來目標", lo: 71, hi: 86, aim: 77 }
];
const nextPicks = { stamp: "", list: [], shown: new Set(), prev: null, gain: null };

/* skill at which rating R would be a 挑戰 (55 %) */
function nextSkillFor(R){
  let a = 0.3, b = 90;
  for (let i = 0; i < 40; i++){ const m = (a + b) / 2; if (recoPctOf(R, m) > 55) a = m; else b = m; }
  return b;
}
const nextSongKey = e => (typeof songDisplayTitle === "function" ? songDisplayTitle(e) : e.title || "")
  .toLowerCase().replace(/[\[(（【].*?[\])）】]/g, "").replace(/\s+/g, "") || e.id;

function nextPicksBuild(){
  const S = recoModel.skill;
  if (!(S > 0) || !recoModel.plays) return [];
  const pools = NEXT_SLOTS.map(() => []);
  const cur = playEntry ? nextSongKey(playEntry) : "";
  const kinds = recoModel.kinds || {}, totalK = Object.values(kinds).reduce((s, n) => s + n, 0);
  for (const entry of library){
    if (entry.kind === "builtin" || String(entry.id).startsWith("builtin:")) continue;
    for (let i = 0; i < entry.charts.length; i++){
      const ch = entry.charts[i];
      if ((ch.notes.length || ch.headerNoteCount || 0) < 150) continue;
      const fy = recoForYou(entry, i);
      if (!fy) continue;
      const s = NEXT_SLOTS.findIndex(x => fy.pct >= x.lo && fy.pct <= x.hi);
      if (s < 0 || chartKeyMode(entry, ch) === "5K") continue;
      const r = scoreForRow(entry, i, "any", "7K"), sum = r && r.summary;
      const lg = sum ? null : getRecord(entry, i);
      const acc = sum && sum.life ? sum.life.bestAcc : lg ? lg.acc : null;
      if (acc != null && acc >= 95) continue;                    /* already done well */
      pools[s].push({ entry, idx: i, fy, acc });
    }
  }
  const used = new Set([cur]), out = [];
  NEXT_SLOTS.forEach((slot, s) => {
    let best = null, bestV = -Infinity;
    for (const c of pools[s]){
      const k = nextSongKey(c.entry);
      if (used.has(k)) continue;
      const share = totalK ? (kinds[c.entry.kind] || 0) / totalK : 1;
      const v = -Math.abs(c.fy.pct - slot.aim) / 8            /* near the slot's aim */
        + (c.acc == null ? 1 : 0)                             /* new to the player */
        + Math.log(share + 0.03) * 0.5                        /* a format they play */
        - (nextPicks.shown.has(k) ? 6 : 0)                    /* not offered lately */
        + Math.random() * 2;
      if (v > bestV){ bestV = v; best = { ...c, slot, k }; }
    }
    if (best){ used.add(best.k); out.push(best); }
  });
  if (nextPicks.shown.size > 90) nextPicks.shown.clear();
  for (const p of out) nextPicks.shown.add(p.k);
  return out;
}

/* called after every 推薦 refresh (new run saved, library / cloud loaded) */
function nextPicksUpdate(force){
  if (state === "playing" || state === "paused") return;
  if (!recoModel.ready || typeof scoreIdx === "undefined") return;
  const stamp = recoModel.plays + "|" + (recoModel.lastAt || 0);
  /* a pick whose song left the library (☁ row became the real one) is re-linked */
  const alive = nextPicks.list.length === 3 && nextPicks.list.every(p => library.includes(p.entry));
  if (force || stamp !== nextPicks.stamp || !alive){
    nextPicks.stamp = stamp;
    nextPicks.list = nextPicksBuild();
  }
  /* ▲▼ only for a run just played, not for a library / cloud / import
     that brought older plays in */
  const p0 = nextPicks.prev;
  if (p0 && recoModel.lastAt > p0.at) nextPicks.gain = recoModel.plays - p0.plays <= 2 ? recoModel.skill - p0.skill : null;
  nextPicks.prev = recoModel.skill > 0 ? { skill: recoModel.skill, at: recoModel.lastAt, plays: recoModel.plays } : null;
  nextPicksRender();
}
function nextPickNote(p, short){
  const est = Math.round(RECO_ACC_LO + (RECO_ACC_HI - RECO_ACC_LO) * (1 - p.fy.pct / 100));
  if (p.slot.key === "future"){
    const need = nextSkillFor(p.fy.R) - p.fy.S;
    if (short) return "實力再 +" + Math.max(0.1, need).toFixed(1);
    return "實力再 +" + Math.max(0.1, need).toFixed(1) + " 就適合挑戰";
  }
  if (short) return "預估約 " + est + "%";
  return (p.acc != null ? "你最好 " + p.acc.toFixed(1) + "%，" : "沒玩過，") + "預估準確率約 " + est + "%";
}
function nextPicksRender(){
  for (const box of document.querySelectorAll(".next-picks")){
    const list = nextPicks.list;
    box.hidden = !list.length || (box.dataset.next === "result" && !!(stats && stats.beatTest));
    if (box.hidden) continue;
    const g = nextPicks.gain;
    box.innerHTML = '<div class="np-head"><span>接下來可以試 · 你的實力 ' + recoModel.skill.toFixed(1) +
      (g != null && Math.abs(g) >= 0.05 ? (g > 0 ? "（▲" : "（▼") + Math.abs(g).toFixed(1) + "）" : "") +
      '</span><button type="button" data-np="more">換一批</button></div><div class="np-rows">' +
      list.map((p, i) => {
        const ch = p.entry.charts[p.idx];
        const meta = (ch.label || "") + (ch.level ? " Lv." + ch.level : "");
        return '<button type="button" class="np-pick np-' + p.slot.key + '" data-np="' + i + '" title="' + escapeHtml(songDisplayTitle(p.entry) + "｜" + nextPickNote(p)) + '">' +
          '<span class="np-tag">' + p.slot.name + "</span><b>" + escapeHtml(songDisplayTitle(p.entry)) + "</b><i>" + p.fy.pct + "%</i>" +
          "<small>" + escapeHtml(meta + " · " + nextPickNote(p, box.dataset.next === "list")) + "</small></button>";
      }).join("") + "</div>";
  }
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest(".next-picks [data-np]");
  if (!b) return;
  b.blur();
  if (b.dataset.np === "more"){ nextPicksUpdate(true); return; }
  const p = nextPicks.list[+b.dataset.np];
  if (!p || state === "playing" || state === "paused") return;
  quitToMenu();
  selectEntry(p.entry, p.idx);
});
