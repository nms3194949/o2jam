"use strict";
/* ---------------- BGA (BMS images/video, DJMAX eyecatch, cover) ---------------- */
let bgaState = null; /* { entry, chart, failed, avi, videoReady, videoRec, videoStart, trimSec } */
let lastMissSongTime = -99;
function entryBga(entry){
  return entry && entry.bga ? entry.bga : null;
}

/* ---- AVI probing ----------------------------------------------------
   Browsers cannot play the AVI container in <video>, and WebCodecs only
   covers some codecs (H.264 yes; VP6/VP7, WMV, MS-MPEG4, MPEG-1/2 no;
   MPEG-4 ASP / HEVC / VP8 / VP9 / AV1 depends on the browser). So every
   AVI BGA is probed first: fourcc, resolution, fps, stream layout,
   OpenDML segments, idx1 presence. Playable kinds get a player below
   (WebCodecs, Motion JPEG frame decode, raw pixel conversion); the rest
   produce a diagnosis naming the codec instead of a bare failure, and a
   playable MP4/WebM in the same folder is preferred over them. */
const AVI_CODECS = [
  [["H264","AVC1","X264","VSSH","DAVC","AVC"], "H.264", "h264"],
  [["HEVC","H265","HEV1","HVC1"], "H.265／HEVC", "hevc"],
  [["MJPG","MJLS","JPEG","JPG","DMB1","AVDJ","LJPG","MJPA","MJPB","SPIG"], "Motion JPEG", "mjpeg"],
  [["XVID","DIVX","DX50","FMP4","MP4V","MP4S","M4S2","UMP4","GEOX","BLZ0","SEDG","RMP4","3IV2","3IVX"], "MPEG-4 ASP（Xvid／DivX）", "mpeg4"],
  [["MPG4","MP42","MP43","DIV3","DIV4","DIV5","DIV6","AP41","COL1"], "Microsoft MPEG-4／DivX 3", "msmpeg4"],
  [["VP60","VP61","VP62","FLV4","VP6F","VP6A"], "VP6", "vp6"],
  [["VP70"], "VP7", "vp7"],
  [["VP80"], "VP8", "vp8"],
  [["VP90"], "VP9", "vp9"],
  [["AV01"], "AV1", "av1"],
  [["WMV1"], "WMV7", "wmv"],
  [["WMV2"], "WMV8", "wmv"],
  [["WMV3"], "WMV9", "wmv"],
  [["WVC1","WMVA"], "VC-1", "wmv"],
  [["MPG1","MPG2","MPEG","MPG","PIM1","MP2V"], "MPEG-1／2", "mpeg12"],
  [["CVID"], "Cinepak", "other"],
  [["IV31","IV32","IV41","IV50","IV51"], "Intel Indeo", "other"],
  [["MSVC","CRAM"], "Microsoft Video 1", "other"],
  [["RLE","MRLE"], "RLE", "other"],
  [["TSCC","TSCC2"], "TechSmith", "other"],
  [["HFYU","FFVH"], "Huffyuv", "other"],
  [["LAGS"], "Lagarith", "other"],
  [["DVSD","DVCP","CDVC","DV25"], "DV", "other"],
  [["THEO"], "Theora", "other"],
  [["FLV1"], "Sorenson FLV", "other"],
  [["YUY2","YUV2","V422","UYVY","YV12","I420","IYUV","NV12","DIB","RGB","RGBA","BGRA","ARGB"], "未壓縮原始像素", "raw"]
];
function aviCodecLookup(tagRaw){
  const tag = String(tagRaw || "").replace(/\0/g, "").trim().toUpperCase();
  if (!tag) return { tag: "", name: "未壓縮（DIB）", kind: "raw" };
  for (const [tags, name, kind] of AVI_CODECS)
    if (tags.includes(tag)) return { tag, name, kind };
  return { tag, name: "未知編碼", kind: "unknown" };
}
/* "yes" = this browser can play it, "maybe" = WebCodecs-dependent,
   "no" = known unplayable here, "unknown" = could not probe */
function aviPlayability(info){
  if (!info || !info.ok) return "unknown";
  const hasWebCodecs = typeof VideoDecoder !== "undefined" &&
                       typeof EncodedVideoChunk !== "undefined";
  switch (info.codecKind){
    case "mjpeg": case "raw": return "yes";
    case "h264": return hasWebCodecs ? "yes" : "no";
    case "mpeg4": case "hevc": case "vp8": case "vp9": case "av1":
      return hasWebCodecs ? "maybe" : "no";
    default: return "no";
  }
}
function aviShortLabel(info){
  if (!info) return "AVI";
  return (info.codecTag ? info.codecTag + " " : "") + (info.codecName || "AVI");
}
function aviDescribe(info){
  if (!info) return "AVI";
  const parts = [aviShortLabel(info)];
  if (info.width && info.height) parts.push(info.width + "×" + info.height);
  if (info.fps) parts.push((Math.round(info.fps * 100) / 100) + "fps");
  const total = Math.max(info.frames ? info.frames.length : 0,
                         info.declaredFrames || 0);
  if (total && !info.headOnly)
    parts.push("共 " + total + " 幀" +
      (info.fps ? "（約 " + fmtTime(total / info.fps) + "）" : ""));
  else if (total)
    parts.push("約 " + total + " 幀" +
      (info.fps ? "（約 " + fmtTime(total / info.fps) + "）" : ""));
  const vids = (info.streams || []).filter(s => s.type === "vids").length;
  if (vids || info.audioCount)
    parts.push("串流：影像 " + vids + "＋音訊 " + (info.audioCount || 0));
  if (info.openDml) parts.push("OpenDML");
  if (info.frames && info.frames.length && !info.hasIdx)
    parts.push("無 idx1 索引（已掃描 movi）");
  return parts.join("・");
}
function aviError(info, reason){
  const e = new Error(reason);
  e.aviInfo = info || null;
  e.aviReason = reason;
  return e;
}

/* Parse an AVI (whole file, or just the head for probing: frames then
   only cover the bytes given). Handles multiple RIFF/AVIX (OpenDML)
   segments, 'rec ' lists inside movi, audio-first stream order, a
   missing idx1 (frames come from scanning movi), a bogus movi size
   (sequential rescan), and idx1-only frame locations. */
