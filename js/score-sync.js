"use strict";
/* ---------------- S03: score sync with the o2jam-scores Worker ----------------
   Off by default (設定 → 鍵位・其他 → 成績備份 → 雲端同步成績). When on, it
   talks to <cloudBase>/api/scores/v1 (lib.momowinwin.com, the same
   Cloudflare Access login as the cloud library) with the login cookie.
   Playing never waits for it: every run is saved locally first (S01) and
   queued in syncQueue; this module uploads the queue in batches, downloads
   the other devices' runs by cursor and rebuilds only the affected
   summaries, so two devices that played offline end up with the union of
   their runs (play counts are never added together).
   Quiet fallback: if the API is missing (not deployed yet), the network is
   down or the login expired, the status says so and the queue just waits.
   Account isolation: the first sync remembers the account; runs saved on
   this device before that are uploaded only after the player agrees; a
   different account later stops syncing instead of mixing data. */
const scoreSync = { state: "off", pending: 0, lastOk: 0, error: "", busy: false, timer: 0, failures: 0, nextAt: 0 };
const SYNC_BATCH = 200, SYNC_EVERY_MS = 5 * 60 * 1000;
const scoreApiBase = () => (typeof cloudBase === "function" ? cloudBase() : "https://lib.momowinwin.com") + "/api/scores/v1";

async function scoreApi(method, path, body){
  let res;
  try{
    res = await fetch(scoreApiBase() + path, {
      method, credentials: "include", redirect: "manual", cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined });
  }catch(e){ const err = new Error("連不上雲端（網路或服務未啟用）"); err.kind = "unavailable"; throw err; }
  if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403){
    const err = new Error("登入已過期"); err.kind = "login"; throw err;
  }
  if (res.status === 404 || res.status === 503){ const err = new Error("雲端同步服務尚未啟用"); err.kind = "unavailable"; throw err; }
  if (res.status === 429){ const err = new Error("請求太頻繁，稍後再試"); err.kind = "retry"; throw err; }
  if (!res.ok){ const err = new Error("雲端回應 " + res.status); err.kind = "retry"; throw err; }
  return res.json();
}
async function syncMetaGet(){
  const db = await scoreDb();
  return idbReq(db.transaction("migrationMeta").objectStore("migrationMeta").get("syncOwner"));
}
async function syncMetaPut(row){
  const db = await scoreDb();
  const tx = db.transaction("migrationMeta", "readwrite"), done = idbDone(tx);
  tx.objectStore("migrationMeta").put({ key: "syncOwner", ...row });
  await done;
}
async function syncQueueRows(){
  const db = await scoreDb();
  return idbReq(db.transaction("syncQueue").objectStore("syncQueue").getAll());
}
async function syncCountPending(){
  try{ return (await syncQueueRows()).filter(q => q.state === "pending" || q.state === "failed").length; }
  catch(e){ return 0; }
}
async function syncQueueSet(updates){        /* [{ runId, remove } | { runId, state, error }] */
  if (!updates.length) return;
  const db = await scoreDb();
  const tx = db.transaction("syncQueue", "readwrite"), st = tx.objectStore("syncQueue"), done = idbDone(tx);
  for (const u of updates){
    if (u.remove){ st.delete(u.runId); continue; }
    const row = await idbReq(st.get(u.runId));
    if (row){ row.state = u.state; row.error = u.error || ""; row.lastTry = Date.now(); st.put(row); }
  }
  await done;
}

