"use strict";
/* 開頁耗時: bootMark is defined by a small inline script in index.html */
if (typeof window.bootMark !== "function"){ window.BOOT = { marks: [] }; window.bootMark = () => {}; }
bootMark("程式開始執行");
/* ============================================================
   O2Jam 復刻 — 原版 Skin（使用者提供的 Mania 1.2 default）
   譜面格式以 loader registry 擴充：OJN/OJM、BMS/BME、一般音樂；
   .pt/.pak 先辨識並說明，待有範例檔再接上解析器。
   Timing is driven entirely by the AudioContext clock.
   ============================================================ */
const $ = id => document.getElementById(id);
const canvas = $("game"), g = canvas.getContext("2d");
const stageWrap = $("stageWrap");

/* ---------------- cancellable jobs ----------------
   Loading many songs, the pack preview scan and the pack export all
   run as one job at a time: progress (done/total + current file) in
   the fixed bottom bar and in the panel box, a big cancel button in
   both places, and Esc cancels too. Work is time-sliced through
   makeYielder so the UI never freezes and the cancel button stays
   clickable even when thousands of small files stream past. */
/* per-frame iteration counters read by the performance HUD (cheap ints) */
const perfScan = { update: 0, draw: 0, input: 0 };
let activeJob = null; /* { kind, cancelled, finalizing, promptResolve, lastPaint } */
const JOB_LABELS = {
  load:    { name: "載入歌曲",     cancel: "✕ 取消載入" },
  preview: { name: "曲庫整理預覽", cancel: "✕ 取消整理" },
  export:  { name: "匯出統一曲包", cancel: "✕ 取消匯出" }
};
function jobCancelError(){
  const e = new Error("已取消");
  e.isJobCancel = true;
  return e;
}
const isJobCancel = e => !!(e && e.isJobCancel);
function throwIfCancelled(job){ if (job && job.cancelled) throw jobCancelError(); }
const yieldToUI = () => new Promise(r => setTimeout(r, 0));
/* await tick() inside hot loops: throws when cancelled, and yields to
   the browser at most every ~20ms of work so progress paints and the
   cancel button / Esc stay responsive without slowing the batch. */
function makeYielder(job){
  let last = performance.now();
  return async force => {
    throwIfCancelled(job);
    const now = performance.now();
    if (force || now - last >= 20){
      await yieldToUI();
      last = performance.now();
      throwIfCancelled(job);
    }
  };
}
function beginJob(kind, opts){
  if (activeJob){
    showToast("已有「" + JOB_LABELS[activeJob.kind].name +
              "」進行中，請先按取消或等它完成");
    return null;
  }
  const job = { kind, cancelled: false, finalizing: false,
                promptResolve: null, lastPaint: 0, quiet: !!(opts && opts.quiet) };
  activeJob = job;
  syncJobUI();
  /* show the progress bar: jump to the 匯入 tab while loading (e.g. after a
     drag-and-drop on the 歌曲 tab) and come back when it finishes */
  /* quiet jobs (☁ cloud song download) show progress in the song list
     instead: no tab jump, no floating bar */
  if (!job.quiet && typeof showPanelTab === "function"){
    const cur = document.querySelector(".ptabs button.selected");
    job.returnTab = cur && cur.dataset.ptab !== "load" ? cur.dataset.ptab : null;
    if (job.returnTab) showPanelTab("load");
  }
  return job;
}
function endJob(job){
  if (activeJob === job) activeJob = null;
  syncJobUI();
  if (job && job.returnTab && typeof showPanelTab === "function"){
    const cur = document.querySelector(".ptabs button.selected");
    if (cur && cur.dataset.ptab === "load") showPanelTab(job.returnTab);
  }
}
function cancelActiveJob(){
  const job = activeJob;
  if (!job) return false;
  /* Esc / cancel while the keep-or-discard prompt is up = keep the
     partial load (the safe choice; discarding needs the explicit
     捨棄 button) */
  if (job.promptResolve){ job.promptResolve(true); return true; }
  if (!job.cancelled){ job.cancelled = true; syncJobUI(); }
  return true;
}
function syncJobUI(){
  const job = activeJob;
  /* the 匯入 tab already shows this load's progress: no second bar */
  const loadTab = document.querySelector('.ptab-page[data-ptab="load"]');
  const loadVisible = !!(loadTab && !loadTab.hidden && loadTab.offsetParent !== null);
  $("jobBar").classList.toggle("show", !!job && !job.quiet && !(job.kind === "load" && loadVisible));
  $("loadCancelRow").classList.toggle("show",
    !!job && job.kind === "load" && !job.promptResolve);
  $("packCancelRow").classList.toggle("show", !!job && job.kind !== "load");
  $("jobCancelBtn").style.display = job && !job.promptResolve ? "" : "none";
  $("jobBarPrompt").classList.toggle("show", !!(job && job.promptResolve));
  if (job){
    const label = job.finalizing ? "✕ 取消並捨棄" : JOB_LABELS[job.kind].cancel;
    for (const id of ["jobCancelBtn", "loadCancelBtn", "packCancelBtn"]){
      $(id).textContent = job.cancelled ? "取消中…" : label;
      $(id).disabled = job.cancelled;
    }
  }
  /* one job at a time: load / preview / export entry points lock
     while a job runs so batches can never interleave */
  document.querySelectorAll(".loader-box .upload-btn").forEach(el => {
    if (el.tagName === "LABEL") el.classList.toggle("job-busy", !!job);
    else el.disabled = !!job;
  });
}
/* progress text (already-escaped HTML) + 0..1 fraction; paints are
   throttled so a 10k-file batch does not churn the DOM per file */