function parseAvi(bytes, fileSize){
  const len = bytes.length;
  const info = { ok: false, error: "", fileSize: fileSize || len,
    headOnly: len < (fileSize || len), width: 0, height: 0, heightSigned: 0,
    fps: 0, codecTag: "", handler: "", codecName: "", codecKind: "unknown",
    streams: [], audioCount: 0, videoStream: -1, frames: [],
    keyframes: new Set(), hasIdx: false, openDml: false, riffSegments: 0,
    moviLists: 0, declaredFrames: 0, durationSec: 0, extradata: null,
    bitCount: 0, sniffed: "", truncated: false };
  if (len < 12){ info.error = "檔案太小，不是 AVI"; return info; }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = o => o + 4 <= len
    ? String.fromCharCode(bytes[o], bytes[o+1], bytes[o+2], bytes[o+3]) : "";
  const u32 = o => o + 4 <= len ? dv.getUint32(o, true) : 0;
  const i32 = o => o + 4 <= len ? dv.getInt32(o, true) : 0;
  if (tag(0) !== "RIFF" || tag(8) !== "AVI "){
    info.error = "不是 RIFF／AVI 容器（檔頭 " +
      tag(0).replace(/\0/g, "?") + "／" + tag(8).replace(/\0/g, "?") + "）";
    return info;
  }
  const framesAll = [], idxEntries = [], moviStarts = [];
  let avihFps = 0, avihW = 0, avihH = 0;

  function scanMovi(start, end){
    let p = start;
    while (p + 8 <= end && p + 8 <= len){
      const ct = tag(p), cs = u32(p + 4), body = p + 8;
      if (ct === "LIST" && tag(body) === "rec "){
        scanMovi(body + 4, Math.min(end, body + cs));
        p = body + cs + (cs & 1);
        continue;
      }
      if (/^\d\dd[cb]$/.test(ct)){
        /* keep zero-size chunks: they are dropped frames and dropping
           them here would shift every later frame out of sync */
        framesAll.push({ stream: +ct.slice(0, 2), off: body,
                         size: Math.max(0, Math.min(cs, len - body)) });
        if (cs > len - body) info.truncated = true;
      }
      const next = body + cs + (cs & 1);
      if (next <= p) break;
      p = next;
    }
  }
  function walk(start, end, stream, depth){
    let off = start;
    while (off + 8 <= end && off + 8 <= len && depth < 6){
      const t = tag(off);
      let size = u32(off + 4);
      const body = off + 8;
      if (size > end - body){ /* clamp a bogus/oversized chunk to its parent */
        if (t !== "LIST") info.truncated = true;
        size = Math.max(0, end - body);
      }
      if (t === "LIST"){
        const kind = tag(body);
        if (kind === "movi"){
          info.moviLists++;
          moviStarts.push(body + 4);
          scanMovi(body + 4, body + size);
        } else if (kind === "strl"){
          const s = { index: info.streams.length, type: "", handler: "",
            scale: 0, rate: 0, length: 0, width: 0, height: 0,
            codecTag: "", bitCount: 0, extradataOff: 0, extradataSize: 0 };
          info.streams.push(s);
          walk(body + 4, body + size, s, depth + 1);
        } else {
          if (kind === "odml") info.openDml = true;
          walk(body + 4, body + size, stream, depth + 1);
        }
      } else if (t === "avih" && size >= 40){
        const usec = u32(body);
        if (usec > 0) avihFps = 1000000 / usec;
        info.declaredFrames = Math.max(info.declaredFrames, u32(body + 16));
        avihW = u32(body + 32); avihH = u32(body + 36);
      } else if (t === "strh" && stream && size >= 36){
        stream.type = tag(body);
        stream.handler = tag(body + 4);
        stream.scale = u32(body + 20);
        stream.rate = u32(body + 24);
        stream.length = u32(body + 32);
      } else if (t === "strf" && stream){
        /* only the video stream's strf is a BITMAPINFOHEADER; an audio
           strf after it must not overwrite codec/dimensions */
        if (stream.type === "vids" && size >= 20){
          stream.width = i32(body + 4);
          stream.height = i32(body + 8);
          stream.bitCount = dv.getUint16(body + 14, true);
          stream.codecTag = tag(body + 16);
          if (size > 40){
            stream.extradataOff = body + 40;
            stream.extradataSize = size - 40;
          }
        } else if (stream.type === "auds" && size >= 2){
          stream.audioFormat = dv.getUint16(body, true);
        }
      } else if (t === "idx1"){
        info.hasIdx = true;
        let p = body;
        while (p + 16 <= body + size && p + 16 <= len){
          idxEntries.push({ id: tag(p), flags: u32(p + 4),
                            off: u32(p + 8), size: u32(p + 12) });
          p += 16;
        }
      } else if (t === "dmlh" && size >= 4){
        info.openDml = true;
        info.declaredFrames = Math.max(info.declaredFrames, u32(body));
      } else if (t === "indx"){
        info.openDml = true;
      }
      const next = body + size + (size & 1);
      if (next <= off) break;
      off = next;
    }
  }
  /* fallback: walk chunk headers sequentially from the first movi,
     ignoring LIST sizes, resyncing on the next plausible frame chunk */
  function scanSequential(start){
    const out = [];
    let p = start, guard = 0;
    while (p + 8 <= len && guard++ < 2000000){
      const ct = tag(p), cs = u32(p + 4), body = p + 8;
      if (ct === "RIFF" && (tag(body) === "AVI " || tag(body) === "AVIX")){
        p = body + 4; continue;
      }
      if (ct === "LIST" && (tag(body) === "movi" || tag(body) === "rec ")){
        p = body + 4; continue;
      }
      if (/^\d\dd[cb]$/.test(ct) && cs <= len - body){
        out.push({ stream: +ct.slice(0, 2), off: body, size: cs });
        p = body + cs + (cs & 1); continue;
      }
      if ((/^\d\d(wb|tx|pc)$/.test(ct) || ct === "idx1" ||
           ct === "LIST" || ct === "JUNK") && cs <= len - body){
        p = body + cs + (cs & 1); continue;
      }
      let found = -1;
      const limit = Math.min(len, p + 1 + 1048576);
      for (let i = p + 1; i + 8 <= limit; i++){
        if (bytes[i] >= 48 && bytes[i] <= 57 && bytes[i+1] >= 48 &&
            bytes[i+1] <= 57 && bytes[i+2] === 100 &&
            (bytes[i+3] === 99 || bytes[i+3] === 98)){
          const s = u32(i + 4);
          if (s > 0 && s <= len - (i + 8)){ found = i; break; }
        }
      }
      if (found < 0) break;
      p = found;
    }
    return out;
  }

  let seg = 0;
  while (seg + 12 <= len){
    if (tag(seg) !== "RIFF" || (tag(seg + 8) !== "AVI " && tag(seg + 8) !== "AVIX")){
      let found = -1;
      for (let i = seg + 1; i + 12 <= len; i++)
        if (tag(i) === "RIFF" && tag(i + 8) === "AVIX"){ found = i; break; }
      if (found < 0) break;
      seg = found;
      continue;
    }
    if (tag(seg + 8) === "AVIX") info.openDml = true;
    info.riffSegments++;
    const segSize = u32(seg + 4);
    let segEnd = seg + 8 + segSize + (segSize & 1);
    if (!segSize || segSize === 0xFFFFFFFF || segEnd <= seg + 12 || segEnd > len)
      segEnd = len;
    walk(seg + 12, segEnd, null, 0);
    if (segEnd >= len) break;
    seg = segEnd;
  }

  const vids = info.streams.filter(s => s.type === "vids");
  info.audioCount = info.streams.filter(s => s.type === "auds").length;
  const frameCountOf = idx => framesAll.filter(f => f.stream === idx).length;
  const chosen = vids.length
    ? vids.slice().sort((a, b) => frameCountOf(b.index) - frameCountOf(a.index))[0]
    : null;
  info.videoStream = chosen ? chosen.index : -1;
  let frames = chosen ? framesAll.filter(f => f.stream === chosen.index)
                      : framesAll.slice();
  if (chosen && !frames.length && framesAll.length) frames = framesAll.slice();

  /* no frames from movi but an idx1 exists: rebuild locations from it.
     idx offsets may be absolute or relative to the movi list; pick the
     base whose chunk tags actually validate. */
  const vidIdx = idxEntries.filter(e => /^\d\dd[cb]$/.test(e.id) &&
    (!chosen || +e.id.slice(0, 2) === chosen.index));
  if (!frames.length && vidIdx.length && !info.headOnly){
    const bases = [0];
    for (const m of moviStarts) bases.push(m - 4, m, m - 8);
    let bestBase = null, bestHits = 0;
    for (const base of bases){
      let hits = 0;
      for (const e of vidIdx.slice(0, 40))
        if (tag(base + e.off) === e.id) hits++;
      if (hits > bestHits){ bestHits = hits; bestBase = base; }
    }
    if (bestBase !== null && bestHits > 0)
      frames = vidIdx.map(e => ({ stream: +e.id.slice(0, 2),
        off: bestBase + e.off + 8,
        size: Math.max(0, Math.min(e.size, len - (bestBase + e.off + 8))) }));
  }
  if (chosen)
    info.declaredFrames = Math.max(info.declaredFrames, chosen.length || 0);
  if (!info.headOnly && moviStarts.length && info.declaredFrames > 0 &&
      frames.length < info.declaredFrames * 0.8){
    const rescanned = scanSequential(moviStarts[0])
      .filter(f => !chosen || f.stream === chosen.index);
    if (rescanned.length > frames.length) frames = rescanned;
  }
  info.frames = frames;

  let lookup = aviCodecLookup(chosen ? chosen.codecTag : "");
  if ((!lookup.tag || lookup.kind === "unknown") && chosen && chosen.handler){
    const h = aviCodecLookup(chosen.handler);
    if (h.tag && h.kind !== "unknown") lookup = h;
  }
  info.codecTag = lookup.tag;
  info.handler = chosen ? chosen.handler.replace(/\0/g, "").trim() : "";
  info.codecName = lookup.name;
  info.codecKind = lookup.kind;
  info.width = Math.abs(chosen && chosen.width) || avihW;
  info.heightSigned = (chosen && chosen.height) || avihH;
  info.height = Math.abs(info.heightSigned) || avihH;
  info.bitCount = chosen ? chosen.bitCount : 0;
  if (chosen && chosen.extradataSize > 0 &&
      chosen.extradataOff + chosen.extradataSize <= len)
    info.extradata = bytes.slice(chosen.extradataOff,
                                 chosen.extradataOff + chosen.extradataSize);
  info.fps = (chosen && chosen.scale > 0 && chosen.rate > 0)
    ? chosen.rate / chosen.scale : (avihFps || 25);
  info.durationSec = info.fps
    ? Math.max(frames.length, info.declaredFrames) / info.fps : 0;

  /* sniff the first frame: a mislabelled fourcc should not hide a
     stream we can actually decode */
  const first = frames.find(f => f.size > 4);
  if (first && first.off + 5 <= len){
    const b = bytes.subarray(first.off, first.off + Math.min(16, first.size));
    if (b[0] === 0xFF && b[1] === 0xD8) info.sniffed = "mjpeg";
    else if (b[0] === 0 && b[1] === 0 && b[2] === 0 && b[3] === 1 &&
             [1,5,6,7,8,9].includes(b[4] & 0x1F)) info.sniffed = "h264";
    else if (b[0] === 0 && b[1] === 0 && b[2] === 1 &&
             [1,5,6,7,8,9].includes(b[3] & 0x1F)) info.sniffed = "h264";
    else if (b[0] === 0 && b[1] === 0 && b[2] === 1 &&
             (b[3] === 0xB0 || b[3] === 0xB6 || (b[3] >= 0x20 && b[3] <= 0x2F)))
      info.sniffed = "mpeg4";
    else if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0xB3)
      info.sniffed = "mpeg12";
    if (info.sniffed && info.sniffed !== info.codecKind &&
        (info.codecKind === "unknown" || info.codecKind === "raw" ||
         info.sniffed === "h264" || info.sniffed === "mjpeg")){
      info.codecKind = info.sniffed;
      info.codecName = aviCodecLookup(
        { h264: "H264", mjpeg: "MJPG", mpeg4: "MP4V", mpeg12: "MPG1" }[info.sniffed]).name;
    }
  }

  /* keyframes: idx1 flags first, else detect from the bitstream */
  if (vidIdx.length && frames.length){
    vidIdx.slice(0, frames.length).forEach((e, i) => {
      if (e.flags & 0x10) info.keyframes.add(i);
    });
  }
  if (!info.keyframes.size && frames.length && !info.headOnly){
    if (info.codecKind === "h264"){
      frames.forEach((f, i) => { if (aviFrameIsIdr(bytes, f)) info.keyframes.add(i); });
    } else if (info.codecKind === "mpeg4"){
      frames.forEach((f, i) => { if (aviFrameIsIVop(bytes, f)) info.keyframes.add(i); });
    }
    if (!info.keyframes.size) info.keyframes.add(0);
  }

  info.ok = vids.length > 0 || frames.length > 0 || !!info.codecTag;
  if (!info.ok) info.error = "AVI 內找不到影像串流（strl／movi）";
  return info;
}
function aviFrameIsIdr(bytes, f){
  const end = Math.min(bytes.length, f.off + f.size);
  for (let i = f.off; i + 4 < end; i++){
    if (bytes[i] === 0 && bytes[i+1] === 0 && bytes[i+2] === 1){
      if ((bytes[i+3] & 0x1F) === 5) return true;
      i += 2;
    } else if (bytes[i] === 0 && bytes[i+1] === 0 && bytes[i+2] === 0 &&
               bytes[i+3] === 1){
      if ((bytes[i+4] & 0x1F) === 5) return true;
      i += 3;
    }
  }
  /* AVCC length-prefixed: first NAL header sits after the length */
  if (f.size > 5 && (bytes[f.off + 4] & 0x1F) === 5) return true;
  return false;
}
function aviFrameIsIVop(bytes, f){
  const end = Math.min(bytes.length, f.off + Math.min(f.size, 4096));
  for (let i = f.off; i + 4 < end; i++){
    if (bytes[i] === 0 && bytes[i+1] === 0 && bytes[i+2] === 1 &&
        bytes[i+3] === 0xB6)
      return (bytes[i+4] >> 6) === 0; /* vop_coding_type 00 = I-VOP */
  }
  return false;
}