/* ---- upload ---- */
async function syncPush(deviceId){
  const queue = (await syncQueueRows()).filter(q => q.state === "pending" || q.state === "failed");
  const ups = queue.filter(q => q.op !== "delete"), dels = queue.filter(q => q.op === "delete");
  const db = await scoreDb();
  for (let i = 0; i < ups.length; i += SYNC_BATCH){
    const part = ups.slice(i, i + SYNC_BATCH);
    const tx = db.transaction("runs");
    const runs = (await Promise.all(part.map(q => idbReq(tx.objectStore("runs").get(q.runId))))).filter(Boolean);
    const gone = part.filter(q => !runs.some(r => r.runId === q.runId)).map(q => ({ runId: q.runId, remove: true }));
    const res = runs.length ? await scoreApi("POST", "/runs/batch", { deviceId, runs }) : { results: [] };
    const upd = gone.concat((res.results || []).map(r =>
      r.status === "inserted" || r.status === "duplicate" ? { runId: r.runId, remove: true }
      : { runId: r.runId, state: r.status === "conflict" ? "conflict" : "invalid", error: r.reason || r.status }));
    await syncQueueSet(upd);
  }
  for (let i = 0; i < dels.length; i += SYNC_BATCH){
    const part = dels.slice(i, i + SYNC_BATCH);
    const res = await scoreApi("POST", "/runs/delete", { runIds: part.map(q => q.runId) });
    await syncQueueSet((res.results || []).map(r => ({ runId: r.runId, remove: true })));
  }
}

/* ---- download (other devices' runs) ---- */
async function syncPull(meta){
  let cursor = meta.cursor || 0, pages = 0, more = true;
  const pairs = new Map();
  while (more && pages++ < 40){
    const res = await scoreApi("GET", "/changes?cursor=" + cursor + "&limit=500");
    const db = await scoreDb();
    const tx = db.transaction(["runs", "migrationMeta"], "readwrite"), runs = tx.objectStore("runs"), done = idbDone(tx);
    for (const c of res.changes || []){
      if (c.op === "delete"){
        const have = await idbReq(runs.get(c.runId));
        if (have && !have.deleted){
          have.deleted = true; have.deletedAt = c.deletedAt || Date.now(); runs.put(have);
          pairs.set(have.chartId + "|" + have.rulesetId, [have.chartId, have.rulesetId]);
        }
        continue;
      }
      const v = typeof scoreValidateRun === "function" ? scoreValidateRun(c.run) : null;
      if (!v || typeof v === "string") continue;
      const have = await idbReq(runs.get(v.runId));
      if (!have){ runs.add(v); pairs.set(v.chartId + "|" + v.rulesetId, [v.chartId, v.rulesetId]); }
      else if (v.deleted && !have.deleted){
        have.deleted = true; have.deletedAt = v.deletedAt || Date.now(); runs.put(have);
        pairs.set(have.chartId + "|" + have.rulesetId, [have.chartId, have.rulesetId]);
      }
    }
    cursor = res.nextCursor || cursor;
    tx.objectStore("migrationMeta").put({ ...meta, key: "syncOwner", cursor });
    await done;
    meta = { ...meta, cursor };
    more = !!res.more;
  }
  if (pairs.size){
    await recomputeSummaries([...pairs.values()]);
    if (typeof renderLibrary === "function") renderLibrary();
  }
  return meta;
}

