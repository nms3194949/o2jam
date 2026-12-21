"use strict";
/* ---------------- DJMAX PT / PAK (XIP2) ----------------
   PT: PTFF chart (tracks of note events referencing OGG samples by
   index). PAK: XIP2 archive — XOR-obfuscated file headers, a small
   RSA-like encrypted chunk per file (public format key tables), then
   LZO1X-compressed data. Everything is parsed locally in the browser;
   samples are extracted lazily when a song starts. */
const XIP_TABLES_B64 = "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";
const XIP_XOR_B64 = "Y4FjjWuI6oKzgvGBY4FjgqCCyIK9gvCORYK1gtyCtw0KjoSCzYKggsiCvYLwgUGIpIK1gsSCzYKigtyCuYLxgqmC54FjDQqQtoKrgsSBY4OJg0qDk4FjDQqVU5ROgWOLTZX7gvCR0oLBgsSCooK9gsyBY5DnlE6BY4tNlfuCyZf2grWCxIKigr2C7Q0KjoSBY5CiikWC5oLoi02V+4KqgtmCtYKigWOBYw0KlumL84LJkK+CqotQgq2C5oKkgsmXboKvgr2QU4LNl6OC6oLIgqINCoK9gsaCpoKxgsyO6IKql6OC6oLEguCC04K9guiCqoK7guqC8JZZguqCyozAgg==";
let xipTables = null, xipXorKey = null;
function b64Bytes(b64){
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function powmod(base, exp, mod){
  let result = 1n;
  base %= mod;
  while (exp > 0n){
    if (exp & 1n) result = result * base % mod;
    exp >>= 1n;
    base = base * base % mod;
  }
  return result;
}
function xipDecrypt(bytes, keyIndex){
  if (!xipTables){ xipTables = b64Bytes(XIP_TABLES_B64); xipXorKey = b64Bytes(XIP_XOR_B64); }
  const dv = new DataView(xipTables.buffer);
  const out = new Uint8Array(bytes.length / 2);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < bytes.length / 8; i++){
    const v = new DataView(bytes.buffer, bytes.byteOffset + i * 8, 8).getBigUint64(0, true);
    const k = ((keyIndex + i) & 255) * 8;
    const e = dv.getBigUint64(k, true);
    const m = dv.getBigUint64(2048 + k, true);
    odv.setUint32(i * 4, Number(powmod(v, e, m) & 0xffffffffn), true);
  }
  return out;
}
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++){
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes){
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++)
    c = CRC32_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/* LZO1X decompression (state machine verified against the sample PAK:
   all 364 files reproduce their recorded CRC32) */
function lzo1xDecompress(inp, outLen){
  const out = new Uint8Array(outLen);
  let op = 0, i = 0;
  const copyMatch = (off, len) => {
    let src = op - off;
    for (let k = 0; k < len; k++) out[op++] = out[src++];
  };
  const extend = (t, base) => {
    while (inp[i] === 0){ t += 255; i++; }
    t += base + inp[i]; i++;
    return t;
  };
  let state = "loop", t = 0, nxt = 0;
  if (inp[0] > 17){
    const n = inp[0] - 17;
    i = 1;
    out.set(inp.subarray(i, i + n), op); op += n; i += n;
    state = n < 4 ? "match_next" : "first_literal";
    nxt = n;
  }
  while (i < inp.length && op < outLen){
    if (state === "loop"){
      t = inp[i++];
      if (t >= 16){ state = "match"; continue; }
      if (t === 0) t = extend(t, 15);
      out.set(inp.subarray(i, i + t + 3), op); op += t + 3; i += t + 3;
      state = "first_literal"; continue;
    }
    if (state === "first_literal"){
      t = inp[i++];
      if (t >= 16){ state = "match"; continue; }
      copyMatch(1 + 2048 + (t >> 2) + (inp[i++] << 2), 3);
      state = "match_done"; continue;
    }
    if (state === "match"){
      if (t < 16){
        copyMatch(1 + (t >> 2) + (inp[i++] << 2), 2);
      } else if (t >= 64){
        copyMatch(1 + ((t >> 2) & 7) + (inp[i++] << 3), (t >> 5) - 1 + 2);
      } else if (t >= 32){
        let len = t & 31;
        if (len === 0) len = extend(len, 31);
        const v = inp[i] | (inp[i+1] << 8); i += 2;
        copyMatch(1 + (v >> 2), len + 2);
      } else {
        let len = t & 7;
        if (len === 0) len = extend(len, 7);
        const v = inp[i] | (inp[i+1] << 8); i += 2;
        const off = 16384 + ((t & 8) << 11) + (v >> 2);
        if (off === 16384) return out.subarray(0, op);
        copyMatch(off, len + 2);
      }
      state = "match_done"; continue;
    }
    if (state === "match_done"){
      nxt = inp[i - 2] & 3;
      state = nxt === 0 ? "loop" : "match_next"; continue;
    }
    /* match_next */
    out.set(inp.subarray(i, i + nxt), op); op += nxt; i += nxt;
    t = inp[i++];
    state = "match";
  }
  return out.subarray(0, op);
}
/* parsePak and parsePakHeaders share these steps; read(off, len) returns
   the bytes at off (sync for a whole file in memory, async for a File) */
