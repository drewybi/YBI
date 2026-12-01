// Studio download: a copy of the proof PDF with each client change request
// embedded as an Acrobat sticky note (/Text + /Popup). The stored original
// is never opened for writing.
//
// The proof viewer stores a pin as fractions of the page pdf.js displays:
// origin at the top-left, y downward, after the page rotation and the
// CropBox/MediaBox intersection. Annotation rectangles live in default PDF
// user space (origin bottom-left, unrotated, CropBox offsets included).
'use strict';
const {
  PDFDocument, PDFName, PDFString, PDFHexString, PDFNumber, PDFArray, PDFDict
} = require('pdf-lib');

const ICON = 24;
const POPUP_W = 180;
const POPUP_H = 120;
const SUBJECT = 'Client change';

function clamp01(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}
function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}
function normalizeRect(r) {
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}
function intersectRect(a, b) {
  const x0 = Math.max(Math.min(a[0], a[2]), Math.min(b[0], b[2]));
  const x1 = Math.min(Math.max(a[0], a[2]), Math.max(b[0], b[2]));
  if (x0 > x1) return null;
  const y0 = Math.max(Math.min(a[1], a[3]), Math.min(b[1], b[3]));
  const y1 = Math.min(Math.max(a[1], a[3]), Math.max(b[1], b[3]));
  if (y0 > y1) return null;
  return [x0, y0, x1, y1];
}
function rectsEqual(a, b) {
  return a.every((n, i) => Math.abs(n - b[i]) < 0.01);
}
function boxToRect(box) {
  return normalizeRect([box.x, box.y, box.x + box.width, box.y + box.height]);
}

// pdf.js PageViewport, scale 1, from the vendored pdf.min.mjs (userUnit included).
function viewportFor(view) {
  const t = view.viewBox;
  const rotation = view.rotation;
  const i = view.userUnit > 0 ? view.userUnit : 1;
  const o = (t[2] + t[0]) / 2;
  const l = (t[3] + t[1]) / 2;
  let h, d, c, u;
  switch (rotation) {
    case 180: h = -1; d = 0; c = 0; u = 1; break;
    case 90: h = 0; d = 1; c = 1; u = 0; break;
    case 270: h = 0; d = -1; c = -1; u = 0; break;
    default: h = 1; d = 0; c = 0; u = -1; break;
  }
  let p, g, m, f;
  if (h === 0) {
    p = Math.abs(l - t[1]) * i;
    g = Math.abs(o - t[0]) * i;
    m = (t[3] - t[1]) * i;
    f = (t[2] - t[0]) * i;
  } else {
    p = Math.abs(o - t[0]) * i;
    g = Math.abs(l - t[1]) * i;
    m = (t[2] - t[0]) * i;
    f = (t[3] - t[1]) * i;
  }
  return {
    width: m,
    height: f,
    transform: [h * i, d * i, c * i, u * i, p - h * i * o - c * i * l, g - d * i * o - u * i * l]
  };
}
function applyInverse(pt, e) {
  const det = e[0] * e[3] - e[1] * e[2];
  return [
    (pt[0] * e[3] - pt[1] * e[2] + e[2] * e[5] - e[4] * e[3]) / det,
    (-pt[0] * e[1] + pt[1] * e[0] + e[4] * e[1] - e[5] * e[0]) / det
  ];
}
function applyTransform(pt, e) {
  return [e[0] * pt[0] + e[2] * pt[1] + e[4], e[1] * pt[0] + e[3] * pt[1] + e[5]];
}

function viewFromBoxes({ media, crop, rotation, userUnit }) {
  const mediaR = normalizeRect(media);
  const cropR = crop ? normalizeRect(crop) : null;
  let viewBox = mediaR;
  if (cropR && !rectsEqual(cropR, mediaR)) {
    const hit = intersectRect(cropR, mediaR);
    if (hit && hit[2] - hit[0] > 0.5 && hit[3] - hit[1] > 0.5) viewBox = hit;
  }
  let rot = Number(rotation) || 0;
  rot = ((rot % 360) + 360) % 360;
  if (rot % 90 !== 0) rot = 0;
  const unit = Number(userUnit);
  return { viewBox, rotation: rot, userUnit: unit > 0 ? unit : 1 };
}
function pageView(page) {
  const media = boxToRect(page.getMediaBox());
  const cropRaw = page.node.CropBox();
  const crop = cropRaw ? boxToRect(cropRaw.asRectangle()) : null;
  let viewBox = media;
  if (crop && !rectsEqual(crop, media)) {
    const hit = intersectRect(crop, media);
    if (hit && hit[2] - hit[0] > 0.5 && hit[3] - hit[1] > 0.5) viewBox = hit;
  }
  let rotation = page.getRotation().angle || 0;
  rotation = ((rotation % 360) + 360) % 360;
  if (rotation % 90 !== 0) rotation = 0;
  let userUnit = 1;
  const uu = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber);
  if (uu && uu.asNumber() > 0) userUnit = uu.asNumber();
  return { viewBox, rotation, userUnit };
}

