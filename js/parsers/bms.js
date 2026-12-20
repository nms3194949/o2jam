"use strict";
/* ============================================================
   BMS_PARSER_START — pure BMS/BME parser (no DOM).
   Channels follow O2Mania 1.2 seven-key mapping:
   [16,11,12,13,14,15,18] -> lanes 0..6 (LN: 5x equivalents).
   Key mode is detected from the channels actually used: a chart that
   never touches 18/19 is 5K (11-15 land on the middle five lanes
   D F Space J K, scratch 16 if present stays on S); using 18/19 is
   7K. Notes on lanes outside the seven (19, 2P 21-29) become
   autoplay events so their keysounds are still heard.
   ============================================================ */
function decodeTextBytes(bytes, forced){
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF)
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (forced && forced !== "auto" && TITLE_ENCODINGS.includes(forced))
    return tryDecodeBytes(bytes, forced, false) || "";
  if (!bytes.some(b => b > 0x7E))
    return new TextDecoder("ascii").decode(bytes);
  for (const fatal of [true, false]){
    let best = null;
    for (const enc of ["utf-8","big5","gbk","euc-kr","shift_jis"]){
      const s = tryDecodeBytes(bytes, enc, fatal);
      if (s === null) continue;
      const score = scoreDecodedText(s, enc) + (enc === "utf-8" ? 12 : 0);
      if (!best || score > best.score) best = { score, s };
    }
    if (best) return best.s;
  }
  return new TextDecoder("utf-8").decode(bytes);
}
/* BMS metadata (#TITLE/#ARTIST/#GENRE...) is decoded field by field
   from the raw bytes, not with the whole-file encoding: one chart
   often mixes a Shift_JIS title, a GBK genre and ASCII filenames, and
   whole-file voting lets the majority encoding garble the title
   (威風堂々 -> 哏餫炕). Each field tries UTF-8/Big5/GBK/EUC-KR/
   Shift_JIS and keeps the best common-character score; kana and
   CJK punctuation score high, replacement chars, rare hanzi and
   stray "?" are heavily penalised. */
function decodeBmsField(bytes, forced){
  let b = trimNulBytes(bytes);
  while (b.length && (b[b.length-1] === 0x0D || b[b.length-1] === 0x0A ||
                      b[b.length-1] === 0x20 || b[b.length-1] === 0x09))
    b = b.subarray(0, b.length - 1);
  while (b.length && (b[0] === 0x20 || b[0] === 0x09)) b = b.subarray(1);
  if (!b.length) return "";
  if (forced && forced !== "auto" && TITLE_ENCODINGS.includes(forced))
    return (tryDecodeBytes(b, forced, false) || "").trim();
  if (!b.some(x => x > 0x7E))
    return new TextDecoder("ascii").decode(b).trim();
  const fieldScore = (s, enc) => {
    let score = scoreDecodedText(s, enc) + (enc === "utf-8" ? 12 : 0);
    score -= (s.match(/\?/g) || []).length * 6;      /* stray ? = mojibake */
    if (/^[?？�]/.test(s)) score -= 15;              /* garbled head symbol */
    return score;
  };
  for (const fatal of [true, false]){
    let best = null;
    for (const enc of ["utf-8","shift_jis","gbk","big5","euc-kr"]){
      const s = tryDecodeBytes(b, enc, fatal);
      if (s === null) continue;
      const score = fieldScore(s, enc);
      if (!best || score > best.score) best = { score, s };
    }
    if (best) return best.s.trim();
  }
  return "";
}
/* Strip head decoration (♪ ★ ☆ ◆ ...) and any garbled leading ?/�
   so titles read cleanly, sort by their real first character, and
   match across difficulties of the same song. Placeholder artist /
   genre values (Who???, unknown, Etc) become empty -> shown as 「—」. */