function xipPakStart(head){
  if (head.length < 32 || String.fromCharCode(head[0], head[1], head[2], head[3]) !== "XIP2")
    throw new Error("不是 DJMAX XIP2 .pak（檔頭不符）");
  if (!xipXorKey){ xipTables = b64Bytes(XIP_TABLES_B64); xipXorKey = b64Bytes(XIP_XOR_B64); }
  const secretBase = (head[4] | (head[6] << 8) | (head[8] << 16) | (head[11] << 24)) >>> 0;
  return { cands: [secretBase, secretBase + 256, secretBase - 256], skipSize: head[9] | (head[7] << 8) };
}
function xipPakFound(cand, raw24){
  try{
    const dec = xipDecrypt(raw24, 0x0c);
    const ddv = new DataView(dec.buffer);
    const fileOffset = ddv.getUint32(2, true);
    const numberOfFiles = ddv.getUint32(6, true);
    if (fileOffset > 0 && fileOffset < 0x3000 && numberOfFiles > 0 && numberOfFiles <= 10000)
      return { secretOff: cand, fileOffset, numberOfFiles };
  }catch(e){}
  return null;
}
function xipPakEntry(raw, n, numberOfFiles, off){
  const ko = (numberOfFiles - n) & 255;
  const head = new Uint8Array(0x11c);
  for (let i = 0; i < 0x11c; i++) head[i] = raw[i] ^ xipXorKey[(ko + i) & 255];
  const hdv = new DataView(head.buffer);
  const blockSize = hdv.getUint32(0, true);
  const uncompSize = hdv.getUint32(4, true);
  let nameEnd = head.indexOf(0, 12);
  if (nameEnd < 0) nameEnd = 12 + 0x104;
  const path = decodeTextBytes(head.subarray(12, nameEnd), "auto").replace(/\\/g, "/");
  return { path, name: baseOf(path), off, blockSize, uncompSize,
           crc: hdv.getUint32(0x110, true), keyIndex: head[0x118], _data: null };
}
function xipPakByBase(files){
  const byBase = new Map();
  files.forEach(f => { if (!byBase.has(f.name.toLowerCase())) byBase.set(f.name.toLowerCase(), f); });
  return byBase;
}
function parsePak(bytes, fileName){
  const st = xipPakStart(bytes);
  let found = null;
  for (const cand of st.cands){
    if (cand < 0 || cand + 24 > bytes.length) continue;
    if ((found = xipPakFound(cand, bytes.subarray(cand, cand + 24)))) break;
  }
  if (!found) throw new Error(".pak 解密失敗（可能是不同版本的 XIP 封包）");
  const files = [];
  let off = found.fileOffset;
  for (let n = 0; n < found.numberOfFiles; n++){
    if (off === found.secretOff) off += st.skipSize || 24;
    if (off + 0x11c > bytes.length) throw new Error(".pak 檔案表損壞");
    const f = xipPakEntry(bytes.subarray(off, off + 0x11c), n, found.numberOfFiles, off);
    files.push(f);
    off += 0x11c + f.blockSize;
  }
  return { fileName, bytes, files, byBase: xipPakByBase(files) };
}
/* the same file table straight from a File, reading only the table entries
   (they sit between the packed files, so each is read on its own) instead
   of the whole pak: the cloud index needs names only, and reading every
   pak whole (hundreds of MB each) was what made it slow. bytes is null, so
   the result cannot extract sounds. */
