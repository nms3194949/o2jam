"use strict";
/* ---------------- DJMAX 動畫統計 (developer tool) ----------------
   Reads every .pak under a folder the user picks (read only), lists what
   each pak holds besides audio, and reports which songs carry a BGA
   animation (PNG frame sequences + .vce scripts + .vcq cue list) versus
   only still eyecatch art. Output: summary in the settings page + CSV. */
async function djmaxBgaScan(){
  const info = $("djBgaInfo");
  if (typeof window.showDirectoryPicker !== "function"){ showToast("這個工具需要 Chrome 或 Edge"); return; }
  let root;
  try { root = await window.showDirectoryPicker({ id: "o2jam-djmax-root", mode: "read" }); }
  catch (e){ return; }
  const paks = [];
  const walk = async (dir, rel) => {
    for await (const [name, h] of dir.entries()){
      const r = rel ? rel + "/" + name : name;
      if (h.kind === "directory") await walk(h, r);
      else if (/\.pak$/i.test(name)) paks.push({ rel: r, h });
    }
  };
  info.textContent = "尋找 .pak…";
  await walk(root, "");
  if (!paks.length){ info.textContent = "這個資料夾裡沒有 .pak（請選 D:\\Mania\\DJMAX）。"; return; }
  paks.sort((a, b) => a.rel.localeCompare(b.rel));
  const rows = [], extTotal = {};
  let i = 0;
  for (const it of paks){
    i++;
    info.textContent = "讀取音效包 " + i + " / " + paks.length + "：" + it.rel;
    const row = { pak: it.rel, mb: 0, files: 0, audio: 0, eyecatch: 0, png: 0, bgaImg: 0,
                  vce: 0, vcq: 0, video: 0, other: "", hasBga: false, error: "" };
    try{
      const file = await it.h.getFile();
      row.mb = Math.round(file.size / 1048576 * 10) / 10;
      const pak = parsePak(new Uint8Array(await file.arrayBuffer()), file.name);
      const other = {};
      for (const f of pak.files){
        row.files++;
        const ext = ((f.name.match(/\.[^.]+$/) || [""])[0]).toLowerCase();
        extTotal[ext] = (extTotal[ext] || 0) + 1;
        if (/^\.(ogg|wav|mp3)$/.test(ext)) row.audio++;
        else if (/eyecatch/i.test(f.path)) row.eyecatch++;
        else if (ext === ".vce") row.vce++;
        else if (ext === ".vcq") row.vcq++;
        else if (/^\.(avi|mp4|wmv|mpg|mpeg|swf|flv|ogv|webm)$/.test(ext)) row.video++;
        else if (/^\.(png|jpg|jpeg|bmp|tga|dds)$/.test(ext)){ row.bgaImg++; if (ext === ".png") row.png++; }
        else other[ext || "(無)"] = (other[ext || "(無)"] || 0) + 1;
      }
      row.other = Object.entries(other).map(([k, v]) => k + "×" + v).join(" ");
      row.hasBga = row.vce > 0 || row.vcq > 0 || row.video > 0 || row.bgaImg > 0;
    }catch(e){ row.error = String(e && e.message || e); }
    rows.push(row);
    await new Promise(r => setTimeout(r, 0));
  }
  const withAnim = rows.filter(r => r.vce > 0 || r.vcq > 0);
  const withVideo = rows.filter(r => r.video > 0);
  const imgOnly = rows.filter(r => r.hasBga && !r.vce && !r.vcq && !r.video);
  const still = rows.filter(r => !r.hasBga && !r.error);
  const failed = rows.filter(r => r.error);
  info.innerHTML =
    "共 " + rows.length + " 個音效包：<b>有動畫腳本（.vce／.vcq）" + withAnim.length + " 個</b>" +
    (withVideo.length ? "、含影片檔 " + withVideo.length + " 個" : "") +
    (imgOnly.length ? "、只有背景圖片 " + imgOnly.length + " 個" : "") +
    "、只有封面 " + still.length + " 個" +
    (failed.length ? "、讀取失敗 " + failed.length + " 個" : "") +
    "。<br>全部檔案類型：" + escapeHtml(Object.entries(extTotal).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => (k || "(無)") + "×" + v).join("　")) +
    "<br>清單 CSV 已下載，把它傳給 Claude 就能分析。";
  const head = ["pak", "MB", "files", "audio", "eyecatch", "bga_images", "png", "vce", "vcq", "video", "other", "has_bga", "error"];
  const esc = v => { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = "\ufeff" + [head.join(",")].concat(rows.map(r =>
    [r.pak, r.mb, r.files, r.audio, r.eyecatch, r.bgaImg, r.png, r.vce, r.vcq, r.video, r.other, r.hasBga ? 1 : 0, r.error]
      .map(esc).join(","))).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "djmax_bga_scan.csv";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ---------------- 比對新的 DJMAX 檔案 (developer tool) ----------------
   Pick the current DJMAX folder, then the folder with the new files.
   Every new .pak / .pt is classified against the current set:
     完全相同      byte-identical to a current file (size + SHA-1) → skip it
     同一首不同版本 a pak whose internal song folder (song/<id>/…) matches a
                   current pak, or a .pt with the same name, but different bytes
     新歌 / 新譜面  nothing matches
   and each pak is checked for the DJMAX animation (.vcq + .vce). Read only. */
async function djSha1(buf){
  const h = await crypto.subtle.digest("SHA-1", buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function djListFolder(root){
  const out = [];
  const walk = async (dir, rel) => {
    for await (const [name, h] of dir.entries()){
      const r = rel ? rel + "/" + name : name;
      if (h.kind === "directory") await walk(h, r);
      else if (/\.(pak|pt)$/i.test(name.trim())) out.push({ rel: r, name, h });
    }
  };
  await walk(root, "");
  return out;
}
/* pak summary: internal song ids, animation, sound names (for pt pairing) */
async function djPakInfo(file){
  const buf = new Uint8Array(await file.arrayBuffer());
  const pak = parsePak(buf, file.name);
  const ids = new Set();
  for (const f of pak.files){
    const m = f.path.replace(/\\/g, "/").match(/^song\/([^/]+)\//i);
    if (m) ids.add(m[1].toLowerCase());
  }
  const vce = pak.files.filter(f => /\.vce$/i.test(f.name)).length;
  const vcq = pak.files.some(f => /\.vcq$/i.test(f.name));
  return { ids: [...ids], anim: vcq && vce > 0 ? vce : 0, sounds: new Set(pak.byBase.keys()) };
}
/* the browser only opens a folder picker straight from a click, so the two
   folders are picked with two separate buttons */
const djCmp = { oldRoot: null };
async function djmaxComparePickOld(){
  const info = $("djCmpInfo");
  if (typeof window.showDirectoryPicker !== "function"){ info.textContent = "這個工具需要電腦版 Chrome 或 Edge。"; return; }
  try { djCmp.oldRoot = await window.showDirectoryPicker({ id: "o2jam-djmax-root", mode: "read" }); }
  catch (e){
    if (e && e.name === "AbortError") return;
    info.textContent = "無法開啟這個資料夾（" + (e && e.message || e) + "）。瀏覽器不允許直接選「下載」「桌面」這類系統資料夾，請選它裡面的子資料夾。";
    return;
  }
  info.textContent = "目前的資料夾：" + djCmp.oldRoot.name + "　→ 接著按「② 選新檔案的資料夾」";
  $("djCmpBtn2").disabled = false;
}
async function djmaxComparePickNew(){
  const info = $("djCmpInfo");
  if (!djCmp.oldRoot){ info.textContent = "請先按「① 選目前的 DJMAX 資料夾」。"; return; }
  let newRoot;
  try { newRoot = await window.showDirectoryPicker({ id: "o2jam-djmax-new", mode: "read" }); }
  catch (e){
    if (e && e.name === "AbortError") return;
    info.textContent = "無法開啟這個資料夾（" + (e && e.message || e) + "）。瀏覽器不允許直接選「下載」「桌面」這類系統資料夾，請把新檔案放進一個子資料夾再選它。";
    return;
  }
  try { await djmaxCompare(djCmp.oldRoot, newRoot); }
  catch (e){ info.textContent = "比對中斷：" + (e && e.message || e); }
}
async function djmaxCompare(oldRoot, newRoot){
  const info = $("djCmpInfo");
  const tick = () => new Promise(r => setTimeout(r, 0));
  info.textContent = "列出檔案…";
  const oldFiles = await djListFolder(oldRoot), newFiles = await djListFolder(newRoot);
  if (!newFiles.length){ info.textContent = "「" + newRoot.name + "」（含子資料夾）裡沒有 .pak 或 .pt 檔。如果新檔案還是 zip／rar 壓縮檔，請先解壓縮。"; return; }
  /* current set: sizes (+ hash on demand), pak song ids, pt names */
  const oldBySize = new Map(), oldPakById = new Map(), oldPtByName = new Map(), oldPakByName = new Map();
  const hashCache = new Map();
  const hashOf = async it => {
    if (!hashCache.has(it)) hashCache.set(it, await djSha1(await (await it.h.getFile()).arrayBuffer()));
    return hashCache.get(it);
  };
  let k = 0;
  for (const it of oldFiles){
    k++;
    const file = await it.h.getFile();
    it.size = file.size;
    if (!oldBySize.has(it.size)) oldBySize.set(it.size, []);
    oldBySize.get(it.size).push(it);
    const low = it.name.trim().toLowerCase();
    if (/\.pak$/.test(low)){
      oldPakByName.set(low, it);
      try{
        it.pak = await djPakInfo(file);
        it.pak.ids.forEach(id => { if (!oldPakById.has(id)) oldPakById.set(id, it); });
      }catch(e){ it.pak = null; }
      if (k % 5 === 0){ info.textContent = "讀取目前的音效包 " + k + " / " + oldFiles.length; await tick(); }
    } else oldPtByName.set(low.replace(/(\.pt)+\s*$/, ""), it);
  }
  const identicalTo = async it => {
    for (const o of oldBySize.get(it.size) || [])
      if (await hashOf(o) === await hashOf(it)) return o;
    return null;
  };
  const rows = [];
  const newPaks = [];
  k = 0;
  for (const it of newFiles){
    k++;
    info.textContent = "比對新檔案 " + k + " / " + newFiles.length + "：" + it.rel;
    await tick();
    const file = await it.h.getFile();
    it.size = file.size;
    const low = it.name.trim().toLowerCase(), isPak = /\.pak$/.test(low);
    const row = { file: it.rel, type: isPak ? "PAK" : "PT", MB: Math.round(file.size / 1048576 * 100) / 100,
                  status: "", same_as: "", anim_new: "", anim_current: "", song_id: "", pak_for_pt: "", note: "" };
    const same = await identicalTo(it);
    if (isPak){
      let p = null;
      try { p = await djPakInfo(file); }catch(e){ row.note = "不是可讀的 DJMAX .pak"; }
      if (p){
        newPaks.push({ it, p });
        row.song_id = p.ids.join(" ");
        row.anim_new = p.anim ? "有（" + p.anim + " 段）" : "沒有";
      }
      const byId = p && p.ids.map(id => oldPakById.get(id)).find(Boolean);
      const byName = oldPakByName.get(low);
      const other = same || byId || byName;
      if (other){
        row.same_as = other.rel;
        row.anim_current = other.pak ? (other.pak.anim ? "有（" + other.pak.anim + " 段）" : "沒有") : "";
      }
      const nameClash = byName && byName !== same && !(byId && byId === byName);
      if (same){
        row.status = "完全相同（可略過）";
        if (same.name.trim().toLowerCase() !== low) row.note = "內容和目前的 " + same.rel + " 一樣，只是檔名不同";
      } else if (byId){
        row.status = "同一首不同版本";
        row.same_as = byId.rel;
        row.anim_current = byId.pak.anim ? "有（" + byId.pak.anim + " 段）" : "沒有";
        if (p.anim && !byId.pak.anim) row.note = "新版有動畫、目前沒有 → 建議換新";
        else if (!p.anim && byId.pak.anim) row.note = "目前的有動畫、新版沒有 → 建議保留目前的";
      } else if (byName){
        row.status = "新歌（檔名撞名）";
        row.same_as = byName.rel;
        row.anim_current = byName.pak ? (byName.pak.anim ? "有（" + byName.pak.anim + " 段）" : "沒有") : "";
      } else row.status = "新歌";
      if (nameClash) row.note = (row.note ? row.note + "；" : "") +
        "注意：目前已有同名的 " + byName.rel + "（" + ((byName.pak && byName.pak.ids.join(" ")) || "內容不同") + "），直接複製會覆蓋，請先改名";
    } else {
      const stemName = low.replace(/(\.pt)+\s*$/, "");
      const byName = oldPtByName.get(stemName);
      if (same){ row.status = "完全相同（可略過）"; row.same_as = same.rel; }
      else if (byName){ row.status = "同名譜面、內容不同"; row.same_as = byName.rel; }
      else row.status = "新譜面";
      const warn = same && byName && byName !== same
        ? "內容和目前的 " + same.rel + " 一樣；但目前另有同名的 " + byName.rel + "（內容不同），直接複製會覆蓋"
        : same && same.name.trim().toLowerCase() !== low ? "內容和目前的 " + same.rel + " 一樣，只是檔名不同"
        : byName && !same ? "直接複製會覆蓋目前的同名檔" : "";
      try{
        const pt = parsePt(await file.arrayBuffer(), it.name);
        it.pt = pt;
        row.note = (pt.charts[0] ? pt.charts[0].notes.length : 0) + " 個音符・" + pt.label;
      }catch(e){ row.note = "不是可讀的 .pt"; }
      if (warn) row.note += "；" + warn;
    }
    rows.push(row);
  }
  /* which pak each new pt would play with (new paks first, then current) */
  const pakPool = newPaks.map(x => ({ rel: x.it.rel, sounds: x.p.sounds, anim: x.p.anim, isNew: true }))
    .concat(oldFiles.filter(o => o.pak).map(o => ({ rel: o.rel, sounds: o.pak.sounds, anim: o.pak.anim, isNew: false })));
  for (const row of rows){
    if (row.type !== "PT") continue;
    const it = newFiles.find(f => f.rel === row.file);
    if (!it || !it.pt) continue;
    let best = null, bestHit = 0;
    for (const pk of pakPool){
      let hit = 0;
      for (const id of it.pt.referencedIds){
        const nm = it.pt.sounds.get(id);
        if (nm && pk.sounds.has(baseOf(nm).toLowerCase())) hit++;
      }
      if (hit > bestHit || (hit === bestHit && hit > 0 && pk.isNew && best && !best.isNew)){ bestHit = hit; best = pk; }
    }
    if (best){
      row.pak_for_pt = (best.isNew ? "新：" : "目前：") + best.rel;
      row.anim_new = best.anim ? "有（" + best.anim + " 段）" : "沒有";
    } else row.pak_for_pt = "找不到對應的 .pak（無法發聲）";
  }
  const count = s => rows.filter(r => r.status === s).length;
  const pakRows = rows.filter(r => r.type === "PAK"), ptRows = rows.filter(r => r.type === "PT");
  info.innerHTML =
    "新檔案 " + rows.length + " 個（音效包 " + pakRows.length + "、譜面 " + ptRows.length + "）：<br>" +
    "・<b>完全相同，可略過</b>：" + count("完全相同（可略過）") + " 個<br>" +
    "・<b>同一首不同版本</b>：" + count("同一首不同版本") + " 個音效包、同名譜面內容不同 " + count("同名譜面、內容不同") + " 個<br>" +
    "・<b>新歌</b>：" + (count("新歌") + count("新歌（檔名撞名）")) + " 個音效包（其中有動畫 " +
      pakRows.filter(r => /^新歌/.test(r.status) && /^有/.test(r.anim_new)).length + " 個）、新譜面 " + count("新譜面") + " 個<br>" +
    (rows.some(r => /會覆蓋/.test(r.note)) ? "・<b style=\"color:#ff9b7a\">會覆蓋目前檔案的</b>：" + rows.filter(r => /會覆蓋/.test(r.note)).length + " 個（檔名相同但內容不同，複製前請先改名，見 CSV 的 note 欄）<br>" : "") +
    (ptRows.some(r => /找不到/.test(r.pak_for_pt)) ? "・<b>找不到音效包的譜面</b>：" + ptRows.filter(r => /找不到/.test(r.pak_for_pt)).length + " 個（放進去也不會有聲音）<br>" : "") +
    "完整清單 CSV 已下載（每個新檔案的判斷、對應的目前檔案、有沒有動畫）。";
  const head = ["file", "type", "MB", "status", "same_as", "anim_new", "anim_current", "song_id", "pak_for_pt", "note"];
  const esc = v => { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const order = { "完全相同（可略過）": 3, "同一首不同版本": 1, "同名譜面、內容不同": 1, "新歌（檔名撞名）": 0, "新歌": 0, "新譜面": 2 };
  rows.sort((a, b) => (a.type === b.type ? 0 : a.type === "PAK" ? -1 : 1) || (order[a.status] - order[b.status]) || a.file.localeCompare(b.file));
  const csv = "\ufeff" + [head.join(",")].concat(rows.map(r => head.map(h => esc(r[h])).join(","))).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "djmax_new_files_compare.csv";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