function cleanBmsField(s, kind){
  let out = String(s || "").replace(/\s+/g, " ").trim();
  out = out.replace(/^[?？�\s]+/, "");
  out = out.replace(/^[♪♫♬♩♭♯★☆✩✪♥♡◆◇●○◎▲△■□✿❀†‡※＊*・·~〜～\-–—_=\s]+/, "");
  out = out.replace(/^[?？�\s]+/, "").trim();
  if (kind === "artist" &&
      /^(who\?*|unknown|unknow|n\/?a|none|null|-+|\?+)$/i.test(out)) return "";
  if (kind === "genre" &&
      /^(etc\.?|unknown|unknow|n\/?a|none|null|-+|\?+)$/i.test(out)) return "";
  return out;
}
function detectPtHeader(bytes){
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x54 &&
         bytes[2] === 0x46 && bytes[3] === 0x46;          // "PTFF"
}
const BMS_LANE_CHANNELS = [16,11,12,13,14,15,18];
function parseBms(arrayBuffer, fileName, titleEncoding){
  const diagnostics = [];
  const sourceBytes = new Uint8Array(arrayBuffer).slice();
  const text = decodeTextBytes(sourceBytes, titleEncoding);
  const header = { title:"", subtitle:"", artist:"", genre:"", bpm:120, level:0,
                   difficulty:0, total:0, lntype:1, lnobj:null, stageFile:"", banner:"" };
  const wavDefs = new Map(), bpmDefs = new Map(), stopDefs = new Map(), bmpDefs = new Map();
  const measureLen = new Map();
  const rawNotes = [], rawAuto = [], bpmChanges = [], stops = [], rawBga = [];
  const rawExtra = [];           // notes on lanes outside the seven -> autoplay
  const usedChannels = new Set(); // base note channels actually used (LN folded)
  let maxMeasure = 0, unknownChannels = 0;
  const laneOf = ch => BMS_LANE_CHANNELS.indexOf(ch);
  const lnLaneOf = ch => BMS_LANE_CHANNELS.indexOf(ch - 40);

  /* #RANDOM / #IF: keep one branch only (all branches' notes used to be
     stacked on top of each other). The branch is fixed to 1 (#SETRANDOM n
     to n), so the chart, its fingerprint and its records stay the same
     on every play. */
  const lines = [];
  {
    const randStack = [], ifStack = [];
    let active = true, randomNoted = false;
    for (const rawLine of text.split(/\r\n|\r|\n/)){
      const line = rawLine.trim();
      if (!line.startsWith("#")) continue;
      const cm = line.match(/^#(RANDOM|RONDAM|SETRANDOM|IF|ELSEIF|ELSE|ENDIF|ENDRANDOM|ENDRAND|ENDIF)\b\s*(-?\d+)?/i);
      if (cm){
        const k = cm[1].toUpperCase(), n = parseInt(cm[2], 10);
        if (k === "RANDOM" || k === "RONDAM") randStack.push(1);
        else if (k === "SETRANDOM") randStack.push(isFinite(n) ? n : 1);
        else if (k === "ENDRANDOM" || k === "ENDRAND"){ randStack.pop(); }
        else if (k === "IF"){
          const parent = active, cond = randStack.length ? randStack[randStack.length - 1] === n : false;
          ifStack.push({ parent, taken: cond });
          active = parent && cond;
        } else if (k === "ELSEIF" && ifStack.length){
          const f = ifStack[ifStack.length - 1];
          const cond = !f.taken && randStack.length && randStack[randStack.length - 1] === n;
          if (cond) f.taken = true;
          active = f.parent && !!cond;
        } else if (k === "ELSE" && ifStack.length){
          const f = ifStack[ifStack.length - 1];
          active = f.parent && !f.taken; f.taken = true;
        } else if (k === "ENDIF" && ifStack.length){
          active = ifStack.pop().parent;
        }
        if (k === "RANDOM" || k === "RONDAM" || k === "SETRANDOM")
          if (!randomNoted){ randomNoted = true; diagnostics.push("譜面有 #RANDOM 分支，固定使用第一個分支。"); }
        continue;
      }
      if (active) lines.push(line);
    }
  }
  /* headers first: #BPMxx / #STOPxx / #WAVxx definitions may come after
     the measure lines that use them */
  for (const line of lines){
    if (/^#\d{3}\d{2}:/.test(line)) continue;
    /* #WAVxx/#BMPxx/#BPMxx/#STOPxx ids may be letters (e.g. #WAVOG),
       so match those keys before the generic header pattern */
    const kv = line.match(/^#(WAV|BMP|BPM|STOP)([0-9A-Za-z]{2})\s+(.*)$/i) ||
               line.match(/^#([A-Za-z]+)([0-9A-Za-z]{2})?\s+(.*)$/);
    if (!kv) continue;
    const key = kv[1].toUpperCase(), id = (kv[2] || "").toUpperCase(), value = kv[3].trim();
    if (key === "WAV" && id) wavDefs.set(id, value);
    else if (key === "BMP" && id) bmpDefs.set(id, value);
    else if (key === "BPM" && id) bpmDefs.set(id, parseFloat(value));
    else if (key === "STOP" && id) stopDefs.set(id, parseFloat(value));
    else if (key === "TITLE") header.title = value;
    else if (key === "SUBTITLE") header.subtitle = value;
    else if (key === "ARTIST") header.artist = value;
    else if (key === "GENRE") header.genre = value;
    else if (key === "BPM") header.bpm = parseFloat(value) || 120;
    else if (key === "PLAYLEVEL")
      /* 0 / missing / negative = unmarked level: kept as 0 in data and
         exports, displayed as 「—」and sorted last, never as easiest */
      header.level = Math.max(0, parseInt(value, 10) || 0);
    else if (key === "DIFFICULTY") header.difficulty = parseInt(value, 10) || 0;
    else if (key === "TOTAL") header.total = parseFloat(value) || 0;
    else if (key === "LNTYPE") header.lntype = parseInt(value, 10) || 1;
    else if (key === "LNOBJ") header.lnobj = value.toUpperCase();
    else if (key === "STAGEFILE") header.stageFile = value;
    else if (key === "BANNER") header.banner = value;
  }
  for (const line of lines){
    const main = line.match(/^#(\d{3})(\d{2}):(.*)$/);
    if (main){
      const measure = parseInt(main[1], 10), channel = parseInt(main[2], 10);
      const data = main[3].trim();
      maxMeasure = Math.max(maxMeasure, measure);
      if (channel === 2){
        const v = parseFloat(data);
        if (v > 0 && v <= 16) measureLen.set(measure, v);
        continue;
      }
      const pairs = [];
      for (let i = 0; i + 1 < data.length; i += 2) pairs.push(data.substr(i, 2));
      if (!pairs.length) continue;
      pairs.forEach((pair, i) => {
        if (pair === "00") return;
        const position = i / pairs.length;
        if (channel === 1){
          rawAuto.push({ measure, position, sampleId: pair.toUpperCase() });
        } else if (channel === 3){
          const bpm = parseInt(pair, 16);
          if (bpm > 0) bpmChanges.push({ measure, position, bpm });
        } else if (channel === 8){
          const bpm = bpmDefs.get(pair.toUpperCase());
          if (bpm > 0) bpmChanges.push({ measure, position, bpm });
          else diagnostics.push("BPM 參照 #" + pair + " 沒有對應的 #BPM" + pair + " 定義，已忽略。");
        } else if (channel === 9){
          const v = stopDefs.get(pair.toUpperCase());
          if (v > 0) stops.push({ measure, position, beats: v / 48 });
          else diagnostics.push("STOP 參照 #" + pair + " 沒有對應的 #STOP" + pair + " 定義，已忽略。");
        } else if (channel === 4 || channel === 6 || channel === 7){
          /* BGA: 04 base image/video, 06 poor (miss) layer, 07 overlay layer */
          rawBga.push({ measure, position, bmpId: pair.toUpperCase(), channel });
        } else if (laneOf(channel) >= 0){
          usedChannels.add(channel);
          rawNotes.push({ measure, position, lane: laneOf(channel),
                          sampleId: pair.toUpperCase(), ln:false });
        } else if (channel >= 51 && channel <= 59 && lnLaneOf(channel) >= 0){
          usedChannels.add(channel - 40);
          rawNotes.push({ measure, position, lane: lnLaneOf(channel),
                          sampleId: pair.toUpperCase(), ln:true });
        } else if (channel >= 31 && channel <= 39){
          /* invisible notes: ignore */
        } else if ((channel >= 17 && channel <= 29) ||
                   (channel >= 57 && channel <= 69)){
          /* 19 / 2P lanes: outside the seven keys. Keep the sound as
             autoplay instead of dropping the note entirely. */
          usedChannels.add(channel >= 57 ? channel - 40 : channel);
          rawExtra.push({ measure, position, channel,
                          sampleId: pair.toUpperCase(), ln: channel >= 57 });
          unknownChannels++;
        } else unknownChannels++;
      });
    }
  }
  /* metadata re-decoded per field from raw bytes (see decodeBmsField):
     the whole-file decode above is only trusted for structure and
     sample filenames, never for title/artist/genre text */
  {
    const meta = {};
    let start = (sourceBytes[0] === 0xEF && sourceBytes[1] === 0xBB &&
                 sourceBytes[2] === 0xBF) ? 3 : 0;
    for (let i = start; i <= sourceBytes.length; i++){
      if (i < sourceBytes.length && sourceBytes[i] !== 0x0A && sourceBytes[i] !== 0x0D) continue;   /* LF, CRLF or CR-only files */
      const lineBytes = sourceBytes.subarray(start, i);
      start = i + 1;
      if (lineBytes[0] !== 0x23) continue; /* '#' */
      let keyEnd = 1;
      while (keyEnd < lineBytes.length &&
             ((lineBytes[keyEnd] >= 0x41 && lineBytes[keyEnd] <= 0x5A) ||
              (lineBytes[keyEnd] >= 0x61 && lineBytes[keyEnd] <= 0x7A)))
        keyEnd++;
      const key = new TextDecoder("ascii")
        .decode(lineBytes.subarray(1, keyEnd)).toUpperCase();
      if (!["TITLE","SUBTITLE","ARTIST","SUBARTIST","GENRE"].includes(key))
        continue;
      if (keyEnd < lineBytes.length &&
          lineBytes[keyEnd] !== 0x20 && lineBytes[keyEnd] !== 0x09)
        continue; /* e.g. #TITLExxx is not the title field */
      meta[key] = lineBytes.subarray(keyEnd);
    }
    if (meta.TITLE !== undefined)
      header.title = cleanBmsField(decodeBmsField(meta.TITLE, titleEncoding), "title");
    if (meta.SUBTITLE !== undefined)
      header.subtitle = cleanBmsField(decodeBmsField(meta.SUBTITLE, titleEncoding), "title");
    if (meta.ARTIST !== undefined)
      header.artist = cleanBmsField(decodeBmsField(meta.ARTIST, titleEncoding), "artist");
    if (!header.artist && meta.SUBARTIST !== undefined)
      header.artist = cleanBmsField(decodeBmsField(meta.SUBARTIST, titleEncoding), "artist");
    if (meta.GENRE !== undefined)
      header.genre = cleanBmsField(decodeBmsField(meta.GENRE, titleEncoding), "genre");
  }
  if (!(header.bpm > 10 && header.bpm < 1000)){
    diagnostics.push("Header BPM 異常（" + header.bpm + "），改用 120。");
    header.bpm = 120;
  }
  if (unknownChannels)
    diagnostics.push("有 " + unknownChannels + " 個音符在七軌之外的軌道（19 軌／2P 軌等），已改為自動播放音效、不需按鍵。");

  /* measure -> beat */
  const measureStartBeat = [0];
  for (let m = 0; m <= maxMeasure + 1; m++)
    measureStartBeat[m+1] = measureStartBeat[m] + 4 * (measureLen.get(m) || 1);
  /* trim leading empty measures (charts often start at measure 001) */
  let minMeasure = maxMeasure;
  /* 2P / extra-lane sounds and BGA events count too: trimming past them
     gave them negative times, so they all sounded / showed at the start */
  rawNotes.concat(rawAuto, bpmChanges, stops, rawExtra, rawBga).forEach(e => {
    minMeasure = Math.min(minMeasure, e.measure);
  });
  if (!isFinite(minMeasure)) minMeasure = 0;
  const beatOffset = measureStartBeat[minMeasure] || 0;
  /* seconds trimmed from the front (for convention BGA video sync):
     approximate with header BPM; BPM changes before the first note are
     rare and the video drift corrector absorbs the rest */
  const trimSec = beatOffset * 60 / header.bpm;
  const beatOf = e => measureStartBeat[e.measure] - beatOffset +
                      e.position * 4 * (measureLen.get(e.measure) || 1);

  /* beat -> seconds with BPM changes and stops */
  const changes = bpmChanges.map(e => ({ beat: beatOf(e), bpm: e.bpm }))
                            .sort((a,b) => a.beat - b.beat);
  const stopList = stops.map(e => ({ beat: beatOf(e), beats: e.beats }))
                        .sort((a,b) => a.beat - b.beat);
  const timeOfBeat = beat => {
    let time = 0, lastBeat = 0, bpm = header.bpm;
    const points = [];
    changes.forEach(c => points.push({ beat:c.beat, bpm:c.bpm, stop:0 }));
    stopList.forEach(s => points.push({ beat:s.beat, bpm:0, stop:s.beats }));
    points.sort((a,b) => a.beat - b.beat);
    for (const p of points){
      if (p.beat > beat) break;
      /* a STOP on the note's own beat starts AFTER the note (LR2 /
         beatoraja): the note plays at the start of the freeze */
      if (p.stop && p.beat >= beat - 1e-9) break;
      time += (p.beat - lastBeat) * 60 / bpm;
      lastBeat = p.beat;
      /* extreme BPMs are scroll gimmicks (54321 jump, 0.00001 end
         freeze); clamp so timing/duration stay sane in a fixed-scroll
         player instead of stretching the last measure for years */
      if (p.bpm) bpm = p.bpm < 1 ? 10000 : Math.min(p.bpm, 10000);
      if (p.stop) time += p.stop * 60 / bpm;
    }
    return time + (beat - lastBeat) * 60 / bpm;
  };

  /* tempo map for BPM-relative scrolling: a STOP is a bpm-0 span */
  const tempo = [{ time: 0, bpm: header.bpm }];
  {
    const points = [];
    changes.forEach(c => points.push({ beat:c.beat, bpm:c.bpm, stop:0 }));
    stopList.forEach(s => points.push({ beat:s.beat, bpm:0, stop:s.beats }));
    points.sort((a,b) => a.beat - b.beat || (a.stop ? 1 : -1));
    let time = 0, lastBeat = 0, bpm = header.bpm;
    for (const p of points){
      time += (p.beat - lastBeat) * 60 / bpm;
      lastBeat = p.beat;
      if (p.bpm){ bpm = p.bpm < 1 ? 10000 : Math.min(p.bpm, 10000); tempo.push({ time, bpm }); }
      if (p.stop){
        tempo.push({ time, bpm: 0 });
        time += p.stop * 60 / bpm;
        tempo.push({ time, bpm });
      }
    }
  }
  /* notes + long notes */
  const notes = [];
  const sorted = rawNotes.map(e => ({ ...e, beat: beatOf(e) }))
                         .sort((a,b) => a.beat - b.beat || a.lane - b.lane);
  const openLn = [[],[],[],[],[],[],[]];
  const lastNoteInLane = [null,null,null,null,null,null,null];
  let unmatchedLn = 0;
  for (const e of sorted){
    const time = timeOfBeat(e.beat);
    if (e.ln){
      /* LNTYPE 1: LN-channel notes toggle start/end in pairs */
      const open = openLn[e.lane].shift();
      if (open) open.dur = Math.max(0.05, time - open.time);
      else {
        const n = { time, lane:e.lane, dur:0, sampleId:e.sampleId, vol:1, pan:0 };
        notes.push(n); openLn[e.lane].push(n); lastNoteInLane[e.lane] = n;
      }
    } else if (header.lnobj && e.sampleId === header.lnobj){
      const prev = lastNoteInLane[e.lane];
      if (prev && !prev.dur) prev.dur = Math.max(0.05, time - prev.time);
      else unmatchedLn++;
    } else {
      const n = { time, lane:e.lane, dur:0, sampleId:e.sampleId, vol:1, pan:0 };
      notes.push(n); lastNoteInLane[e.lane] = n;
    }
  }
  const dangling = openLn.reduce((a, q) => a + q.length, 0);
  if (dangling) diagnostics.push("有 " + dangling + " 個長押沒有結束點，已當成一般音符。");
  if (unmatchedLn) diagnostics.push("有 " + unmatchedLn + " 個 LNOBJ 找不到對應的開始音符，已忽略。");
  notes.sort((a,b) => a.time - b.time || a.lane - b.lane);

  const autoplay = rawAuto.map(e => ({ time: timeOfBeat(beatOf(e)), sampleId: e.sampleId, vol:1, pan:0 }));
  /* extra-lane notes: sound only; LN pairs play just the start */
  const extraLnOpen = new Set();
  rawExtra.map(e => ({ ...e, beat: beatOf(e) }))
          .sort((a,b) => a.beat - b.beat)
          .forEach(e => {
            if (e.ln){
              if (extraLnOpen.has(e.channel)){ extraLnOpen.delete(e.channel); return; }
              extraLnOpen.add(e.channel);
            }
            autoplay.push({ time: timeOfBeat(e.beat), sampleId: e.sampleId, vol:1, pan:0 });
          });
  autoplay.sort((a,b) => a.time - b.time);
  const bgaEvents = rawBga.map(e => ({ time: timeOfBeat(beatOf(e)),
      bmpId: e.bmpId, channel: e.channel })).sort((a,b) => a.time - b.time);
  const beatTimes = [];
  for (let m = minMeasure; m <= maxMeasure; m++){
    const len = measureLen.get(m) || 1, beats = Math.max(1, Math.round(4 * len));
    for (let b = 0; b < beats; b++)
      beatTimes.push({ time: timeOfBeat(measureStartBeat[m] - beatOffset + b), accent: b === 0 });
  }
  const lastEvent = Math.max(
    notes.length ? notes[notes.length-1].time + notes[notes.length-1].dur : 0,
    autoplay.length ? autoplay[autoplay.length-1].time : 0);
  const referencedAll = new Set();
  notes.forEach(n => referencedAll.add(n.sampleId));
  autoplay.forEach(e => referencedAll.add(e.sampleId));
  const referenced = new Set([...referencedAll].filter(id => wavDefs.has(id)));
  const undefinedWav = [...referencedAll].filter(id => !wavDefs.has(id));
  if (undefinedWav.length)
    diagnostics.push("譜面引用了 " + undefinedWav.length + " 個未定義的音效編號（" +
      undefinedWav.slice(0, 8).join("、") + (undefinedWav.length > 8 ? "…" : "") + "），這些音不會出聲。");

  const diffLabel = ["", "BEGINNER", "NORMAL", "HYPER", "ANOTHER", "INSANE"][header.difficulty] || "BMS";
  /* 5K vs 7K from actual lane usage: touching 18/19 means the outer
     keys are in play (7K, incl. "5+2" charts); otherwise the notes
     sit on the middle five lanes (11-15 -> D F Space J K), with the
     scratch lane 16 -> S when present. Empty charts fall back to a
     5k filename hint. */
  const keyMode = (usedChannels.has(18) || usedChannels.has(19)) ? "7K"
    : usedChannels.size ? "5K"
    : /5k/i.test(fileName || "") ? "5K" : "7K";
  return {
    title: (header.title || (fileName || "BMS").replace(/\.[^.]+$/, "")) +
           (header.subtitle ? " " + header.subtitle : ""),
    artist: header.artist, genre: header.genre, bpm: header.bpm,
    level: header.level, keyMode, stageFile: header.stageFile, banner: header.banner,
    wavDefs, bmpDefs, bgaEvents, referencedIds: referenced,
    diagnostics, sourceBytes, sourceFileName: fileName,
    charts: [{ label: diffLabel, level: header.level, keyMode,
               scratch: usedChannels.has(16),
               notes, autoplay, beatTimes, tempo,
               bgaEvents, trimSec,
               duration: lastEvent + 2.5, headerDuration: lastEvent + 2.5 }]
  };
}
/* BMS_PARSER_END */

