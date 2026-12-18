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
