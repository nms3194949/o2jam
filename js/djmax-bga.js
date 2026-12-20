"use strict";
/* ---------------- DJMAX Online BGA (.vcq cue list + .vce animation clips) ----------------
   Format worked out from the game's own files (see docs in the commit):

   .vcq  "VCQF" u32 ver, then 10 layers (drawn bottom → top), each:
           u32 byteSize, u32 count, then entries:
             i32 frame (60 per second, song time), u32 type,
             type 2 (play once, hold the last frame) / 3 (loop): + char clip[128]
             type 1: clear the layer (8 bytes only)
   .vce  "VCMF" + u32 ver, then bytes 8.. XOR a 256-byte key (repeating).
           i32 ?, i32 fps, i32 lengthFrames, i32 objectCount, 3×i32 0
           per object (drawn in file order):
             u32 imageCount, images[]: char name[128] + 3×i32
             u32 recordCount, records[124 bytes]: alternating
               key   (byte 4 = 0): absolute state at a frame
               tween (byte 4 = 1): per-frame deltas to the next key (linear)
           record fields (floats unless noted):
             +0 u32 frame  +8 x  +12 y          (canvas 800×600)
             +16 u0 +20 v0 +24 uScale +28 vScale (texture offset / repeat)
             +48..+60 corner x[4]  +64..+76 corner y[4]  (TL TR BR BL, relative to x,y)
             +80 image index  +84 u32 image mode (0 still, 2 once, 3 loop, 4 ping-pong, 5 loop)
             +88 images per frame  +92 rotation (degrees)  +96..+108 R G B A (0–255)
             +112 u32 src blend  +116 u32 dst blend  (Direct3D D3DBLEND numbers)
   Rendered with WebGL (arbitrary quads, texture repeat, D3D blend factors) into an
   800×600 offscreen canvas that the normal BGA path draws like a video frame. */
const DJ_VCE_KEY = (() => {
  const hex = "c57fe91c8a30a6059329bf2eb8029437a11b8d00962cba198f35a332a41e882bbd079164f248de7deb51c756c07aec4fd963f5c85ee472d147fd6bfa6cd640e375cf59ac3a8016b523990f9e08b2248711ab3d9006bc2a891fa533a2348e18bb2d9701f462d84eed7bc157c650ea7cdf49f36558ce74e241d76dfb6afc46d073e55fc93caa108625b3099f0e9822b417813bad20b60c9a39af158312843ea80b9d27b144d268fe5dcb71e776e05acc6ff943d5e87ec452f167dd4bda4cf660c355ef798c1aa0369503b92fbe289204a7318b1db0269c0aa93f85138214ae389b0db721d442f86ecd5be177e670ca5cff69d34578ee54c261f74ddb4adc66f053";
  const k = new Uint8Array(256);
  for (let i = 0; i < 256; i++) k[i] = parseInt(hex.substr(i * 2, 2), 16);
  return k;
})();
const DJ_W = 800, DJ_H = 600;