/* head bytes for probing without unpacking a whole (possibly zipped)
   AVI: File slice, stored zip slice, or a partial inflate */
async function recordHeadBytes(rec, maxBytes){
  if (rec._bytes) return rec._bytes.subarray(0, maxBytes);
  if (rec.blob)
    return new Uint8Array(await rec.blob.slice(0, maxBytes).arrayBuffer());
  const info = rec.zip, bytes = info.zipBytes;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(info.localOff, true) !== 0x04034b50)
    throw new Error("ZIP 項目損壞");
  const nameLen = dv.getUint16(info.localOff + 26, true);
  const extraLen = dv.getUint16(info.localOff + 28, true);
  const start = info.localOff + 30 + nameLen + extraLen;
  const comp = bytes.subarray(start, start + info.compSize);
  if (info.method === 0) return comp.slice(0, maxBytes);
  if (info.method !== 8 || typeof DecompressionStream === "undefined")
    throw new Error("ZIP 壓縮方式不支援");
  const reader = new Blob([comp]).stream()
    .pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let got = 0;
  while (got < maxBytes){
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
  }
  try{ await reader.cancel(); }catch(e){}
  const out = new Uint8Array(Math.min(got, maxBytes));
  let at = 0;
  for (const c of chunks){
    const take = Math.min(c.length, out.length - at);
    out.set(c.subarray(0, take), at);
    at += take;
    if (at >= out.length) break;
  }
  return out;
}
function probeAviRecord(rec){
  if (rec._aviInfo) return Promise.resolve(rec._aviInfo);
  if (!rec._aviProbe){
    rec._aviProbe = (async () => {
      try{
        const head = await recordHeadBytes(rec, 1048576);
        rec._aviInfo = parseAvi(head, rec.size);
      }catch(e){
        rec._aviInfo = { ok: false, error: String(e && e.message || e),
          codecKind: "unknown", codecName: "未知編碼", codecTag: "",
          streams: [], frames: [], keyframes: new Set(), audioCount: 0,
          width: 0, height: 0, fps: 0, declaredFrames: 0 };
      }
      return rec._aviInfo;
    })();
  }
  return rec._aviProbe;
}

/* Rank video candidates in a song folder. A playable MP4/WebM beats an
   unplayable AVI (the converted-file-next-to-the-original case), but a
   playable AVI the chart actually references still wins. */
async function chooseVideoRec(candidates, referencedRec){
  const base = name => name.replace(/\.[^.]+$/, "").toLowerCase();
  let best = null, bestScore = -Infinity, bestInfo = null;
  for (const rec of candidates){
    const ext = ((rec.name.match(/\.([^.]+)$/) || [])[1] || "").toLowerCase();
    const info = ext === "avi" ? await probeAviRecord(rec) : null;
    let score;
    if (ext === "mp4" || ext === "m4v" || ext === "webm") score = 100;
    else if (ext === "mov") score = 55;
    else if (ext === "avi"){
      const play = aviPlayability(info);
      score = play === "yes" ? 82 : play === "maybe" ? 62 :
              play === "unknown" ? 45 : 10;
    }
    else if (ext === "mpg" || ext === "mpeg") score = 20;
    else score = 30;
    if (referencedRec && rec === referencedRec) score += 30;
    if (referencedRec && rec !== referencedRec &&
        base(rec.name) === base(referencedRec.name)) score += 8;
    if (/bga|movie|video|wide/i.test(rec.name)) score += 4;
    if (score > bestScore ||
        (score === bestScore && best && rec.size > best.size)){
      best = rec; bestScore = score; bestInfo = info;
    }
  }
  return { rec: best, info: bestInfo, score: bestScore };
}
async function findAlternativeVideo(entry, failedRec){
  const dir = entry.dir || "";
  const scope = scopeRecords(dir);
  /* the stand-in plays in <video>, which never plays AVI */
  const candidates = scope.filter(r => r !== failedRec &&
    r.dir === dir && VIDEO_EXT.test(r.name) && !/\.avi$/i.test(r.name));
  if (!candidates.length) return null;
  const chosen = await chooseVideoRec(candidates, null);
  return chosen.rec && chosen.score >= 55 ? chosen.rec : null;
}