function viewerFractionToPdf(view, xFrac, yFrac) {
  const vp = viewportFor(view);
  return applyInverse([clamp01(xFrac) * vp.width, clamp01(yFrac) * vp.height], vp.transform);
}
function pdfPointToViewerFraction(view, x, y) {
  const vp = viewportFor(view);
  const [vx, vy] = applyTransform([x, y], vp.transform);
  return { x: vx / vp.width, y: vy / vp.height };
}

function melbourneOffsetMinutes(date) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Australia/Melbourne', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const map = {};
  for (const p of fmt.formatToParts(date)) map[p.type] = p.value;
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  const asUTC = Date.UTC(+map.year, +map.month - 1, +map.day, hour, +map.minute, +map.second);
  return Math.round((asUTC - date.getTime()) / 60000);
}
function pdfDate(iso) {
  const parsed = new Date(iso || Date.now());
  const when = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Australia/Melbourne', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const map = {};
  for (const p of fmt.formatToParts(when)) map[p.type] = p.value;
  const hour = map.hour === '24' ? '00' : map.hour;
  const off = melbourneOffsetMinutes(when);
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return `D:${map.year}${map.month}${map.day}${hour}${map.minute}${map.second}${sign}${oh}'${om}'`;
}

function authorFor(fb, job) {
  const name = String(fb && fb.name || '').trim();
  if (name) return name;
  const email = String(job && job.clientEmail || '').trim();
  if (email) return email;
  const client = String(job && job.clientName || '').trim();
  if (client) return client;
  return 'Client';
}

function collectChangeNotes(job, version) {
  const notes = [];
  for (const fb of (version && version.feedback) || []) {
    if (!fb || fb.type !== 'changes') continue;
    const author = authorFor(fb, job);
    const date = fb.at || version.uploadedAt || '';
    const id = fb.id || 'note';
    const note = String(fb.note || '').replace(/\u0000/g, '').trim();
    if (note) notes.push({ id: `${id}-note`, page: 1, pinned: false, contents: note, author, date });
    for (const s of fb.stickies || []) {
      const text = String(s && s.text || '').replace(/\u0000/g, '').trim();
      if (!text) continue;
      const page = Math.round(Number(s.page) || 1);
      const x = Number(s && s.x), y = Number(s && s.y);
      const pinned = Number.isFinite(x) && Number.isFinite(y);
      notes.push({
        id: `${id}-${s.n || notes.length + 1}`,
        page: page >= 1 ? page : 1,
        pinned,
        x, y,
        contents: text,
        author,
        date
      });
    }
  }
  return notes;
}

function locate(globalPage, counts) {
  let left = Math.round(globalPage) || 1;
  if (left < 1) return null;
  for (let i = 0; i < counts.length; i++) {
    if (left <= counts[i]) return { file: i, page: left };
    left -= counts[i];
  }
  return null;
}

// Split version-wide notes onto each PDF. Unpinned notes stay on the page
// they name (page 1 when the client did not mark a page). A pin whose page
// is past the end of the version is kept, unpinned, on page 1.
function assignNotes(notes, counts) {
  const buckets = counts.map(() => []);
  if (!buckets.length) return buckets;
  for (const n of notes) {
    const loc = locate(n.page || 1, counts);
    if (!n.pinned) {
      const file = loc ? loc.file : 0;
      const page = loc ? loc.page : 1;
      buckets[file].push({ ...n, page, pinned: false });
      continue;
    }
    if (!loc) buckets[0].push({ ...n, page: 1, pinned: false });
    else buckets[loc.file].push({ ...n, page: loc.page });
  }
  return buckets;
}
function noteFileTargets(notes, counts) {
  return assignNotes(notes, counts)
    .map((list, i) => list.length ? i : -1)
    .filter(i => i >= 0);
}