function djCStr(bytes, off, len){
  let end = off;
  while (end < off + len && end < bytes.length && bytes[end]) end++;
  let s = "";
  for (let i = off; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}
function parseVcq(bytes){
  if (bytes.length < 8 || djCStr(bytes, 0, 4) !== "VCQF") throw new Error("不是 VCQF");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const layers = [];
  let o = 8;
  while (o + 8 <= bytes.length && layers.length < 16){
    const size = dv.getUint32(o, true), count = dv.getUint32(o + 4, true);
    o += 8;
    const end = o + size, cues = [];
    for (let i = 0; i < count && o + 8 <= end; i++){
      const frame = dv.getInt32(o, true), type = dv.getUint32(o + 4, true);
      if (type === 2 || type === 3){
        cues.push({ frame, type, clip: djCStr(bytes, o + 8, 128).toLowerCase() });
        o += 136;
      } else { cues.push({ frame, type, clip: null }); o += 8; }
    }
    o = end;
    cues.sort((a, b) => a.frame - b.frame);
    layers.push(cues);
  }
  return layers;
}
function parseVce(raw){
  if (raw.length < 36 || djCStr(raw, 0, 4) !== "VCMF") throw new Error("不是 VCMF");
  const b = new Uint8Array(raw.length);
  b.set(raw.subarray(0, 8));
  for (let i = 8; i < raw.length; i++) b[i] = raw[i] ^ DJ_VCE_KEY[(i - 8) & 255];
  const dv = new DataView(b.buffer);
  const fps = dv.getInt32(12, true), length = dv.getInt32(16, true), nobj = dv.getInt32(20, true);
  if (!(fps > 0 && fps <= 240) || nobj < 0 || nobj > 4096) throw new Error("VCE 檔頭不符");
  let o = 36;
  const objs = [];
  for (let k = 0; k < nobj && o + 4 <= b.length; k++){
    const ni = dv.getUint32(o, true); o += 4;
    const imgs = [];
    for (let j = 0; j < ni && o + 140 <= b.length; j++){
      imgs.push(djCStr(b, o, 128).toLowerCase()); o += 140;
    }
    const nr = dv.getUint32(o, true); o += 4;
    const keys = [];
    for (let j = 0; j < nr && o + 124 <= b.length; j++, o += 124){
      const f = i => dv.getFloat32(o + i, true);
      const rec = {
        frame: dv.getInt32(o, true),
        x: f(8), y: f(12), u0: f(16), v0: f(20), su: f(24), sv: f(28),
        cx: [f(48), f(52), f(56), f(60)], cy: [f(64), f(68), f(72), f(76)],
        img: f(80), mode: dv.getUint32(o + 84, true), speed: f(88), rot: f(92),
        rgba: [f(96), f(100), f(104), f(108)],
        bs: dv.getUint32(o + 112, true), bd: dv.getUint32(o + 116, true)
      };
      if (b[o + 4] === 1){            /* tween: the key before it eases to the next key */
        if (keys.length) keys[keys.length - 1].tween = true;
      } else keys.push(rec);
    }
    objs.push({ imgs, keys });
  }
  return { fps, length: Math.max(1, length), objs };
}

/* ---------- per-song state (lazy: parsed / decoded on first play) ---------- */
function djBgaSetup(entry, pak){
  const vcqs = pak.files.filter(f => /\.vcq$/i.test(f.name));
  if (!vcqs.length) return null;
  const vcqRec = vcqs.find(f => /_org\.vcq$/i.test(f.name)) || vcqs[0];
  const byName = new Map();
  pak.files.forEach(f => { const k = f.name.toLowerCase(); if (!byName.has(k)) byName.set(k, f); });
  return { pak, vcqRec, byName, layers: null, clips: new Map(), imgs: new Map(), failed: false,
           clipCount: pak.files.filter(f => /\.vce$/i.test(f.name)).length };
}
function djClip(st, name){
  if (st.clips.has(name)) return st.clips.get(name);
  let clip = null;
  let rec = st.byName.get(name);
  if (!rec && /\.clp$/.test(name)) rec = st.byName.get(name.replace(/\.clp$/, ".vce"));
  if (rec){
    try { clip = parseVce(extractPakFile(st.pak, rec)); }
    catch (e){ clip = null; }
  }
  st.clips.set(name, clip);
  return clip;
}
/* images decode asynchronously; a frame simply skips sprites not ready yet */
function djImage(st, name){
  let it = st.imgs.get(name);
  if (it){ if (it.ready){ it.used = djFrameNo; return it; } return null; }
  it = { ready: false, tex: null, w: 0, h: 0, bmp: null, used: djFrameNo };
  st.imgs.set(name, it);
  const rec = st.byName.get(name);
  if (!rec) return null;
  try{
    const data = extractPakFile(st.pak, rec);
    const type = /\.png$/i.test(name) ? "image/png" : /\.bmp$/i.test(name) ? "image/bmp" : "image/jpeg";
    const blob = new Blob([data], { type });
    rec._data = null;   /* the Blob holds its own copy; don't keep the unpacked bytes too */
    createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" })
      .then(bmp => {
        /* released (song changed / context lost) while decoding: drop it */
        if (st.imgs.get(name) !== it){ try{ bmp.close(); }catch(e){} return; }
        it.bmp = bmp; it.w = bmp.width; it.h = bmp.height; it.ready = true;
        djMem.bitmapBytes += it.w * it.h * 4;
      })
      .catch(() => {});
  }catch(e){}
  return null;
}

/* ---------- WebGL renderer (one shared 800×600 canvas) ----------
   T03 memory rules:
   - textures and decoded images are counted (width × height × 4); over
     DJ_TEX_BUDGET_MB the textures not drawn for the longest time are
     deleted (gl.deleteTexture) and decode again when next needed;
     preloading stops at the budget too
   - an ImageBitmap is closed as soon as it is on the GPU, and when its
     song is released
   - leaving a run / switching song releases the song's textures
   - a lost WebGL context (GPU reset, too many contexts) is rebuilt on the
     next frame with its images decoding again; after 3 losses the
     animation is turned off for the session instead of retrying forever */
const DJ_TEX_BUDGET_MB = 384;
const djMem = { texBytes: 0, bitmapBytes: 0, texEvictions: 0, losses: 0 };
let djFrameNo = 0;
const djGL = { cvs: null, gl: null, prog: null, buf: null, loc: null, failed: false };
/* the song state whose images currently sit on the GPU (one at a time) */
let djActive = null;
/* free one song's decoded images + textures; they re-decode lazily if the
   song is played again */
function djBgaRelease(st){
  if (!st) return;
  const gl = djGL.gl && !djGL.gl.isContextLost() ? djGL.gl : null;
  for (const it of st.imgs.values()) djFreeImage(it, gl);
  st.imgs.clear();
  st._preloaded = false;
  if (djActive === st) djActive = null;
}
function djFreeImage(it, gl){
  if (it.tex){
    if (gl){ try{ gl.deleteTexture(it.tex); }catch(e){} }
    djMem.texBytes = Math.max(0, djMem.texBytes - it.w * it.h * 4);
  }
  it.tex = null;
  if (it.bmp){
    try{ it.bmp.close(); }catch(e){}
    djMem.bitmapBytes = Math.max(0, djMem.bitmapBytes - it.w * it.h * 4);
  }
  it.bmp = null;
  it.ready = false;
}
/* over budget: drop the textures drawn longest ago (not this frame's) */
function djEnforceTexBudget(st, gl){
  const cap = DJ_TEX_BUDGET_MB * 1048576;
  if (djMem.texBytes + djMem.bitmapBytes <= cap) return;
  const list = [...st.imgs.entries()].filter(([, it]) => it.tex && it.used < djFrameNo)
    .sort((a, b) => a[1].used - b[1].used);
  for (const [name, it] of list){
    if (djMem.texBytes + djMem.bitmapBytes <= cap * 0.85) break;
    djFreeImage(it, gl);
    st.imgs.delete(name);        /* decodes again on its next use */
    djMem.texEvictions++;
  }
}
function djContextLost(e){
  e.preventDefault();            /* let the browser restore it */
  djMem.losses++;
}
function djGLInit(){
  if (djGL.failed) return null;
  if (djGL.gl && djGL.gl.isContextLost()){
    /* GPU reset / too many contexts: every texture is gone. Drop the dead
       context and the active song's images (they re-decode), then build a
       fresh context below. */
    const st = djActive;
    if (st){ for (const it of st.imgs.values()) if (it.tex){ it.tex = null; djMem.texBytes = Math.max(0, djMem.texBytes - it.w * it.h * 4); }
             djBgaRelease(st); djActive = st; }
    if (djGL.cvs) djGL.cvs.removeEventListener("webglcontextlost", djContextLost);
    Object.assign(djGL, { cvs: null, gl: null, prog: null, buf: null, loc: null });
    djMem.texBytes = 0;
    if (djMem.losses >= 3){ djGL.failed = true; return null; }   /* keeps failing: no animation this session */
  }
  if (djGL.gl) return djGL.gl;
  const cvs = document.createElement("canvas");
  cvs.width = DJ_W; cvs.height = DJ_H;
  cvs.addEventListener("webglcontextlost", djContextLost);
  const gl = cvs.getContext("webgl2", { premultipliedAlpha: false, alpha: false, antialias: true,
                                         preserveDrawingBuffer: true });
  if (!gl) return null;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER,
    "#version 300 es\nin vec2 p;in vec2 uv;out vec2 vuv;void main(){vuv=uv;gl_Position=vec4(p.x/400.0-1.0,1.0-p.y/300.0,0.0,1.0);}"));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER,
    "#version 300 es\nprecision mediump float;in vec2 vuv;uniform sampler2D tex;uniform vec4 col;out vec4 o;void main(){o=texture(tex,vuv)*col;}"));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)){
    djGL.failed = true;   /* don't create a new WebGL2 context for every song */
    try{ const ext = gl.getExtension("WEBGL_lose_context"); if (ext) ext.loseContext(); }catch(e){}   /* and free this one */
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const lp = gl.getAttribLocation(prog, "p"), lu = gl.getAttribLocation(prog, "uv");
  gl.enableVertexAttribArray(lp); gl.enableVertexAttribArray(lu);
  gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 16, 0);
  gl.vertexAttribPointer(lu, 2, gl.FLOAT, false, 16, 8);
  gl.enable(gl.BLEND);
  Object.assign(djGL, { cvs, gl, prog, buf, loc: { col: gl.getUniformLocation(prog, "col") } });
  return gl;
}
const DJ_BLEND = gl => [null, gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA,
  gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR];