async function parsePakHeaders(file){
  const read = async (off, len) => new Uint8Array(await file.slice(off, off + len).arrayBuffer());
  const size = file.size;
  const st = xipPakStart(await read(0, 32));
  let found = null;
  for (const cand of st.cands){
    if (cand < 0 || cand + 24 > size) continue;
    if ((found = xipPakFound(cand, await read(cand, 24)))) break;
  }
  if (!found) throw new Error(".pak 解密失敗（可能是不同版本的 XIP 封包）");
  const files = [];
  let off = found.fileOffset;
  for (let n = 0; n < found.numberOfFiles; n++){
    if (off === found.secretOff) off += st.skipSize || 24;
    if (off + 0x11c > size) throw new Error(".pak 檔案表損壞");
    const f = xipPakEntry(await read(off, 0x11c), n, found.numberOfFiles, off);
    files.push(f);
    off += 0x11c + f.blockSize;
  }
  return { fileName: file.name, bytes: null, files, byBase: xipPakByBase(files) };
}
function extractPakFile(pak, rec){
  if (rec._data) return rec._data;
  const bytes = pak.bytes;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOff = rec.off + 0x11c;
  const a1 = dv.getUint32(dataOff, true), a2 = dv.getUint32(dataOff + 4, true);
  const cryptSize = (((((a2 >> 8) & 0xff) << 8 | (a1 & 0xff)) << 8 | (a1 >>> 24)) << 8 | ((a1 >> 8) & 0xff)) >>> 0;
  const plainSize = (((((a1 >> 16) & 0xff) << 8 | (a2 >>> 24)) << 8 | (a2 & 0xff)) << 8 | ((a2 >> 16) & 0xff)) >>> 0;
  const decrypted = xipDecrypt(bytes.subarray(dataOff + 8, dataOff + 8 + plainSize * 2),
                               rec.keyIndex);
  const rest = bytes.subarray(dataOff + 8 + cryptSize, dataOff + rec.blockSize);
  const comp = new Uint8Array(decrypted.length + rest.length);
  comp.set(decrypted, 0); comp.set(rest, decrypted.length);
  const out = lzo1xDecompress(comp, rec.uncompSize);
  if (out.length !== rec.uncompSize)
    throw new Error("PAK 內檔案「" + rec.name + "」解壓長度不符");
  rec.crcOk = crc32(out) === rec.crc;
  rec._data = out;
  return out;
}

/* DJMAX file name → title / key mode / difficulty / level, token by token
   so the many hand-named files work: song_7khd10  song_5kez1
   song_easy_5k_2  song_MX_7k  song_5k_MX.pt.pt  "song_7k_MX "  song_5k_10
   song_5kh  song_7ksc  song_hardl_5k_7  song_hard_7k_ */