function iconRect(pdfX, pdfY, viewBox) {
  const vw = Math.max(1, viewBox[2] - viewBox[0]);
  const vh = Math.max(1, viewBox[3] - viewBox[1]);
  const size = Math.min(ICON, vw, vh);
  let llx = pdfX - size / 2;
  let lly = pdfY - size / 2;
  const minX = viewBox[0];
  const minY = viewBox[1];
  const maxX = viewBox[2] - size;
  const maxY = viewBox[3] - size;
  llx = maxX >= minX ? clamp(llx, minX, maxX) : minX;
  lly = maxY >= minY ? clamp(lly, minY, maxY) : minY;
  return [llx, lly, llx + size, lly + size];
}
function popupRect(view, vx, vy) {
  const vp = viewportFor(view);
  let left = vx + ICON / 2 + 8;
  let top = vy - 8;
  if (left + POPUP_W > vp.width - 8) left = vx - ICON / 2 - 8 - POPUP_W;
  if (left < 4) left = 4;
  if (top < 4) top = 4;
  if (top + POPUP_H > vp.height - 4) top = Math.max(4, vp.height - 4 - POPUP_H);
  const a = applyInverse([left, top], vp.transform);
  const b = applyInverse([left + POPUP_W, top + POPUP_H], vp.transform);
  return normalizeRect([a[0], a[1], b[0], b[1]]);
}

function layoutPage(view, notes) {
  const vp = viewportFor(view);
  const pinned = notes.filter(n => n.pinned);
  const loose = notes.filter(n => !n.pinned);
  const occupy = [];
  const place = (vx, vy) => {
    let x = vx, y = vy;
    const lo = ICON / 2 + 1;
    const hiX = Math.max(lo, vp.width - ICON / 2 - 1);
    const hiY = Math.max(lo, vp.height - ICON / 2 - 1);
    for (let i = 0; i < 80; i++) {
      const clash = occupy.some(p => Math.abs(p.x - x) < ICON - 1 && Math.abs(p.y - y) < ICON - 1);
      if (!clash) break;
      y += ICON + 4;
      if (y > hiY) { y = clamp(vy, lo, hiY); x += ICON + 4; }
    }
    x = clamp(x, lo, hiX);
    y = clamp(y, lo, hiY);
    occupy.push({ x, y });
    return { x: x / vp.width, y: y / vp.height, vx: x, vy: y };
  };
  const placed = [];
  for (const n of pinned) {
    const spot = place(clamp01(n.x) * vp.width, clamp01(n.y) * vp.height);
    placed.push({ ...n, spot });
  }
  const margin = 18;
  const step = ICON + 6;
  const rows = Math.max(1, Math.floor((vp.height - margin * 2) / step));
  loose.forEach((n, i) => {
    const col = Math.floor(i / rows);
    const row = i % rows;
    const spot = place(margin + ICON / 2 + col * step, margin + ICON / 2 + row * step);
    placed.push({ ...n, spot });
  });
  return placed.map(n => {
    const [px, py] = viewerFractionToPdf(view, n.spot.x, n.spot.y);
    return {
      ...n,
      rect: iconRect(px, py, view.viewBox),
      popup: popupRect(view, n.spot.vx, n.spot.vy)
    };
  });
}

function noteAppearance(ctx) {
  const content = [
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
  const stream = ctx.stream(content, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, ICON, ICON],
    Resources: {}
  });
  return ctx.register(stream);
}

function annotsArray(page) {
  const ctx = page.doc.context;
  const existing = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (existing) return existing;
  const arr = ctx.obj([]);
  page.node.set(PDFName.of('Annots'), ctx.register(arr));
  return arr;
}

function addSticky(page, appearanceRef, note) {
  const ctx = page.doc.context;
  const date = pdfDate(note.date);
  const popup = ctx.obj({
    Type: 'Annot',
    Subtype: 'Popup',
    Rect: note.popup,
    Open: false,
    F: 24,
    P: page.ref
  });
  const popupRef = ctx.register(popup);
  const annot = ctx.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: note.rect,
    Contents: PDFHexString.fromText(note.contents),
    T: PDFHexString.fromText(note.author),
    Subj: PDFHexString.fromText(SUBJECT),
    M: PDFString.of(date),
    CreationDate: PDFString.of(date),
    F: 28,
    C: [1, 1, 0],
    Name: 'Comment',
    Open: false,
    CA: 1,
    Popup: popupRef,
    P: page.ref,
    NM: PDFString.of(String(note.id || 'ybi-note').slice(0, 80)),
    AP: ctx.obj({ N: appearanceRef })
  });
  const annotRef = ctx.register(annot);
  popup.set(PDFName.of('Parent'), annotRef);
  const annots = annotsArray(page);
  annots.push(annotRef);
  annots.push(popupRef);
}

