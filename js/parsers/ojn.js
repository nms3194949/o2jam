"use strict";
function decryptOjn(bytes){
  // Encrypted OJN: "new" + blockSize/primary/middle/initial, payload
  // reversed then XORed with the repeating key block.
  const blockSize = bytes[3], primary = bytes[4], middle = bytes[5], initial = bytes[6];
  if (!blockSize) return null;
  const key = new Uint8Array(blockSize).fill(primary);
  key[0] = initial;
  key[Math.floor(blockSize/2)] = middle;
  const payload = bytes.subarray(8);
  const out = new Uint8Array(payload.length);
  for (let i = 0; i < payload.length; i++){
    out[i] = payload[payload.length - 1 - i] ^ key[i % blockSize];
  }
  return out;
}
function parseOjn(arrayBuffer, titleEncoding){
  let bytes = new Uint8Array(arrayBuffer);
  const diagnostics = [];
  let encrypted = false;
  if (bytes.length >= 8 && bytes[0] === 0x6E && bytes[1] === 0x65 && bytes[2] === 0x77){ // "new"
    const dec = decryptOjn(bytes);
    if (dec){ bytes = dec; encrypted = true; diagnostics.push("偵測到加密 OJN（new），已解密。"); }
  }
  if (bytes.length < 300) throw new Error("檔案太小（" + bytes.length + " bytes），不是完整的 OJN。");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = decodeLegacyString(bytes.subarray(4, 8));
  if (sig !== "ojn"){
    throw new Error("簽名不是 ojn（實際為「" + sig + "」），可能選錯檔案或為不支援的加密變體。");
  }
  const i32 = o => dv.getInt32(o, true), f32 = o => dv.getFloat32(o, true), i16 = o => dv.getInt16(o, true);
  const rawText = {
    title: trimNulBytes(bytes.subarray(108, 172)),
    artist: trimNulBytes(bytes.subarray(172, 204)),
    noter: trimNulBytes(bytes.subarray(204, 236))
  };
  const text = decodeTextGroup(rawText, titleEncoding);
  const header = {
    songId: i32(0), encodeVersion: f32(8), genre: i32(12), bpm: f32(16),
    levels: [i16(20), i16(22), i16(24)],
    eventCount: [i32(28), i32(32), i32(36)],
    noteCount: [i32(40), i32(44), i32(48)],
    measureCount: [i32(52), i32(56), i32(60)],
    packageCount: [i32(64), i32(68), i32(72)],
    bmpSize: i32(100),
    title: text.title, artist: text.artist, noter: text.noter,
    rawText, textEncoding: text.encoding,
    ojmFile: decodeLegacyString(bytes.subarray(236, 268)),
    coverSize: i32(268),
    times: [i32(272), i32(276), i32(280)],
    noteOffsets: [i32(284), i32(288), i32(292)],
    coverOffset: i32(296),
    encrypted
  };
  if (!(header.bpm > 20 && header.bpm < 500)){
    diagnostics.push("Header BPM 異常（" + header.bpm + "），改用 120 計算時間。");
    header.bpm = 120;
  }
  let coverBytes = null;
  if (header.coverSize > 0 && header.coverOffset >= 0 &&
      header.coverOffset + header.coverSize <= bytes.length){
    coverBytes = bytes.slice(header.coverOffset, header.coverOffset + header.coverSize);
  }
  const charts = [0,1,2].map(d => parseOjnChart(bytes, dv, header, d, diagnostics));
  return { header, charts, coverBytes, diagnostics };
}
function parseOjnChart(bytes, dv, header, diff, diagnostics){
  const diffName = ["EX","NX","HX"][diff];
  const start = header.noteOffsets[diff];
  const end = diff < 2 ? header.noteOffsets[diff+1] : header.coverOffset;
  const empty = { notes:[], autoplay:[], beatTimes:[], duration: header.times[diff] || 0,
                  level: header.levels[diff], headerNoteCount: header.noteCount[diff],
                  headerDuration: header.times[diff] || 0 };
  if (start < 300 || end <= start || start >= bytes.length){
    if (header.noteCount[diff] > 0)
      diagnostics.push(diffName + " 譜面 offset 異常（" + start + "–" + end + "），無法解析。");
    return empty;
  }
  const limit = Math.min(end, bytes.length);
  const fractions = new Map(), bpmChanges = [], rawNotes = [], rawAuto = [];
  let pos = start, guard = 0;
  while (pos + 8 <= limit && guard++ < 200000){
    const measure = dv.getInt32(pos, true);
    const channel = dv.getInt16(pos+4, true);
    const events = dv.getInt16(pos+6, true);
    pos += 8;
    if (events < 0 || pos + events*4 > limit + 4){
      diagnostics.push(diffName + " 在 measure " + measure + " 的 package 資料不完整，已停止解析該段。");
      break;
    }
    for (let i = 0; i < events; i++){
      const position = events ? i / events : 0;
      const off = pos + i*4;
      if (channel === 0){
        const v = dv.getFloat32(off, true);
        if (v > 0 && v <= 4) fractions.set(measure, v);
      } else if (channel === 1){
        const v = dv.getFloat32(off, true);
        if (v > 10 && v < 1000) bpmChanges.push({ measure, position, bpm: v });
      } else {
        const value = dv.getInt16(off, true);
        if (value === 0) continue;
        const vp = bytes[off+2], type = bytes[off+3];
        const volNib = (vp >> 4) & 0x0F;
        const volume = volNib === 0 ? 1 : volNib / 16;
        let panNib = vp & 0x0F; if (panNib === 0) panNib = 8;
        const pan = Math.max(-1, Math.min(1, (panNib - 8) / 8));
        let sampleId = value - 1;
        if (type % 8 > 3) sampleId += 1000;
        const flag = type % 4; // 0 normal, 2 hold start, 3 hold end
        const ev = { measure, position, sampleId, volume, pan, flag };
        if (channel >= 2 && channel <= 8){ ev.lane = channel - 2; rawNotes.push(ev); }
        else if (channel >= 9) rawAuto.push(ev);
      }
    }
    pos += events * 4;
  }
  // measure -> beat mapping with fractional measures (4 beats per measure)
  let maxMeasure = 0;
  rawNotes.concat(rawAuto).forEach(e => { maxMeasure = Math.max(maxMeasure, e.measure); });
  bpmChanges.forEach(e => { maxMeasure = Math.max(maxMeasure, e.measure); });
  const measureStartBeat = [0];
  for (let m = 0; m <= maxMeasure + 1; m++){
    measureStartBeat[m+1] = measureStartBeat[m] + 4 * (fractions.get(m) || 1);
  }
  const beatOf = e => (measureStartBeat[e.measure] || 0) +
                      e.position * 4 * (fractions.get(e.measure) || 1);
  // beat -> seconds integrating BPM changes
  const changes = bpmChanges.map(e => ({ beat: beatOf(e), bpm: e.bpm }))
                            .sort((a,b) => a.beat - b.beat);
  const segments = [{ beat:0, time:0, bpm: header.bpm }];
  for (const c of changes){
    const last = segments[segments.length-1];
    if (c.beat <= last.beat + 1e-9){ last.bpm = c.bpm; continue; }
    segments.push({ beat:c.beat, bpm:c.bpm,
                    time: last.time + (c.beat - last.beat) * 60 / last.bpm });
  }
  const timeOfBeat = beat => {
    let seg = segments[0];
    for (const s of segments){ if (s.beat <= beat) seg = s; else break; }
    return seg.time + (beat - seg.beat) * 60 / seg.bpm;
  };
  // pair long notes per lane
  const notes = [], openHold = [[],[],[],[],[],[],[]];
  let unmatchedEnds = 0;
  rawNotes.map(e => ({ ...e, beat: beatOf(e) }))
          .sort((a,b) => a.beat - b.beat || a.lane - b.lane)
          .forEach(e => {
            const time = timeOfBeat(e.beat);
            if (e.flag === 2){
              const n = { time, lane:e.lane, dur:0, sampleId:e.sampleId, vol:e.volume, pan:e.pan, _beat:e.beat };
              notes.push(n); openHold[e.lane].push(n);
            } else if (e.flag === 3){
              const startNote = openHold[e.lane].shift();
              if (startNote) startNote.dur = Math.max(0.05, time - startNote.time);
              else unmatchedEnds++;
            } else {
              notes.push({ time, lane:e.lane, dur:0, sampleId:e.sampleId, vol:e.volume, pan:e.pan, _beat:e.beat });
            }
          });
  notes.forEach(n => delete n._beat);
  notes.sort((a,b) => a.time - b.time || a.lane - b.lane);
  const autoplay = rawAuto.filter(e => e.flag !== 3)
    .map(e => ({ time: timeOfBeat(beatOf(e)), sampleId:e.sampleId, vol:e.volume, pan:e.pan }))
    .sort((a,b) => a.time - b.time);
  const maxBeat = measureStartBeat[maxMeasure+1] || 0;
  const beatTimes = [];
  for (let b = 0; b <= Math.floor(maxBeat); b++)
    beatTimes.push({ time: timeOfBeat(b), accent: b % 4 === 0 });
  const lastEvent = Math.max(
    notes.length ? notes[notes.length-1].time + notes[notes.length-1].dur : 0,
    autoplay.length ? autoplay[autoplay.length-1].time : 0);
  const duration = Math.max(header.times[diff] || 0, lastEvent + 1.5);
  if (unmatchedEnds) diagnostics.push(diffName + " 有 " + unmatchedEnds + " 個長押結束沒有對應開始，已忽略。");
  /* tempo map for BPM-relative scrolling (time -> bpm from that point) */
  const tempo = segments.map(s => ({ time: s.time, bpm: s.bpm }));
  return { notes, autoplay, beatTimes, duration, tempo,
           level: header.levels[diff], headerNoteCount: header.noteCount[diff],
                  headerDuration: header.times[diff] || 0 };
}
/* OMC WAV rearrange table (format constant from public documentation) */
const REARRANGE_TABLE = [
0x10,0x0E,0x02,0x09,0x04,0x00,0x07,0x01,0x06,0x08,0x0F,0x0A,0x05,0x0C,0x03,0x0D,
0x0B,0x07,0x02,0x0A,0x0B,0x03,0x05,0x0D,0x08,0x04,0x00,0x0C,0x06,0x0F,0x0E,0x10,
0x01,0x09,0x0C,0x0D,0x03,0x00,0x06,0x09,0x0A,0x01,0x07,0x08,0x10,0x02,0x0B,0x0E,
0x04,0x0F,0x05,0x08,0x03,0x04,0x0D,0x06,0x05,0x0B,0x10,0x02,0x0C,0x07,0x09,0x0A,
0x0F,0x0E,0x00,0x01,0x0F,0x02,0x0C,0x0D,0x00,0x04,0x01,0x05,0x07,0x03,0x09,0x10,
0x06,0x0B,0x0A,0x08,0x0E,0x00,0x04,0x0B,0x10,0x0F,0x0D,0x0C,0x06,0x05,0x07,0x01,
0x02,0x03,0x08,0x09,0x0A,0x0E,0x03,0x10,0x08,0x07,0x06,0x09,0x0E,0x0D,0x00,0x0A,
0x0B,0x04,0x05,0x0C,0x02,0x01,0x0F,0x04,0x0E,0x10,0x0F,0x05,0x08,0x07,0x0B,0x00,
0x01,0x06,0x02,0x0C,0x09,0x03,0x0A,0x0D,0x06,0x0D,0x0E,0x07,0x10,0x0A,0x0B,0x00,
0x01,0x0C,0x0F,0x02,0x03,0x08,0x09,0x04,0x05,0x0A,0x0C,0x00,0x08,0x09,0x0D,0x03,
0x04,0x05,0x10,0x0E,0x0F,0x01,0x02,0x0B,0x06,0x07,0x05,0x06,0x0C,0x04,0x0D,0x0F,
0x07,0x0E,0x08,0x01,0x09,0x02,0x10,0x0A,0x0B,0x00,0x03,0x0B,0x0F,0x04,0x0E,0x03,
0x01,0x00,0x02,0x0D,0x0C,0x06,0x07,0x05,0x10,0x09,0x08,0x0A,0x03,0x02,0x01,0x00,
0x04,0x0C,0x0D,0x0B,0x10,0x05,0x06,0x0F,0x0E,0x07,0x09,0x0A,0x08,0x09,0x0A,0x00,
0x07,0x08,0x06,0x10,0x03,0x04,0x01,0x02,0x05,0x0B,0x0E,0x0F,0x0D,0x0C,0x0A,0x06,
0x09,0x0C,0x0B,0x10,0x07,0x08,0x00,0x0F,0x03,0x01,0x02,0x05,0x0D,0x0E,0x04,0x0D,
0x00,0x01,0x0E,0x02,0x03,0x08,0x0B,0x07,0x0C,0x09,0x05,0x0A,0x0F,0x04,0x06,0x10,
0x01,0x0E,0x02,0x03,0x0D,0x0B,0x07,0x00,0x08,0x0C,0x09,0x06,0x0F,0x10,0x05,0x0A,
0x04,0x00];
function rearrangeWav(buf){
  const length = buf.length;
  const blockSize = Math.floor(length / 17);
  const out = new Uint8Array(buf);
  if (!blockSize) return out;
  let key = ((length % 17) << 4) + (length % 17);
  for (let block = 0; block < 17; block++){
    const src = blockSize * block;
    const dst = blockSize * REARRANGE_TABLE[key++];
    out.set(buf.subarray(src, src + blockSize), dst);
  }
  return out;
}
function accXor(buf, state){
  for (let i = 0; i < buf.length; i++){
    const original = buf[i];
    if (((state.keyByte << state.counter) & 0x80) !== 0) buf[i] = ~original & 0xFF;
    state.counter++;
    if (state.counter > 7){ state.counter = 0; state.keyByte = original; }
  }
  return buf;
}
function parseOjm(arrayBuffer){
  const bytes = new Uint8Array(arrayBuffer);
  const diagnostics = [];
  const samples = new Map();
  if (bytes.length < 20) throw new Error("OJM 檔案太小（" + bytes.length + " bytes）。");
  const signature = decodeLegacyString(bytes.subarray(0, 4));
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const i32 = o => dv.getInt32(o, true), i16 = o => dv.getInt16(o, true);
  if (signature === "M30"){
    const encryption = i32(8), sampleCount = i32(12);
    let offset = i32(16);
    if (offset < 28 || offset >= bytes.length) offset = 28;
    const mask = encryption === 16 ? [0x6E,0x61,0x6D,0x69]
               : encryption === 32 ? [0x30,0x34,0x31,0x32] : null;
    if (encryption !== 0 && !mask)
      diagnostics.push("M30 encryption_flag=" + encryption + " 不在已知範圍（0/16/32），將嘗試直接解碼 sample。");
    let unknownCodec = 0;
    for (let i = 0; i < sampleCount; i++){
      if (offset + 52 > bytes.length){
        diagnostics.push("M30 sample 數量與檔案長度不符，讀到第 " + i + " 個就結束。");
        break;
      }
      const name = decodeLegacyString(bytes.subarray(offset, offset+32));
      const size = i32(offset+32), codec = i16(offset+36), ref = i16(offset+44);
      offset += 52;
      if (size < 0 || offset + size > bytes.length){
        diagnostics.push("M30 sample「" + name + "」大小異常（" + size + "），已停止解析。");
        break;
      }
      const data = bytes.slice(offset, offset + size);
      offset += size;
      if (mask) for (let k = 0; k + 3 < data.length; k += 4)
        for (let j = 0; j < 4; j++) data[k+j] ^= mask[j];
      let id;
      if (codec === 0) id = 1000 + ref;
      else { id = ref; if (codec !== 5) unknownCodec++; }
      if (size > 0) samples.set(id, { kind:"ogg", data, name });
    }
    if (unknownCodec) diagnostics.push("有 " + unknownCodec + " 個 M30 sample 的 codec_code 不是 0/5，已照 ref 對應。");
    return { signature, supported:true, encryption, samples, diagnostics };
  }
  if (signature === "OMC" || signature === "OJM"){
    const decrypt = signature === "OMC";
    const wavStart = i32(8), oggStart = i32(12);
    let filesize = i32(16);
    if (filesize <= 0 || filesize > bytes.length) filesize = bytes.length;
    let offset = (wavStart >= 20 && wavStart < bytes.length) ? wavStart : 20;
    const accState = { keyByte: 0xFF, counter: 0 };
    let sampleId = 0;
    while (offset + 56 <= Math.min(oggStart, bytes.length)){
      const name = decodeLegacyString(bytes.subarray(offset, offset+32));
      const wav = {
        audioFormat: i16(offset+32), channels: i16(offset+34),
        sampleRate: i32(offset+36), byteRate: i32(offset+40),
        blockAlign: i16(offset+44), bitsPerSample: i16(offset+46)
      };
      const chunkSize = i32(offset+52);
      offset += 56;
      if (chunkSize === 0){ sampleId++; continue; }
      if (chunkSize < 0 || offset + chunkSize > bytes.length){
        diagnostics.push("WAV sample「" + name + "」大小異常（" + chunkSize + "），已停止解析 WAV 區。");
        break;
      }
      let data = bytes.slice(offset, offset + chunkSize);
      offset += chunkSize;
      if (decrypt) data = accXor(rearrangeWav(data), accState);
      samples.set(sampleId, { kind:"wav", data, name, wav });
      sampleId++;
    }
    sampleId = 1000;
    offset = Math.max(offset, oggStart);
    while (offset + 36 <= filesize){
      const name = decodeLegacyString(bytes.subarray(offset, offset+32));
      const size = i32(offset+32);
      offset += 36;
      if (size === 0){ sampleId++; continue; }
      if (size < 0 || offset + size > bytes.length){
        diagnostics.push("OGG sample「" + name + "」大小異常（" + size + "），已停止解析 OGG 區。");
        break;
      }
      samples.set(sampleId, { kind:"ogg", data: bytes.slice(offset, offset+size), name });
      offset += size;
      sampleId++;
    }
    return { signature, supported:true, encryption: decrypt ? "OMC shuffle" : "plain",
             samples, diagnostics };
  }
  const hex = [...bytes.subarray(0,4)].map(b => b.toString(16).padStart(2,"0")).join(" ");
  diagnostics.push("OJM 簽名「" + signature + "」（" + hex + "）不是 M30 / OMC / OJM，" +
    "可能是 OMZ 等加密變體，目前不支援解碼音源；譜面仍可遊玩（節拍器伴奏）。");
  return { signature, supported:false, encryption:"unknown", samples, diagnostics };
}
/* OJN_OJM_PARSER_END */

