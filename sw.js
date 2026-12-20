/* O2Jam 復刻 — Service Worker（開頁快取）
   Makes a reload read the game's own files from this device instead of
   asking GitHub Pages for each one again.

   - Game files with a version in the address (js/…?v=…, css/…?v=…,
     img/…?v=…, icons, favicon, manifest): cache first. The version changes
     whenever the file changes, so a cached copy is never stale. When a new
     version of a file is stored, older versions of that same file are
     removed, so the cache holds one copy of each file.
   - The page itself (index.html, navigations): network first, so a new
     build is picked up as soon as it is online; the cached copy is used only
     when the network fails (offline).
   - Google Fonts: the font files are cached first (their addresses never
     change); the small font CSS answers from the cache and refreshes in the
     background.
   - Everything else passes straight through untouched: the cloud song
     library and its own cache (o2jam-cloud-v1), the score sync, the new
     version check (index.html?_=…, cache: no-store), local files.

   To switch this off: delete sw.js from the site (the browser then removes
   the worker on its next check) or clear the site's data in the browser. */
"use strict";
const STATIC_CACHE = "o2jam-static-v1";
const PAGE_CACHE = "o2jam-page-v1";
const FONT_CACHE = "o2jam-font-v1";
const KEEP = new Set([STATIC_CACHE, PAGE_CACHE, FONT_CACHE]);

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys())
      if (/^o2jam-(static|page|font)-/.test(k) && !KEEP.has(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

const VERSIONED = /\.(js|css|jpg|jpeg|png|webp|svg|ico|webmanifest)$/i;
function isVersionedAsset(url){
  return url.origin === self.location.origin && url.searchParams.has("v") &&
         !url.searchParams.has("_") && VERSIONED.test(url.pathname);
}

async function storeAsset(cache, req, url, res){
  try{
    await cache.put(req, res);
    /* keep one version per file */
    for (const k of await cache.keys()){
      const u = new URL(k.url);
      if (u.pathname === url.pathname && u.search !== url.search) await cache.delete(k);
    }
  }catch(e){ /* storage full: just not cached */ }
}
/* returns the response; the cache write is handed to waitUntil so the
   worker is not stopped half-way through it */
async function cacheFirst(req, url, waitUntil){
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === "basic"){
    const p = storeAsset(cache, req, url, res.clone());
    if (waitUntil) waitUntil(p); else await p;
  }
  return res;
}

async function networkFirstPage(req){
  const cache = await caches.open(PAGE_CACHE);
  try{
    const res = await fetch(req);
    if (res.ok && res.type === "basic") await cache.put("index.html", res.clone()).catch(() => {});
    return res;
  }catch(e){
    const hit = await cache.match("index.html");
    if (hit) return hit;
    throw e;
  }
}

async function fontFile(req){
  const cache = await caches.open(FONT_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") await cache.put(req, res.clone()).catch(() => {});
  return res;
}
/* font CSS: the cached copy answers at once and is refreshed in the
   background (Google may change which font files it lists) */
async function fontCss(req, waitUntil){
  const cache = await caches.open(FONT_CACHE);
  const hit = await cache.match(req);
  const net = fetch(req).then(async res => {
    if (res.ok) await cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  if (hit){ waitUntil(net.catch(() => {})); return hit; }
  return net;
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url;
  try{ url = new URL(req.url); }catch(err){ return; }
  if (req.mode === "navigate" && url.origin === self.location.origin){
    if (url.searchParams.has("_")) return;
    e.respondWith(networkFirstPage(req));
    return;
  }
  if (isVersionedAsset(url) && req.headers.get("range") == null){
    e.respondWith(cacheFirst(req, url, p => e.waitUntil(p)));
    return;
  }
  if (url.hostname === "fonts.gstatic.com"){ e.respondWith(fontFile(req)); return; }
  if (url.hostname === "fonts.googleapis.com"){ e.respondWith(fontCss(req, p => e.waitUntil(p))); return; }
  /* anything else: browser default */
});

/* the page sends the versioned files it has already loaded (first visit or
   after an update), so they are in the cache before the next reload */
self.addEventListener("message", e => {
  const d = e.data;
  if (!d || d.type !== "precache" || !Array.isArray(d.urls)) return;
  e.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    for (const u of d.urls.slice(0, 200)){
      let url;
      try{ url = new URL(u); }catch(err){ continue; }
      if (!isVersionedAsset(url)) continue;
      try{
        if (await cache.match(url.href, { ignoreVary: true })) continue;
        await cacheFirst(new Request(url.href), url, null);
      }catch(err){}
    }
  })());
});
