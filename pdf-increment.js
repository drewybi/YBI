// Append Acrobat sticky notes to a PDF without rewriting it.
// pdf-lib reloads the whole file into the V8 heap. On the proofs host that
// heap is about 256 MB, so a print PDF kills the process and every other
// download dies with it. This reads the xref and the page dictionaries,
// then appends a small incremental update. The original bytes are streamed
// unchanged.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const { layoutPage, viewFromBoxes, pdfDate } = require('./notes-pdf');

const APPEARANCE = [
  'q',
  '1 0.92 0.15 rg',
  '0.25 0.18 0.05 RG',
  '1.2 w',
  '1.6 1.6 20.8 20.8 re',
  'B',
  '0.72 0.52 0.08 rg',
  '14.8 22.4 m',
  '22.4 14.8 l',
  '14.8 14.8 l',
  'h',
  'f',
  'Q'
].join('\n');

class PdfSrc {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, 'r');
    this.size = fs.fstatSync(this.fd).size;
    this.xref = new Map();
    this.stmCache = new Map();
    this.objCache = new Map();
  }
  close() { try { fs.closeSync(this.fd); } catch { /* already closed */ } }
  read(offset, length) {
    if (offset < 0 || length < 0) throw new Error('Bad PDF offset');
    const buf = Buffer.alloc(length);
    const n = fs.readSync(this.fd, buf, 0, length, offset);
    return n === length ? buf : buf.subarray(0, n);
  }
  slice(offset, end) { return this.read(offset, Math.max(0, end - offset)); }
}

function isWs(c) { return c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32; }
function skipWs(buf, i) {
  while (i < buf.length) {
    if (isWs(buf[i])) { i++; continue; }
    if (buf[i] === 37) { while (i < buf.length && buf[i] !== 10 && buf[i] !== 13) i++; continue; }
    break;
  }
  return i;
}
function startsWith(buf, i, word) {
  if (i + word.length > buf.length) return false;
  for (let k = 0; k < word.length; k++) if (buf[i + k] !== word.charCodeAt(k)) return false;
  const next = buf[i + word.length];
  return next == null || isWs(next) || next === 47 || next === 62 || next === 91 || next === 40 || next === 60;
}

function parseNumber(buf, i) {
  const start = i;
  if (buf[i] === 43 || buf[i] === 45) i++;
  let dot = false;
  while (i < buf.length) {
    const c = buf[i];
    if (c >= 48 && c <= 57) i++;
    else if (c === 46 && !dot) { dot = true; i++; }
    else break;
  }
  return { value: Number(buf.toString('latin1', start, i)), end: i };
}
function parseName(buf, i) {
  i++; // /
  let name = '';
  while (i < buf.length) {
    const c = buf[i];
    if (isWs(c) || c === 47 || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 37) break;
    if (c === 35 && i + 2 < buf.length) {
      name += String.fromCharCode(parseInt(buf.toString('latin1', i + 1, i + 3), 16));
      i += 3;
    } else { name += String.fromCharCode(c); i++; }
  }
  return { value: { name }, end: i };
}
function parseLiteral(buf, i) {
  i++; // (
  let depth = 1;
  const start = i;
  while (i < buf.length && depth) {
    if (buf[i] === 92) { i += 2; continue; }
    if (buf[i] === 40) depth++;
    else if (buf[i] === 41) { depth--; if (!depth) break; }
    i++;
  }
  return { value: { literal: buf.subarray(start, i) }, end: i + 1 };
}
function parseHex(buf, i) {
  i++; // <
  const start = i;
  while (i < buf.length && buf[i] !== 62) i++;
  return { value: { hex: buf.toString('latin1', start, i).replace(/\s+/g, '') }, end: i + 1 };
}
function parseArray(buf, i) {
  i++; // [
  const items = [];
  const spans = [];
  while (i < buf.length) {
    i = skipWs(buf, i);
    if (buf[i] === 93) return { value: { array: items, spans }, end: i + 1 };
    const start = i;
    const v = parseValue(buf, i);
    items.push(v.value);
    spans.push([start, v.end]);
    i = v.end;
  }
  throw new Error('Unclosed PDF array');
}
function parseDict(buf, i) {
  i += 2; // <<
  const map = new Map();
  while (i < buf.length) {
    i = skipWs(buf, i);
    if (buf[i] === 62 && buf[i + 1] === 62) return { value: { dict: map, end: i }, end: i + 2 };
    if (buf[i] !== 47) throw new Error('PDF dict key is not a name');
    const key = parseName(buf, i);
    i = skipWs(buf, key.end);
    const valStart = i;
    const val = parseValue(buf, i);
    map.set(key.value.name, { value: val.value, start: valStart, end: val.end });
    i = val.end;
  }
  throw new Error('Unclosed PDF dict');
}
function parseValue(buf, i) {
  i = skipWs(buf, i);
  const c = buf[i];
  if (c === 47) return parseName(buf, i);
  if (c === 40) return parseLiteral(buf, i);
  if (c === 60 && buf[i + 1] === 60) return parseDict(buf, i);
  if (c === 60) return parseHex(buf, i);
  if (c === 91) return parseArray(buf, i);
  if (startsWith(buf, i, 'true')) return { value: true, end: i + 4 };
  if (startsWith(buf, i, 'false')) return { value: false, end: i + 5 };
  if (startsWith(buf, i, 'null')) return { value: null, end: i + 4 };
  if (c === 43 || c === 45 || c === 46 || (c >= 48 && c <= 57)) {
    const n = parseNumber(buf, i);
    let j = skipWs(buf, n.end);
    if (j < buf.length && buf[j] >= 48 && buf[j] <= 57) {
      const g = parseNumber(buf, j);
      const k = skipWs(buf, g.end);
      if (buf[k] === 82) return { value: { ref: n.value, gen: g.value }, end: k + 1 };
    }
    return n;
  }
  throw new Error('Bad PDF value at ' + i);
}

