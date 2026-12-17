"use strict";
/* ---------------- remembered song folders (永久本機曲庫) ----------------
   Chrome / Edge: a folder picked with "記住資料夾" is stored as a
   FileSystemDirectoryHandle in IndexedDB (only the handle — no copies
   of your files). On the next visit the folders are listed and, if the
   browser still grants read access, loaded automatically; otherwise one
   click re-grants access (browsers require a click for that). Files are
   always read locally through the normal loader; nothing is uploaded.
   Browsers without the File System Access API (Firefox, Safari) keep the
   normal file / folder / zip / .o2pack import. */
const LIB_DB = "o2jam-remake-library", LIB_STORE = "folders";
const libFolders = { list: [], supported: typeof window.showDirectoryPicker === "function", busy: false };

function libDb(){
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("no indexedDB"));
    const req = indexedDB.open(LIB_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LIB_STORE)) db.createObjectStore(LIB_STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function libTx(mode, fn){
  const db = await libDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LIB_STORE, mode), st = tx.objectStore(LIB_STORE);
    let out;
    Promise.resolve(fn(st)).then(v => { out = v; });
    tx.oncomplete = () => { db.close(); resolve(out); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}
const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function libLoadList(){
  try{ libFolders.list = (await libTx("readonly", st => reqP(st.getAll()))) || []; }
  catch(e){ libFolders.list = []; }
  libFolders.list.sort((a, b) => a.addedAt - b.addedAt);
  return libFolders.list;
}
async function libPut(rec){ await libTx("readwrite", st => reqP(st.put(rec))); }
async function libDelete(id){ await libTx("readwrite", st => reqP(st.delete(id))); }

/* recursive walk → [{ file, path }] with paths like webkitRelativePath */
async function libWalk(dir, prefix, out, job){
  for await (const [name, h] of dir.entries()){
    if (job && job.cancelled) return out;
    if (name.startsWith(".")) continue;
    const path = prefix + "/" + name;
    if (h.kind === "directory") await libWalk(h, path, out, job);
    else {
      try{ out.push({ file: await h.getFile(), path }); }catch(e){ /* unreadable file: skip */ }
    }
  }
  return out;
}
async function libPermission(rec, ask){
  const h = rec.handle;
  if (!h || typeof h.queryPermission !== "function") return "granted"; /* test doubles */
  let p = await h.queryPermission({ mode: "read" });
  if (p !== "granted" && ask) p = await h.requestPermission({ mode: "read" });
  return p;
}
async function libLoadFolder(rec, ask){
  if (libFolders.busy) return false;
  const perm = await libPermission(rec, ask);
  if (perm !== "granted"){ rec._needsGrant = true; renderLibFolders(); return false; }
  rec._needsGrant = false;
  libFolders.busy = true;
  const job = beginJob("load");
  if (!job){ libFolders.busy = false; return false; }
  try{
    setJobProgress(job, "讀取資料夾「" + rec.name + "」…", 0);
    const items = await libWalk(rec.handle, rec.name, [], job);
    if (job.cancelled){ endJob(job); return false; }
    rec.lastLoaded = Date.now(); rec.fileCount = items.length;
    libPut({ id: rec.id, name: rec.name, handle: rec.handle, addedAt: rec.addedAt,
             lastLoaded: rec.lastLoaded, fileCount: rec.fileCount }).catch(() => {});
    await handleFiles(items, job);          /* handleFiles ends the job */
    return true;
  }catch(e){
    try{ endJob(job); }catch(_){}
    showToast("讀取資料夾失敗：" + (e && e.message || e));
    return false;
  }finally{
    libFolders.busy = false;
    renderLibFolders();
  }
}
async function libAddFolder(){
  if (!libFolders.supported){
    showToast("這個瀏覽器不支援記住資料夾，請用 Chrome 或 Edge"); return;
  }
  let handle;
  try{ handle = await window.showDirectoryPicker({ id: "o2jam-songs", mode: "read" }); }
  catch(e){ return; /* cancelled */ }
  for (const r of libFolders.list){
    try{ if (r.handle && await r.handle.isSameEntry(handle)){ showToast("這個資料夾已經記住了"); return libLoadFolder(r, true); } }catch(e){}
  }
  const rec = { id: "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                name: handle.name, handle, addedAt: Date.now(), lastLoaded: 0, fileCount: 0 };
  try{ await libPut(rec); }catch(e){ showToast("無法儲存資料夾（瀏覽器儲存空間被封鎖？）"); return; }
  libFolders.list.push(rec);
  renderLibFolders();
  await libLoadFolder(rec, false);
}
async function libRemoveFolder(id){
  await libDelete(id).catch(() => {});
  libFolders.list = libFolders.list.filter(r => r.id !== id);
  renderLibFolders();
  showToast("已移除（只是不再記住，檔案不受影響）");
}
async function libLoadAll(ask){
  for (const r of libFolders.list){
    // eslint-disable-next-line no-await-in-loop
    await libLoadFolder(r, ask);
  }
}
function fmtAgo(ts){
  if (!ts) return "尚未載入";
  const d = new Date(ts), z = n => String(n).padStart(2, "0");
  return (d.getMonth() + 1) + "/" + z(d.getDate()) + " " + z(d.getHours()) + ":" + z(d.getMinutes());
}
function renderLibFolders(){
  const box = $("libFolders"); if (!box) return;
  $("libAddBtn").disabled = !libFolders.supported;
  $("libUnsupported").hidden = libFolders.supported;
  if (!libFolders.list.length){
    box.innerHTML = libFolders.supported ? '<p class="hint" style="margin:6px 0 0">還沒有記住的資料夾。</p>' : "";
    return;
  }
  box.innerHTML = libFolders.list.map(r =>
    '<div class="lib-row" data-id="' + escapeHtml(r.id) + '">' +
      '<span class="lib-name">🗂 ' + escapeHtml(r.name) + '</span>' +
      '<span class="lib-meta">' + (r.fileCount ? r.fileCount + " 個檔案 · " : "") + "上次 " + fmtAgo(r.lastLoaded) + "</span>" +
      '<button type="button" data-act="load">' + (r._needsGrant ? "🔓 授權並載入" : "↻ 載入") + "</button>" +
      '<button type="button" data-act="remove" title="不再記住這個資料夾">✕</button>' +
    "</div>").join("");
}
function libInitUI(){
  $("libAddBtn").addEventListener("click", e => { e.currentTarget.blur(); libAddFolder(); });
  $("libFolders").addEventListener("click", e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const id = b.closest(".lib-row").dataset.id;
    const rec = libFolders.list.find(r => r.id === id); if (!rec) return;
    if (b.dataset.act === "remove") libRemoveFolder(id);
    else libLoadFolder(rec, true);
  });
  $("libAutoOn").addEventListener("change", e => { settings.libAutoLoad = e.target.checked; });
}
async function libStartup(){
  libInitUI();
  await libLoadList();
  renderLibFolders();
  if (!libFolders.supported || !libFolders.list.length) return;
  if (settings.libAutoLoad === false){
    for (const r of libFolders.list) r._needsGrant = (await libPermission(r, false)) !== "granted";
    renderLibFolders(); return;
  }
  /* auto-load folders whose read permission the browser kept */
  let waiting = 0;
  for (const r of libFolders.list){
    const p = await libPermission(r, false);
    if (p === "granted") await libLoadFolder(r, false);
    else { r._needsGrant = true; waiting++; }
  }
  renderLibFolders();
  if (waiting) showToast("有 " + waiting + " 個記住的資料夾需要重新授權：設定 →「匯入」分頁點「授權並載入」");
}