function addBgaDiagnostic(entry, rec, err){
  const info = err && err.aviInfo;
  const reason = (err && err.aviReason) || (err && err.message) || "無法解碼";
  const key = (rec.path || rec.name) + "|" + reason;
  entry._bgaDiagKeys = entry._bgaDiagKeys || new Set();
  if (entry._bgaDiagKeys.has(key)) return;
  entry._bgaDiagKeys.add(key);
  let suggestion = "";
  if (info && aviPlayability(info) === "no" &&
      typeof VideoDecoder !== "undefined")
    suggestion = "建議將此影片轉成 H.264 MP4 放在同一資料夾（同名 .mp4 即可，遊戲會優先使用 MP4），或轉成 H.264／MJPEG AVI 取代原檔。";
  else if (typeof VideoDecoder === "undefined")
    suggestion = "此瀏覽器不支援 WebCodecs，請改用 Chrome／Edge，或將影片轉成 MP4 放在同一資料夾。";
  entry.diagnostics = (entry.diagnostics || []).concat([
    "BGA 影片「" + rec.name + "」無法在本瀏覽器播放：" +
    (info ? aviDescribe(info) + "。" : "") +
    "原因：" + reason + "。已改顯示封面圖。" + suggestion]);
}
function failBgaVideo(entry, rec, err){
  if (!bgaState || bgaState.entry !== entry || bgaState.failed) return;
  bgaState.failed = true;
  if (bgaState.avi){ try{ bgaState.avi.dispose(); }catch(e){} bgaState.avi = null; }
  const info = err && err.aviInfo;
  showToast("BGA 影片無法解碼（" +
    (info ? aviShortLabel(info) : rec.name) + "），已改顯示封面");
  addBgaDiagnostic(entry, rec, err);
  renderLibrary();
}
function playNativeVideo(entry, rec){
  const v = $("bgaVideo");
  recordUrl(rec).then(url => {
    if (!bgaState || bgaState.entry !== entry || bgaState.failed) return;
    v.src = url;
    v.muted = true;
    bgaState.videoReady = true;
    v.onerror = () => {
      if (bgaState && bgaState.entry === entry && !bgaState.failed)
        failBgaVideo(entry, rec,
          new Error("瀏覽器無法解碼此影片容器／編碼（" + rec.name + "）"));
    };
    if (state === "playing") resumeBga();
  }).catch(e => failBgaVideo(entry, rec, e));
}
async function prepareBga(entry, chart){
  stopBga(!!(bgaState && bgaState.entry !== entry));   /* another song: free the last one's video */
  ensureCoverUrl(entry);
  /* only auto mode plays video/image BGA; cover mode is a static
     cover drawn from the entry, original mode draws nothing here */
  if (songBgMode() !== "auto" || !entry) return;
  if (entry.djBga && typeof djBgaPreload === "function") djBgaPreload(entry);
  const bga = entryBga(entry);
  if (!bga) return;
  /* image BGA frames decode on first play, not during bulk load */
  if (bga.imageRecs && bga.images)
    for (const [id, rec] of bga.imageRecs)
      if (!bga.images.has(id))
        recordImage(rec).then(img => bga.images.set(id, img)).catch(() => {});
  bgaState = { entry, chart, failed: false, avi: null, videoReady: false,
               videoRec: bga.videoRec || null,
               videoStart: bga.videoStart || 0, trimSec: chart.trimSec || 0 };
  /* this preparation's own state: a restart of the same song makes a new
     one, so a player finishing late is disposed instead of replacing it */
  const st = bgaState;
  const rec = bga.videoRec;
  if (!rec) return;
  if (/\.avi$/i.test(rec.name)){
    try{
      const player = await makeAviPlayer(rec);
      if (bgaState !== st){ player.dispose(); return; }
      bgaState.avi = player;
      bga.aviInfo = player.info;
      player.onError = err => { if (bgaState === st) failBgaVideo(entry, rec, err); };
    }catch(e){
      if (bgaState !== st) return;
      /* unplayable AVI: a playable MP4/WebM beside it takes over */
      const alt = await findAlternativeVideo(entry, rec).catch(() => null);
      if (bgaState !== st) return;
      if (alt){
        bga.bypassed = { rec, info: e.aviInfo || rec._aviInfo || null,
                         altRec: alt };
        bgaState.videoRec = alt;
        playNativeVideo(entry, alt);
        renderLibrary();
        return;
      }
      failBgaVideo(entry, rec, e);
    }
  } else {
    playNativeVideo(entry, rec);
  }
}
/* the song's video file (100–300 MB) is read whole into memory to play;
   keep it while the same song restarts, free it when the song is left */
function releaseVideoRec(rec){
  if (!rec) return;
  rec._bytes = null;
  if (rec._url){ try{ URL.revokeObjectURL(rec._url); }catch(e){} rec._url = null; }
  if (rec.zip && rec.blob) rec.blob = null;   /* made from the zip's bytes: read again if needed */
}
function stopBga(release){
  const v = $("bgaVideo");
  try{ v.pause(); v.removeAttribute("src"); v.load(); }catch(e){}
  if (bgaState && bgaState.avi) bgaState.avi.dispose();
  if (release && bgaState){
    const b = entryBga(bgaState.entry);
    releaseVideoRec(bgaState.videoRec);
    if (b){ releaseVideoRec(b.videoRec); if (b.bypassed) releaseVideoRec(b.bypassed.altRec); }
  }
  bgaState = null;
}
function pauseBga(){
  try{ $("bgaVideo").pause(); }catch(e){}
}
function resumeBga(){
  if (!bgaState || bgaState.failed || songBgMode() !== "auto") return;
  if (bgaState.avi) return; /* frame feeding follows songTime in draw */
  const v = $("bgaVideo");
  if (bgaState.videoReady && bgaState.videoRec){
    const raw = songTime() - bgaState.videoStart + bgaState.trimSec;
    const target = Math.max(0, raw);
    try{ if (Math.abs(v.currentTime - target) > 0.3) v.currentTime = target; }catch(e){}
    /* still in the countdown (or before the video's start): wait at the
       first frame; syncBga starts it when its time comes */
    if (raw < 0){ try{ v.pause(); }catch(e){} return; }
    v.play().catch(() => {});
  }
}
/* called from draw(): keeps video/AVI in sync with the song clock */
function syncBga(t){
  if (!bgaState || bgaState.failed || songBgMode() !== "auto") return;
  const bga = entryBga(bgaState.entry);
  if (!bga || !bga.videoRec) return;
  const target = t - bgaState.videoStart + bgaState.trimSec;
  if (bgaState.avi){ bgaState.avi.pump(target); return; }
  if (!bgaState.videoReady) return;
  const v = $("bgaVideo");
  if (v.playbackRate !== playRate) v.playbackRate = playRate;
  if (state === "playing" && target >= 0){
    if (v.paused && !v.ended) v.play().catch(() => {});
    if (v.readyState >= 1 && !v.seeking && Math.abs(v.currentTime - target) > 0.4){
      try{ v.currentTime = Math.max(0, target); }catch(e){}
    }
  }
}
function drawCoverSrc(src, sw, sh, x, y, w, h){
  if (!sw || !sh) return;
  const s = Math.max(w / sw, h / sh);
  const cw = w / s, ch = h / s;
  g.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, x, y, w, h);
}
/* The part of the stage a BGA can actually be seen in: right of the
   lane board and LIFE column, above the bottom dashboard. A 4:3 BGA
   cover-filled over the whole canvas loses its left side behind the
   board and its bottom behind the dashboard, so the default fit is
   contain into this region over a blurred extension of itself. */
function bgaVisibleRegion(W, H){
  const x = Math.max(0, Math.min(W - 40, layout.lifeX + layout.lifeW + 2));
  const barH = W < 760 ? 66 : Math.max(64, Math.min(layout.kbH * 0.86, 132));
  return { x, y: 0, w: Math.max(40, W - x), h: Math.max(40, H - barH) };
}
/* The blurred fill around a contained BGA used to run filter:blur(28px) over the
   whole canvas every frame — the single most expensive thing in a frame. It is now
   drawn into a 1/8-size offscreen canvas (blur 3.5px there ≈ 28px at full size),
   rebuilt only when the picture changes (videos: ~8 times a second), then scaled up. */