/* ---- one sync round ---- */
async function scoreSyncNow(){
  if (!settings.scoreSync){ scoreSync.state = "off"; syncRenderStatus(); return; }
  if (scoreSync.busy) return;
  if (!navigator.onLine){ scoreSync.state = "offline"; scoreSync.pending = await syncCountPending(); syncRenderStatus(); return; }
  scoreSync.busy = true; scoreSync.state = "syncing"; syncRenderStatus();
  try{
    const me = await scoreApi("GET", "/me");
    let meta = await syncMetaGet();
    if (!meta){
      /* first sync on this device: runs saved before now go up only on a yes */
      const waiting = (await syncQueueRows()).filter(q => q.state === "pending" || q.state === "failed");
      if (waiting.length && !confirm("要把這台裝置的 " + waiting.length + " 場成績加進雲端帳號 " +
          (me.email || "") + " 嗎？\n按「取消」的話，這些場次只留在這台裝置，之後的新場次才會同步。"))
        await syncQueueSet(waiting.map(q => ({ runId: q.runId, state: "local-only" })));
      meta = { owner: me.user, email: me.email || "", cursor: 0, linkedAt: Date.now() };
      await syncMetaPut(meta);
    } else if (meta.owner !== me.user){
      scoreSync.state = "owner"; scoreSync.error = "現在登入的是另一個帳號（" + (me.email || "") + "），這台裝置的成績屬於 " +
        (meta.email || "原本的帳號") + "，已停止同步。";
      return;
    }
    await syncPush(await scoreDeviceId());
    await syncPull(meta);
    scoreSync.state = "synced"; scoreSync.lastOk = Date.now(); scoreSync.error = ""; scoreSync.failures = 0; scoreSync.nextAt = 0;
  }catch(e){
    scoreSync.state = e && e.kind === "unavailable" ? "unavailable" : e && e.kind === "login" ? "login" : "failed";
    scoreSync.error = (e && e.message) || String(e);
    scoreSync.failures++;
    const backoff = [30e3, 120e3, 600e3, 3600e3][Math.min(3, scoreSync.failures - 1)];
    scoreSync.nextAt = Date.now() + backoff;
    clearTimeout(scoreSync.timer);
    scoreSync.timer = setTimeout(scoreSyncNow, backoff);
  }finally{
    scoreSync.busy = false;
    scoreSync.pending = await syncCountPending();
    syncRenderStatus();
  }
}
/* called after every saved run, import, delete */
function scoreSyncSoon(delay){
  if (!settings.scoreSync){ syncCountPending().then(n => { scoreSync.pending = n; syncRenderStatus(); }); return; }
  if (scoreSync.nextAt && Date.now() < scoreSync.nextAt) return;      /* backing off */
  clearTimeout(scoreSync.timer);
  scoreSync.timer = setTimeout(scoreSyncNow, delay == null ? 1500 : delay);
}
function syncStatusText(){
  const p = scoreSync.pending;
  switch (scoreSync.state){
    case "off": return "雲端同步：關閉（成績只存在這台裝置" + (p ? "，有 " + p + " 場尚未上傳" : "") + "）";
    case "offline": return "離線中：成績已存本機" + (p ? "，待同步 " + p + " 場" : "");
    case "syncing": return "同步中…";
    case "synced": return p ? "待同步 " + p + " 場" : "已同步（" + new Date(scoreSync.lastOk).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }) + "）";
    case "unavailable": return "雲端同步服務還沒啟用或連不上，成績先存在本機" + (p ? "（待同步 " + p + " 場）" : "");
    case "login": return "同步需要重新登入：在新分頁打開 lib.momowinwin.com 登入後，回來會自動再試" + (p ? "（待同步 " + p + " 場）" : "");
    case "owner": return scoreSync.error;
    default: return "同步失敗：" + scoreSync.error + "，稍後自動重試" + (p ? "（待同步 " + p + " 場）" : "");
  }
}
function syncRenderStatus(){
  const el = $("scoreSyncInfo");
  if (el) el.textContent = syncStatusText();
}
/* result screen: short state of THIS run */
function syncRunLabel(){
  if (!settings.scoreSync) return "已存本機";
  return scoreSync.state === "synced" && !scoreSync.pending ? "已同步" :
         scoreSync.state === "failed" || scoreSync.state === "login" || scoreSync.state === "owner" ? "同步失敗，已存本機" : "已存本機・待同步";
}
window.addEventListener("online", () => scoreSyncSoon(500));
document.addEventListener("visibilitychange", () => { if (!document.hidden) scoreSyncSoon(1000); });
/* every 5 minutes: upload anything waiting and pick up other devices' runs */
setInterval(() => { if (settings.scoreSync && !scoreSync.busy && !document.hidden) scoreSyncSoon(0); }, SYNC_EVERY_MS);
setTimeout(() => scoreSyncSoon(4000), 0);