async function pdfPageCount(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: false });
  return doc.getPageCount();
}

async function annotatePdf(bytes, notes, opts = {}) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: !!opts.ignoreEncryption });
  const pages = doc.getPages();
  const byPage = new Map();
  for (const n of notes) {
    const page = n.page >= 1 && n.page <= pages.length ? n.page : 1;
    const pinned = page === n.page && n.pinned;
    const list = byPage.get(page) || [];
    list.push({ ...n, page, pinned });
    byPage.set(page, list);
  }
  if (!byPage.size) return { bytes: Buffer.from(bytes), count: 0 };
  const appearance = noteAppearance(doc.context);
  let count = 0;
  for (const [pageNo, list] of byPage) {
    const page = pages[pageNo - 1];
    const view = pageView(page);
    for (const note of layoutPage(view, list)) {
      addSticky(page, appearance, note);
      count++;
    }
  }
  const saved = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  return { bytes: Buffer.from(saved), count };
}

async function annotateProofPdfs(files, notes) {
  const counts = [];
  for (const f of files) counts.push(await pdfPageCount(f.bytes));
  const buckets = assignNotes(notes, counts);
  const out = [];
  for (let i = 0; i < files.length; i++) {
    if (!buckets[i].length) continue;
    const built = await annotatePdf(files[i].bytes, buckets[i]);
    if (built.count) out.push({ file: i, name: files[i].name, bytes: built.bytes, count: built.count });
  }
  return out;
}

function readPdfText(obj) {
  if (!obj || typeof obj.decodeText !== 'function') return '';
  try { return obj.decodeText(); } catch { return ''; }
}
async function readAnnotations(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: false });
  const pages = doc.getPages();
  const out = [];
  pages.forEach((page, pi) => {
    const arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) return;
    for (let i = 0; i < arr.size(); i++) {
      const dict = page.doc.context.lookup(arr.get(i));
      if (!(dict instanceof PDFDict)) continue;
      const subtype = dict.lookupMaybe(PDFName.of('Subtype'), PDFName);
      const kind = subtype ? subtype.decodeText() : '';
      const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
      const rect = rectArr ? [0, 1, 2, 3].map(n => rectArr.lookup(n, PDFNumber).asNumber()) : null;
      const colorArr = dict.lookupMaybe(PDFName.of('C'), PDFArray);
      const color = colorArr ? [0, 1, 2].map(n => colorArr.lookup(n, PDFNumber).asNumber()) : null;
      const flags = dict.lookupMaybe(PDFName.of('F'), PDFNumber);
      const icon = dict.lookupMaybe(PDFName.of('Name'), PDFName);
      const popupRef = dict.get(PDFName.of('Popup'));
      let popup = null;
      if (popupRef) {
        const popupDict = page.doc.context.lookup(popupRef);
        if (popupDict instanceof PDFDict) {
          const prect = popupDict.lookupMaybe(PDFName.of('Rect'), PDFArray);
          const parent = popupDict.get(PDFName.of('Parent'));
          popup = {
            rect: prect ? [0, 1, 2, 3].map(n => prect.lookup(n, PDFNumber).asNumber()) : null,
            parent: parent ? String(parent) : ''
          };
        }
      }
      out.push({
        page: pi + 1,
        subtype: kind,
        contents: readPdfText(dict.lookup(PDFName.of('Contents'))),
        author: readPdfText(dict.lookup(PDFName.of('T'))),
        subject: readPdfText(dict.lookup(PDFName.of('Subj'))),
        modified: readPdfText(dict.lookup(PDFName.of('M'))),
        created: readPdfText(dict.lookup(PDFName.of('CreationDate'))),
        color,
        flags: flags ? flags.asNumber() : null,
        icon: icon ? icon.decodeText() : '',
        rect,
        popup,
        ref: String(arr.get(i))
      });
    }
  });
  return out;
}

module.exports = {
  ICON,
  SUBJECT,
  collectChangeNotes,
  authorFor,
  noteFileTargets,
  assignNotes,
  pdfPageCount,
  annotatePdf,
  annotateProofPdfs,
  pageView,
  viewFromBoxes,
  layoutPage,
  viewerFractionToPdf,
  pdfPointToViewerFraction,
  pdfDate,
  readAnnotations
};