function dictGet(dict, key) {
  const hit = dict && dict.dict && dict.dict.get(key);
  return hit ? hit.value : undefined;
}
function asNumber(v) { return typeof v === 'number' ? v : null; }
function asName(v) { return v && v.name ? v.name : ''; }
function asRect(v) {
  if (!v || !v.array || v.array.length < 4) return null;
  const n = v.array.slice(0, 4).map(asNumber);
  if (n.some(x => x == null)) return null;
  return n;
}
function asRefList(v) {
  if (!v) return [];
  if (v.ref != null) return [{ ref: v }];
  if (!v.array) return [];
  return v.array.filter(item => item && item.ref != null).map(item => ({ ref: item }));
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
function pngUnpredict(data, columns) {
  const rowLen = columns + 1;
  const rows = Math.floor(data.length / rowLen);
  const out = Buffer.alloc(rows * columns);
  let prev = Buffer.alloc(columns);
  for (let r = 0; r < rows; r++) {
    const pred = data[r * rowLen];
    const row = data.subarray(r * rowLen + 1, r * rowLen + 1 + columns);
    const cur = Buffer.alloc(columns);
    for (let i = 0; i < row.length; i++) {
      const left = i > 0 ? cur[i - 1] : 0;
      const up = prev[i] || 0;
      const ul = i > 0 ? prev[i - 1] || 0 : 0;
      let v = row[i];
      if (pred === 1) v = (row[i] + left) & 255;
      else if (pred === 2) v = (row[i] + up) & 255;
      else if (pred === 3) v = (row[i] + ((left + up) >> 1)) & 255;
      else if (pred === 4) v = (row[i] + paeth(left, up, ul)) & 255;
      cur[i] = v;
    }
    cur.copy(out, r * columns);
    prev = cur;
  }
  return out;
}

function findStartXref(src) {
  const tail = src.read(Math.max(0, src.size - 65536), Math.min(src.size, 65536));
  const text = tail.toString('latin1');
  const at = text.lastIndexOf('startxref');
  if (at < 0) throw new Error('PDF has no startxref');
  const m = /startxref\s+(\d+)/.exec(text.slice(at));
  if (!m) throw new Error('PDF startxref is unreadable');
  return Number(m[1]);
}

function loadXref(src) {
  let at = findStartXref(src);
  const seen = new Set();
  let trailer = null;
  let latest = true;
  while (at && !seen.has(at)) {
    seen.add(at);
    const head = src.read(at, 32).toString('latin1').replace(/^\s+/, '');
    if (head.startsWith('xref')) trailer = parseXrefTable(src, at, trailer);
    else {
      trailer = parseXrefStream(src, at, trailer);
      if (latest) src.xrefStream = true;
    }
    latest = false;
    const prev = dictGet(trailer, 'Prev');
    at = typeof prev === 'number' ? prev : 0;
  }
  if (!trailer) throw new Error('PDF trailer is missing');
  if (dictGet(trailer, 'Encrypt')) throw new Error('This PDF is encrypted');
  return trailer;
}
function remember(src, num, entry) {
  if (!src.xref.has(num)) src.xref.set(num, entry);
}
// InDesign on macOS often ends each xref row with a bare CR or LF (19 bytes).
// The spec wants 20. Accept either, and don't assume a fixed stride.
function matchXrefEntry(buf, i) {
  if (i + 18 > buf.length) return null;
  const s = buf.toString('latin1', i, Math.min(buf.length, i + 22));
  const m = /^(\d{10}) (\d{5}) ([nf])/.exec(s);
  if (!m) return null;
  let end = i + m[0].length;
  let extra = 0;
  while (extra < 2 && end < buf.length) {
    const c = buf[end];
    if (c !== 13 && c !== 10 && c !== 32) break;
    end++;
    extra++;
    if (c === 10) break;
  }
  return { offset: Number(m[1]), gen: Number(m[2]), type: m[3], end };
}
function readXrefBytes(src, at) {
  let buf = Buffer.alloc(0);
  let pos = at;
  while (buf.length < 16 * 1024 * 1024 && pos < src.size) {
    const more = src.read(pos, Math.min(64 * 1024, src.size - pos));
    if (!more.length) break;
    buf = Buffer.concat([buf, more]);
    pos += more.length;
    const text = buf.toString('latin1');
    const trailerAt = text.indexOf('trailer');
    if (trailerAt >= 0 && text.indexOf('>>', trailerAt) >= 0) break;
  }
  return buf;
}
function parseXrefTable(src, at, trailer) {
  const chunk = readXrefBytes(src, at);
  let i = 0;
  if (chunk.toString('latin1', 0, 4) === 'xref') i = 4;
  i = skipWs(chunk, i);
  while (i < chunk.length) {
    i = skipWs(chunk, i);
    if (chunk.toString('latin1', i, i + 7) === 'trailer') break;
    if (matchXrefEntry(chunk, i)) throw new Error('Broken xref table near offset ' + (at + i) + ': ' + JSON.stringify(chunk.toString('latin1', i, i + 24)));
    if (!(chunk[i] >= 48 && chunk[i] <= 57)) throw new Error('Broken xref table near offset ' + (at + i) + ': ' + JSON.stringify(chunk.toString('latin1', i, i + 24)));
    const start = parseNumber(chunk, i); i = skipWs(chunk, start.end);
    const count = parseNumber(chunk, i); i = skipWs(chunk, count.end);
    for (let n = 0; n < count.value; n++) {
      i = skipWs(chunk, i);
      const entry = matchXrefEntry(chunk, i);
      if (!entry) throw new Error('Broken xref table near offset ' + (at + i) + ': ' + JSON.stringify(chunk.toString('latin1', i, i + 24)));
      const num = start.value + n;
      if (entry.type === 'n') remember(src, num, { kind: 'plain', offset: entry.offset, gen: entry.gen });
      else remember(src, num, { kind: 'free' });
      i = entry.end;
    }
  }
  if (chunk.toString('latin1', i, i + 7) !== 'trailer') throw new Error('PDF xref has no trailer');
  const parsed = parseDict(chunk, skipWs(chunk, i + 7));
  const dict = parsed.value;
  const kept = trailer || dict;
  const stm = dictGet(dict, 'XRefStm');
  if (typeof stm === 'number') parseXrefStream(src, stm, kept);
  return kept;
}
function streamFilters(dict) {
  const raw = dictGet(dict, 'Filter');
  if (!raw) return [];
  if (raw.name) return [raw.name];
  if (raw.array) return raw.array.map(asName).filter(Boolean);
  return [];
}
function streamParms(dict) {
  const raw = dictGet(dict, 'DecodeParms');
  if (!raw) return [];
  if (raw.dict) return [raw];
  if (raw.array) return raw.array;
  return [];
}
function decodeStream(dict, data) {
  const filters = streamFilters(dict);
  const parms = streamParms(dict);
  filters.forEach((filter, idx) => {
    if (filter !== 'FlateDecode') throw new Error('Unsupported PDF filter ' + filter);
    data = zlib.inflateSync(data);
    const parm = parms[idx];
    const predictor = parm ? asNumber(dictGet(parm, 'Predictor')) : 1;
    if (predictor >= 10) {
      const columns = (parm && asNumber(dictGet(parm, 'Columns'))) || 1;
      data = pngUnpredict(data, columns);
    }
  });
  return data;
}
function parseXrefStream(src, at, trailer) {
  const obj = readPlainObject(src, at);
  const dict = obj.value;
  if (!dict || !dict.dict) throw new Error('Xref stream is not a dictionary');
  const wField = dictGet(dict, 'W');
  const w = wField && wField.array ? wField.array.map(asNumber) : [1, 2, 1];
  if (w.some(n => !n && n !== 0)) throw new Error('Xref stream /W is unreadable');
  const size = asNumber(dictGet(dict, 'Size'));
  const indexVal = dictGet(dict, 'Index');
  const index = indexVal && indexVal.array ? indexVal.array.map(asNumber) : [0, size];
  let data = decodeStream(dict, obj.stream || Buffer.alloc(0));
  let p = 0;
  const field = (n) => {
    if (!n) return 0;
    if (p + n > data.length) throw new Error('Xref stream ended early');
    let v = 0;
    for (let k = 0; k < n; k++) v = (v * 256) + data[p++];
    return v;
  };
  for (let s = 0; s < index.length; s += 2) {
    let num = index[s];
    const count = index[s + 1];
    for (let n = 0; n < count; n++, num++) {
      const type = w[0] ? field(w[0]) : 1;
      const a = field(w[1]);
      const b = w[2] ? field(w[2]) : 0;
      if (type === 1) remember(src, num, { kind: 'plain', offset: a, gen: b });
      else if (type === 2) remember(src, num, { kind: 'compressed', stream: a, index: b });
      else remember(src, num, { kind: 'free' });
    }
  }
  return trailer || dict;
}

// Entry offsets are measured from the start of the read window, which
// includes "N G obj". The bytes we rewrite start at the value. Shift the
// spans so splicing /Annots lands on the value, not the next key.
function rebaseSpans(node, delta) {
  if (!delta || !node || typeof node !== 'object') return;
  if (node.dict) {
    for (const entry of node.dict.values()) {
      entry.start -= delta;
      entry.end -= delta;
      rebaseSpans(entry.value, delta);
    }
  }
  if (node.array) {
    if (node.spans) for (const span of node.spans) { span[0] -= delta; span[1] -= delta; }
    for (const item of node.array) rebaseSpans(item, delta);
  }
}
function readPlainObject(src, offset) {
  const want = Math.min(src.size - offset, 256 * 1024);
  const window = src.read(offset, want);
  let i = skipWs(window, 0);
  const num = parseNumber(window, i); i = skipWs(window, num.end);
  const gen = parseNumber(window, i); i = skipWs(window, gen.end);
  if (!startsWith(window, i, 'obj')) throw new Error('PDF object header missing');
  i = skipWs(window, i + 3);
  const value = parseValue(window, i);
  rebaseSpans(value.value, i);
  const after = skipWs(window, value.end);
  let stream = null;
  if (startsWith(window, after, 'stream')) {
    let dataAt = after + 6;
    if (window[dataAt] === 13 && window[dataAt + 1] === 10) dataAt += 2;
    else if (window[dataAt] === 10) dataAt += 1;
    const length = streamLength(src, value.value);
    stream = src.read(offset + dataAt, length);
  }
  return { num: num.value, gen: gen.value, value: value.value, raw: window.subarray(i, value.end), stream };
}
function streamLength(src, dict) {
  const len = dictGet(dict, 'Length');
  if (typeof len === 'number') return len;
  if (len && len.ref != null) {
    const obj = getObject(src, len.ref);
    if (typeof obj.value === 'number') return obj.value;
  }
  throw new Error('PDF stream length is missing');
}
function getObject(src, num) {
  const hit = src.objCache.get(num);
  if (hit) return hit;
  const loc = src.xref.get(num);
  if (!loc || loc.kind === 'free') throw new Error('PDF object ' + num + ' is missing');
  let obj;
  if (loc.kind === 'plain') obj = readPlainObject(src, loc.offset);
  else obj = readCompressed(src, loc);
  src.objCache.set(num, obj);
  return obj;
}
function readCompressed(src, loc) {
  let bag = src.stmCache.get(loc.stream);
  if (!bag) {
    const stm = readPlainObject(src, src.xref.get(loc.stream).offset);
    if (stm.stream.length > 8 * 1024 * 1024) throw new Error('PDF object stream is too large to annotate safely');
    let data = decodeStream(stm.value, stm.stream);
    if (data.length > 32 * 1024 * 1024) throw new Error('PDF object stream is too large to annotate safely');
    const n = asNumber(dictGet(stm.value, 'N'));
    const first = asNumber(dictGet(stm.value, 'First'));
    const header = data.subarray(0, first).toString('latin1').trim().split(/\s+/).map(Number);
    const map = new Map();
    for (let i = 0; i < n; i++) {
      const id = header[i * 2];
      const off = header[i * 2 + 1];
      const start = first + off;
      const end = i + 1 < n ? first + header[(i + 1) * 2 + 1] : data.length;
      map.set(i, { id, raw: data.subarray(start, end) });
    }
    bag = map;
    src.stmCache.set(loc.stream, bag);
  }
  const item = bag.get(loc.index);
  if (!item) throw new Error('Missing compressed PDF object');
  const parsed = parseValue(item.raw, 0);
  return { num: item.id, gen: 0, value: parsed.value, raw: item.raw.subarray(0, parsed.end), stream: null };
}

function openPdf(filePath) {
  const src = new PdfSrc(filePath);
  const trailer = loadXref(src);
  src.trailer = trailer;
  const root = dictGet(trailer, 'Root');
  if (!root || root.ref == null) throw new Error('PDF catalog is missing');
  src.root = root;
  src.sizeField = asNumber(dictGet(trailer, 'Size')) || (Math.max(0, ...src.xref.keys()) + 1);
  return src;
}

function deref(src, value) {
  if (value && value.ref != null) return getObject(src, value.ref).value;
  return value;
}
function walkPages(src) {
  const root = getObject(src, src.root.ref).value;
  const pages = [];
  const walk = (ref, inherited) => {
    const obj = getObject(src, ref);
    const dict = obj.value;
    if (!dict || !dict.dict) throw new Error('PDF page is not a dictionary');
    const media = asRect(deref(src, dictGet(dict, 'MediaBox'))) || inherited.media;
    const cropRaw = dictGet(dict, 'CropBox');
    const crop = cropRaw ? asRect(deref(src, cropRaw)) : inherited.crop;
    const rotateRaw = dictGet(dict, 'Rotate');
    const rotate = rotateRaw == null ? inherited.rotate : asNumber(deref(src, rotateRaw));
    const unitRaw = dictGet(dict, 'UserUnit');
    const userUnit = unitRaw == null ? inherited.userUnit : asNumber(deref(src, unitRaw));
    const type = asName(dictGet(dict, 'Type'));
    const kids = deref(src, dictGet(dict, 'Kids'));
    if (type === 'Pages' || (kids && kids.array && type !== 'Page')) {
      for (const kid of kids.array) {
        if (kid && kid.ref != null) walk(kid.ref, { media, crop, rotate, userUnit });
      }
      return;
    }
    pages.push({
      ref,
      gen: obj.gen || 0,
      raw: obj.raw,
      media: media || [0, 0, 612, 792],
      crop,
      rotate: rotate || 0,
      userUnit: userUnit || 1,
      annots: dictGet(dict, 'Annots'),
      annotsEntry: dict.dict.get('Annots') || null
    });
  };
  const pagesObj = dictGet(root, 'Pages');
  if (!pagesObj || pagesObj.ref == null) throw new Error('PDF page tree is missing');
  walk(pagesObj.ref, { media: null, crop: null, rotate: 0, userUnit: 1 });
  return pages;
}

function existingAnnotRefs(src, annots) {
  if (!annots) return [];
  if (annots.ref != null) {
    const obj = getObject(src, annots.ref);
    return asRefList(obj.value).map(item => `${item.ref.ref} ${item.ref.gen || 0} R`);
  }
  return asRefList(annots).map(item => `${item.ref.ref} ${item.ref.gen || 0} R`);
}
function spliceAnnots(raw, entry, refLiteral) {
  if (entry) return Buffer.concat([raw.subarray(0, entry.start), Buffer.from(refLiteral), raw.subarray(entry.end)]);
  const parsed = parseDict(raw, skipWs(raw, 0));
  const at = parsed.value.end;
  return Buffer.concat([raw.subarray(0, at), Buffer.from(' /Annots ' + refLiteral + ' '), raw.subarray(at)]);
}
function pdfNum(n) {
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 100) / 100);
}
function pdfText(text) {
  const s = String(text ?? '');
  const be = Buffer.alloc(2 + s.length * 2);
  be[0] = 0xfe; be[1] = 0xff;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    be[2 + i * 2] = c >> 8;
    be[3 + i * 2] = c & 255;
  }
  return '<' + be.toString('hex').toUpperCase() + '>';
}
function rectLit(r) { return '[' + r.map(pdfNum).join(' ') + ']'; }

