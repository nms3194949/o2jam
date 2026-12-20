"use strict";
/* ---------------- personal best per song + difficulty ----------------
   Saved in this browser (localStorage) under the row key the song list
   already uses (entry.id + ":" + chart index), so records survive
   reloading the same folder. Autoplay runs never count. */
const RECORDS_KEY = "o2jam-remake:records:v1";
/* v2 record shape (same storage key, old entries upgraded on save):
     score/grade/acc/maxCombo/maxJam/fc/clear/at — ONE best-score run, never mixed
     best: { acc, maxCombo, maxJam, fc, clear } — lifetime bests across runs
     plays, history: last 20 runs (score, grade, acc, at, mods) */
let records = {};
try{ records = JSON.parse(localStorage.getItem(RECORDS_KEY) || "{}") || {}; }catch(e){ records = {}; }
const GRADE_RANK = { F:0, D:1, C:2, B:3, A:4, S:5 };

function recordKey(entry, chartIdx){ return entry.id + ":" + chartIdx; }
function getRecord(entry, chartIdx){
  if (!entry) return null;
  const r = records[recordKey(entry, chartIdx)];
  if (r || !entry.cloudPending || typeof cloudRowRealKey !== "function") return r || null;
  return records[cloudRowRealKey(entry, chartIdx)] || null;   /* ☁ row: the downloaded song's record */
}

/* returns { isNew, prev } */
function saveRecord(entry, chartIdx, r){
  const key = recordKey(entry, chartIdx);
  const prev = records[key] || null;
  const isNew = !prev || r.score > prev.score;
  const now = Date.now();
  const pb = prev && prev.best ? prev.best
           : prev ? { acc: prev.acc, maxCombo: prev.maxCombo, maxJam: prev.maxJam || 0,
                      fc: !!prev.fc, clear: !!prev.clear } : null;
  const runRec = { score: r.score, grade: r.grade, acc: r.acc, maxCombo: r.maxCombo,
                   maxJam: r.maxJam || 0, fc: !!r.fc, clear: !!r.clear, at: now,
                   cool: r.cool, good: r.good, bad: r.bad, miss: r.miss,
                   pillsUsed: r.pillsUsed || 0, run: r.run || null };
  const base = isNew ? runRec : prev;
  const next = {
    score: base.score, grade: base.grade, acc: base.acc, maxCombo: base.maxCombo,
    maxJam: base.maxJam || 0, fc: !!base.fc, clear: !!base.clear, at: base.at,
    cool: base.cool, good: base.good, bad: base.bad, miss: base.miss,
    pillsUsed: base.pillsUsed, run: base.run || null,
    best: {
      acc: Math.max(r.acc, pb ? pb.acc : 0),
      maxCombo: Math.max(r.maxCombo, pb ? pb.maxCombo : 0),
      maxJam: Math.max(r.maxJam || 0, pb ? pb.maxJam || 0 : 0),
      fc: !!(r.fc || (pb && pb.fc)), clear: !!(r.clear || (pb && pb.clear))
    },
    plays: (prev ? prev.plays || 0 : 0) + 1,
    history: ((prev && prev.history) || []).concat([{ score: r.score, grade: r.grade,
      acc: +r.acc.toFixed(2), fc: !!r.fc, clear: !!r.clear, at: now,
      mods: r.run ? [r.run.ringLane, r.run.ringVis, r.run.judgeMode, r.run.keyTiming].join("/") : "" }]).slice(-20),
    v: 2
  };
  records[key] = next;
  try{ localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); }catch(e){}
  return { isNew, prev };
}

/* S02: which records the song list shows — the current rules (default) or
   the best clear under any rules */
const scoreViewMode = () => settings.scoreAllRules ? "any" : "current";
/* new official record for a row, or null (not played / index not ready) */
function rowScore(entry, chartIdx, keysHint){
  if (typeof scoreForRow !== "function" || typeof scoreIdx === "undefined" || !scoreIdx.ready || !entry) return null;
  return scoreForRow(entry, chartIdx, scoreViewMode(), keysHint);
}
/* FC ever achieved on this chart (lifetime), even if the best-score run was not FC */
const recFc = r => !!(r.fc || (r.best && r.best.fc));
function recordTagHtml(entry, chartIdx, keysHint){
  const sc = rowScore(entry, chartIdx, keysHint);
  if (sc && sc.summary){
    const s = sc.summary, b = s.best, fc = s.life.fcCount > 0;
    if (!b) return '<span class="rec-tag grade-F" title="還沒通關（失敗 ' + s.life.failCount + ' 次）">未通</span>';
    return '<span class="rec-tag grade-' + b.grade + '" title="最佳 ' + b.score.toLocaleString() +
      " · " + b.grade + " · 準確率 " + b.acc.toFixed(1) + "% · 最大連擊 " + b.maxCombo +
      " · 遊玩 " + s.life.plays + " 次" + (fc ? " · Full Combo " + s.life.fcCount + " 次" : "") + '">' +
      b.grade + (fc ? "<b>FC</b>" : "") + "</span>";
  }
  const r = getRecord(entry, chartIdx);
  if (!r) return "";
  /* old-format record (before S01): shown, marked, never mixed in */
  return '<span class="rec-tag legacy grade-' + r.grade + '" title="舊格式紀錄（S01 之前）：最佳 ' + r.score.toLocaleString() +
    " · " + r.grade + " · 準確率 " + r.acc.toFixed(1) + "%" + (recFc(r) ? " · Full Combo" : "") +
    '，規則不明，不與新紀錄比較">' + r.grade + (recFc(r) ? "<b>FC</b>" : "") + "</span>";
}
function recordSummary(entry, chartIdx){
  const sc = rowScore(entry, chartIdx);
  if (sc && sc.summary){
    const b = sc.summary.best;
    return b ? "最佳 " + b.score.toLocaleString() + "（" + b.grade + (sc.summary.life.fcCount ? "・FC" : "") + "）"
             : "尚未通關";
  }
  const r = getRecord(entry, chartIdx);
  if (r) return "舊紀錄 " + r.score.toLocaleString() + "（" + r.grade + (recFc(r) ? "・FC" : "") + "）";
  return r ? "最佳 " + r.score.toLocaleString() + "（" + r.grade + (recFc(r) ? "・FC" : "") + "）" : "";
}