const bgaExt = { cvs:null, ctx:null, src:null, at:0, w:0, h:0 };
function drawBgaExtension(src, sw, sh, W, H){
  const now = performance.now();
  const ew = Math.max(16, Math.round(W / 8)), eh = Math.max(16, Math.round(H / 8));
  const isStill = typeof HTMLImageElement !== "undefined" && src instanceof HTMLImageElement;
  if (!bgaExt.cvs){
    bgaExt.cvs = document.createElement("canvas");
    bgaExt.ctx = bgaExt.cvs.getContext("2d");
  }
  const stale = bgaExt.w !== ew || bgaExt.h !== eh ||
    (isStill ? bgaExt.src !== src : (bgaExt.src !== "video" || now - bgaExt.at > 120));
  if (stale){
    const c = bgaExt.cvs, x = bgaExt.ctx;
    if (c.width !== ew) c.width = ew;
    if (c.height !== eh) c.height = eh;
    x.save();
    x.fillStyle = "#000"; x.fillRect(0, 0, ew, eh);
    try{ x.filter = "blur(3.5px) brightness(0.55) saturate(1.2)"; }catch(e){}
    const m = 6, s = Math.max((ew + 2*m) / sw, (eh + 2*m) / sh);
    const cw = (ew + 2*m) / s, chh = (eh + 2*m) / s;
    try{ x.drawImage(src, (sw - cw) / 2, (sh - chh) / 2, cw, chh, -m, -m, ew + 2*m, eh + 2*m); }catch(e){}
    x.restore();
    bgaExt.src = isStill ? src : "video"; bgaExt.at = now; bgaExt.w = ew; bgaExt.h = eh;
  }
  g.imageSmoothingEnabled = true;
  g.drawImage(bgaExt.cvs, 0, 0, W, H);
}
let lastBgRect = null; /* where the last contained background landed */
function drawBgaSrc(src, sw, sh, W, H, alpha, extension){
  if (!sw || !sh) return false;
  g.save();
  if (alpha != null) g.globalAlpha = alpha;
  if (settings.bgaFit === "cover"){
    drawCoverSrc(src, sw, sh, 0, 0, W, H);
  } else {
    if (extension !== false){
      drawBgaExtension(src, sw, sh, W, H);
      g.fillStyle = "rgba(0,0,0,0.28)";
      g.fillRect(0, 0, W, H);
    }
    const r = bgaVisibleRegion(W, H);
    const scale = 1;
    const k = Math.min(r.w / sw, r.h / sh) * scale;
    const dw = sw * k, dh = sh * k;
    lastBgRect = { x: r.x + (r.w - dw) / 2, y: r.y + (r.h - dh) / 2, w: dw, h: dh };
    g.drawImage(src, lastBgRect.x, lastBgRect.y, dw, dh);
  }
  g.restore();
  return true;
}
/* ---- cover art (still picture), 完整顯示 ----
   The whole cover is shown, and its own edge carries on outwards: mirrored
   copies around it, soft right at the edge and quickly melting into a wide
   blur, with bright letters / logos toned down so they leave no glow. The
   cover's open edges are feathered into that, so there is no border and no
   dark empty strip. Composed once per picture and window size into one
   canvas; a frame is a single drawImage. Videos and #BMP animations keep
   the cheap extension above (they change every frame). */
const coverMix = { img: null, key: "", cvs: null };
function coverMixBuild(img, W, H, px){
  const mk = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(2, Math.round(w)); c.height = Math.max(2, Math.round(h)); return c; };
  const sw = img.naturalWidth, sh = img.naturalHeight;
  const v = bgaVisibleRegion(W, H), k = Math.min(v.w / sw, v.h / sh);
  const R = { w: sw * k, h: sh * k };
  R.x = v.x + (v.w - R.w) / 2; R.y = v.y + (v.h - R.h) / 2;
  /* mirrored copies filling W×H, at scale s, blurred by b css px */
  const around = (s, b, tone) => {
    const c = mk(W * s, H * s), x = c.getContext("2d");
    const i0 = -Math.ceil(R.x / R.w), i1 = Math.ceil((W - R.x - R.w) / R.w);
    const j0 = -Math.ceil(R.y / R.h), j1 = Math.ceil((H - R.y - R.h) / R.h);
    x.imageSmoothingQuality = "high";
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++){
      const fx = i & 1 ? -1 : 1, fy = j & 1 ? -1 : 1;
      x.setTransform(s * fx, 0, 0, s * fy, s * (R.x + i * R.w + (fx < 0 ? R.w : 0)), s * (R.y + j * R.h + (fy < 0 ? R.h : 0)));
      x.drawImage(img, 0, 0, R.w, R.h);
    }
    if (tone) try{
      const d = x.getImageData(0, 0, c.width, c.height), a = d.data;
      const lum = q => a[q] * 0.3 + a[q + 1] * 0.59 + a[q + 2] * 0.11;
      let m = 0; for (let q = 0; q < a.length; q += 4) m += lum(q);
      const cap = Math.min(235, m / (a.length / 4) * 1.25 + 18);
      for (let q = 0; q < a.length; q += 4){
        const l = lum(q);
        if (l > cap){ const f = (cap + (l - cap) * 0.25) / l; a[q] *= f; a[q + 1] *= f; a[q + 2] *= f; }
      }
      x.setTransform(1, 0, 0, 1, 0, 0); x.putImageData(d, 0, 0);
    }catch(e){}
    const o = mk(c.width, c.height), y = o.getContext("2d");
    y.drawImage(c, 0, 0);                       /* under the blur: no thin transparent rim */
    try{ y.filter = "blur(" + (b * s).toFixed(2) + "px)"; }catch(e){}
    y.drawImage(c, 0, 0);
    return o;
  };
  const out = mk(W * px, H * px), g2 = out.getContext("2d");
  g2.imageSmoothingQuality = "high";
  g2.drawImage(around(1 / 8, Math.min(W, H) * 0.055, true), 0, 0, out.width, out.height);
  /* the closest ~100 px keep a little more of the picture */
  const gapX = R.x > v.x + 1, gapY = R.y > 1;
  const near = mk(W / 2, H / 2), n = near.getContext("2d");
  const mask = mk(W / 8, H / 8), q = mask.getContext("2d");
  try{ q.filter = "blur(5px)"; }catch(e){}
  q.fillRect((R.x - 34) / 8, (R.y - 34) / 8, (R.w + 68) / 8, (R.h + 68) / 8);
  n.drawImage(around(1 / 4, 11, true), 0, 0, near.width, near.height);
  n.globalCompositeOperation = "destination-in";
  n.drawImage(mask, 0, 0, near.width, near.height);
  g2.drawImage(near, 0, 0, out.width, out.height);
  /* the cover itself, open edges feathered */
  const cv = mk(R.w * px, R.h * px), c = cv.getContext("2d");
  c.imageSmoothingQuality = "high";
  c.drawImage(img, 0, 0, cv.width, cv.height);
  c.globalCompositeOperation = "destination-in";
  const feather = (x1, y1, len) => {
    const f = Math.min(0.12, 26 / len), gr = c.createLinearGradient(0, 0, x1, y1);
    for (const [p, a] of [[0, 0], [f * 0.35, 0.3], [f * 0.7, 0.8], [f, 1], [1 - f, 1], [1 - f * 0.7, 0.8], [1 - f * 0.35, 0.3], [1, 0]])
      gr.addColorStop(p, "rgba(0,0,0," + a + ")");
    c.fillStyle = gr; c.fillRect(0, 0, cv.width, cv.height);
  };
  if (gapX) feather(cv.width, 0, R.w);
  if (gapY) feather(0, cv.height, R.h);
  g2.drawImage(cv, R.x * px, R.y * px, R.w * px, R.h * px);
  return { cvs: out, rect: R };
}
function drawCoverMix(img, W, H){
  const px = canvas.width / Math.max(1, layout.wCss);
  const key = [W, H, px, layout.lifeX, layout.lifeW].map(n => (+n).toFixed(2)).join();
  if (coverMix.img !== img || coverMix.key !== key){
    const m = coverMixBuild(img, W, H, px);
    coverMix.img = img; coverMix.key = key; coverMix.cvs = m.cvs; coverMix.rect = m.rect;
  }
  lastBgRect = coverMix.rect;
  g.drawImage(coverMix.cvs, 0, 0, W, H);
  return true;
}
/* returns true if a BGA/cover background was drawn */
/* Background priority by settings.bgSource:
   auto     video BGA > image BGA > cover art > original background
   cover    cover art only (cover-filled, dimmed by coverDim)
   original nothing here; the caller draws the original skin bg.
   The lane bed is opaque, so a full-canvas cover shows in the right
   background region exactly as the original backgrounds do. */
