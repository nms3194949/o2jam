"use strict";
/* ---------------- S02: personal records for the selected chart ----------------
   Shown under the song detail box: the official record for one ruleset
   (select when the chart was played under more than one), the best run's
   judgement counts, lifetime bests, clear / FC / fail counts, the last 30
   runs as a small chart and the run list. Old-format records (before S01)
   get their own box, marked as not comparable. Everything is read from the
   score store (js/score-store.js); nothing here writes. */
let scoreDetailRule = null, scoreDetailToken = 0, scoreDetailSig = "";
function rulesetLabel(rules){
  if (!rules) return "";
  const p = [];
  p.push(rules.keys || "7K");
  p.push(rules.judgeMode === "fixed" ? "固定判定" : "BPM 判定");
  if (rules.keyTiming === "chart") p.push("按鍵音照譜面");
  if (rules.ringLane === "mirror") p.push("Mirror"); else if (rules.ringLane === "random") p.push("Random");
  if (rules.ringVis && rules.ringVis !== "none") p.push({ hidden: "Hidden", sudden: "Sudden", dark: "Dark" }[rules.ringVis] || rules.ringVis);
  p.push(rules.death ? "死亡判定開" : "死亡判定關");
  if (rules.missDmg != null) p.push("MISS 扣血 " + rules.missDmg);
  return p.join(" · ");
}
async function scoreRunsForChart(chartId){
  const db = await scoreDb();
  return idbReq(db.transaction("runs").objectStore("runs").index("chartId").getAll(chartId));
}
const fmtRunDate = t => {
  const d = new Date(t);
  return (d.getMonth() + 1) + "/" + d.getDate() + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
};
function renderScoreDetail(entry, chartIdx){
  const box = $("detailScore");
  if (!box) return;
  const token = ++scoreDetailToken;
  if (!entry || typeof scoreForRow !== "function" || typeof scoreIdx === "undefined" || !scoreIdx.ready){
    box.innerHTML = ""; scoreDetailSig = ""; return;
  }
  const ch = entry.charts[chartIdx];
  const keys = (typeof chartKeyMode === "function" && chartKeyMode(entry, ch)) || "7K";
  const sc = scoreForRow(entry, chartIdx, "current", keys);
  const list = sc.chartId ? (scoreIdx.byChart.get(sc.chartId) || []) : [];
  const legacy = typeof getRecord === "function" ? getRecord(entry, chartIdx) : null;
  /* renderDetail runs often (e.g. download progress): redraw only when the
     records shown actually changed, so an open run list stays open */
  const sig = [entry.id, chartIdx, scoreDetailRule, list.map(x => x.key + ":" + x.life.plays + ":" + x.life.lastPlayedAt).join(","),
               legacy ? legacy.score + ":" + (legacy.plays || 0) : ""].join("|");
  if (sig === scoreDetailSig && box.childElementCount){ scoreDetailToken--; return; }
  scoreDetailSig = sig;
  let html = "";
  if (list.length){
    const cur = scoreCurrentRulesetId(entry, ch, keys);
    const pick = list.find(s => s.rulesetId === scoreDetailRule) || list.find(s => s.rulesetId === cur) ||
                 list.slice().sort((a, b) => b.life.plays - a.life.plays)[0];
    scoreDetailRule = pick.rulesetId;
    const s = pick, b = s.best, L = s.life;
    html += '<div class="ds-head">我的成績</div>';
    if (list.length > 1){
      html += '<select class="ds-rule" aria-label="規則">' + list.map(x =>
        '<option value="' + escapeHtml(x.rulesetId) + '"' + (x === s ? " selected" : "") + ">" +
        escapeHtml(rulesetLabel(x.rules)) + (x.rulesetId === cur ? "（目前設定）" : "") + "</option>").join("") + "</select>";
    } else html += '<div class="ds-rule-text">' + escapeHtml(rulesetLabel(s.rules)) + (s.rulesetId === cur ? "（目前設定）" : "") + "</div>";
    if (b){
      html += '<div class="ds-best"><b class="grade-' + b.grade + '">' + b.grade + "</b> " + b.score.toLocaleString() +
        (b.fc ? ' <span class="ds-fc">FULL COMBO</span>' : "") + "</div>" +
        '<div class="ds-line">準確率 ' + b.acc.toFixed(2) + "% · 最大連擊 " + b.maxCombo + (b.maxJam ? " · JAM " + b.maxJam : "") + "</div>" +
        '<div class="ds-line ds-counts"><span class="c-cool">COOL ' + b.cool + '</span> <span class="c-good">GOOD ' + b.good +
        '</span> <span class="c-bad">BAD ' + b.bad + '</span> <span class="c-miss">MISS ' + b.miss + "</span>" +
        (b.pillsUsed ? " · 膠囊 " + b.pillsUsed : "") + "</div>" +
        '<div class="ds-line ds-dim">最佳場 ' + fmtRunDate(b.at) + "</div>";
    } else {
      html += '<div class="ds-best ds-nofc">尚未通關</div>' +
        (s.bestFail ? '<div class="ds-line">失敗最高 ' + s.bestFail.score.toLocaleString() + "</div>" : "");
    }
    html += '<div class="ds-line">歷來最高：準確率 ' + L.bestAcc.toFixed(2) + "% · 連擊 " + L.bestCombo + " · JAM " + L.bestJam + "</div>" +
      '<div class="ds-line">遊玩 ' + L.plays + " 次 · 通關 " + L.clearCount + " · 失敗 " + L.failCount + " · FC " + L.fcCount + "</div>" +
      '<canvas class="ds-chart" width="300" height="64" aria-label="最近 30 場分數"></canvas>' +
      '<details class="ds-runs"><summary>逐場紀錄（' + L.plays + " 場）</summary><div class=\"ds-runlist\">讀取中…</div></details>";
  }
  if (legacy){
    html += '<div class="ds-legacy"><div class="ds-head">舊格式紀錄</div>' +
      '<div class="ds-line">最佳 ' + legacy.score.toLocaleString() + "（" + legacy.grade + (recFc(legacy) ? "・FC" : "") + "） · 準確率 " +
      (+legacy.acc || 0).toFixed(1) + "%" + (legacy.plays ? " · 舊紀錄 " + legacy.plays + " 次" : "") + "</div>" +
      '<div class="ds-line ds-dim">S01 之前的紀錄，規則不明，不與上面的正式成績比較。</div></div>';
  }
  if (!html) html = '<div class="ds-line ds-dim">還沒有這張譜的成績。手動打完一場就會記下來。</div>';
  box.innerHTML = html;
  if (!list.length) return;
  const rid = scoreDetailRule;
  scoreRunsForChart(sc.chartId).then(all => {
    if (token !== scoreDetailToken) return;
    const runs = all.filter(r => r.rulesetId === rid && !r.deleted).sort((a, b) => a.finishedAt - b.finishedAt);
    drawScoreChart(box.querySelector(".ds-chart"), runs.slice(-30));
    const lst = box.querySelector(".ds-runlist");
    if (lst) lst.innerHTML = runs.length ? runs.slice().reverse().map(r =>
      '<div class="ds-run' + (r.clear ? "" : " fail") + '"><span>' + fmtRunDate(r.finishedAt) + "</span><b>" +
      r.score.toLocaleString() + "</b><span>" + r.grade + "</span><span>" + r.acc.toFixed(1) + "%</span><span>" +
      (r.clear ? (r.fc ? "FC" : "通關") : "失敗") + "</span></div>").join("") : "（沒有場次）";
  }).catch(() => {});
}
/* last runs as dots on a line: clears blue, fails grey, best gold */
function drawScoreChart(cv, runs){
  if (!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(120, cv.clientWidth || 240), h = 64;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  if (!runs.length) return;
  const max = Math.max(...runs.map(r => r.score)), min = Math.min(...runs.map(r => r.score));
  const span = Math.max(1, max - min);
  const x = i => runs.length === 1 ? w / 2 : 6 + i * (w - 12) / (runs.length - 1);
  const y = v => h - 8 - (v - min) / span * (h - 16);
  c.strokeStyle = "rgba(143,233,255,.5)"; c.lineWidth = 1.5;
  c.beginPath(); runs.forEach((r, i) => i ? c.lineTo(x(i), y(r.score)) : c.moveTo(x(i), y(r.score))); c.stroke();
  const bestClear = Math.max(-1, ...runs.filter(r => r.clear).map(r => r.score));
  runs.forEach((r, i) => {
    c.fillStyle = !r.clear ? "#8a8f96" : r.score === bestClear ? "#ffd84a" : "#35c4e8";
    c.beginPath(); c.arc(x(i), y(r.score), 3, 0, Math.PI * 2); c.fill();
  });
}
document.addEventListener("change", e => {
  if (!e.target.matches || !e.target.matches("#detailScore .ds-rule")) return;
  scoreDetailRule = e.target.value;
  if (typeof renderDetail === "function") renderDetail();
  e.target.blur();
});