function buildAppendix(src, notes) {
  const pages = walkPages(src);
  const byPage = new Map();
  for (const note of notes) {
    const page = note.page >= 1 && note.page <= pages.length ? note.page : 1;
    const pinned = page === note.page && note.pinned;
    const list = byPage.get(page) || [];
    list.push({ ...note, page, pinned });
    byPage.set(page, list);
  }
  if (!byPage.size) return Buffer.alloc(0);
  let next = src.sizeField;
  const appearanceNum = next++;
  const chunks = [];
  const xref = [];
  const add = (num, gen, text) => {
    const body = Buffer.from(text);
    xref.push({ num, gen: gen || 0, body });
    chunks.push(body);
  };
  const appearance = `${appearanceNum} 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 24 24] /Resources << >> /Length ${Buffer.byteLength(APPEARANCE)} >>\nstream\n${APPEARANCE}\nendstream\nendobj\n`;
  add(appearanceNum, 0, appearance);
  for (const [pageNo, list] of byPage) {
    const page = pages[pageNo - 1];
    const view = viewFromBoxes({ media: page.media, crop: page.crop, rotation: page.rotate, userUnit: page.userUnit });
    const placed = layoutPage(view, list);
    const refs = existingAnnotRefs(src, page.annots);
    for (const note of placed) {
      const textNum = next++;
      const popupNum = next++;
      refs.push(`${textNum} 0 R`, `${popupNum} 0 R`);
      const text = `${textNum} 0 obj\n<< /Type /Annot /Subtype /Text /Rect ${rectLit(note.rect)} /Contents ${pdfText(note.contents)} /T ${pdfText(note.author)} /Subj ${pdfText('Client change')} /M (${pdfDate(note.date)}) /CreationDate (${pdfDate(note.date)}) /F 28 /C [1 1 0] /Name /Comment /Open false /CA 1 /P ${page.ref} ${page.gen || 0} R /Popup ${popupNum} 0 R /NM (${String(note.id || 'ybi').replace(/[()\\]/g, '').slice(0, 80)}) /AP << /N ${appearanceNum} 0 R >> >>\nendobj\n`;
      const popup = `${popupNum} 0 obj\n<< /Type /Annot /Subtype /Popup /Rect ${rectLit(note.popup)} /Parent ${textNum} 0 R /Open false /F 24 /P ${page.ref} ${page.gen || 0} R >>\nendobj\n`;
      add(textNum, 0, text);
      add(popupNum, 0, popup);
    }
    const arrayNum = next++;
    add(arrayNum, 0, `${arrayNum} 0 obj\n[${refs.join(' ')}]\nendobj\n`);
    const pageBytes = spliceAnnots(page.raw, page.annotsEntry, `${arrayNum} 0 R`);
    add(page.ref, page.gen || 0, `${page.ref} ${page.gen || 0} obj\n${pageBytes.toString('latin1')}\nendobj\n`);
  }
  const body = Buffer.concat(chunks);
  let cursor = src.size + 1;
  for (const entry of xref) {
    entry.offset = cursor;
    cursor += entry.body.length;
  }
  const root = src.root;
  const info = dictGet(src.trailer, 'Info');
  const infoLit = info && info.ref != null ? `/Info ${info.ref} ${info.gen || 0} R` : '';
  const prev = findStartXref(src);
  if (src.xrefStream) {
    const streamNum = next++;
    const size = Math.max(src.sizeField, streamNum + 1);
    const streamObj = xrefStreamObject(streamNum, xref, prev, root, infoLit, size);
    const xrefOffset = src.size + 1 + body.length;
    return Buffer.concat([
      Buffer.from('\n'), body, streamObj,
      Buffer.from(`startxref\n${xrefOffset}\n%%EOF\n`)
    ]);
  }
  const lines = ['xref'];
  for (const entry of xref.slice().sort((a, b) => a.num - b.num)) {
    lines.push(`${entry.num} 1`);
    lines.push(String(entry.offset).padStart(10, '0') + ' ' + String(entry.gen || 0).padStart(5, '0') + ' n ');
  }
  const trailer = [
    'trailer',
    '<<',
    `/Size ${Math.max(src.sizeField, next)}`,
    `/Prev ${prev}`,
    `/Root ${root.ref} ${root.gen || 0} R`,
    infoLit,
    '>>',
    'startxref',
    String(src.size + 1 + body.length),
    '%%EOF',
    ''
  ].filter(line => line !== '').join('\n');
  return Buffer.concat([Buffer.from('\n'), body, Buffer.from(lines.join('\n') + '\n' + trailer)]);
}
function xrefStreamObject(objNum, entries, prev, root, infoLit, size) {
  const sorted = entries.slice().sort((a, b) => a.num - b.num);
  const index = [];
  const rows = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].num === sorted[j - 1].num + 1) j++;
    index.push(sorted[i].num, j - i);
    for (let k = i; k < j; k++) {
      const row = Buffer.alloc(7);
      row[0] = 1;
      row.writeUInt32BE(sorted[k].offset >>> 0, 1);
      row.writeUInt16BE(sorted[k].gen || 0, 5);
      rows.push(row);
    }
    i = j;
  }
  const data = zlib.deflateSync(Buffer.concat(rows));
  const header = `${objNum} 0 obj\n<< /Type /XRef /Size ${size} /Prev ${prev} /Root ${root.ref} ${root.gen || 0} R ${infoLit} /W [1 4 2] /Index [${index.join(' ')}] /Filter /FlateDecode /Length ${data.length} >>\nstream\n`;
  return Buffer.concat([Buffer.from(header), data, Buffer.from('\nendstream\nendobj\n')]);
}