function drawBgaBackground(W, H, t){
  const mode = songBgMode();
  if (mode === "original") return false;
  const entry = (bgaState && bgaState.entry) || activeEntry();   /* during a run: the run's song */
  const bga = entryBga(entry);
  let drew = false, drewCover = false;
  const playingLike = state === "playing" || state === "paused" || state === "finished";
  if (mode === "auto" && playingLike && entry && entry.djBga && typeof djBgaFrame === "function"){
    const c = djBgaFrame(entry, t);
    if (c) drew = drawBgaSrc(c, 800, 600, W, H);
  }
  /* the video only shows from its own start time on, so #BMP images due
     before it (and the countdown) are not covered by a paused first frame */
  if (!drew && mode === "auto" && playingLike && bgaState && !bgaState.failed && bga && bga.videoRec &&
      t - bgaState.videoStart + bgaState.trimSec >= 0){
    if (bgaState.avi){
      const frame = bgaState.avi.frameAt(t - bgaState.videoStart + bgaState.trimSec);
      if (frame)
        drew = drawBgaSrc(frame, frame.displayWidth || frame.width,
                          frame.displayHeight || frame.height, W, H);
    } else if (bgaState.videoReady){
      const v = $("bgaVideo");
      if (v.readyState >= 2 && v.videoWidth)
        drew = drawBgaSrc(v, v.videoWidth, v.videoHeight, W, H);
    }
  }
  if (!drew && mode === "auto" && playingLike && bga &&
      bga.events && bga.events.length && bga.images){
    let base = null, layer = null, poor = null;
    for (const ev of bga.events){
      if (ev.time > t) break;
      if (ev.channel === 4) base = ev.bmpId;
      else if (ev.channel === 7) layer = ev.bmpId;
      else if (ev.channel === 6) poor = ev.bmpId;
    }
    const drawId = (id, alpha, extension) => {
      const img = id && bga.images.get(id);
      return !!(img && imgReady(img) &&
        drawBgaSrc(img, img.naturalWidth, img.naturalHeight, W, H,
                   alpha, extension));
    };
    if (t >= lastMissSongTime && t - lastMissSongTime < 0.6 && poor) drew = drawId(poor, 1);
    if (!drew) drew = drawId(base, 1);
    if (drew && layer && layer !== base) drawId(layer, 0.85, false);
  }
  if (!drew){
    const coverImg = entryCoverImg(entry);
    if (coverImg && imgReady(coverImg)){
      drew = settings.bgaFit === "cover"
        ? drawBgaSrc(coverImg, coverImg.naturalWidth, coverImg.naturalHeight, W, H)
        : drawCoverMix(coverImg, W, H);
      drewCover = drew;
    }
  }
  if (drew && settings.bgaFit === "cover"){
    const dim = drewCover
      ? Math.max(0, Math.min(0.8, settings.coverDim ?? 0.25)) : 0.18;
    if (dim > 0){
      g.fillStyle = "rgba(2,10,20," + dim + ")";
      g.fillRect(0, 0, W, H);
    }
  } else if (drew && drewCover){
    /* cover and its extension are one picture: dimmed alike */
    const dim = Math.max(0, Math.min(0.8, settings.coverDim ?? 0.25));
    if (dim > 0){
      g.fillStyle = "rgba(2,10,20," + dim + ")";
      g.fillRect(0, 0, W, H);
    }
  }
  return drew;
}

/* ---- AVI players ---------------------------------------------------- */
async function makeAviPlayer(rec){
  const bytes = await recordBytes(rec);
  const info = parseAvi(bytes, rec.size);
  rec._aviInfo = info;
  if (!info.ok)
    throw aviError(info, info.error || "無法解析 AVI 結構");
  if (!info.frames.length)
    throw aviError(info, "找不到影像幀（movi 內沒有 dc／db chunk" +
      (info.hasIdx ? "" : "，也沒有 idx1 索引") + "）");
  const kind = info.codecKind;
  if (kind === "mjpeg") return makeMjpegPlayer(info, bytes);
  if (kind === "raw") return makeRawAviPlayer(info, bytes);
  if (["h264","hevc","vp8","vp9","av1","mpeg4"].includes(kind)){
    if (typeof VideoDecoder === "undefined" ||
        typeof EncodedVideoChunk === "undefined")
      throw aviError(info, "此瀏覽器不支援 WebCodecs，" +
        info.codecName + " AVI 需要 WebCodecs 解碼");
    return makeWebCodecsAviPlayer(info, bytes);
  }
  throw aviError(info, "瀏覽器不支援 " + aviShortLabel(info) +
    " 解碼（WebCodecs 沒有此編碼）");
}

/* WebCodecs player: H.264 (Annex B or AVCC length-prefixed), HEVC,
   VP8/VP9/AV1, and MPEG-4 ASP where the browser offers mp4v. */