function setJobProgress(job, text, frac){
  const now = performance.now();
  if (frac != null && frac < 1 && now - job.lastPaint < 80) return;
  job.lastPaint = now;
  $("jobBarText").innerHTML = '<span class="job-name">' +
    JOB_LABELS[job.kind].name + "</span>　" + text + "（Esc 取消）";
  if (frac != null)
    $("jobBarFill").style.width =
      Math.round(Math.max(0, Math.min(1, frac)) * 100) + "%";
  if (job.kind === "load") setLoaderInfo(text, frac);
  else setPackInfo(text, frac);
}
/* after a cancelled load: keep the songs that already made it in, or
   roll the whole batch back. Resolves true = keep. */
function askKeepOrDiscard(job, text){
  return new Promise(resolve => {
    job.promptResolve = keep => {
      job.promptResolve = null;
      syncJobUI();
      resolve(keep);
    };
    $("jobBarText").innerHTML = text;
    $("jobBarFill").style.width = "100%";
    setLoaderInfo(text);
    syncJobUI();
    $("jobKeepBtn").focus();
  });
}

const DEFAULT_KEYS = ["KeyS","KeyD","KeyF","Space","KeyJ","KeyK","KeyL"];
const BG_NAMES = ["聖誕樹","快樂街","錄音棚","直播現場","喇叭屋","海底宮殿",
                  "水母之家","深藍谷","古來城","比基尼沙灘","除夕之夜","瑞雪豐年"];
const CLICK_FRAMES = [11,12,9,11,12,9,21,9,6,10,8,7];
/* most recognisable Note_Click frame per style, for picker thumbnails
   (checked against the atlas: early frames of styles 1/6/7 are tiny
   dots, so their clearest mid-animation frame is used instead) */
const FX_THUMB_FRAME = [2,1,2,8,7,1,3,6,1,4,6,1];
/* original lane geometry inside the 198px-wide playfield */
const LANE_X = [5,33,55,83,115,143,165];
const LANE_W = [28,22,28,32,28,22,28];
const LANE_TYPE = [0,1,0,2,0,1,0]; /* 0 white, 1 blue, 2 yellow(space) */
const NOTE_SRC = [ {u:225,w:28}, {u:254,w:22}, {u:277,w:32} ];
const LOOKAHEAD_S = 2.0;   /* seconds on screen at speed ×1 (see render.js draw) */
const CA_SRC = [ {u:425,w:28,h:266}, {u:455,w:22,h:480}, {u:478,w:32,h:480} ];
const KEYDOWN_SRC = [
  {u:1,v:315,w:31,h:46,x:3},{u:33,v:315,w:22,h:42,x:33},{u:56,v:315,w:30,h:46,x:54},
  {u:87,v:315,w:32,h:46,x:83},{u:120,v:315,w:30,h:46,x:114},{u:151,v:315,w:22,h:42,x:143},
  {u:174,v:315,w:31,h:46,x:164}
];
const JUDGE = { COOL:0.050, GOOD:0.105, BAD:0.160 };
const DIFFS = {
  easy:   { name:"簡單", density:0.42, chord:0.00, hold:0.10, sixteenth:0.00, missDmg:4 },
  normal: { name:"普通", density:0.66, chord:0.10, hold:0.16, sixteenth:0.05, missDmg:6 },
  hard:   { name:"困難", density:0.88, chord:0.22, hold:0.20, sixteenth:0.22, missDmg:7 }
};
const DIFF_KEYS = ["easy","normal","hard"];
const DIFF_CODES = ["EX","NX","HX"];
const GENRE_NAMES = ["Ballad","Rock","Dance","Techno","Hip-Hop","Soul/R&B","Jazz","Funk","Classical","Traditional","Etc"];
const TIER_ORDER = { easy:0, normal:1, hard:2 };
const SPEED_MIN = 0.5, SPEED_MAX = 8;

const TRACKS = [
  { id:"neon",  title:"霓虹高速公路", desc:"合成器浪潮 · 入門首選", bpm:132, beats:80, root:45, seed:101,
    chords:[0,-4,5,-2], wave:"sawtooth" },
  { id:"soda",  title:"午夜汽水", desc:"輕快放克貝斯 · 節奏感練習", bpm:112, beats:64, root:43, seed:202,
    chords:[0,5,-2,3], wave:"square" },
  { id:"rain",  title:"像素雨", desc:"高速琶音 · 手速挑戰", bpm:150, beats:96, root:47, seed:303,
    chords:[0,-2,-4,5], wave:"sawtooth" },
  { id:"warm",  title:"暖身練習曲", desc:"慢速短曲 · 熟悉鍵位", bpm:96, beats:48, root:48, seed:404,
    chords:[0,5,3,-2], wave:"triangle" }
];
const SCALE = [0,2,3,5,7,8,10];