function djTexture(gl, it){
  if (it.tex) return it.tex;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, it.bmp);
  try{ it.bmp.close(); }catch(e){}   /* uploaded: the texture is the only copy kept */
  it.bmp = null;
  djMem.bitmapBytes = Math.max(0, djMem.bitmapBytes - it.w * it.h * 4);
  djMem.texBytes += it.w * it.h * 4;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  it.tex = tex;
  return tex;
}
/* state of one object at a clip-local frame (null = not on screen) */
function djObjState(obj, f){
  const ks = obj.keys;
  if (!ks.length || f < ks[0].frame) return null;
  let i = 0;
  while (i + 1 < ks.length && ks[i + 1].frame <= f) i++;
  const a = ks[i], b = ks[i + 1];
  let s = a;
  if (a.tween && b && b.frame > a.frame){
    const k = (f - a.frame) / (b.frame - a.frame), L = (p, q) => p + (q - p) * k;
    s = { x: L(a.x, b.x), y: L(a.y, b.y), u0: L(a.u0, b.u0), v0: L(a.v0, b.v0),
          su: L(a.su, b.su), sv: L(a.sv, b.sv), rot: L(a.rot, b.rot), img: L(a.img, b.img),
          cx: a.cx.map((v, j) => L(v, b.cx[j])), cy: a.cy.map((v, j) => L(v, b.cy[j])),
          rgba: a.rgba.map((v, j) => L(v, b.rgba[j])),
          mode: a.mode, speed: a.speed, bs: a.bs, bd: a.bd, frame: a.frame };
  }
  return s;
}
function djImageIndex(s, n, f){
  if (n <= 1) return 0;
  if (!s.mode || !(s.speed > 0)) return Math.max(0, Math.min(n - 1, Math.round(s.img)));
  let p = Math.floor(s.img + (f - s.frame) * s.speed + 1e-6);
  if (s.mode === 2) return Math.max(0, Math.min(n - 1, p));
  if (s.mode === 4){ const per = 2 * (n - 1); p = ((p % per) + per) % per; return p < n ? p : per - p; }
  return ((p % n) + n) % n;
}
function djDrawClip(gl, st, clip, f){
  const blend = DJ_BLEND(gl), quad = new Float32Array(16);
  const U = [0, 1, 1, 0], V = [0, 0, 1, 1];
  for (const obj of clip.objs){
    const s = djObjState(obj, f);
    if (!s || s.rgba[3] <= 0.5 && (s.bs === 5 || s.bs === 0)) continue;
    /* objects without images (image index -1) are null/group helpers in the
       editor: the original draws nothing for them */
    if (!obj.imgs.length || (!s.mode && s.img < -0.5)) continue;
    const it = djImage(st, obj.imgs[djImageIndex(s, obj.imgs.length, f)]);
    if (!it) continue;
    const tex = djTexture(gl, it);
    const r = s.rot * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
    for (let i = 0; i < 4; i++){
      const vx = s.cx[i], vy = s.cy[i];
      quad[i * 4] = s.x + vx * cs - vy * sn;
      quad[i * 4 + 1] = s.y + vx * sn + vy * cs;
      quad[i * 4 + 2] = s.u0 + s.su * U[i];
      quad[i * 4 + 3] = s.v0 + s.sv * V[i];
    }
    /* TL TR BR BL → triangle strip order TL TR BL BR */
    const strip = new Float32Array([...quad.subarray(0, 4), ...quad.subarray(4, 8), ...quad.subarray(12, 16), ...quad.subarray(8, 12)]);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.bufferData(gl.ARRAY_BUFFER, strip, gl.STREAM_DRAW);
    const c = s.rgba.map(v => Math.max(0, Math.min(255, v)) / 255);
    gl.uniform4f(djGL.loc.col, c[0], c[1], c[2], c[3]);
    const bs = blend[s.bs] || gl.SRC_ALPHA, bd = blend[s.bd] || gl.ONE_MINUS_SRC_ALPHA;
    gl.blendFunc(bs, bd);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
/* returns the 800×600 canvas for song time t (seconds), or null */
function djBgaFrame(entry, t){
  const st = entry && entry.djBga;
  if (!st || st.failed) return null;
  const gl = djGLInit();
  if (!gl){ st.failed = true; return null; }
  if (djActive !== st){ djBgaRelease(djActive); djActive = st; }
  if (!st.layers){
    try { st.layers = parseVcq(extractPakFile(st.pak, st.vcqRec)); }
    catch (e){ st.failed = true; return null; }
  }
  djFrameNo++;
  const songFrame = Math.max(0, t) * 60;
  gl.viewport(0, 0, DJ_W, DJ_H);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  let any = false;
  for (const cues of st.layers){
    let cue = null;
    for (const c of cues){ if (c.frame <= songFrame) cue = c; else break; }
    if (!cue || cue.type === 1 || !cue.clip) continue;
    const clip = djClip(st, cue.clip);
    if (!clip) continue;
    let f = (songFrame - cue.frame) * clip.fps / 60;
    if (cue.type === 3) f %= clip.length;
    else f = Math.min(f, clip.length);
    djDrawClip(gl, st, clip, f);
    any = true;
  }
  djEnforceTexBudget(st, gl);
  return any ? djGL.cvs : null;
}
/* decode every image of the song ahead of play, so the first loop is smooth */
function djBgaPreload(entry){
  const st = entry && entry.djBga;
  if (!st) return;
  /* a different song's images are still on the GPU: free them first */
  if (djActive && djActive !== st) djBgaRelease(djActive);
  djActive = st;
  if (st._preloaded) return;
  st._preloaded = true;
  /* stop queueing at the budget (estimated from the files' size ×8);
     the rest decode when first drawn */
  let est = 0;
  const cap = DJ_TEX_BUDGET_MB * 1048576 * 0.7;
  for (const f of st.pak.files)
    if (/\.(png|jpe?g|bmp)$/i.test(f.name) && !/eyecatch/i.test(f.path)){
      est += (f.uncompSize || f.blockSize || 0) * 8;
      if (est > cap) break;
      djImage(st, f.name.toLowerCase());
    }
}