function djmaxNameInfo(fileName){
  const stem = String(fileName).split("/").pop()
    .replace(/(\.pt)+\s*$/i, "").replace(/\.[^.]+$/, "").replace(/[\s_]+$/, "");
  const DIFF_TAG = { ez:"EZ", easy:"EZ", nm:"NM", normal:"NM", hd:"HD", h:"HD", hard:"HD", hardl:"HD", mx:"MX", sc:"SC" };
  let mode = null, diffTag = "", level = 0, titleStem = stem;
  const toks = stem.split(/[_\s]+/);
  let first = -1;
  toks.forEach((tok, i) => {
    const m = tok.match(/^(5k|7k)(?:ey)?(ez|nm|hd|mx|sc|h)?(\d+)?$/i);
    if (m){
      if (first < 0) first = i;
      mode = m[1].toUpperCase();
      if (m[2]) diffTag = DIFF_TAG[m[2].toLowerCase()];
      if (m[3]) level = parseInt(m[3], 10);
    } else if (i > 0 && DIFF_TAG[tok.toLowerCase()] && (first >= 0 || toks.slice(i + 1).some(x => /^(5k|7k)/i.test(x)))){
      if (first < 0) first = i;
      diffTag = DIFF_TAG[tok.toLowerCase()];
    } else if (first >= 0 && /^\d+$/.test(tok)) level = parseInt(tok, 10);
  });
  if (first > 0) titleStem = toks.slice(0, first).join(" ");
  else mode = null;
  if (!mode && /mx$/i.test(stem)) diffTag = "MX";
  const title = (mode ? titleStem : stem.replace(/_(5k|7k)(mx)?$/i, "")).replace(/_+/g, " ").trim().toUpperCase() || stem;
  return { stem, title, mode, diffTag, level };
}
function parsePt(arrayBuffer, fileName){
  const bytes = new Uint8Array(arrayBuffer);
  if (!detectPtHeader(bytes)) throw new Error("不是 DJMAX .pt 譜面（檔頭不是 PTFF）");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[4] + "." + bytes[5];
  const isV1 = bytes[4] === 1;
  const ticksPerMeasure = dv.getUint16(6, true) || 192;
  const initialBpm = dv.getFloat32(8, true) || 120;
  const trackCount = dv.getUint16(12, true);
  const totalTicks = dv.getUint32(14, true);
  const playTime = dv.getFloat32(18, true);
  const soundCount = dv.getUint16(22, true);
  const ticksPerBeat = ticksPerMeasure / 4;
  const sounds = new Map(); /* index -> filename */
  let off = 24;
  const soundEntry = isV1 ? 68 : 66;
  for (let i = 0; i < soundCount; i++, off += soundEntry){
    if (off + soundEntry > bytes.length) break;
    const idx = isV1 ? dv.getUint16(off, true) : bytes[off];
    const nameOff = off + (isV1 ? 4 : 2);
    let end = bytes.indexOf(0, nameOff);
    if (end < 0 || end > off + soundEntry) end = off + soundEntry;
    sounds.set(idx, decodeTextBytes(bytes.subarray(nameOff, end), "auto"));
  }
  const trackHeader = isV1 ? 80 : 78;
  const eventSize = isV1 ? 16 : 11;
  const tracks = [];
  const bpmChanges = [{ tick: 0, bpm: initialBpm }];
  for (let t = 0; t < trackCount && off + trackHeader <= bytes.length; t++){
    if (String.fromCharCode(bytes[off], bytes[off+1], bytes[off+2], bytes[off+3]) !== "EZTR")
      break;
    let nameEnd = bytes.indexOf(0, off + 6);
    if (nameEnd < 0 || nameEnd > off + 70) nameEnd = off + 70;
    const name = decodeTextBytes(bytes.subarray(off + 6, nameEnd), "auto").trim();
    const dataSize = dv.getUint32(off + trackHeader - 4, true);
    const events = [];
    const evStart = off + trackHeader;
    for (let e = evStart; e + eventSize <= evStart + dataSize && e + eventSize <= bytes.length;
         e += eventSize){
      const tick = dv.getUint32(e, true);
      const cmd = bytes[e + 4];
      const p = e + (isV1 ? 8 : 5);
      if (cmd === 1){
        const sampleId = isV1 ? dv.getUint16(p, true) : bytes[p];
        const vol = bytes[p + (isV1 ? 2 : 1)];
        const pan = bytes[p + (isV1 ? 3 : 2)];
        const dur = dv.getUint16(p + (isV1 ? 5 : 4), true);
        events.push({ tick, sampleId, vol: Math.min(1, vol / 127),
                      pan: Math.max(-1, Math.min(1, (pan - 64) / 64)), durTicks: dur });
      } else if (cmd === 3){
        const bpm = dv.getFloat32(p, true);
        if (bpm > 10 && bpm < 1000) bpmChanges.push({ tick, bpm });
      }
    }
    tracks.push({ name, events });
    off = evStart + dataSize;
  }
  bpmChanges.sort((a, b) => a.tick - b.tick);
  const timeOfTick = tick => {
    let time = 0, last = 0, bpm = initialBpm;
    for (const c of bpmChanges){
      if (c.tick > tick) break;
      time += (c.tick - last) * 60 / (bpm * ticksPerBeat);
      last = c.tick; bpm = c.bpm;
    }
    return time + (tick - last) * 60 / (bpm * ticksPerBeat);
  };
  /* 0.6-era files leave every track name empty; their layout is by
     index: 3–7 = key lines 1–5, 10 / 11 = the two extra 7K keys
     (scratch side / pedal side), 22+ = background */
  const unnamed = !tracks.some(tr => /line|scratch|pedal/i.test(tr.name));
  const laneTracks = tracks.map((tr, i) => {
    if (unnamed){
      return { ...tr, line: i >= 3 && i <= 7 ? i - 2 : 0, scratch: i === 10, pedal: i === 11 };
    }
    const m = tr.name.match(/Line\s*(\d)/i);
    return { ...tr, line: m ? parseInt(m[1], 10) : 0,
             scratch: /scratch/i.test(tr.name), pedal: /pedal/i.test(tr.name) };
  });
  const hasNotes = tr => tr.events.length > 0;
  const useScratchPedal = laneTracks.some(tr => (tr.scratch || tr.pedal) && hasNotes(tr));
  const useLine67 = laneTracks.some(tr => tr.line >= 6 && hasNotes(tr));
  const ni = djmaxNameInfo(fileName);
  const stem = ni.stem;
  let nameMode = ni.mode, diffTag = ni.diffTag;
  const nameLevel = ni.level;
  const modeMatch = nameMode ? [null, nameMode] : stem.match(/(5k|7k)(mx)?$/i);
  const isMx = diffTag === "MX" || !!(modeMatch && modeMatch[2]) || /mx$/i.test(stem);
  if (isMx) diffTag = "MX";
  const mode = modeMatch ? modeMatch[1].toUpperCase()
    : useScratchPedal || useLine67 ? "7K" : "5K";
  const laneOf = tr => {
    if (useLine67 && tr.line >= 1 && tr.line <= 7) return tr.line - 1;
    if (tr.scratch) return 0;
    if (tr.pedal) return 6;
    if (tr.line >= 1 && tr.line <= 5) return tr.line; /* middle five / 1-5 of 7 */
    return -1;
  };
  const notes = [], autoplay = [];
  const referenced = new Set();
  for (const tr of laneTracks){
    const lane = laneOf(tr);
    const isLight = /light/i.test(tr.name);
    for (const ev of tr.events){
      const time = timeOfTick(ev.tick);
      referenced.add(ev.sampleId);
      if (lane >= 0){
        const dur = ev.durTicks > 6
          ? Math.max(0.05, timeOfTick(ev.tick + ev.durTicks) - time) : 0;
        notes.push({ time, lane, dur, sampleId: ev.sampleId, vol: ev.vol, pan: ev.pan });
      } else if (!isLight){
        autoplay.push({ time, sampleId: ev.sampleId, vol: ev.vol, pan: ev.pan });
      }
    }
  }
  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  autoplay.sort((a, b) => a.time - b.time);
  const beatTimes = [];
  for (let tick = 0; tick <= totalTicks; tick += ticksPerBeat)
    beatTimes.push({ time: timeOfTick(tick), accent: tick % ticksPerMeasure === 0 });
  const lastEvent = Math.max(notes.length ? notes[notes.length-1].time + notes[notes.length-1].dur : 0,
                             autoplay.length ? autoplay[autoplay.length-1].time : 0);
  const duration = Math.max(playTime || 0, lastEvent + 1.5);
  const titleBase = ni.title;
  const label = mode + (diffTag ? " " + diffTag : "");
  return {
    title: titleBase || stem, label, mode, isMx,
    bpm: initialBpm, sounds, referencedIds: referenced, version,
    charts: [{ label, level: nameLevel, keyMode: mode, notes, autoplay, beatTimes, trimSec: 0,
               tempo: bpmChanges.map(c => ({ time: timeOfTick(c.tick), bpm: c.bpm })),
               duration, headerDuration: duration }],
    undefinedIds: [...referenced].filter(id => !sounds.has(id)),
    diagnostics: []
  };
}