async function makeWebCodecsAviPlayer(info, bytes){
  const attempts = aviWebCodecsAttempts(info, bytes);
  let chosen = null;
  for (const att of attempts){
    const support = await VideoDecoder.isConfigSupported(att.config)
      .catch(() => null);
    if (support && support.supported){ chosen = att; break; }
  }
  if (!chosen){
    const why = info.codecKind === "mpeg4"
      ? "瀏覽器 WebCodecs 不支援 MPEG-4 ASP（Xvid／DivX）解碼"
      : "瀏覽器 WebCodecs 不支援 " + info.codecName + " 解碼";
    throw aviError(info, why);
  }
  const { config, transform } = chosen;
  const frames = info.frames, fps = info.fps || 25;
  const keyframes = info.keyframes.size ? info.keyframes : new Set([0]);
  const firstKey = Math.min(...keyframes);
  const player = {
    kind: "webcodecs", info, frames, fps, bytes, fed: firstKey, out: [],
    current: null, decoder: null, dead: false, decoded: 0, onError: null,
    createdAt: performance.now(), validated: false,
    /* display slots: AVI frames are stored in decode order and carry no
       presentation time, while the decoder outputs in display order (B-
       frames reordered). Each output takes the next fed frame slot in
       order, so its time is its display position, not the decode index
       of the chunk it came from. */
    slots: [], slotHead: 0,
    configure(){
      this.decoder = new VideoDecoder({
        output: frame => {
          this.decoded++;
          const slot = this.slotHead < this.slots.length ? this.slots[this.slotHead++] : null;
          frame._us = slot != null ? Math.round(slot / fps * 1000000) : frame.timestamp;
          if (this.slotHead > 256){ this.slots = this.slots.slice(this.slotHead); this.slotHead = 0; }
          this.out.push(frame);
        },
        error: e => this.fail("WebCodecs 解碼錯誤：" +
          String(e && e.message || e))
      });
      this.decoder.configure(config);
    },
    fail(reason){
      if (this.dead) return;
      this.dead = true;
      if (this.onError) this.onError(aviError(info, reason));
      else this.pendingError = reason;
    },
    reset(toFrame){
      this.out.forEach(f => { try{ f.close(); }catch(e){} });
      this.out = [];
      try{ this.decoder && this.decoder.close(); }catch(e){}
      this.dead = false;
      this.slots = []; this.slotHead = 0;
      this.configure();
      this.fed = toFrame;
    },
    feedOne(i){
      const fr = frames[i];
      if (!fr || fr.size === 0) return;
      const data = transform(bytes.subarray(fr.off, fr.off + fr.size),
                             keyframes.has(i), i);
      this.slots.push(i);
      this.decoder.decode(new EncodedVideoChunk({
        type: keyframes.has(i) ? "key" : "delta",
        timestamp: Math.round(i / fps * 1000000),
        data
      }));
    },
    pump(targetSec){
      if (this.dead || targetSec < -0.2) return;
      if (!this.decoded && this.fed > firstKey + 10 &&
          performance.now() - this.createdAt > 4000){
        this.fail("WebCodecs 解碼器沒有輸出任何幀（" +
          config.codec + " " + info.width + "×" + info.height + "）");
        return;
      }
      const want = Math.min(frames.length,
        Math.floor(Math.max(0, targetSec) * fps) + Math.ceil(fps * 0.6));
      if (want < this.fed - fps){ /* seeked back: restart from keyframe */
        let kf = firstKey;
        keyframes.forEach(k => { if (k <= want && k > kf) kf = k; });
        this.reset(kf);
      }
      while (this.fed < want && this.decoder.decodeQueueSize < 24){
        const i = this.fed++;
        try{ this.feedOne(i); }
        catch(e){ this.fail("WebCodecs 餵幀失敗：" + String(e && e.message || e)); break; }
      }
    },
    frameAt(targetSec){
      if (this.dead) return null;
      const targetUs = Math.max(0, targetSec) * 1000000;
      let best = null;
      while (this.out.length && this.out[0]._us <= targetUs){
        if (best) { try{ best.close(); }catch(e){} }
        best = this.out.shift();
      }
      if (best){
        if (this.current && this.current !== best){
          try{ this.current.close(); }catch(e){}
        }
        this.current = best;
      }
      return this.current || null;
    },
    dispose(){
      this.dead = true;
      this.out.forEach(f => { try{ f.close(); }catch(e){} });
      if (this.current){ try{ this.current.close(); }catch(e){} }
      try{ this.decoder && this.decoder.close(); }catch(e){}
    }
  };
  player.configure();
  /* decode the first keyframe now so a stream the decoder rejects is
     diagnosed at song start, not as a silently black background */
  try{
    player.feedOne(firstKey);
    player.fed = firstKey + 1;
  }catch(e){
    player.dispose();
    throw aviError(info, "WebCodecs 餵幀失敗：" + String(e && e.message || e));
  }
  const outcome = await new Promise(resolve => {
    const t0 = performance.now();
    const tick = () => {
      if (player.decoded > 0) resolve("ok");
      else if (player.dead) resolve("error");
      else if (performance.now() - t0 > 1500) resolve("timeout");
      else setTimeout(tick, 30);
    };
    tick();
  });
  if (outcome === "error"){
    const reason = player.pendingError || "WebCodecs 解碼器拒絕此串流";
    player.dispose();
    throw aviError(info, reason);
  }
  player.validated = outcome === "ok";
  return player;
}
function aviWebCodecsAttempts(info, bytes){
  const attempts = [];
  const dims = info.width && info.height
    ? { codedWidth: info.width, codedHeight: info.height } : {};
  const identity = data => data;
  const first = info.frames.find(f => f.size > 4);
  const head = first ? bytes.subarray(first.off, first.off + Math.min(64, first.size))
                     : new Uint8Array(0);
  const annexb = head.length > 4 &&
    ((head[0] === 0 && head[1] === 0 && head[2] === 0 && head[3] === 1) ||
     (head[0] === 0 && head[1] === 0 && head[2] === 1));
  if (info.codecKind === "h264"){
    /* SPS/PPS from an avcC extradata, for AVCC frames or Annex B
       frames that omit them */
    let spsPps = null, codec = null, nalLen = 4;
    const ex = info.extradata;
    if (ex && ex.length > 7 && ex[0] === 1){
      codec = "avc1." + [ex[1], ex[2], ex[3]]
        .map(b => b.toString(16).padStart(2, "0")).join("");
      nalLen = (ex[4] & 3) + 1;
      const parts = [];
      let p = 5;
      const nSps = ex[p++] & 0x1F;
      for (let i = 0; i < nSps && p + 2 <= ex.length; i++){
        const l = (ex[p] << 8) | ex[p+1]; p += 2;
        parts.push(ex.subarray(p, p + l)); p += l;
      }
      const nPps = p < ex.length ? ex[p++] : 0;
      for (let i = 0; i < nPps && p + 2 <= ex.length; i++){
        const l = (ex[p] << 8) | ex[p+1]; p += 2;
        parts.push(ex.subarray(p, p + l)); p += l;
      }
      if (parts.length){
        const total = parts.reduce((a, x) => a + 4 + x.length, 0);
        spsPps = new Uint8Array(total);
        let at = 0;
        for (const part of parts){
          spsPps.set([0, 0, 0, 1], at); at += 4;
          spsPps.set(part, at); at += part.length;
        }
      }
    }
    if (!codec){
      /* codec string from the SPS in the first Annex B frame */
      codec = "avc1.640028";
      const scan = first
        ? bytes.subarray(first.off, first.off + Math.min(256, first.size))
        : new Uint8Array(0);
      for (let i = 0; i + 7 < scan.length; i++){
        if (scan[i] === 0 && scan[i+1] === 0 && scan[i+2] === 0 &&
            scan[i+3] === 1 && (scan[i+4] & 0x1F) === 7){
          codec = "avc1." + [scan[i+5], scan[i+6], scan[i+7]]
            .map(b => b.toString(16).padStart(2, "0")).join("");
          break;
        }
      }
    }
    const hasSps = data => {
      for (let i = 0; i + 4 < Math.min(data.length, 512); i++)
        if (data[i] === 0 && data[i+1] === 0 &&
            ((data[i+2] === 1 && (data[i+3] & 0x1F) === 7) ||
             (data[i+2] === 0 && data[i+3] === 1 && (data[i+4] & 0x1F) === 7)))
          return true;
      return false;
    };
    const transform = (data, isKey) => {
      let out = data;
      if (!annexb){
        /* AVCC length-prefixed NALs -> Annex B start codes */
        const chunks = [];
        let p = 0, total = 0;
        while (p + nalLen <= data.length){
          let l = 0;
          for (let i = 0; i < nalLen; i++) l = (l << 8) | data[p + i];
          p += nalLen;
          if (l <= 0 || p + l > data.length){ chunks.length = 0; break; }
          chunks.push(data.subarray(p, p + l));
          total += 4 + l;
          p += l;
        }
        if (chunks.length){
          out = new Uint8Array(total);
          let at = 0;
          for (const c of chunks){
            out.set([0, 0, 0, 1], at); at += 4;
            out.set(c, at); at += c.length;
          }
        }
      }
      if (isKey && spsPps && !hasSps(out)){
        const merged = new Uint8Array(spsPps.length + out.length);
        merged.set(spsPps, 0);
        merged.set(out, spsPps.length);
        out = merged;
      }
      return out;
    };
    for (const c of [codec, "avc1.640028", "avc1.42E01E"])
      for (const d of [dims, {}])
        attempts.push({ config: { codec: c, ...d, avc: { format: "annexb" },
                                  optimizeForLatency: true }, transform });
  } else if (info.codecKind === "hevc"){
    for (const c of ["hev1.1.6.L93.B0", "hvc1.1.6.L93.B0", "hev1.1.6.L120.B0"])
      attempts.push({ config: { codec: c, ...dims, optimizeForLatency: true },
                      transform: identity });
  } else if (info.codecKind === "vp8"){
    attempts.push({ config: { codec: "vp8", ...dims }, transform: identity });
  } else if (info.codecKind === "vp9"){
    for (const c of ["vp09.00.10.08", "vp09.00.41.08"])
      attempts.push({ config: { codec: c, ...dims }, transform: identity });
  } else if (info.codecKind === "av1"){
    for (const c of ["av01.0.04M.08", "av01.0.08M.08"])
      attempts.push({ config: { codec: c, ...dims }, transform: identity });
  } else if (info.codecKind === "mpeg4"){
    const ex = info.extradata;
    const transform = (data, isKey, i) => {
      /* prepend the VOL header from extradata when frames omit it */
      if (ex && ex.length && i === 0 &&
          !(data[0] === 0 && data[1] === 0 && data[2] === 1 &&
            data[3] >= 0x20 && data[3] <= 0x2F)){
        const merged = new Uint8Array(ex.length + data.length);
        merged.set(ex, 0);
        merged.set(data, ex.length);
        return merged;
      }
      return data;
    };
    for (const c of ["mp4v.20.8", "mp4v.20.9", "mp4v.20.240", "mp4v.20.1"])
      for (const desc of ex && ex.length ? [ex, null] : [null])
        attempts.push({ config: { codec: c, ...dims,
          ...(desc ? { description: desc } : {}) }, transform });
  }
  return attempts;
}

/* Motion JPEG: each frame is a JPEG. AVI writers often omit the
   Huffman tables (the standard Annex K tables are implied), which
   browsers refuse, so inject them when a frame has no DHT segment. */
const MJPEG_STD_DHT_HEX =
  "ffc401a20000010501010101010100000000000000000102030405060708090a0b" +
  "0100030101010101010101010000000000000102030405060708090a0b" +
  "100002010303020403050504040000017d01020300041105122131410613516107" +
  "227114328191a1082342b1c11552d1f02433627282090a161718191a2526272829" +
  "2a3435363738393a434445464748494a535455565758595a636465666768696a73" +
  "7475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aa" +
  "b2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6" +
  "e7e8e9eaf1f2f3f4f5f6f7f8f9fa11000201020404030407050404000102770001" +
  "02031104052131061241510761711322328108144291a1b1c109233352f0156272d" +
  "10a162434e125f11718191a262728292a35363738393a434445464748494a5354" +
  "55565758595a636465666768696a737475767778797a82838485868788898a9293" +
  "9495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9ca" +
  "d2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa";
