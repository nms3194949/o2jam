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
     附加音效包     xxx_0001.pak / _0002 … : extra sounds for a song's main
                   pak (same internal song/<id>/ folder, different file
                   name, no animation). Never replaces the main pak → add it
     同一首不同版本 a main pak whose internal song folder matches a current
                   main pak, or a .pt with the same name, but different bytes
     新歌 / 新譜面  nothing matches
   Each new .pt is paired with a main pak + its add-on paks, the way the
   game loads them, and the CSV says how many of its sounds it finds and
   how many of those only the add-on paks hold. Read only. */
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
  const vce = pak.files.filter(f => /\.vce$/i.test(f.name)).length;
  const vcq = pak.files.some(f => /\.vcq$/i.test(f.name));
  return { ids: djPakSongIds(pak.files), anim: vcq && vce > 0 ? vce : 0, sounds: new Set(pak.byBase.keys()),
           addon: djIsAddonPak(file.name) };
}
const djAnimText = n => n ? "有（" + n + " 段）" : "沒有";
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
/* the classification itself, separate from the folder walking so it can be
   tested: oldFiles / newFiles are [{ rel, name, size, pak?, pt?, same? }]
   (pak = djPakInfo result, pt = parsePt result, same = the identical
   current file, if any) */
function djmaxClassify(oldFiles, newFiles){
  const low = it => it.name.trim().toLowerCase();
  const isPak = it => /\.pak$/.test(low(it));
  const oldMainById = new Map(), oldPakByName = new Map(), oldPtByName = new Map();
  for (const it of oldFiles){
    if (isPak(it)){
      oldPakByName.set(low(it), it);
      if (it.pak && !it.pak.addon) it.pak.ids.forEach(id => { if (!oldMainById.has(id)) oldMainById.set(id, it); });
    } else oldPtByName.set(low(it).replace(/(\.pt)+\s*$/, ""), it);
  }
  const newMainById = new Map();
  for (const it of newFiles)
    if (isPak(it) && it.pak && !it.pak.addon)
      it.pak.ids.forEach(id => { if (!newMainById.has(id)) newMainById.set(id, it); });
  const rows = [];
  for (const it of newFiles){
    const pak = isPak(it);
    const row = { file: it.rel, type: pak ? "PAK" : "PT", MB: Math.round((it.size || 0) / 1048576 * 100) / 100,
                  status: "", same_as: "", anim_new: "", anim_current: "", song_id: "", pak_for_pt: "",
                  sounds: "", from_addon: "", note: "" };
    const same = it.same || null;
    if (pak){
      const p = it.pak;
      if (!p) row.note = "不是可讀的 DJMAX .pak";
      else row.song_id = p.ids.join(" ");
      const byName = oldPakByName.get(low(it));
      if (p && p.addon){
        /* add-on sound pak: find its main pak (current first, then new) */
        const mainOld = p.ids.map(id => oldMainById.get(id)).find(Boolean);
        const mainNew = p.ids.map(id => newMainById.get(id)).find(Boolean);
        const main = mainOld || mainNew;
        row.anim_new = p.anim ? "附加包（自己有 " + p.anim + " 段動畫）" : main ? "附加包（動畫在主包）" : "附加包（沒有動畫）";
        if (main){
          row.same_as = (mainOld ? "主包：" : "主包（新）：") + main.rel;
          row.anim_current = "主包" + djAnimText(main.pak.anim);
        }
        if (same){
          row.status = "完全相同（可略過）";
          if (low(same) !== low(it)) row.note = "內容和目前的 " + same.rel + " 一樣，只是檔名不同";
        } else if (byName){
          row.status = "同名附加包、內容不同";
          row.note = "目前已有同名的 " + byName.rel + "，直接複製會覆蓋它；主包不受影響";
        } else if (main){
          row.status = "附加音效包（直接加入）";
          row.note = "檔名和主包不同，不會蓋掉主包；遊戲會把它跟主包一起載入";
        } else {
          row.status = "附加音效包（找不到主包）";
          row.note = "目前和新檔案裡都沒有同一首的主包，單獨放進去用不到";
        }
      } else {
        if (p) row.anim_new = djAnimText(p.anim);
        const byId = p && p.ids.map(id => oldMainById.get(id)).find(Boolean);
        const other = same || byId || byName;
        if (other){
          row.same_as = other.rel;
          row.anim_current = other.pak ? djAnimText(other.pak.anim) : "";
        }
        const nameClash = byName && byName !== same && !(byId && byId === byName);
        if (same){
          row.status = "完全相同（可略過）";
          if (low(same) !== low(it)) row.note = "內容和目前的 " + same.rel + " 一樣，只是檔名不同";
        } else if (byId){
          row.status = "同一首不同版本";
          row.same_as = byId.rel;
          row.anim_current = djAnimText(byId.pak.anim);
          if (p.anim && !byId.pak.anim) row.note = "新版有動畫、目前沒有 → 建議換新";
          else if (!p.anim && byId.pak.anim) row.note = "目前的有動畫、新版沒有 → 建議保留目前的";
        } else if (byName){
          row.status = "新歌（檔名撞名）";
          row.same_as = byName.rel;
          row.anim_current = byName.pak ? djAnimText(byName.pak.anim) : "";
        } else row.status = "新歌";
        if (nameClash) row.note = (row.note ? row.note + "；" : "") +
          "注意：目前已有同名的 " + byName.rel + "（" + ((byName.pak && byName.pak.ids.join(" ")) || "內容不同") + "），直接複製會覆蓋，請先改名";
      }
    } else {
      const stemName = low(it).replace(/(\.pt)+\s*$/, "");
      const byName = oldPtByName.get(stemName);
      if (same){ row.status = "完全相同（可略過）"; row.same_as = same.rel; }
      else if (byName){ row.status = "同名譜面、內容不同"; row.same_as = byName.rel; }
      else row.status = "新譜面";
      if (djIs5kChart(it.name, it.pt && it.pt.mode)) row.status = "5K 譜面（不加入）";
      const warn = same && byName && byName !== same
        ? "內容和目前的 " + same.rel + " 一樣；但目前另有同名的 " + byName.rel + "（內容不同），直接複製會覆蓋"
        : same && low(same) !== low(it) ? "內容和目前的 " + same.rel + " 一樣，只是檔名不同"
        : byName && !same ? "直接複製會覆蓋目前的同名檔" : "";
      row.note = it.pt ? (it.pt.charts[0] ? it.pt.charts[0].notes.length : 0) + " 個音符・" + it.pt.label
                       : "不是可讀的 .pt";
      if (warn) row.note += "；" + warn;
    }
    rows.push(row);
  }
  /* which sound set each new pt would play with: a main pak plus its
     add-on paks, current and new together (new main paks first on ties) */
  const pool = [];
  const addPool = (it, isNew) => { if (it.pak) pool.push({ rel: it.rel, name: it.name, dir: "", ids: it.pak.ids, sounds: it.pak.sounds, anim: it.pak.anim, isNew }); };
  newFiles.filter(isPak).forEach(it => addPool(it, true));
  oldFiles.filter(isPak).forEach(it => addPool(it, false));
  const groups = djGroupPaks(pool);
  const sets = [...groups].map(([main, addons]) => ({ main, addons,
    addonOnly: new Set([].concat(...addons.map(a => [...a.sounds])).filter(n => !main.sounds.has(n))) }));
  const used7k = new Set(); /* main paks some non-5K chart plays with */
  for (const row of rows){
    if (row.type !== "PT") continue;
    const it = newFiles.find(f => f.rel === row.file);
    if (!it || !it.pt) continue;
    const names = [];
    for (const id of it.pt.referencedIds){
      const nm = it.pt.sounds.get(id);
      if (nm) names.push(baseOf(nm).toLowerCase());
    }
    let best = null, bestHit = 0, bestAdd = 0;
    for (const g of sets){
      let hit = 0, add = 0;
      for (const n of names){
        if (g.main.sounds.has(n)) hit++;
        else if (g.addonOnly.has(n)){ hit++; add++; }
      }
      if (hit > bestHit || (hit === bestHit && hit > 0 && g.main.isNew && best && !best.main.isNew)){
        bestHit = hit; bestAdd = add; best = g;
      }
    }
    if (best){
      if (row.status !== "5K 譜面（不加入）") used7k.add(best.main.rel);
      row.pak_for_pt = (best.main.isNew ? "新：" : "目前：") + best.main.rel +
        (best.addons.length ? "＋附加包 " + best.addons.length + " 個" : "");
      row.anim_new = djAnimText(best.main.anim);
      row.sounds = bestHit + " / " + it.pt.referencedIds.size;
      row.from_addon = bestAdd;
      if (bestHit < it.pt.referencedIds.size)
        row.note += "；缺 " + (it.pt.referencedIds.size - bestHit) + " 個音效（那幾個音不會出聲）";
    } else {
      row.pak_for_pt = "找不到對應的 .pak（無法發聲）";
      row.sounds = "0 / " + it.pt.referencedIds.size;
    }
  }
  /* a new song whose charts are all 5K is not added either (its add-on
     paks go with it) */
  const newMainOf = new Map();
  groups.forEach((addons, main) => { if (main.isNew){ newMainOf.set(main.rel, main); addons.forEach(a => newMainOf.set(a.rel, main)); } });
  for (const row of rows){
    if (row.type !== "PAK" || !/^(新歌|附加音效包)/.test(row.status)) continue;
    const main = newMainOf.get(row.file);
    if (main && !used7k.has(main.rel)){
      row.status = "只有 5K 譜面（不加入）";
      row.note = (row.note ? row.note + "；" : "") + "這首沒有 5K 以外的新譜面會用到它";
    }
  }
  return rows;
}
async function djmaxCompare(oldRoot, newRoot){
  const info = $("djCmpInfo");
  const tick = () => new Promise(r => setTimeout(r, 0));
  info.textContent = "列出檔案…";
  const oldFiles = await djListFolder(oldRoot), newFiles = await djListFolder(newRoot);
  if (!newFiles.length){ info.textContent = "「" + newRoot.name + "」（含子資料夾）裡沒有 .pak 或 .pt 檔。如果新檔案還是 zip／rar 壓縮檔，請先解壓縮。"; return; }
  const oldBySize = new Map();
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
    if (/\.pak$/i.test(it.name.trim())){
      try { it.pak = await djPakInfo(file); }catch(e){ it.pak = null; }
      if (k % 5 === 0){ info.textContent = "讀取目前的音效包 " + k + " / " + oldFiles.length; await tick(); }
    }
  }
  k = 0;
  for (const it of newFiles){
    k++;
    info.textContent = "讀取新檔案 " + k + " / " + newFiles.length + "：" + it.rel;
    await tick();
    const file = await it.h.getFile();
    it.size = file.size;
    for (const o of oldBySize.get(it.size) || [])
      if (await hashOf(o) === await hashOf(it)){ it.same = o; break; }
    if (/\.pak$/i.test(it.name.trim())){
      try { it.pak = await djPakInfo(file); }catch(e){ it.pak = null; }
    } else {
      try { it.pt = parsePt(await file.arrayBuffer(), it.name); }catch(e){ it.pt = null; }
    }
  }
  const rows = djmaxClassify(oldFiles, newFiles);
  const count = s => rows.filter(r => r.status === s).length;
  const pakRows = rows.filter(r => r.type === "PAK"), ptRows = rows.filter(r => r.type === "PT");
  const addonRows = pakRows.filter(r => /附加/.test(r.status) && !/^完全相同/.test(r.status));
  const live = r => r.status !== "完全相同（可略過）" && !/5K/.test(r.status);
  const ptAddon = ptRows.filter(r => r.from_addon > 0 && live(r));
  const ptShort = ptRows.filter(r => /缺 \d+ 個音效/.test(r.note) && live(r));
  info.innerHTML =
    "新檔案 " + rows.length + " 個（音效包 " + pakRows.length + "、譜面 " + ptRows.length + "）：<br>" +
    "・<b>完全相同，可略過</b>：" + count("完全相同（可略過）") + " 個<br>" +
    (addonRows.length ? "・<b>附加音效包</b>（_0001、_0002…）：" + addonRows.length +
      " 個，檔名和主包不同、不會蓋掉主包，直接加入（遊戲會跟主包一起載入）" +
      (count("附加音效包（找不到主包）") ? "，其中 " + count("附加音效包（找不到主包）") + " 個找不到主包" : "") + "<br>" : "") +
    "・<b>同一首不同版本</b>：" + count("同一首不同版本") + " 個音效包、同名譜面內容不同 " + count("同名譜面、內容不同") + " 個<br>" +
    "・<b>新歌</b>：" + (count("新歌") + count("新歌（檔名撞名）")) + " 個音效包（其中有動畫 " +
      pakRows.filter(r => /^新歌/.test(r.status) && /^有/.test(r.anim_new)).length + " 個）、新譜面 " + count("新譜面") + " 個<br>" +
    (ptAddon.length ? "・<b>會用到附加包音效的新譜面</b>：" + ptAddon.length + " 張（沒放附加包，這些音就不會出聲）<br>" : "") +
    (ptShort.length ? "・<b>音效不齊的新譜面</b>：" + ptShort.length + " 張（缺的音見 CSV 的 sounds 欄）<br>" : "") +
    (rows.some(r => /會覆蓋/.test(r.note)) ? "・<b style=\"color:#ff9b7a\">會覆蓋目前檔案的</b>：" + rows.filter(r => /會覆蓋/.test(r.note)).length + " 個（檔名相同但內容不同，複製前請先改名，見 CSV 的 note 欄）<br>" : "") +
    (ptRows.some(r => live(r) && /找不到/.test(r.pak_for_pt)) ? "・<b>找不到音效包的譜面</b>：" + ptRows.filter(r => live(r) && /找不到/.test(r.pak_for_pt)).length + " 個（放進去也不會有聲音）<br>" : "") +
    (count("5K 譜面（不加入）") ? "・<b>5K 譜面，不加入</b>：" + count("5K 譜面（不加入）") + " 個（5K 已下架，遊戲不會列出）<br>" : "") +
    (count("只有 5K 譜面（不加入）") ? "・<b>只有 5K 譜面的音效包，不加入</b>：" + count("只有 5K 譜面（不加入）") + " 個<br>" : "") +
    "完整清單 CSV 已下載（每個新檔案的判斷、對應的目前檔案、有沒有動畫、譜面找到幾個音效）。";
  const head = ["file", "type", "MB", "status", "same_as", "anim_new", "anim_current", "song_id", "pak_for_pt", "sounds", "from_addon", "note"];
  const esc = v => { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const order = { "新歌（檔名撞名）": 0, "新歌": 0, "同一首不同版本": 1, "同名譜面、內容不同": 1, "同名附加包、內容不同": 1,
                  "附加音效包（直接加入）": 2, "附加音效包（找不到主包）": 2, "新譜面": 2, "完全相同（可略過）": 3,
                  "5K 譜面（不加入）": 4, "只有 5K 譜面（不加入）": 4 };
  rows.sort((a, b) => (a.type === b.type ? 0 : a.type === "PAK" ? -1 : 1) || (order[a.status] - order[b.status]) || a.file.localeCompare(b.file));
  const csv = "\ufeff" + [head.join(",")].concat(rows.map(r => head.map(h => esc(r[h])).join(","))).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "djmax_new_files_compare.csv";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ---------- 列出 5K 檔案（5K 已下架，Dec 2026） ----------
   Read only: walks the picked folder (D:\Mania), finds every 5K chart
   with the same rule the game uses (djIs5kChart / bmsIs5kChart), and
   which DJMAX sound paks no other chart plays with once the 5K charts are
   gone. Nothing is deleted; the user deletes from the list. */
/* pure part (tested): pts [{rel, name, size, pt}] (pt = parsePt or null),
   paks [{rel, name, size, ids, sounds}], bms [{rel, size, keyMode}] */
function mania5kPlan(pts, paks, bms){
  const rows = [];
  const mb = n => Math.round((n || 0) / 1048576 * 100) / 100;
  const groups = djGroupPaks(paks.map(p => Object.assign(p, { dir: p.rel.split("/").slice(0, -1).join("/") })));
  const sets = [...groups].map(([main, addons]) => {
    const sounds = new Set(main.sounds);
    addons.forEach(a => a.sounds.forEach(n => sounds.add(n)));
    return { main, addons, sounds, k5: 0, k7: 0 };
  });
  for (const it of pts){
    const is5 = djIs5kChart(it.name, it.pt && it.pt.mode);
    let best = null, bestScore = 0;
    if (it.pt){
      const dir = it.rel.split("/").slice(0, -1).join("/");
      for (const g of sets){
        let hit = 0;
        for (const id of it.pt.referencedIds){
          const nm = it.pt.sounds.get(id);
          if (nm && g.sounds.has(baseOf(nm).toLowerCase())) hit++;
        }
        const score = hit ? hit + (g.main.dir === dir ? 100000 : 0) : 0;
        if (score > bestScore){ bestScore = score; best = g; }
      }
    }
    if (best) is5 ? best.k5++ : best.k7++;
    if (is5) rows.push({ path: it.rel, type: "DJMAX 譜面", action: "刪除", MB: mb(it.size),
                         note: best ? "音效包 " + best.main.name : "" });
  }
  for (const g of sets){
    if (g.k7) continue;
    const why = g.k5 ? "刪掉 5K 後沒有譜面會用到（只剩音效包）" : "目前就沒有譜面用到";
    [g.main].concat(g.addons).forEach(p =>
      rows.push({ path: p.rel, type: "DJMAX 音效包", action: g.k5 ? "可一起刪" : "可留可刪", MB: mb(p.size),
                  note: why + (p !== g.main ? "（" + g.main.name + " 的附加包）" : "") }));
  }
  const byDir = new Map();
  for (const b of bms){
    const dir = b.rel.split("/").slice(0, -1).join("/");
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(b);
  }
  for (const [dir, list] of byDir){
    const five = list.filter(b => bmsIs5kChart(b.keyMode));
    if (!five.length) continue;
    if (five.length === list.length)
      rows.push({ path: dir, type: "BMS 資料夾", action: "整個資料夾可刪", MB: "",
                  note: "裡面 " + list.length + " 張譜面都是 5K" });
    else five.forEach(b => rows.push({ path: b.rel, type: "BMS 譜面", action: "刪除", MB: mb(b.size),
                                       note: "同資料夾還有 " + (list.length - five.length) + " 張 7K，資料夾留著" }));
  }
  return rows;
}
async function mania5kScan(){
  const info = $("mania5kInfo");
  if (typeof window.showDirectoryPicker !== "function"){ info.textContent = "這個工具需要電腦版 Chrome 或 Edge。"; return; }
  let root;
  try { root = await window.showDirectoryPicker({ id: "o2jam-mania-root", mode: "read" }); }
  catch (e){
    if (e && e.name === "AbortError") return;
    info.textContent = "無法開啟這個資料夾（" + (e && e.message || e) + "）。";
    return;
  }
  const tick = () => new Promise(r => setTimeout(r, 0));
  const pts = [], paks = [], bms = [];
  const walk = async (dir, rel) => {
    for await (const [name, h] of dir.entries()){
      const r = rel ? rel + "/" + name : name;
      if (h.kind === "directory"){ if (!/^_cloud/i.test(name)) await walk(h, r); continue; }
      const n = name.trim().toLowerCase();
      if (/\.pt$/.test(n)) pts.push({ rel: r, name, h });
      else if (/\.pak$/.test(n)) paks.push({ rel: r, name, h });
      else if (/\.(bms|bme|bml)$/.test(n)) bms.push({ rel: r, name, h });
    }
  };
  try{
    info.textContent = "列出檔案…";
    await walk(root, "");
    let k = 0;
    const total = pts.length + paks.length + bms.length;
    const step = async label => { if (++k % 20 === 0){ info.textContent = label + " " + k + " / " + total; await tick(); } };
    for (const it of pts){
      const file = await it.h.getFile(); it.size = file.size;
      try { it.pt = parsePt(await file.arrayBuffer(), it.name); }catch(e){ it.pt = null; }
      await step("讀取譜面");
    }
    for (const it of paks){
      const file = await it.h.getFile(); it.size = file.size;
      try{
        const pak = parsePak(new Uint8Array(await file.arrayBuffer()), file.name);
        it.ids = djPakSongIds(pak.files); it.sounds = new Set(pak.byBase.keys());
      }catch(e){ it.ids = []; it.sounds = new Set(); }
      await step("讀取音效包");
    }
    for (const it of bms){
      const file = await it.h.getFile(); it.size = file.size;
      try { it.keyMode = (parseBms(await file.arrayBuffer(), it.name, settings.titleEncoding).charts[0] || {}).keyMode; }
      catch(e){ it.keyMode = ""; }
      await step("讀取 BMS");
    }
  }catch(e){ info.textContent = "掃描中斷：" + (e && e.message || e); return; }
  const rows = mania5kPlan(pts, paks, bms);
  const n = (type, action) => rows.filter(r => r.type === type && (!action || r.action === action));
  const sum = list => Math.round(list.reduce((a, r) => a + (+r.MB || 0), 0) * 10) / 10;
  const djPt = n("DJMAX 譜面"), onlyPak = n("DJMAX 音效包", "可一起刪"), idlePak = n("DJMAX 音效包", "可留可刪");
  const bmsDir = n("BMS 資料夾"), bmsPt = n("BMS 譜面");
  info.innerHTML = "「" + escapeHtml(root.name) + "」裡的 5K（只列出，沒有刪除任何檔案）：<br>" +
    "・<b>DJMAX 5K 譜面</b>：" + djPt.length + " 個（" + sum(djPt) + " MB）。檔名都含「5k」，在檔案總管的 DJMAX 資料夾搜尋 <b>5k</b> 就是這些<br>" +
    (onlyPak.length ? "・<b>刪掉 5K 後只剩音效包的歌</b>：" + onlyPak.length + " 個音效包（" + sum(onlyPak) + " MB），沒有別的譜面會用到，可一起刪：" +
      escapeHtml(onlyPak.map(r => r.path.split("/").pop()).join("、")) + "<br>" : "") +
    (idlePak.length ? "・目前就沒有譜面用到的音效包：" + idlePak.length + " 個（" + sum(idlePak) + " MB，跟 5K 無關，可留可刪）<br>" : "") +
    "・<b>BMS 5K</b>：" + (bmsDir.length ? "整個資料夾都是 5K " + bmsDir.length + " 個；" : "") + "要刪的譜面檔 " + bmsPt.length + " 個" +
      (bmsPt.length ? "（" + escapeHtml([...new Set(bmsPt.map(r => r.path.split("/").slice(-2, -1)[0]))].join("、")) + "）" : "") + "<br>" +
    "完整清單 mania_5k_files.csv 已下載。";
  const head = ["path", "type", "action", "MB", "note"];
  const esc = v => { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = "\ufeff" + [head.join(",")].concat(rows.map(r => head.map(h => esc(h === "path" ? root.name + "/" + r[h] : r[h])).join(","))).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "mania_5k_files.csv";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