/* ---------------- DJMAX add-on sound paks ----------------
   DJMAX Online keeps a song's main pak (AI.pak) and later add-on paks
   next to it (ai_0001.pak, ai_0002.pak …). An add-on fills the same
   internal folder (song/ai/SND/…) with sounds that charts added later
   use, and has no animation of its own. A song = its main pak plus its
   add-ons; the main pak's files win when a name is in both. */
const DJ_ADDON_RE = /_(\d{4})\.pak\s*$/i;
function djIsAddonPak(name){ return DJ_ADDON_RE.test(String(name || "")); }
function djAddonNo(name){ const m = String(name || "").match(DJ_ADDON_RE); return m ? parseInt(m[1], 10) : 0; }
/* lower-case song ids from the pak's internal paths (song/<id>/…) */
function djPakSongIds(files){
  const ids = new Set();
  for (const f of files || []){
    const m = String(f.path || f).replace(/\\/g, "/").match(/^song\/([^/]+)\//i);
    if (m) ids.add(m[1].toLowerCase());
  }
  return [...ids];
}
/* items: [{ name, dir, ids:[…] }]. Returns Map(main item -> add-on items,
   lowest number first). Each add-on goes to the main pak with the same
   song id (same folder first), else the one whose file name matches
   without the _000x; an add-on with no main pak becomes a main itself. */
function djGroupPaks(items){
  const mains = items.filter(it => !djIsAddonPak(it.name));
  const groups = new Map(mains.map(m => [m, []]));
  const stem = n => String(n).trim().replace(/\.pak\s*$/i, "").replace(/_\d{4}$/, "").toLowerCase();
  const addons = items.filter(it => djIsAddonPak(it.name))
    .sort((a, b) => djAddonNo(a.name) - djAddonNo(b.name));
  for (const ad of addons){
    const byId = mains.filter(m => (m.ids || []).some(id => (ad.ids || []).includes(id)));
    const pool = byId.length ? byId : mains.filter(m => stem(m.name) === stem(ad.name));
    const main = pool.find(m => m.dir === ad.dir) || pool[0];
    if (main) groups.get(main).push(ad);
    else { mains.push(ad); groups.set(ad, []); }
  }
  return groups;
}

/* ---------- 5K charts are not offered (decided Dec 2026) ----------
   DJMAX: by file name. Any "5k" in the name marks a 5K chart: _5k, 5kez2,
   5khd10, 5kMX, _5k_MX, easy_5k_2, MX_5K, ORG_EZ_5KEY … A name with
   neither "5k" nor "7k" falls back to the lanes the chart uses.
   BMS: by the lanes the chart uses (no notes on 18/19 = 5K), the same
   rule the BMS parser stamps as keyMode.
   Used by the local loader, the cloud index builder, the cloud song list,
   the DJMAX compare tool and the 5K file list tool. */
function djIs5kChart(name, parsedMode){
  const s = String(name || "").split("/").pop();
  if (/5k/i.test(s)) return true;
  if (/7k/i.test(s)) return false;
  return String(parsedMode || "").toUpperCase() === "5K";
}
function bmsIs5kChart(keyMode){ return String(keyMode || "").toUpperCase() === "5K"; }