let mjpegStdDht = null;
function fixMjpegFrame(data){
  let start = 0;
  if (!(data[0] === 0xFF && data[1] === 0xD8)){
    start = -1;
    for (let i = 0; i + 1 < Math.min(data.length, 256); i++)
      if (data[i] === 0xFF && data[i+1] === 0xD8){ start = i; break; }
    if (start < 0) return null;
  }
  const jpg = start ? data.subarray(start) : data;
  let p = 2, hasDht = false, sosAt = -1;
  while (p + 4 <= jpg.length){
    if (jpg[p] !== 0xFF) break;
    const marker = jpg[p+1];
    if (marker === 0xDA){ sosAt = p; break; }
    if (marker === 0xD8 || marker === 0x01 ||
        (marker >= 0xD0 && marker <= 0xD7)){ p += 2; continue; }
    const segLen = (jpg[p+2] << 8) | jpg[p+3];
    if (segLen < 2) break;
    if (marker === 0xC4) hasDht = true;
    p += 2 + segLen;
  }
  let out = jpg;
  if (!hasDht && sosAt > 0){
    if (!mjpegStdDht){
      mjpegStdDht = new Uint8Array(MJPEG_STD_DHT_HEX.length / 2);
      for (let i = 0; i < mjpegStdDht.length; i++)
        mjpegStdDht[i] = parseInt(MJPEG_STD_DHT_HEX.substr(i * 2, 2), 16);
    }
    out = new Uint8Array(jpg.length + mjpegStdDht.length);
    out.set(jpg.subarray(0, sosAt), 0);
    out.set(mjpegStdDht, sosAt);
    out.set(jpg.subarray(sosAt), sosAt + mjpegStdDht.length);
  }
  if (out.length < 2 || out[out.length-2] !== 0xFF || out[out.length-1] !== 0xD9){
    const withEoi = new Uint8Array(out.length + 2);
    withEoi.set(out, 0);
    withEoi[out.length] = 0xFF;
    withEoi[out.length + 1] = 0xD9;
    out = withEoi;
  }
  return out;
}
async function decodeJpegFrame(data){
  const fixed = fixMjpegFrame(data);
  if (!fixed) throw new Error("幀不是 JPEG");
  const blob = new Blob([fixed], { type: "image/jpeg" });
  if (typeof createImageBitmap !== "undefined")
    return createImageBitmap(blob);
  const url = URL.createObjectURL(blob);
  try{
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function makeMjpegPlayer(info, bytes){
  const frames = info.frames, fps = info.fps || 25;
  const player = {
    kind: "mjpeg", info, frames, fps, bytes, cache: new Map(), gen: 0,
    current: null, currentIdx: -1, nextIdx: 0, wantIdx: 0,
    decoding: false, dead: false, decoded: 0, failures: 0, onError: null,
    async decodeOne(i){
      const fr = frames[i];
      if (!fr || fr.size === 0) return null;
      const gen = this.gen;
      const bmp = await decodeJpegFrame(bytes.subarray(fr.off, fr.off + fr.size));
      this.decoded++;
      /* disposed or seeked back while decoding: this frame is not wanted
         any more, close it instead of leaking it */
      if (this.dead || gen !== this.gen){ if (bmp.close) try{ bmp.close(); }catch(e){} return null; }
      this.cache.set(i, bmp);
      return bmp;
    },
    runDecodeLoop(){
      if (this.decoding || this.dead) return;
      this.decoding = true;
      (async () => {
        while (!this.dead && this.nextIdx <= this.wantIdx + 3 &&
               this.nextIdx < frames.length){
          const i = this.nextIdx++;
          if (this.cache.has(i) || !frames[i].size) continue;
          try{ await this.decodeOne(i); this.failures = 0; }
          catch(e){
            this.failures++;
            if (!this.decoded && this.failures >= 5){
              this.dead = true;
              if (this.onError) this.onError(aviError(info,
                "Motion JPEG 幀無法解碼（" + String(e && e.message || e) + "）"));
              break;
            }
          }
        }
        this.decoding = false;
      })();
    },
    pump(targetSec){
      if (this.dead || targetSec < -0.2) return;
      const want = Math.max(0, Math.floor(targetSec * fps));
      if (want < this.nextIdx - fps * 2){ /* seeked back */
        this.gen++;
        for (const bmp of this.cache.values())
          if (bmp.close) try{ bmp.close(); }catch(e){}
        this.cache.clear();
        this.current = null;
        this.currentIdx = -1;
        this.nextIdx = want;
      }
      this.wantIdx = want;
      if (this.nextIdx < want - fps) this.nextIdx = want; /* skip stale */
      this.runDecodeLoop();
    },
    frameAt(targetSec){
      if (this.dead) return null;
      const idx = Math.max(0, Math.floor(targetSec * fps));
      let best = -1;
      for (const k of this.cache.keys())
        if (k <= idx && k > best) best = k;
      if (best >= 0 && best !== this.currentIdx){
        this.current = this.cache.get(best);
        this.currentIdx = best;
        for (const [k, bmp] of [...this.cache])
          if (k < best){
            this.cache.delete(k);
            if (bmp.close) try{ bmp.close(); }catch(e){}
          }
      }
      return this.current;
    },
    dispose(){
      this.dead = true; this.gen++;
      for (const bmp of this.cache.values())
        if (bmp.close) try{ bmp.close(); }catch(e){}
      this.cache.clear();
      this.current = null;
    }
  };
  const firstIdx = frames.findIndex(f => f.size > 0);
  try{
    await player.decodeOne(firstIdx);
    player.nextIdx = firstIdx + 1;
    player.current = player.cache.get(firstIdx) || null;
    player.currentIdx = firstIdx;
  }catch(e){
    player.dispose();
    throw aviError(info, "Motion JPEG 幀無法解碼（" +
      String(e && e.message || e) + "）");
  }
  return player;
}

/* Uncompressed AVI (DIB / packed YUV / planar YUV): convert the frame
   for the current song time into a canvas on demand. */
function makeRawAviPlayer(info, bytes){
  const w = info.width, h = info.height;
  const tag = info.codecTag;
  const supported = ["YUY2","YUV2","V422","UYVY","YV12","I420","IYUV",
                     "NV12","DIB","RGB","RGBA","BGRA","ARGB",""].includes(tag);
  if (!supported || !w || !h)
    throw aviError(info, "不支援的原始像素格式 " + (tag || "DIB") +
      " " + w + "×" + h);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  const imageData = ctx.createImageData(w, h);
  const frames = info.frames, fps = info.fps || 25;
  const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v;
  const player = {
    kind: "raw", info, frames, fps, bytes, dead: false, onError: null,
    currentIdx: -1,
    pump(){},
    frameAt(targetSec){
      let idx = Math.max(0, Math.min(frames.length - 1,
                                     Math.floor(targetSec * fps)));
      while (idx > 0 && frames[idx].size === 0) idx--;
      if (idx === this.currentIdx) return canvas;
      const fr = frames[idx];
      if (!fr || !fr.size) return this.currentIdx >= 0 ? canvas : null;
      const src = bytes.subarray(fr.off, fr.off + fr.size);
      const dst = imageData.data;
      const yuvToRgb = (o, y, u, v) => {
        const c = y - 16, d = u - 128, e = v - 128;
        dst[o]     = clamp((298 * c + 409 * e + 128) >> 8);
        dst[o + 1] = clamp((298 * c - 100 * d - 208 * e + 128) >> 8);
        dst[o + 2] = clamp((298 * c + 516 * d + 128) >> 8);
        dst[o + 3] = 255;
      };
      if (tag === "YUY2" || tag === "YUV2" || tag === "V422" || tag === "UYVY"){
        const uyvy = tag === "UYVY";
        for (let y = 0; y < h; y++){
          const row = y * w * 2;
          for (let x = 0; x < w; x += 2){
            const p = row + x * 2, o = (y * w + x) * 4;
            const y0 = src[p + (uyvy ? 1 : 0)], y1 = src[p + (uyvy ? 3 : 2)];
            const u = src[p + (uyvy ? 0 : 1)], v = src[p + (uyvy ? 2 : 3)];
            yuvToRgb(o, y0, u, v);
            if (x + 1 < w) yuvToRgb(o + 4, y1, u, v);
          }
        }
      } else if (tag === "YV12" || tag === "I420" || tag === "IYUV" || tag === "NV12"){
        const ySize = w * h, cW = Math.ceil(w / 2), cH = Math.ceil(h / 2);
        const uOff = ySize + (tag === "YV12" ? cW * cH : 0);
        const vOff = ySize + (tag === "YV12" ? 0 : cW * cH);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++){
            const o = (y * w + x) * 4;
            const ci = (y >> 1) * cW + (x >> 1);
            let u, v;
            if (tag === "NV12"){
              const p = ySize + (y >> 1) * w + (x & ~1);
              u = src[p]; v = src[p + 1];
            } else { u = src[uOff + ci]; v = src[vOff + ci]; }
            yuvToRgb(o, src[y * w + x], u, v);
          }
      } else {
        /* DIB / RGB: BGR(A), rows padded to 4 bytes, bottom-up when the
           strf height is positive */
        const bpp = info.bitCount === 32 || tag === "RGBA" || tag === "BGRA" ||
                    tag === "ARGB" ? 4 : 3;
        const stride = Math.floor((w * bpp * 8 + 31) / 32) * 4;
        const bottomUp = info.heightSigned > 0;
        for (let y = 0; y < h; y++){
          const sy = bottomUp ? h - 1 - y : y;
          const row = sy * stride;
          for (let x = 0; x < w; x++){
            const p = row + x * bpp, o = (y * w + x) * 4;
            if (tag === "RGBA" || tag === "ARGB"){
              dst[o] = src[p]; dst[o+1] = src[p+1]; dst[o+2] = src[p+2];
            } else {
              dst[o] = src[p+2]; dst[o+1] = src[p+1]; dst[o+2] = src[p];
            }
            dst[o+3] = 255;
          }
        }
      }
      ctx.putImageData(imageData, 0, 0);
      this.currentIdx = idx;
      return canvas;
    },
    dispose(){ this.dead = true; }
  };
  return player;
}