function appendNotes(filePath, notes) {
  const src = openPdf(filePath);
  try { return buildAppendix(src, notes); }
  finally { src.close(); }
}
function countPages(filePath) {
  const src = openPdf(filePath);
  try { return walkPages(src).length; }
  finally { src.close(); }
}

// pdf-lib keeps the whole file in the heap. Stay under the ~256 MB limit
// that killed the proofs process. Larger files have to use the incremental path.
const PDF_LIB_MAX = 8 * 1024 * 1024;

async function pageCountOf(filePath) {
  try { return countPages(filePath); }
  catch (err) {
    const size = fs.statSync(filePath).size;
    if (size > PDF_LIB_MAX) throw err;
    try {
      const { PDFDocument } = require('pdf-lib');
      const doc = await PDFDocument.load(fs.readFileSync(filePath), { ignoreEncryption: true });
      return doc.getPageCount();
    } catch (fallbackErr) {
      const wrapped = new Error((err.message || err) + ' (pdf-lib fallback: ' + (fallbackErr.message || fallbackErr) + ')');
      wrapped.cause = err;
      throw wrapped;
    }
  }
}

async function annotateFile(filePath, notes) {
  try {
    return { mode: 'increment', appendix: appendNotes(filePath, notes) };
  } catch (err) {
    const size = fs.statSync(filePath).size;
    const detail = err && err.message ? err.message : String(err);
    if (size > PDF_LIB_MAX) {
      const wrapped = new Error(detail + ' (' + size + ' bytes)');
      wrapped.cause = err;
      throw wrapped;
    }
    try {
      const { annotatePdf } = require('./notes-pdf');
      const built = await annotatePdf(fs.readFileSync(filePath), notes, { ignoreEncryption: true });
      return { mode: 'pdf-lib', bytes: built.bytes, fallbackFrom: detail };
    } catch (fallbackErr) {
      const wrapped = new Error(detail + ' (' + size + ' bytes; pdf-lib fallback: ' + (fallbackErr.message || fallbackErr) + ')');
      wrapped.cause = err;
      throw wrapped;
    }
  }
}

module.exports = { appendNotes, countPages, pageCountOf, annotateFile, PDF_LIB_MAX };
