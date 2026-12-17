"use strict";
/* ---------------- personal best per song + difficulty ----------------
   Saved in this browser (localStorage) under the row key the song list
   already uses (entry.id + ":" + chart index), so records survive
   reloading the same folder. Autoplay runs never count. */
const RECORDS_KEY = "o2jam-remake:records:v1";
let records = {};
try{ records = JSON.parse(localStorage.getItem(RECORDS_KEY) || "{}") || {}; }catch(e){ records = {}; }
const GRADE_RANK = { F:0, D:1, C:2, B:3, A:4, S:5 };

function recordKey(entry, chartIdx){ return entry.id + ":" + chartIdx; }
function getRecord(entry, chartIdx){ return entry ? records[recordKey(entry, chartIdx)] || null : null; }

/* returns { isNew, prev } */
function saveRecord(entry, chartIdx, r){
  const key = recordKey(entry, chartIdx);
  const prev = records[key] || null;
  const isNew = !prev || r.score > prev.score;
  const next = {
    score: Math.max(r.score, prev ? prev.score : 0),
    grade: !prev || GRADE_RANK[r.grade] > GRADE_RANK[prev.grade] ? r.grade : prev.grade,
    acc: Math.max(r.acc, prev ? prev.acc : 0),
    maxCombo: Math.max(r.maxCombo, prev ? prev.maxCombo : 0),
    maxJam: Math.max(r.maxJam || 0, prev ? prev.maxJam || 0 : 0),
    fc: !!(r.fc || (prev && prev.fc)),
    clear: !!(r.clear || (prev && prev.clear)),
    plays: (prev ? prev.plays || 0 : 0) + 1,
    at: isNew ? Date.now() : prev.at
  };
  records[key] = next;
  try{ localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); }catch(e){}
  return { isNew, prev };
}

function recordTagHtml(entry, chartIdx){
  const r = getRecord(entry, chartIdx);
  if (!r) return "";
  return '<span class="rec-tag grade-' + r.grade + '" title="最佳 ' + r.score.toLocaleString() +
    " · " + r.grade + " · 準確率 " + r.acc.toFixed(1) + "% · 最大連擊 " + r.maxCombo +
    (r.fc ? " · Full Combo" : "") + '">' + r.grade + (r.fc ? "<b>FC</b>" : "") + "</span>";
}
function recordSummary(entry, chartIdx){
  const r = getRecord(entry, chartIdx);
  return r ? "最佳 " + r.score.toLocaleString() + "（" + r.grade + (r.fc ? "・FC" : "") + "）" : "";
}
