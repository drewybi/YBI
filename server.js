// YBI Creative — Artwork Approval / Proofing app
// Zero-dependency Node server (Node 18+). Optional: `npm install` adds nodemailer for email alerts.
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { buildChangesPdf } = require('./changes-pdf');
const { collectChangeNotes, assignNotes, readAnnotations } = require('./notes-pdf');
const { pageCountOf, annotateFile, listPageRefs } = require('./pdf-increment');

const { AsyncLocalStorage } = require('async_hooks');
const { buildQuotePdf } = require('./quote-pdf');
const { buildSurveyPdf } = require('./survey-pdf');
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const brandAls = new AsyncLocalStorage();

// YBI FX is the same service, under /fx. /proof (and every other path) stays YBI Creative.
// FX files sit in DATA_DIR/fx on the existing disk. No host switch and no second service.
const FX_PREFIX = '/fx';
function requestPath(req) {
  try { return decodeURIComponent(new URL(req.url || '/', 'http://x').pathname); }
  catch { return '/'; }
}
function isFxPath(pathname) {
  return pathname === FX_PREFIX || pathname.startsWith(FX_PREFIX + '/');
}
function activeBrand() {
  const store = brandAls.getStore();
  if (store && (store.brand === 'fx' || store.brand === 'creative')) return store.brand;
  return 'creative';
}
function brandForRequest(req) {
  return isFxPath(requestPath(req)) ? 'fx' : 'creative';
}
function creativeRoot() {
  return process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
}
function dataRoot() {
  if (activeBrand() === 'fx') return path.join(creativeRoot(), 'fx');
  return creativeRoot();
}
const jobsDir = () => path.join(dataRoot(), 'jobs');
const filesDir = () => path.join(dataRoot(), 'files');
const settingsPath = () => path.join(dataRoot(), 'settings.json');
const logPath = () => path.join(dataRoot(), 'notifications.log');
const calPath = () => path.join(dataRoot(), 'calendar-events.json');
const quotePath = () => path.join(dataRoot(), 'quotes.json');
function studioPassword() {
  if (activeBrand() === 'fx' && process.env.STUDIO_PASSWORD_FX) return process.env.STUDIO_PASSWORD_FX;
  return process.env.STUDIO_PASSWORD || 'ybi-proof';
}
// FX mail is off until FX_EMAILS_ENABLED=1. YBI mail is unchanged.
function fxEmailsEnabled() {
  return /^(1|true|yes|on)$/i.test(String(process.env.FX_EMAILS_ENABLED || '').trim());
}
function fxStudioRemoved(p) {
  return p === '/studio/calendar' || p.startsWith('/studio/calendar/')
    || p === '/studio/halftone' || p.startsWith('/studio/halftone/')
    || p === '/studio/radio' || p.startsWith('/studio/radio/');
}
function studioCookieName() { return activeBrand() === 'fx' ? 'ybi_fx_studio' : 'ybi_studio'; }
const brandSecrets = new Map();
function brandSecret() {
  const root = dataRoot();
  if (brandSecrets.has(root)) return brandSecrets.get(root);
  fs.mkdirSync(path.join(root, 'jobs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'files'), { recursive: true });
  const secretFile = path.join(root, 'secret.key');
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'));
  const secret = fs.readFileSync(secretFile, 'utf8').trim();
  brandSecrets.set(root, secret);
  return secret;
}
function studioSession() {
  return crypto.createHmac('sha256', brandSecret()).update('studio:' + studioPassword()).digest('hex');
}
function phoneHref(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('0')) return `tel:+61${digits.slice(1)}`;
  if (digits.startsWith('61')) return `tel:+${digits}`;
  return digits ? `tel:+${digits}` : '';
}
// FX contact defaults: fx@ybicreative.com.au, office (03) 5444 2127,
// direct 0419 386 142, 51 Pratts Park Road, Strathdale VIC 3550, www.ybifx.com.
// Override with FX_EMAIL, FX_PHONE, FX_DIRECT, FX_ADDRESS.
// YBI Proofs does not publish an ABN, so none is invented here.
function fxContact() {
  return {
    email: process.env.FX_EMAIL || 'fx@ybicreative.com.au',
    phone: process.env.FX_PHONE || '(03) 5444 2127',
    direct: process.env.FX_DIRECT || '0419 386 142',
    address: process.env.FX_ADDRESS || '51 Pratts Park Road, Strathdale VIC 3550'
  };
}
function publicBrand() {
  const fx = activeBrand() === 'fx';
  const contact = fxContact();
  return {
    id: fx ? 'fx' : 'creative',
    name: fx ? 'YBI FX' : 'YBI Creative',
    product: fx ? 'YBI FX Proofs' : 'YBI Proofs',
    site: fx ? 'https://www.ybifx.com' : 'https://www.ybicreative.com.au',
    siteLabel: fx ? 'www.ybifx.com' : 'ybicreative.com.au',
    email: fx ? contact.email : 'website@ybicreative.com.au',
    phone: fx ? contact.phone : '(03) 5444 2127',
    direct: fx ? contact.direct : '',
    address: fx ? contact.address : '51 Pratts Park Road, Bendigo VIC 3551',
    logo: `${base()}/assets/img/${fx ? 'ybifx-logo-white.svg' : 'logo-white-300.png'}`,
    lockup: fx ? 'Truck Art' : 'Brand Engineering',
    confirmTo: fx ? contact.email : 'website@ybicreative.com.au'
  };
}

const PORT = +process.env.PORT || 4321;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, ''); // origin only, e.g. https://www.ybicreative.com.au
// Path prefix the app is mounted at (default /proof). Use BASE_PATH= (empty) to mount at the root.
const B = ('BASE_PATH' in process.env ? process.env.BASE_PATH : '/proof').replace(/\/+$/, '').replace(/^(?=[^/])/, '/');
// Public mount for the request's brand. FX mirrors YBI under /fx, so /proof/studio is /fx/proof/studio.
function base() {
  if (activeBrand() !== 'fx') return B;
  return B ? FX_PREFIX + B : FX_PREFIX;
}
function cookiePath() {
  if (activeBrand() === 'fx') return FX_PREFIX;
  return B || '/';
}
// Client access is always the secure ?k= link. A job number alone never opens a proof, even if a stored job says "public" or DEFAULT_ACCESS is set.
const DEFAULT_ACCESS = 'private';
const RESERVED = new Set(['studio', 'api', 'assets', 'vendor', 'f', 'p', 'settings', 'calendar', 'quote', 'survey', 'halftone', 'radio', 'login', 'logout', 'favicon.ico', 'robots.txt']);
const JOBNUM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const norm = s => String(s || '').trim().toLowerCase();
const MAX_PROOF = 300 * 1024 * 1024, MAX_ATT = 100 * 1024 * 1024;
const MAX_VERSION_FILES = 40;
const PROOF_TYPE_ERROR = 'Proofs must be PDF, JPG, PNG, or a ZIP.';
const PROOF_EMPTY_ERROR = 'Choose a PDF, one or more JPG or PNG files, or a ZIP.';
const ZIP_ALONE = 'A ZIP is one file per version. Upload it on its own, or upload JPG and PNG files together.';

brandSecret();

// ---------- helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip', '.ai': 'application/postscript', '.eps': 'application/postscript' };
const PROOF_TYPES = { '.pdf': 'pdf', '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.zip': 'zip' };
const id = (n = 6) => crypto.randomBytes(n).toString('hex');
const token = () => crypto.randomBytes(18).toString('base64url');
const now = () => new Date().toISOString();
const safeName = s => (String(s || 'file').normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '-').replace(/^\.+/, '').slice(0, 120) || 'file');
const extOf = n => path.extname(n || '').toLowerCase();
// What staff uploaded. Storage keys stay separate. Only strip a path and control characters.
function displayName(s) {
  let name = String(s || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/"/g, '').trim();
  if (!name || name === '.' || name === '..') return 'file';
  if (name.length > 180) {
    const ext = extOf(name);
    name = name.slice(0, Math.max(1, 180 - ext.length)) + ext;
  }
  return name;
}
function compareFileNames(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'en', { numeric: true, sensitivity: 'base' });
}

function send(res, code, body, headers = {}) {
  const isObj = body && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
const err = (res, code, msg) => send(res, code, { error: msg });

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(Object.assign(new Error('Too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJSON(req) { const b = await readBody(req); try { return JSON.parse(b.toString() || '{}'); } catch { throw Object.assign(new Error('Bad JSON'), { code: 400 }); } }

function streamToFile(req, dest, limit) {
  return new Promise((resolve, reject) => {
    let n = 0; const out = fs.createWriteStream(dest);
    req.on('data', c => { n += c.length; if (n > limit) { req.unpipe(out); out.destroy(); fs.rm(dest, () => {}); reject(Object.assign(new Error('File too large'), { code: 413 })); req.destroy(); } });
    req.pipe(out);
    out.on('finish', () => resolve(n));
    out.on('error', reject); req.on('error', reject);
  });
}
const httpError = (code, msg) => Object.assign(new Error(msg), { code });

// Old versions are one file: { originalName, stored, kind, size }. A JPG/PNG set
// keeps those fields for the first image and adds files[] for the whole version.
function versionPages(v) {
  let pages = [];
  if (v && Array.isArray(v.files) && v.files.length) {
    pages = v.files.filter(f => f && typeof f.stored === 'string' && f.stored).map(f => ({
      originalName: f.originalName || v.originalName || 'file',
      stored: f.stored,
      size: Number(f.size) || 0
    }));
  } else if (v && typeof v.stored === 'string' && v.stored) {
    pages = [{ originalName: v.originalName || 'file', stored: v.stored, size: Number(v.size) || 0 }];
  }
  if (pages.length > 1) pages.sort((a, b) => compareFileNames(a.originalName, b.originalName));
  return pages;
}
function checkProofSet(files) {
  if (!files.length) return { error: PROOF_EMPTY_ERROR, status: 400 };
  if (files.length > MAX_VERSION_FILES) return { error: `A version can include up to ${MAX_VERSION_FILES} images.`, status: 400 };
  const kinds = files.map(f => PROOF_TYPES[extOf(f.originalName)] || null);
  if (kinds.some(k => !k)) return { error: PROOF_TYPE_ERROR, status: 415 };
  if (kinds.some(k => k === 'zip') && files.length > 1) return { error: ZIP_ALONE, status: 400 };
  if (kinds.includes('pdf') && kinds.some(k => k !== 'pdf')) return { error: 'Upload PDFs together, or JPG and PNG files together — not both in one version.', status: 400 };
  const total = files.reduce((s, f) => s + (Number(f.size) || 0), 0);
  if (files.some(f => f.size > MAX_PROOF) || total > MAX_PROOF) return { error: 'A version can be up to 300 MB.', status: 413 };
  return { kind: kinds[0] };
}
function filenameFromHeaders(headerText) {
  const cd = headerText.split(/\r\n/).find(l => /^content-disposition:/i.test(l)) || '';
  const star = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(cd);
  if (star) { try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch { /* quoted filename */ } }
  const quoted = /filename\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(cd);
  if (quoted) return quoted[1].replace(/\\"/g, '"');
  const plain = /filename\s*=\s*([^;\r\n]+)/i.exec(cd);
  return plain ? plain[1].trim().replace(/^"|"$/g, '') : '';
}
// One request, several files, streamed to disk. Parts without a filename are ignored.
function readMultipartFiles(req, destDir, { maxFiles, maxEach, maxTotal }) {
  const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(req.headers['content-type'] || ''));
  const boundary = bm && (bm[1] || bm[2] || '').trim();
  if (!boundary || boundary.length > 200) return Promise.reject(httpError(400, 'Upload was not a valid form.'));
  const opener = Buffer.from('--' + boundary);
  const delim = Buffer.from('\r\n--' + boundary);
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0), mode = 'seek', current = null, out = null, fileBytes = 0, total = 0, received = 0, paused = false, settled = false, ended = false;
    const files = [];
    const drop = async () => {
      const paths = files.map(f => f.storedPath);
      if (current) paths.push(current.storedPath);
      await Promise.all(paths.map(p => fsp.rm(p, { force: true })));
    };
    const fail = err => {
      if (settled) return;
      settled = true;
      if (out) out.destroy();
      try { req.destroy(); } catch { /* already closed */ }
      drop().then(() => reject(err.code ? err : httpError(400, err.message || 'Upload failed')), () => reject(err));
    };
    const finish = () => { if (settled) return; settled = true; req.resume(); resolve(files); };
    const writeChunk = chunk => {
      if (!chunk.length || !out) return;
      fileBytes += chunk.length; total += chunk.length;
      if (fileBytes > maxEach || total > maxTotal) throw httpError(413, 'A version can be up to 300 MB.');
      if (!out.write(Buffer.from(chunk)) && !paused) {
        paused = true; req.pause();
        out.once('drain', () => { paused = false; if (!settled) req.resume(); });
      }
    };
    const openFile = name => {
      if (files.length >= maxFiles) throw httpError(400, `A version can include up to ${maxFiles} images.`);
      const originalName = displayName(name);
      const storedPath = path.join(destDir, `incoming-${id(6)}${extOf(originalName)}`);
      current = { originalName, storedPath };
      fileBytes = 0;
      out = fs.createWriteStream(storedPath);
      out.on('error', fail);
    };
    const closeFile = () => {
      const stream = out, rec = current;
      out = null; current = null; mode = 'closing';
      rec.size = fileBytes;
      files.push(rec);
      req.pause();
      stream.end(() => {
        if (settled) return;
        mode = 'after';
        req.resume();
        process();
        // 'end' can arrive while the file is still flushing. Fail only once that file is closed and nothing finished the form.
        if (!settled && ended && mode !== 'closing') fail(httpError(400, 'Upload ended early.'));
      });
    };
    function process() {
      try {
        while (!settled && mode !== 'closing') {
          if (mode === 'seek') {
            const i = buf.indexOf(opener);
            if (i < 0) { if (buf.length > opener.length) buf = buf.subarray(buf.length - opener.length + 1); return; }
            buf = buf.subarray(i + opener.length); mode = 'after';
          }
          if (mode === 'after') {
            if (buf.length < 2) return;
            if (buf[0] === 45 && buf[1] === 45) return finish();
            if (buf[0] !== 13 || buf[1] !== 10) throw httpError(400, 'Upload was not a valid form.');
            buf = buf.subarray(2); mode = 'headers';
          }
          if (mode === 'headers') {
            const end = buf.indexOf('\r\n\r\n');
            if (end < 0) { if (buf.length > 16384) throw httpError(400, 'Upload was not a valid form.'); return; }
            const filename = filenameFromHeaders(buf.subarray(0, end).toString('utf8'));
            buf = buf.subarray(end + 4);
            if (filename) { openFile(filename); mode = 'body'; }
            else mode = 'skip';
          }
          if (mode === 'body' || mode === 'skip') {
            const i = buf.indexOf(delim);
            if (i < 0) {
              const keep = delim.length - 1;
              if (buf.length > keep) {
                const chunk = buf.subarray(0, buf.length - keep);
                buf = buf.subarray(buf.length - keep);
                if (mode === 'body') writeChunk(chunk);
              }
              return;
            }
            if (mode === 'body') writeChunk(buf.subarray(0, i));
            buf = buf.subarray(i + delim.length);
            if (mode === 'body') return closeFile();
            mode = 'after';
          }
        }
      } catch (e) { fail(e); }
    }
    req.on('data', c => {
      if (settled) return;
      received += c.length;
      if (received > maxTotal + 1024 * 1024) return fail(httpError(413, 'A version can be up to 300 MB.'));
      buf = Buffer.concat([buf, c]);
      if (mode !== 'closing') process();
    });
    req.on('end', () => { ended = true; if (!settled && mode !== 'closing') fail(httpError(400, 'Upload ended early.')); });
    req.on('error', fail);
    req.on('aborted', () => fail(httpError(400, 'Upload ended early.')));
  });
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
  return t;
})();
function crc32(buf, seed = 0) {
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}
function zipEntryName(name, used) {
  let base = displayName(name);
  const ext = extOf(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) { n = `${stem} (${i})${ext}`; i++; }
  used.add(n.toLowerCase());
  return n;
}
function crcFile(filePath) {
  return new Promise((resolve, reject) => {
    let c = 0, size = 0;
    const rs = fs.createReadStream(filePath);
    rs.on('data', chunk => { c = crc32(chunk, c); size += chunk.length; });
    rs.on('end', () => resolve({ crc: c, size }));
    rs.on('error', reject);
  });
}
function writeOut(res, buf) {
  return new Promise((resolve, reject) => {
    res.write(buf, err => err ? reject(err) : resolve());
  });
}
function pipeFile(res, filePath) {
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(filePath);
    const done = err => { rs.removeListener('error', done); res.removeListener('error', done); err ? reject(err) : resolve(); };
    rs.on('error', done); res.on('error', done);
    rs.on('end', () => done());
    rs.pipe(res, { end: false });
  });
}
async function sendZip(req, res, filename, entries) {
  const used = new Set();
  const d = new Date();
  const dosTime = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
  const dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  const files = [];
  for (const e of entries) {
    const name = Buffer.from(zipEntryName(e.name, used), 'utf8');
    const meta = req.method === 'HEAD' ? { crc: 0, size: (await fsp.stat(e.filePath)).size } : await crcFile(e.filePath);
    files.push({ name, filePath: e.filePath, crc: meta.crc >>> 0, size: meta.size });
  }
  let total = 22;
  for (const f of files) total += 30 + f.name.length + f.size + 46 + f.name.length;
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${String(filename).replace(/"/g, '')}"`,
    'Content-Length': total,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') return res.end();
  const locals = [];
  let offset = 0;
  for (const f of files) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(f.crc, 14);
    local.writeUInt32LE(f.size, 18);
    local.writeUInt32LE(f.size, 22);
    local.writeUInt16LE(f.name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(offset);
    await writeOut(res, local);
    await writeOut(res, f.name);
    await pipeFile(res, f.filePath);
    offset += 30 + f.name.length + f.size;
  }
  const cdStart = offset;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(f.crc, 16);
    cd.writeUInt32LE(f.size, 20);
    cd.writeUInt32LE(f.size, 24);
    cd.writeUInt16LE(f.name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(locals[i], 42);
    await writeOut(res, cd);
    await writeOut(res, f.name);
    offset += 46 + f.name.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  res.end(eocd);
}

async function addUploadedVersion(req, res, job, note, incoming) {
  const check = checkProofSet(incoming);
  if (check.error) {
    await Promise.all(incoming.map(f => fsp.rm(f.storedPath, { force: true })));
    return err(res, check.status, check.error);
  }
  const fresh = await loadJob(job.id);
  if (fresh && fresh.phase === 'quoting') {
    await Promise.all(incoming.map(f => fsp.rm(f.storedPath, { force: true })));
    return err(res, 409, 'Approve the quote before uploading artwork proofs.');
  }
  if (!fresh) {
    await Promise.all(incoming.map(f => fsp.rm(f.storedPath, { force: true })));
    return err(res, 404, 'No job with that number.');
  }
  const n = (fresh.versions.length ? fresh.versions[fresh.versions.length - 1].n : 0) + 1;
  const dir = path.join(filesDir(), fresh.id);
  const committed = [];
  const ordered = [...incoming].sort((a, b) => compareFileNames(a.originalName, b.originalName));
  const version = { n, kind: check.kind, originalName: ordered[0].originalName, stored: '', size: 0, uploadedAt: now(), studioNote: note, feedback: [] };
  try {
    for (const f of ordered) {
      const stored = `v${n}-${id(4)}${extOf(f.originalName)}`;
      const dest = path.join(dir, stored);
      await fsp.rename(f.storedPath, dest);
      committed.push({ originalName: f.originalName, stored, size: f.size, dest });
    }
    version.originalName = committed[0].originalName;
    version.stored = committed[0].stored;
    version.size = committed.reduce((s, f) => s + f.size, 0);
    if (committed.length > 1) version.files = committed.map(f => ({ originalName: f.originalName, stored: f.stored, size: f.size }));
    fresh.versions.push(version);
    applyArchive(fresh);
    await saveJob(fresh);
  } catch (e) {
    await Promise.all(incoming.map(f => fsp.rm(f.storedPath, { force: true })));
    await Promise.all(committed.map(f => fsp.rm(f.dest, { force: true })));
    throw e;
  }
  return send(res, 201, studioJob(req, fresh));
}

// ---------- storage ----------
const jobPath = jid => path.join(jobsDir(), jid + '.json');
async function loadJob(jid) { if (!/^[a-f0-9]{12}$/.test(jid)) return null; try { return JSON.parse(await fsp.readFile(jobPath(jid), 'utf8')); } catch { return null; } }
async function saveJob(job) { job.access = 'private'; job.updatedAt = now(); const t = jobPath(job.id) + '.tmp'; await fsp.writeFile(t, JSON.stringify(job, null, 2)); await fsp.rename(t, jobPath(job.id)); }
async function allJobs() { const fsn = (await fsp.readdir(jobsDir())).filter(f => f.endsWith('.json')); const jobs = (await Promise.all(fsn.map(f => loadJob(f.slice(0, -5))))).filter(Boolean); await Promise.all(jobs.map(ensurePrivate)); return jobs; }
async function jobByToken(tok) { if (!tok || tok.length < 10) return null; return (await allJobs()).find(j => j.token === tok) || null; }
async function jobByNumber(num) { const n = norm(num); if (!n) return null; return (await allJobs()).find(j => norm(j.jobNumber) === n) || null; }
async function jobByRef(key) {
  const raw = String(key || '');
  if (/^[a-f0-9]{12}$/.test(raw)) { const byId = await loadJob(raw); if (byId) return byId; }
  return jobByNumber(raw);
}
const accessOf = () => 'private';
const canView = (job, k) => !!(job && k && k === job.token);
// Existing jobs may still say access:"public" on disk. Treat them as private and rewrite that flag without bumping updatedAt.
async function ensurePrivate(job) {
  if (!job || job.access === 'private') return job;
  job.access = 'private';
  const t = jobPath(job.id) + '.tmp';
  await fsp.writeFile(t, JSON.stringify(job, null, 2));
  await fsp.rename(t, jobPath(job.id));
  return job;
}
// light brute-force guard for guessable job-number URLs: max 40 misses / 10 min per IP
const misses = new Map();
function tooManyMisses(req) { const ip = req.socket.remoteAddress, t = Date.now(); const a = (misses.get(ip) || []).filter(x => t - x < 600000); misses.set(ip, a); return a.length >= 40; }
function miss(req) { const ip = req.socket.remoteAddress; (misses.get(ip) || misses.set(ip, []).get(ip)).push(Date.now()); }
// null means the payload was rejected (empty text, bad position, or too many).
function cleanStickies(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 40) return null;
  const out = [];
  for (const s of raw) {
    const x = Number(s && s.x), y = Number(s && s.y), page = Math.round(Number(s && s.page) || 1);
    const text = String((s && s.text) || '').trim().slice(0, 2000);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1 || page < 1 || page > 500 || !text) return null;
    out.push({ n: out.length + 1, page, x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, text });
  }
  return out;
}
function status(job) {
  if (job.phase === 'quoting') return job.quoteState === 'changes' ? 'quote_changes' : 'quoting';
  if (!job.versions || !job.versions.length) return 'draft';
  const d = latestDecision(job);
  return d ? (d.type === 'approve' ? 'approved' : 'changes_requested') : 'awaiting_review';
}
// Staff-only. Missing values stay Awaiting approval so older jobs remain in the open list.
const PRODUCTION_VALUES = ['awaiting_approval', 'no_production', 'approved_for_production'];
function productionOf(job) {
  return PRODUCTION_VALUES.includes(job && job.production) ? job.production : 'awaiting_approval';
}
// Archive is studio-only. Two days (48 hours) after the client approves the latest
// version, the job leaves All and stays under Archive — but only once staff have set
// Production to No production required or Approved for production. Awaiting approval
// keeps the job in the open list. archivedAt is that approval time plus 48 hours.
// A newer version, or a latest version that is no longer approved, clears it.
const ARCHIVE_AFTER_MS = 2 * 24 * 60 * 60 * 1000;
function latestDecision(job) {
  const versions = job && job.versions;
  const v = versions && versions[versions.length - 1];
  if (!v) return null;
  return [...(v.feedback || [])].reverse().find(f => f && (f.type === 'approve' || f.type === 'changes') && !f.reopenedAt) || null;
}
function archivedAtFor(job, atMs = Date.now()) {
  const d = latestDecision(job);
  const production = productionOf(job);
  if (production !== 'no_production' && production !== 'approved_for_production') return null;
  if (!d || d.type !== 'approve' || !d.at) return null;
  const approved = Date.parse(d.at);
  if (!Number.isFinite(approved)) return null;
  const due = approved + ARCHIVE_AFTER_MS;
  if (due > atMs) return null;
  return new Date(due).toISOString();
}
function applyArchive(job, atMs = Date.now()) {
  const next = archivedAtFor(job, atMs);
  const cur = typeof job.archivedAt === 'string' && job.archivedAt ? job.archivedAt : null;
  if (cur === next) return false;
  if (next) job.archivedAt = next;
  else delete job.archivedAt;
  return true;
}
// Writes archivedAt only. Leaves updatedAt so a sweep is not a new edit.
async function commitArchive(job) {
  job.access = 'private';
  const t = jobPath(job.id) + '.tmp';
  await fsp.writeFile(t, JSON.stringify(job, null, 2));
  await fsp.rename(t, jobPath(job.id));
}
async function persistJobArchive(job, atMs = Date.now()) {
  if (!job) return null;
  if (!applyArchive(job, atMs)) return job;
  const fresh = await loadJob(job.id);
  if (!fresh) return null;
  if (!applyArchive(fresh, atMs)) return fresh;
  await commitArchive(fresh);
  return fresh;
}
async function sweepArchives(atMs = Date.now()) {
  const jobs = await allJobs();
  const out = [];
  for (const job of jobs) {
    const next = await persistJobArchive(job, atMs);
    if (next) out.push(next);
  }
  return out;
}
const ARCHIVE_SWEEP_MS = 60 * 60 * 1000;
function startArchiveSweep() {
  const run = () => { sweepArchives().catch(e => console.error('[archive]', e && e.message)); };
  run();
  const timer = setInterval(run, ARCHIVE_SWEEP_MS);
  if (timer.unref) timer.unref();
}
// Drop the unread dot once nothing newer than the last studio visit remains.
function syncUnread(job) {
  let latest = '';
  for (const v of job.versions || []) for (const f of v.feedback || []) if (f && f.at > latest) latest = f.at;
  if (!latest || (job.seenAt && latest <= job.seenAt)) job.unread = false;
}
async function removeVersionFiles(job, version) {
  const root = path.resolve(filesDir(), job.id);
  const rels = [];
  if (version && version.stored) rels.push(version.stored);
  for (const f of versionPages(version)) rels.push(f.stored);
  for (const f of (version && version.feedback) || []) for (const a of f.attachments || []) rels.push(a && a.stored);
  const seen = new Set();
  for (const rel of rels) {
    if (!rel || typeof rel !== 'string' || seen.has(rel)) continue;
    seen.add(rel);
    const file = path.resolve(root, rel);
    if (file !== root && file.startsWith(root + path.sep)) await fsp.rm(file, { force: true });
  }
}
// Staff alerts. Studio Settings (or NOTIFY_EMAIL) overrides this. Commas or semicolons.
const DEFAULT_NOTIFY_EMAILS = Object.freeze([
  'drew@ybicreative.com.au',
  'nicola@ybicreative.com.au',
  'rob@ybicreative.com.au',
]);
const DEFAULT_NOTIFY_EMAIL = DEFAULT_NOTIFY_EMAILS.join(', ');
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

function parseNotifyAddresses(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || '').split(/[,;]+/)) {
    const addr = part.trim();
    if (!EMAIL_RE.test(addr)) continue;
    const key = addr.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(addr);
  }
  return out;
}

function fallbackNotifyEmail() {
  const env = String(process.env.NOTIFY_EMAIL || '').trim();
  if (parseNotifyAddresses(env).length) return env;
  if (activeBrand() === 'fx') return process.env.FX_EMAIL || 'fx@ybicreative.com.au';
  return DEFAULT_NOTIFY_EMAIL;
}

async function readSettingsFile() {
  try {
    const s = JSON.parse(await fsp.readFile(settingsPath(), 'utf8'));
    if (!s || typeof s !== 'object' || Array.isArray(s)) return {};
    return s;
  } catch {
    return null;
  }
}

// Empty or missing settings use NOTIFY_EMAIL when that has at least one valid
// address, otherwise the three YBI addresses. A saved list replaces both.
async function loadSettings() {
  const s = await readSettingsFile();
  const saved = s ? String(s.notifyEmail || '').trim() : '';
  return { ...(s || {}), notifyEmail: saved || fallbackNotifyEmail() };
}

async function notifyRecipients() {
  const s = await readSettingsFile();
  const saved = s ? String(s.notifyEmail || '').trim() : '';
  const raw = saved || fallbackNotifyEmail();
  return { raw, list: parseNotifyAddresses(raw) };
}

// Staff calendar. start/end are Australia/Melbourne wall-clock strings, not UTC:
// all-day is YYYY-MM-DD, timed is YYYY-MM-DDTHH:mm. Stored in DATA_DIR/calendar-events.json
// as { events, jobOverrides }. Proof jobs are not copied into events: the list is derived
// from the job files, with per-job colour, calendarDate and dayOrder kept in jobOverrides.
// dayOrder is a whole number (lower first) for chips that share a calendar day.
const CAL_COLOURS = ['red', 'blue', 'green', 'yellow', 'purple', 'grey'];
const CAL_COLOUR_SET = new Set(CAL_COLOURS);
const COLOUR_ERR = 'Pick a colour: red, blue, green, yellow, purple or grey.';
const JOB_DUE_KEYS = ['dueAt', 'dueDate', 'deadline', 'due', 'calendarDate'];
let calChain = Promise.resolve();
function withCalendar(fn) {
  const run = calChain.then(fn, fn);
  calChain = run.then(() => {}, () => {});
  return run;
}
function normalColour(v) {
  const c = String(v ?? '').trim().toLowerCase();
  return CAL_COLOUR_SET.has(c) ? c : null;
}
function parseColourField(b) {
  const sent = b && (Object.prototype.hasOwnProperty.call(b, 'colour') || Object.prototype.hasOwnProperty.call(b, 'color'));
  if (!sent) return { sent: false };
  const raw = Object.prototype.hasOwnProperty.call(b, 'colour') ? b.colour : b.color;
  const colour = normalColour(raw);
  if (!colour) return { error: COLOUR_ERR };
  return { sent: true, colour };
}
function storedDayOrder(v) {
  return Number.isInteger(v) && v >= 0 && v <= 1000000 ? v : null;
}
function parseDayOrderField(b) {
  if (!b || !Object.prototype.hasOwnProperty.call(b, 'dayOrder')) return { sent: false };
  const raw = b.dayOrder;
  if (raw == null || raw === '') return { sent: true, dayOrder: null };
  const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN);
  if (!Number.isInteger(n) || n < 0 || n > 1000000) return { error: 'Order must be a whole number from 0 up.' };
  return { sent: true, dayOrder: n };
}
function withDayOrder(ev) {
  const dayOrder = storedDayOrder(ev && ev.dayOrder);
  if (dayOrder == null) {
    if (!ev || !Object.prototype.hasOwnProperty.call(ev, 'dayOrder')) return ev;
    const copy = { ...ev };
    delete copy.dayOrder;
    return copy;
  }
  return ev.dayOrder === dayOrder ? ev : { ...ev, dayOrder };
}
function melbourneDay(input) {
  const dt = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dt.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(dt);
  const g = t => parts.find(p => p.type === t)?.value;
  const y = g('year'), m = g('month'), d = g('day');
  if (!y || !m || !d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
// A date-only value is that calendar day. A timestamp is the Australia/Melbourne day it falls on.
function dayFromValue(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return validDate(s) ? s : null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const mel = melbourneDay(s);
    if (mel && validDate(mel)) return mel;
  }
  const mel = melbourneDay(s);
  return mel && validDate(mel) ? mel : null;
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
  if (y < 2000 || y > 2100 || m < 1 || m > 12) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function validTime(s) {
  if (!/^\d{2}:\d{2}$/.test(s)) return false;
  return +s.slice(0, 2) <= 23 && +s.slice(3) <= 59;
}
function daySpan(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}
function cleanEventInput(b) {
  const title = String(b.title ?? '').trim().slice(0, 200);
  if (!title) return { error: 'Add a title.' };
  const notes = String(b.notes ?? '').trim().slice(0, 4000);
  const allDay = !!b.allDay;
  let start = String(b.start ?? '').trim();
  let end = b.end == null || String(b.end).trim() === '' ? null : String(b.end).trim();
  if (!start) return { error: 'Add a start date.' };
  if (allDay) {
    start = start.slice(0, 10);
    if (end) end = String(end).slice(0, 10);
    if (!validDate(start) || (end && !validDate(end))) return { error: 'That date isn’t valid.' };
  } else {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start) || !validDate(start.slice(0, 10)) || !validTime(start.slice(11))) return { error: 'Add a start date and time, or mark it as all day.' };
    if (end && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(end) || !validDate(end.slice(0, 10)) || !validTime(end.slice(11)))) return { error: 'That end date isn’t valid.' };
  }
  if (end && end < start) return { error: 'End can’t be before the start.' };
  if (end && daySpan(start.slice(0, 10), end.slice(0, 10)) > 366) return { error: 'Events can’t run longer than a year.' };
  return { title, allDay, start, end, notes };
}
function publicEvent(ev) {
  const clean = withDayOrder(ev);
  return { id: clean.id, kind: 'event', title: clean.title, allDay: !!clean.allDay, start: clean.start, end: clean.end || null, notes: clean.notes || '', colour: normalColour(clean.colour) || 'grey', dayOrder: storedDayOrder(clean.dayOrder), createdAt: clean.createdAt, updatedAt: clean.updatedAt };
}
function eventInRange(ev, from, to) {
  const s = String(ev.start).slice(0, 10), e = String(ev.end || ev.start).slice(0, 10);
  if (to && s > to) return false;
  if (from && e < from) return false;
  return true;
}
function jobCalendarDay(job, override) {
  if (override && override.calendarDate) return override.calendarDate;
  for (const key of JOB_DUE_KEYS) {
    const day = dayFromValue(job[key]);
    if (day) return day;
  }
  return melbourneDay(job.createdAt) || melbourneDay(new Date());
}
// The month/week chip shows this string and nothing else — the New job description, not the job number or client.
function jobChipLabel(job) {
  return String(job.description || '').replace(/\s+/g, ' ').trim().slice(0, 500);
}
function jobEvent(job, override) {
  const start = jobCalendarDay(job, override);
  return {
    id: `job-${job.id}`,
    kind: 'job',
    jobId: job.id,
    jobNumber: job.jobNumber,
    title: jobChipLabel(job),
    allDay: true,
    start,
    end: null,
    notes: '',
    colour: (override && normalColour(override.colour)) || 'grey',
    dayOrder: override ? storedDayOrder(override.dayOrder) : null,
    href: `${base()}/studio/${encodeURIComponent(job.jobNumber || job.id)}`,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt
  };
}
async function readCalendarDoc() {
  let raw;
  try { raw = await fsp.readFile(calPath(), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { events: [], jobOverrides: {} }; throw e; }
  let data;
  try { data = JSON.parse(raw); }
  catch { throw Object.assign(new Error('Calendar data could not be read'), { code: 500 }); }
  const list = Array.isArray(data) ? data : data && Array.isArray(data.events) ? data.events : null;
  if (!list) throw Object.assign(new Error('Calendar data could not be read'), { code: 500 });
  const events = list.filter(ev => ev && typeof ev.id === 'string' && /^[a-f0-9]{16}$/.test(ev.id));
  const jobOverrides = {};
  const src = !Array.isArray(data) && data && data.jobOverrides && typeof data.jobOverrides === 'object' && !Array.isArray(data.jobOverrides) ? data.jobOverrides : {};
  for (const [k, v] of Object.entries(src)) {
    if (!/^[a-f0-9]{12}$/.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const entry = {};
    const colour = normalColour(v.colour);
    const calendarDate = dayFromValue(v.calendarDate != null ? v.calendarDate : v.date);
    const dayOrder = storedDayOrder(v.dayOrder);
    if (colour && colour !== 'grey') entry.colour = colour;
    if (calendarDate) entry.calendarDate = calendarDate;
    if (dayOrder != null) entry.dayOrder = dayOrder;
    if (entry.colour || entry.calendarDate || entry.dayOrder != null) jobOverrides[k] = entry;
  }
  return { events, jobOverrides };
}
async function writeCalendarDoc(doc) {
  const tmp = calPath() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ events: doc.events, jobOverrides: doc.jobOverrides || {} }, null, 2));
  await fsp.rename(tmp, calPath());
}
async function calendarEntries(from, to) {
  const doc = await readCalendarDoc();
  let events = doc.events.map(publicEvent);
  for (const job of await allJobs()) events.push(jobEvent(job, doc.jobOverrides[job.id]));
  if (from || to) events = events.filter(ev => eventInRange(ev, from, to));
  return events;
}
function compareCalEvents(a, b) {
  const ao = storedDayOrder(a.dayOrder), bo = storedDayOrder(b.dayOrder);
  if (ao != null && bo != null && ao !== bo) return ao - bo;
  if (ao != null && bo == null) return -1;
  if (ao == null && bo != null) return 1;
  if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
  return String(a.start).localeCompare(String(b.start)) || String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id));
}
function sortEvents(events) {
  return events.sort((a, b) => String(a.start).slice(0, 10).localeCompare(String(b.start).slice(0, 10)) || compareCalEvents(a, b));
}
function jobDateField(b) {
  if (Object.prototype.hasOwnProperty.call(b, 'date')) return b.date;
  if (Object.prototype.hasOwnProperty.call(b, 'calendarDate')) return b.calendarDate;
  if (Object.prototype.hasOwnProperty.call(b, 'start')) return b.start;
  return undefined;
}
async function forgetJobOverride(jobId) {
  try {
    await withCalendar(async () => {
      const doc = await readCalendarDoc();
      if (!doc.jobOverrides[jobId]) return;
      delete doc.jobOverrides[jobId];
      await writeCalendarDoc(doc);
    });
  } catch (e) { console.error('[calendar] could not drop the job override', e.message); }
}
function overrideEmpty(entry) {
  return !entry.colour && !entry.calendarDate && entry.dayOrder == null;
}
// Same write as PATCH /api/calendar/jobs/:id. Grey is the default and is not stored.
async function saveJobCalendar(job, { colourSent = false, colour = null, hasDate = false, calendarDate = null, dayOrderSent = false, dayOrder = null } = {}) {
  return withCalendar(async () => {
    const doc = await readCalendarDoc();
    const prev = doc.jobOverrides[job.id] || {};
    const next = { ...prev };
    if (colourSent) {
      if (!colour || colour === 'grey') delete next.colour;
      else next.colour = colour;
    }
    if (hasDate) {
      if (calendarDate) next.calendarDate = calendarDate;
      else delete next.calendarDate;
    }
    if (dayOrderSent) {
      if (dayOrder == null) delete next.dayOrder;
      else next.dayOrder = dayOrder;
    }
    if (overrideEmpty(next)) delete doc.jobOverrides[job.id];
    else doc.jobOverrides[job.id] = next;
    await writeCalendarDoc(doc);
    return jobEvent(job, doc.jobOverrides[job.id]);
  });
}
function parseCreateCalendarDate(b) {
  if (!b || !Object.prototype.hasOwnProperty.call(b, 'calendarDate')) return { sent: false };
  const raw = b.calendarDate;
  if (raw == null || String(raw).trim() === '') return { sent: false };
  const calendarDate = dayFromValue(raw);
  if (!calendarDate) return { error: 'That date isn’t valid.' };
  return { sent: true, calendarDate };
}
function calendarRef(cid) {
  if (typeof cid !== 'string') return null;
  if (/^[a-f0-9]{16}$/.test(cid)) return { kind: 'event', id: cid };
  const job = /^job-([a-f0-9]{12})$/.exec(cid);
  if (job) return { kind: 'job', id: job[1] };
  return null;
}
async function handleCalendarJob(req, res, key, m) {
  if (m !== 'GET' && m !== 'PATCH') return err(res, 405, 'Method not allowed');
  const job = (/^[a-f0-9]{12}$/.test(key) && await loadJob(key)) || await jobByNumber(key);
  if (!job) return err(res, 404, 'No job with that number.');
  if (m === 'GET') {
    const doc = await readCalendarDoc();
    return send(res, 200, jobEvent(job, doc.jobOverrides[job.id]));
  }
  const b = await readJSON(req);
  const colourField = parseColourField(b);
  if (colourField.error) return err(res, 400, colourField.error);
  const dayOrderField = parseDayOrderField(b);
  if (dayOrderField.error) return err(res, 400, dayOrderField.error);
  const rawDate = jobDateField(b);
  const hasDate = rawDate !== undefined;
  if (!colourField.sent && !hasDate && !dayOrderField.sent) return err(res, 400, 'Nothing to update.');
  let calendarDate;
  if (hasDate) {
    if (rawDate == null || String(rawDate).trim() === '') calendarDate = null;
    else {
      calendarDate = dayFromValue(rawDate);
      if (!calendarDate) return err(res, 400, 'That date isn’t valid.');
    }
  }
  const event = await saveJobCalendar(job, { colourSent: colourField.sent, colour: colourField.colour, hasDate, calendarDate, dayOrderSent: dayOrderField.sent, dayOrder: dayOrderField.dayOrder });
  return send(res, 200, event);
}
async function handleCalendarOrder(req, res, m) {
  if (m !== 'PATCH') return err(res, 405, 'Method not allowed');
  const b = await readJSON(req);
  const date = b && typeof b.date === 'string' ? b.date.trim() : '';
  if (!validDate(date)) return err(res, 400, 'That date isn’t valid.');
  const ids = b.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200) return err(res, 400, 'List the events in the order you want.');
  if (ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) return err(res, 400, 'List each event once.');
  const refs = ids.map(calendarRef);
  if (refs.some(ref => !ref)) return err(res, 400, 'That event id isn’t valid.');
  const result = await withCalendar(async () => {
    const doc = await readCalendarDoc();
    const jobs = await allJobs();
    const jobById = new Map(jobs.map(job => [job.id, job]));
    const resolved = [];
    for (const ref of refs) {
      if (ref.kind === 'job') {
        const job = jobById.get(ref.id);
        if (!job) return { status: 404, error: 'No event with that id.' };
        const ev = jobEvent(job, doc.jobOverrides[job.id]);
        if (!eventInRange(ev, date, date)) return { status: 400, error: 'That event isn’t on this day.' };
        resolved.push({ kind: 'job', job });
      } else {
        const ev = doc.events.find(e => e.id === ref.id);
        if (!ev) return { status: 404, error: 'No event with that id.' };
        if (!eventInRange(ev, date, date)) return { status: 400, error: 'That event isn’t on this day.' };
        resolved.push({ kind: 'event', ev });
      }
    }
    const stamp = now();
    resolved.forEach((item, index) => {
      if (item.kind === 'job') {
        const prev = doc.jobOverrides[item.job.id] || {};
        doc.jobOverrides[item.job.id] = { ...prev, dayOrder: index };
      } else {
        item.ev.dayOrder = index;
        item.ev.updatedAt = stamp;
      }
    });
    await writeCalendarDoc(doc);
    return { events: resolved.map(item => item.kind === 'job' ? jobEvent(item.job, doc.jobOverrides[item.job.id]) : publicEvent(item.ev)) };
  });
  if (result.error) return err(res, result.status, result.error);
  return send(res, 200, { ok: true, events: result.events });
}
async function handleCalendar(req, res, p, m, u) {
  if (p === '/api/calendar/order') return handleCalendarOrder(req, res, m);
  const jobRoute = p.match(/^\/api\/calendar\/jobs\/([^/]+)$/);
  if (jobRoute) return handleCalendarJob(req, res, jobRoute[1], m);
  const r = p.match(/^\/api\/calendar\/events(?:\/([a-f0-9]{16}))?$/);
  if (!r) return err(res, 404, 'Not found');
  const eid = r[1] || '';
  if (!eid && m === 'GET') {
    const from = u.searchParams.get('from'), to = u.searchParams.get('to');
    if ((from && !validDate(from)) || (to && !validDate(to))) return err(res, 400, 'That date isn’t valid.');
    return send(res, 200, { events: sortEvents(await calendarEntries(from, to)) });
  }
  if (!eid && m === 'POST') {
    const b = await readJSON(req);
    const cleaned = cleanEventInput(b);
    if (cleaned.error) return err(res, 400, cleaned.error);
    const colourField = parseColourField(b);
    if (colourField.error) return err(res, 400, colourField.error);
    const dayOrderField = parseDayOrderField(b);
    if (dayOrderField.error) return err(res, 400, dayOrderField.error);
    const colour = colourField.sent ? colourField.colour : 'grey';
    const ev = await withCalendar(async () => {
      const doc = await readCalendarDoc();
      let nid = id(8);
      while (doc.events.some(e => e.id === nid)) nid = id(8);
      const stamp = now();
      const created = { id: nid, ...cleaned, colour, createdAt: stamp, updatedAt: stamp };
      if (dayOrderField.sent && dayOrderField.dayOrder != null) created.dayOrder = dayOrderField.dayOrder;
      doc.events.push(created);
      await writeCalendarDoc(doc);
      return created;
    });
    return send(res, 201, publicEvent(ev));
  }
  if (eid && m === 'GET') {
    const ev = (await readCalendarDoc()).events.find(e => e.id === eid);
    if (!ev) return err(res, 404, 'No event with that id.');
    return send(res, 200, publicEvent(ev));
  }
  if (eid && m === 'PATCH') {
    const b = await readJSON(req);
    const colourField = parseColourField(b);
    if (colourField.error) return err(res, 400, colourField.error);
    const dayOrderField = parseDayOrderField(b);
    if (dayOrderField.error) return err(res, 400, dayOrderField.error);
    const result = await withCalendar(async () => {
      const doc = await readCalendarDoc();
      const i = doc.events.findIndex(e => e.id === eid);
      if (i < 0) return { status: 404, error: 'No event with that id.' };
      const existing = doc.events[i];
      const cleaned = cleanEventInput({
        title: b.title != null ? b.title : existing.title,
        allDay: b.allDay != null ? b.allDay : existing.allDay,
        start: b.start != null ? b.start : existing.start,
        end: b.end !== undefined ? b.end : existing.end,
        notes: b.notes != null ? b.notes : existing.notes
      });
      if (cleaned.error) return { status: 400, error: cleaned.error };
      const colour = colourField.sent ? colourField.colour : (normalColour(existing.colour) || 'grey');
      const next = withDayOrder({ ...existing, ...cleaned, colour, id: existing.id, createdAt: existing.createdAt, updatedAt: now() });
      if (dayOrderField.sent) {
        if (dayOrderField.dayOrder == null) delete next.dayOrder;
        else next.dayOrder = dayOrderField.dayOrder;
      }
      doc.events[i] = next;
      await writeCalendarDoc(doc);
      return { event: doc.events[i] };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, publicEvent(result.event));
  }
  if (eid && m === 'DELETE') {
    const result = await withCalendar(async () => {
      const doc = await readCalendarDoc();
      const i = doc.events.findIndex(e => e.id === eid);
      if (i < 0) return { status: 404, error: 'No event with that id.' };
      doc.events.splice(i, 1);
      await writeCalendarDoc(doc);
      return { ok: true };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, { ok: true });
  }
  return err(res, 405, 'Method not allowed');
}

// Staff quotes. Stored in DATA_DIR/quotes.json as { quotes }. Prices are integer cents.
// A blank quantity is stored as null and counted as 1. Totals are calculated on read
// (subtotal ex GST, GST 10% rounded to the nearest cent, total inc GST). Studio login only.
const quoteMathReady = import(pathToFileURL(path.join(__dirname, 'public/assets/quote-math.mjs')).href);
let quoteChain = Promise.resolve();
function withQuotes(fn) {
  const run = quoteChain.then(fn, fn);
  quoteChain = run.then(() => {}, () => {});
  return run;
}
async function readQuotesDoc() {
  const math = await quoteMathReady;
  let raw;
  try { raw = await fsp.readFile(quotePath(), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { quotes: [] }; throw e; }
  let data;
  try { data = JSON.parse(raw); }
  catch { throw Object.assign(new Error('Quote data could not be read'), { code: 500 }); }
  const list = data && Array.isArray(data.quotes) ? data.quotes : null;
  if (!list) throw Object.assign(new Error('Quote data could not be read'), { code: 500 });
  const quotes = [];
  for (const q of list) {
    if (!q || typeof q.id !== 'string' || !/^[a-f0-9]{16}$/.test(q.id)) continue;
    const client = String(q.client || '').trim().slice(0, 160);
    if (!client) continue;
    if (!validDate(String(q.date || ''))) continue;
    if (!math.QUOTE_VALIDITY.includes(q.validity)) continue;
    if (!Array.isArray(q.lines)) continue;
    const lines = [];
    let ok = true;
    for (let i = 0; i < math.QUOTE_LINES; i++) {
      const src = q.lines[i] && typeof q.lines[i] === 'object' ? q.lines[i] : {};
      const description = String(src.description || '').trim().slice(0, 300);
      let qty = null;
      if (src.qty != null && String(src.qty).trim() !== '') {
        const milli = math.qtyToMilli(src.qty);
        if (milli == null) { ok = false; break; }
        qty = math.milliToQty(milli);
      }
      let price = null;
      if (src.price != null && src.price !== '') {
        if (!Number.isInteger(src.price) || src.price < 0 || src.price > 999999999) { ok = false; break; }
        price = src.price;
      }
      lines.push({ description, qty, price });
    }
    if (!ok || lines.length !== math.QUOTE_LINES) continue;
    const jobId = typeof q.jobId === 'string' && /^[a-f0-9]{12}$/.test(q.jobId) ? q.jobId : '';
    quotes.push({
      id: q.id,
      token: validQuoteToken(q.token),
      client,
      contactName: String(q.contactName || '').trim().slice(0, 160),
      date: String(q.date),
      description: String(q.description || '').trim().slice(0, 4000),
      validity: q.validity,
      lines,
      responses: cleanQuoteResponses(q.responses),
      ...(jobId ? { jobId } : {}),
      notes: String(q.notes || '').trim().slice(0, 4000),
      terms: String(q.terms || '').trim().slice(0, 4000),
      version: Number.isInteger(q.version) && q.version > 0 && q.version < 100 ? q.version : 1,
      revisions: Array.isArray(q.revisions) ? q.revisions.slice(-12) : [],
      createdAt: typeof q.createdAt === 'string' ? q.createdAt : now(),
      updatedAt: typeof q.updatedAt === 'string' ? q.updatedAt : now()
    });
  }
  return { quotes };
}
async function writeQuotesDoc(doc) {
  const tmp = quotePath() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ quotes: doc.quotes }, null, 2));
  await fsp.rename(tmp, quotePath());
}
async function cleanQuote(b) {
  const math = await quoteMathReady;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'That quote isn’t valid.' };
  const client = String(b.client ?? '').trim().slice(0, 160);
  if (!client) return { error: 'Add a client.' };
  const contactName = String(b.contactName ?? '').trim().slice(0, 160);
  const description = String(b.description ?? '').trim().slice(0, 4000);
  const date = String(b.date ?? '').trim();
  if (!validDate(date)) return { error: 'That date isn’t valid.' };
  const validity = String(b.validity ?? '').trim();
  if (!math.QUOTE_VALIDITY.includes(validity)) return { error: 'Pick a quote validation: 7 days, 30 days or 6 months.' };
  if (b.lines != null && !Array.isArray(b.lines)) return { error: 'Lines must be a list.' };
  const incoming = Array.isArray(b.lines) ? b.lines : [];
  if (incoming.length > math.QUOTE_LINES) return { error: 'A quote has 20 lines.' };
  const lines = [];
  for (let i = 0; i < math.QUOTE_LINES; i++) {
    const src = incoming[i] && typeof incoming[i] === 'object' && !Array.isArray(incoming[i]) ? incoming[i] : {};
    const lineDescription = String(src.description ?? '').trim().slice(0, 300);
    const milli = math.qtyToMilli(src.qty);
    if (milli === undefined) return { error: `Line ${i + 1} quantity isn’t valid.` };
    const price = math.priceToCents(src.price);
    if (price === undefined) return { error: `Line ${i + 1} price isn’t valid.` };
    lines.push({ description: lineDescription, qty: math.milliToQty(milli), price });
  }
  const notes = String(b.notes ?? '').trim().slice(0, 4000);
  const terms = String(b.terms ?? '').trim().slice(0, 4000);
  return { client, contactName, date, description, validity, lines, notes, terms };
}
function publicQuote(q, math) {
  const lines = q.lines.map(line => ({
    description: line.description || '',
    qty: line.qty || '',
    price: line.price == null ? '' : math.centsToInput(line.price)
  }));
  const totals = math.quoteTotals(lines);
  return {
    id: q.id,
    client: q.client,
    contactName: q.contactName || '',
    date: q.date,
    description: q.description || '',
    validity: q.validity,
    lines: lines.map((line, i) => ({ ...line, amount: totals.amounts[i] })),
    subtotal: totals.subtotal,
    gst: totals.gst,
    total: totals.total,
    notes: q.notes || '',
    terms: q.terms || '',
    version: q.version || 1,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt
  };
}
function validQuoteToken(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{20,80}$/.test(v) ? v : '';
}
function cleanQuoteResponses(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list) {
    if (!r || (r.type !== 'accept' && r.type !== 'changes')) continue;
    const name = String(r.name || '').trim().slice(0, 120);
    if (!name) continue;
    const rid = typeof r.id === 'string' && /^[a-f0-9]{12}$/.test(r.id) ? r.id : id(6);
    out.push({ id: rid, type: r.type, name, note: String(r.note || '').trim().slice(0, 10000), at: typeof r.at === 'string' ? r.at : now() });
  }
  return out.slice(-40);
}
function quoteStatus(q) {
  const list = q.responses || [];
  if (list.some(r => r.type === 'accept')) return 'accepted';
  if (list.some(r => r.type === 'changes')) return 'changes';
  return 'open';
}
function publicResponses(q) {
  return (q.responses || []).map(r => ({ type: r.type, name: r.name, note: r.note || '', at: r.at }));
}
function clientQuote(q, math) {
  const pub = publicQuote(q, math);
  return {
    client: pub.client,
    contactName: pub.contactName,
    date: pub.date,
    description: pub.description,
    validity: pub.validity,
    lines: pub.lines.filter(line => String(line.description || '').trim() || String(line.qty || '').trim() || String(line.price || '').trim()),
    subtotal: pub.subtotal,
    gst: pub.gst,
    total: pub.total,
    status: quoteStatus(q),
    responses: publicResponses(q)
  };
}
async function studioQuote(req, q, math) {
  const pub = publicQuote(q, math);
  const job = q.jobId ? await loadJob(q.jobId) : null;
  return {
    ...pub,
    status: quoteStatus(q),
    responses: publicResponses(q),
    clientUrl: `${origin(req)}${base()}/quote/${q.id}?k=${encodeURIComponent(q.token)}`,
    ...(q.jobId ? { jobId: q.jobId } : {}),
    ...(job && job.jobNumber ? { jobNumber: job.jobNumber } : {})
  };
}
function quoteSummary(full) {
  return {
    id: full.id,
    client: full.client,
    contactName: full.contactName,
    date: full.date,
    validity: full.validity,
    description: full.description.slice(0, 180),
    status: full.status,
    subtotal: full.subtotal,
    gst: full.gst,
    total: full.total,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
    ...(full.jobId ? { jobId: full.jobId } : {}),
    ...(full.jobNumber ? { jobNumber: full.jobNumber } : {})
  };
}
async function repairQuoteSecrets(doc) {
  let dirty = false;
  for (const q of doc.quotes) {
    if (!q.token) { q.token = token(); dirty = true; }
    if (!Array.isArray(q.responses)) { q.responses = []; dirty = true; }
  }
  if (dirty) await writeQuotesDoc(doc);
  return doc;
}
async function loadQuotes() {
  return withQuotes(async () => repairQuoteSecrets(await readQuotesDoc()));
}
async function handleQuotes(req, res, p, m) {
  const math = await quoteMathReady;
  const r = p.match(/^\/api\/quotes(?:\/([a-f0-9]{16}))?$/);
  if (!r) return err(res, 404, 'Not found');
  const qid = r[1] || '';
  if (!qid && m === 'GET') {
    const doc = await loadQuotes();
    const quotes = await Promise.all(doc.quotes.map(async q => quoteSummary(await studioQuote(req, q, math))));
    quotes.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(b.id).localeCompare(String(a.id)));
    return send(res, 200, { quotes });
  }
  if (!qid && m === 'POST') {
    const b = await readJSON(req);
    const cleaned = await cleanQuote(b);
    if (cleaned.error) return err(res, 400, cleaned.error);
    const created = await withQuotes(async () => {
      const doc = await readQuotesDoc();
      let nid = id(8);
      while (doc.quotes.some(q => q.id === nid)) nid = id(8);
      const stamp = now();
      const quote = { id: nid, token: token(), responses: [], version: 1, revisions: [], ...cleaned, createdAt: stamp, updatedAt: stamp };
      doc.quotes.push(quote);
      await writeQuotesDoc(doc);
      return quote;
    });
    return send(res, 201, await studioQuote(req, created, math));
  }
  if (qid && m === 'GET') {
    const quote = (await loadQuotes()).quotes.find(q => q.id === qid);
    if (!quote) return err(res, 404, 'No quote with that id.');
    return send(res, 200, await studioQuote(req, quote, math));
  }
  if (qid && m === 'PUT') {
    const b = await readJSON(req);
    const cleaned = await cleanQuote(b);
    if (cleaned.error) return err(res, 400, cleaned.error);
    const result = await withQuotes(async () => {
      const doc = await readQuotesDoc();
      const i = doc.quotes.findIndex(q => q.id === qid);
      if (i < 0) return { status: 404, error: 'No quote with that id.' };
      const prev = doc.quotes[i];
      const next = { ...prev, ...cleaned, id: prev.id, token: prev.token, responses: prev.responses || [], createdAt: prev.createdAt, updatedAt: now() };
      if (prev.jobId) next.jobId = prev.jobId;
      const changed = JSON.stringify(prev.lines) !== JSON.stringify(cleaned.lines)
        || prev.description !== cleaned.description
        || (prev.notes || '') !== cleaned.notes
        || (prev.terms || '') !== cleaned.terms;
      const altered = (prev.responses || []).some(r => r.type === 'changes');
      if (changed && altered) {
        next.version = (prev.version || 1) + 1;
        next.revisions = [...(prev.revisions || []), {
          version: prev.version || 1,
          lines: prev.lines,
          description: prev.description,
          notes: prev.notes || '',
          terms: prev.terms || '',
          at: now()
        }].slice(-12);
      } else {
        next.version = prev.version || 1;
        next.revisions = prev.revisions || [];
      }
      doc.quotes[i] = next;
      await writeQuotesDoc(doc);
      return { quote: next };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, await studioQuote(req, result.quote, math));
  }
  if (qid && m === 'DELETE') {
    const result = await withQuotes(async () => {
      const doc = await readQuotesDoc();
      const i = doc.quotes.findIndex(q => q.id === qid);
      if (i < 0) return { status: 404, error: 'No quote with that id.' };
      doc.quotes.splice(i, 1);
      await writeQuotesDoc(doc);
      return { ok: true };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, { ok: true });
  }
  return err(res, 405, 'Method not allowed');
}

// Quote Client → job Client (clientName, the jobs-list Client column).
// Quote Contact → job Contact (clientCompany, the line under Client).
// The job number stays blank. Staff add it themselves. Description is the quote’s
// job description only — no generated number in the title.
function quoteJobFields(quote) {
  const clientName = String(quote.client || '').trim().slice(0, 120);
  const clientCompany = String(quote.contactName || '').trim().slice(0, 120);
  return { clientName, clientCompany, description: String(quote.description || '').trim().slice(0, 2000) };
}
// One job per quote. A previous attempt that saved the job but not the quote is reused.
async function createJobFromQuote(quote) {
  if (quote.jobId) {
    const linked = await loadJob(quote.jobId);
    if (linked) {
      if (linked.phase === 'quoting') {
        linked.phase = 'proofs';
        linked.quoteState = 'accepted';
        await saveJob(linked);
      }
      return linked;
    }
  }
  const jobs = await allJobs();
  const existing = jobs.find(j => j.quoteId === quote.id);
  if (existing) return existing;
  const fields = quoteJobFields(quote);
  if (!fields.clientName) throw httpError(400, 'Add a client.');
  let jid = id(6);
  while (jobs.some(j => j.id === jid)) jid = id(6);
  const job = {
    id: jid,
    token: token(),
    jobNumber: '',
    description: fields.description,
    clientName: fields.clientName,
    clientCompany: fields.clientCompany,
    clientEmail: '',
    clientPhone: '',
    quoteId: quote.id,
    access: 'private',
    production: 'awaiting_approval',
    createdAt: now(),
    versions: []
  };
  await fsp.mkdir(path.join(filesDir(), job.id), { recursive: true });
  await saveJob(job);
  return job;
}
// Staff "Save quote & open job". An existing job is opened as it is.
// A quote with no job is linked through the same create path as a client accept.
async function openQuoteJob(req, res, qid) {
  const quote = (await loadQuotes()).quotes.find(q => q.id === qid);
  if (!quote) return err(res, 404, 'No quote with that id.');
  let job = quote.jobId ? await loadJob(quote.jobId) : null;
  if (!job) {
    try {
      job = await createJobFromQuote({ ...quote, jobId: '' });
    } catch (e) {
      if (e && e.code) return err(res, e.code, e.message);
      throw e;
    }
  }
  if (quote.jobId !== job.id) {
    const linked = await withQuotes(async () => {
      const doc = await readQuotesDoc();
      const row = doc.quotes.find(q => q.id === qid);
      if (!row) return null;
      row.jobId = job.id;
      await writeQuotesDoc(doc);
      return row;
    });
    if (!linked) return err(res, 404, 'No quote with that id.');
  }
  return send(res, 200, studioJob(req, job));
}

function addValidity(date, validity) {
  const [y, m, d] = String(date || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (validity === '7 days') dt.setUTCDate(dt.getUTCDate() + 7);
  else if (validity === '6 months') dt.setUTCMonth(dt.getUTCMonth() + 6);
  else dt.setUTCDate(dt.getUTCDate() + 30);
  return dt.toISOString().slice(0, 10);
}
async function quoteSheet(quote, math) {
  const pub = publicQuote(quote, math);
  const job = quote.jobId ? await loadJob(quote.jobId) : null;
  const jobNumber = job && job.jobNumber ? job.jobNumber : '';
  return {
    ...pub,
    jobNumber,
    clientEmail: (job && job.clientEmail) || '',
    quoteNo: `Q-${jobNumber || String(quote.id).slice(0, 6).toUpperCase()}-V${quote.version || 1}`,
    validUntil: addValidity(quote.date, quote.validity)
  };
}
async function clientQuotePayload(quote, math) {
  const view = clientQuote(quote, math);
  if (activeBrand() !== 'fx') return view;
  const sheet = await quoteSheet(quote, math);
  return { ...view, jobNumber: sheet.jobNumber, clientEmail: sheet.clientEmail, quoteNo: sheet.quoteNo, validUntil: sheet.validUntil };
}
async function sendQuotePdf(req, res, qid, k, studio) {
  const math = await quoteMathReady;
  const quote = (await loadQuotes()).quotes.find(q => q.id === qid);
  if (!quote) return err(res, 404, 'No quote with that id.');
  if (!studio && k !== quote.token) return err(res, 403, 'This quote is private — please use the secure link YBI sent you.');
  const pub = await quoteSheet(quote, math);
  const pdf = await buildQuotePdf(pub, publicBrand());
  const fname = `${activeBrand() === 'fx' ? 'YBI-FX' : 'YBI'}-quote-${safeName(quote.client)}.pdf`;
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${fname}"`, 'Content-Length': pdf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  return req.method === 'HEAD' ? res.end() : res.end(pdf);
}

async function handlePublicQuote(req, res, qid, action, m, k) {
  if (tooManyMisses(req)) return err(res, 429, 'Too many attempts — please try again later.');
  const math = await quoteMathReady;
  const doc = await loadQuotes();
  const quote = doc.quotes.find(q => q.id === qid);
  if (!quote) { miss(req); return err(res, 404, 'We couldn’t find that quote.'); }
  if (k !== quote.token) { miss(req); return err(res, 403, 'This quote is private — please use the secure link YBI sent you.'); }
  if (!action && m === 'GET') return send(res, 200, await clientQuotePayload(quote, math));
  if (action === '/decision' && m === 'POST') {
    const b = await readJSON(req);
    if (!b || !['accept', 'changes'].includes(b.type)) return err(res, 400, 'Bad action');
    const name = String(b.name || '').trim().slice(0, 120);
    const note = String(b.note || '').trim().slice(0, 10000);
    if (!name) return err(res, 400, 'Please add your name.');
    if (b.type === 'changes' && !note) return err(res, 400, 'Please describe the changes.');
    const result = await withQuotes(async () => {
      const fresh = await readQuotesDoc();
      const i = fresh.quotes.findIndex(q => q.id === qid);
      if (i < 0) return { status: 404, error: 'We couldn’t find that quote.' };
      const current = fresh.quotes[i];
      if (k !== current.token) return { status: 403, error: 'This quote is private — please use the secure link YBI sent you.' };
      if (quoteStatus(current) === 'accepted') return { status: 409, error: 'This quote is already confirmed.' };
      let job = null;
      if (b.type === 'accept') {
        job = await createJobFromQuote(current);
        current.jobId = job.id;
      } else if (current.jobId) {
        const linked = await loadJob(current.jobId);
        if (linked && linked.phase === 'quoting') {
          linked.quoteState = 'changes';
          await saveJob(linked);
        }
      }
      const response = { id: id(6), type: b.type, name, note, at: now() };
      current.responses = [...(current.responses || []), response];
      current.updatedAt = response.at;
      await writeQuotesDoc(fresh);
      return { quote: current, response, job };
    });
    if (result.error) return err(res, result.status, result.error);
    await notifyQuote(req, result.quote, result.response, result.job);
    return send(res, 200, await clientQuotePayload(result.quote, math));
  }
  return err(res, 405, 'Method not allowed');
}

const origin = req => PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const numPath = job => `${base()}/${encodeURIComponent(job.jobNumber || job.id)}`;
function reviewUrl(req, job) { return origin(req) + numPath(job); }
function secureUrl(req, job) { return `${origin(req)}${numPath(job)}?k=${job.token}`; }
function publicVersion(job, v, q) {
  const pages = versionPages(v);
  const multi = (v.kind === 'image' || v.kind === 'pdf') && pages.length > 1;
  const base = `${numPath(job)}/file/v${v.n}`;
  return {
    n: v.n, kind: v.kind, originalName: v.originalName, size: v.size, uploadedAt: v.uploadedAt, studioNote: v.studioNote || '',
    url: `${base}${q}`,
    ...(multi ? { downloadAll: `${base}/zip${q}` } : {}),
    files: pages.map((f, i) => ({ name: f.originalName, size: f.size, url: multi ? `${base}/${i + 1}${q}` : `${base}${q}` })),
    feedback: (v.feedback || []).filter(f => f.type !== 'reopen').map(f => ({ id: f.id, type: f.type, name: f.name, note: f.note, at: f.at, stickies: (f.stickies || []).map(s => ({ n: s.n, page: s.page, x: s.x, y: s.y, text: s.text })), attachments: (f.attachments || []).map(a => ({ name: a.originalName, size: a.size, url: `${numPath(job)}/file/a${a.id}${q}` })) }))
  };
}
function publicJob(job, k) {
  const q = k ? `?k=${encodeURIComponent(k)}` : '';
  return {
    jobNumber: job.jobNumber, description: job.description, clientName: job.clientName, clientCompany: job.clientCompany,
    status: status(job), createdAt: job.createdAt, quoting: job.phase === 'quoting',
    versions: job.versions.map(v => publicVersion(job, v, q))
  };
}
function studioJob(req, job) {
  const view = publicJob(job, job.token);
  view.versions = view.versions.map((version, i) => {
    const src = job.versions[i];
    const reopened = (src && src.feedback || []).filter(f => f.type === 'reopen').map(f => ({ name: f.name, at: f.at }));
    return reopened.length ? { ...version, reopened } : version;
  });
  return { ...view, id: job.id, token: job.token, access: accessOf(job), secureUrl: secureUrl(req, job), studioUrl: origin(req) + `${base()}/studio/${encodeURIComponent(job.jobNumber || job.id)}`, clientEmail: job.clientEmail, clientPhone: job.clientPhone, reviewUrl: reviewUrl(req, job), unread: !!job.unread, updatedAt: job.updatedAt, seenAt: job.seenAt || null, archivedAt: job.archivedAt || null, production: productionOf(job), phase: job.phase === 'quoting' ? 'quoting' : 'proofs', ...(typeof job.quoteId === 'string' && /^[a-f0-9]{16}$/.test(job.quoteId) ? { quoteId: job.quoteId } : {}), ...(typeof job.surveyId === 'string' && /^[a-f0-9]{16}$/.test(job.surveyId) ? { surveyId: job.surveyId } : {}) };
}

// ---------- notifications ----------
let mailer = null;
function setMailerForTests(next) { mailer = next || null; }
try { if (process.env.SMTP_HOST) { const nm = require('nodemailer'); mailer = nm.createTransport({ host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 587), secure: process.env.SMTP_SECURE === 'true', auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined }); } } catch (e) { console.warn('[mail] nodemailer not installed — run `npm install` to enable email. Falling back to dashboard + log only.'); }

async function deliverStaffMail({ subject, text, replyTo }) {
  if (activeBrand() === 'fx' && !fxEmailsEnabled()) {
    await fsp.appendFile(logPath(), `[mail] FX emails off — not sent: ${subject}\n`).catch(() => {});
    return;
  }
  const { raw, list } = await notifyRecipients();
  const to = list.join(', ');
  if (!mailer) return;
  if (!to) {
    await fsp.appendFile(logPath(), `[mail] skipped — no valid addresses in ${JSON.stringify(raw)}\n`);
    return;
  }
  // fire-and-forget so the client never waits on SMTP
  const from = process.env.SMTP_FROM || process.env.SMTP_USER || (activeBrand() === 'fx' ? `YBI FX Proofs <${process.env.FX_EMAIL || 'fx@ybicreative.com.au'}>` : 'proofs@ybicreative.com.au');
  mailer.sendMail({ from, to, replyTo: replyTo || undefined, subject, text })
    .then(() => fsp.appendFile(logPath(), `[mail] sent to ${to}\n`))
    .catch(e => { console.error('[mail] send failed:', e.message); return fsp.appendFile(logPath(), `[mail] FAILED to ${to}: ${e.message}\n`); });
}

function audMail(cents) {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format((Number(cents) || 0) / 100);
}
// Same recipients and From address as proof alerts (deliverStaffMail → notifyRecipients).
// Accept and request-changes both mail. The client mailto to website@ is only a backup.
async function notifyQuote(req, quote, response, job) {
  const math = await quoteMathReady;
  const pub = publicQuote(quote, math);
  const jobLine = String(quote.description || '').split('\n')[0].trim();
  const label = response.type === 'accept' ? 'CONFIRMED' : 'CHANGES REQUESTED';
  const studioLink = origin(req) + `${base()}/studio/quote/${quote.id}`;
  const proofLink = job ? origin(req) + `${base()}/studio/${encodeURIComponent(job.jobNumber || job.id)}` : '';
  const lines = [
    `${label} — Quote for ${quote.client}`, '',
    `Client: ${quote.client}`,
    `Contact: ${quote.contactName || '(none)'}`,
    `Date: ${quote.date}`,
    `Job: ${quote.description || '(no description)'}`,
    `Total (inc GST): ${audMail(pub.total)}`,
    `By: ${response.name}`,
    `When: ${new Date(response.at).toLocaleString('en-AU', { timeZone: 'Australia/Melbourne' })} (Melbourne)`, '',
    response.note ? `Note:\n${response.note}\n` : '(no note)',
    ...(job ? [`Proof job number: ${job.jobNumber || '(not set — add it in the studio)'}`, `Open job in studio: ${proofLink}`] : []),
    `Open in studio: ${studioLink}`
  ].join('\n');
  await fsp.appendFile(logPath(), `\n==== ${now()} ====\n${lines}\n`);
  const subjectJob = jobLine || quote.client;
  await deliverStaffMail({
    subject: `${activeBrand() === 'fx' ? '[YBI FX Quote]' : '[YBI Quote]'} ${response.type === 'accept' ? 'CONFIRMED' : 'CHANGES'}: ${subjectJob}`,
    text: lines
  });
}

async function notify(req, job, fb, v) {
  const label = fb.type === 'approve' ? 'APPROVED' : 'CHANGES REQUESTED';
  const studioLink = origin(req) + `${base()}/studio/${encodeURIComponent(job.jobNumber)}`;
  const lines = [
    `${label} — Job ${job.jobNumber} (V${v.n})`, '',
    `Client: ${job.clientName}${job.clientCompany ? ' / ' + job.clientCompany : ''}`,
    `Job: ${job.description}`, `By: ${fb.name || '(no name)'}`, `When: ${new Date(fb.at).toLocaleString('en-AU', { timeZone: 'Australia/Melbourne' })} (Melbourne)`, '',
    fb.note ? `Note:\n${fb.note}\n` : '(no general note)',
    (fb.stickies || []).length ? `Notes on the artwork:\n${fb.stickies.map(s => ` ${s.n}. page ${s.page} (${Math.round(s.x * 100)}% across, ${Math.round(s.y * 100)}% down) — ${s.text}`).join('\n')}\n` : '',
    fb.attachments.length ? `Attachments:\n${fb.attachments.map(a => ' - ' + a.originalName + ': ' + origin(req) + `${numPath(job)}/file/a${a.id}?k=${job.token}`).join('\n')}\n` : '',
    `Open in studio: ${studioLink}`
  ].join('\n');
  await fsp.appendFile(logPath(), `\n==== ${now()} ====\n${lines}\n`);
  await deliverStaffMail({ subject: `${activeBrand() === 'fx' ? '[YBI FX Proof]' : '[YBI Proof]'} ${label}: ${job.jobNumber} — ${job.clientName} (V${v.n})`, text: lines, replyTo: job.clientEmail || undefined });
}

// ---------- site surveys (YBI FX only) ----------
// Staff measure-up on a phone. Stored in DATA_DIR/fx/surveys.json with photos under files/surveys.
// YBI /proof never mounts these routes. No client email is sent from here.
const SURVEY_TYPES = { fascia: 'Fascia', pylon: 'Pylon', window: 'Window', wall: 'Wall', vehicle: 'Vehicle', wayfinding: 'Wayfinding', other: 'Other' };
const SURVEY_LIGHTS = { none: 'Not illuminated', front: 'Front lit', halo: 'Halo / back lit', internal: 'Internal', neon: 'Neon', other: 'Other' };
const MAX_SIGNS = 30;
const MAX_SIGN_PHOTOS = 8;
const MAX_SURVEY_PHOTO = 8 * 1024 * 1024;
const surveyPath = () => path.join(dataRoot(), 'surveys.json');
let surveyChain = Promise.resolve();
function withSurveys(fn) {
  const run = surveyChain.then(fn, fn);
  surveyChain = run.then(() => {}, () => {});
  return run;
}
function clipLine(v, n) {
  return String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
}
function clipBlock(v, n) {
  return String(v ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
}
function cleanMm(v, label) {
  if (v == null || String(v).trim() === '') return { value: null };
  const n = Number(String(v).trim().replace(/,/g, '').replace(/\s+/g, '').replace(/mm$/i, ''));
  if (!Number.isFinite(n) || n < 0 || n > 100000) return { error: `${label} needs to be a size in millimetres.` };
  return { value: Math.round(n) };
}
function cleanCoord(v, min, max) {
  if (v == null || v === '') return { value: null };
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return { error: true };
  return { value: Math.round(n * 1e6) / 1e6 };
}
function cleanSurveyHeader(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'That survey isn’t valid.' };
  const client = clipLine(b.client, 160);
  if (!client) return { error: 'Add a client or site name.' };
  const date = String(b.date ?? '').trim();
  if (!validDate(date)) return { error: 'That date isn’t valid.' };
  const lat = cleanCoord(b.lat, -90, 90);
  if (lat.error) return { error: 'That latitude isn’t valid.' };
  const lng = cleanCoord(b.lng, -180, 180);
  if (lng.error) return { error: 'That longitude isn’t valid.' };
  if ((lat.value == null) !== (lng.value == null)) return { error: 'Location needs both latitude and longitude.' };
  return {
    client,
    address: clipLine(b.address, 300),
    lat: lat.value,
    lng: lng.value,
    date,
    surveyor: clipLine(b.surveyor, 120),
    contact: clipLine(b.contact, 160),
    notes: clipBlock(b.notes, 4000)
  };
}
function cleanSign(b, fallbackName) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'That sign isn’t valid.' };
  const type = String(b.type || 'other');
  if (!Object.prototype.hasOwnProperty.call(SURVEY_TYPES, type)) return { error: 'Pick a sign type.' };
  const light = String(b.illumination ?? '');
  if (light && !Object.prototype.hasOwnProperty.call(SURVEY_LIGHTS, light)) return { error: 'Pick an illumination.' };
  let quantity = 1;
  if (b.quantity != null && String(b.quantity).trim() !== '') {
    const n = Number(String(b.quantity).trim());
    if (!Number.isInteger(n) || n < 1 || n > 999) return { error: 'Quantity needs to be a whole number from 1 to 999.' };
    quantity = n;
  }
  const width = cleanMm(b.widthMm, 'Width');
  if (width.error) return { error: width.error };
  const height = cleanMm(b.heightMm, 'Height');
  if (height.error) return { error: height.error };
  const install = cleanMm(b.installHeightMm, 'Install height');
  if (install.error) return { error: install.error };
  const depth = cleanMm(b.depthMm, 'Depth');
  if (depth.error) return { error: depth.error };
  const name = clipLine(b.name, 160) || fallbackName || 'Untitled sign';
  return {
    name,
    location: clipLine(b.location, 500),
    type,
    widthMm: width.value,
    heightMm: height.value,
    installHeightMm: install.value,
    depthMm: depth.value,
    substrate: clipLine(b.substrate, 200),
    access: clipBlock(b.access, 1000),
    illumination: light,
    quantity,
    notes: clipBlock(b.notes, 4000)
  };
}
function unit(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}
function cleanMarkup(raw) {
  if (raw == null) return { value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Those marks aren’t valid.' };
  const src = Array.isArray(raw.items) ? raw.items.slice(0, 80) : [];
  const items = [];
  for (const it of src) {
    if (!it || typeof it !== 'object') continue;
    if (it.type === 'text') {
      const x = unit(it.x), y = unit(it.y);
      const text = clipLine(it.text, 80);
      if (x == null || y == null || !text) continue;
      items.push({ type: 'text', x, y, text });
    } else if (it.type === 'rect') {
      const x = unit(it.x), y = unit(it.y), w = unit(it.w), h = unit(it.h);
      if ([x, y, w, h].some(v => v == null) || w < 0.004 || h < 0.004) continue;
      items.push({ type: 'rect', x, y, w, h });
    } else if (it.type === 'line' || it.type === 'arrow' || it.type === 'dim') {
      const x1 = unit(it.x1), y1 = unit(it.y1), x2 = unit(it.x2), y2 = unit(it.y2);
      if ([x1, y1, x2, y2].some(v => v == null)) continue;
      const item = { type: it.type, x1, y1, x2, y2 };
      if (it.type === 'dim') item.label = clipLine(it.label, 40);
      items.push(item);
    }
  }
  let scale = null;
  if (raw.scale && typeof raw.scale === 'object') {
    const mm = Number(raw.scale.mm);
    const x1 = unit(raw.scale.x1), y1 = unit(raw.scale.y1), x2 = unit(raw.scale.x2), y2 = unit(raw.scale.y2);
    if ([x1, y1, x2, y2].every(v => v != null) && Number.isFinite(mm) && mm > 0 && mm <= 1000000) scale = { x1, y1, x2, y2, mm: Math.round(mm) };
  }
  const value = scale ? { items, scale } : { items };
  if (JSON.stringify(value).length > 100000) return { error: 'Those marks are too large.' };
  return { value: items.length || scale ? value : null };
}
function photoRel(surveyId, signId, photoId, mark) {
  return `surveys/${surveyId}/${signId}/${photoId}${mark ? '-mark' : ''}.jpg`;
}
function surveyAbs(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const root = path.resolve(filesDir());
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}
async function isJpeg(file) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const buf = Buffer.alloc(3);
    const { bytesRead } = await fh.read(buf, 0, 3, 0);
    return bytesRead === 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  } catch { return false; }
  finally { if (fh) await fh.close(); }
}
async function readSurveysDoc() {
  let raw;
  try { raw = await fsp.readFile(surveyPath(), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { surveys: [] }; throw e; }
  let data;
  try { data = JSON.parse(raw); }
  catch { throw Object.assign(new Error('Survey data could not be read'), { code: 500 }); }
  const list = data && Array.isArray(data.surveys) ? data.surveys : null;
  if (!list) throw Object.assign(new Error('Survey data could not be read'), { code: 500 });
  const surveys = [];
  for (const s of list) {
    if (!s || typeof s.id !== 'string' || !/^[a-f0-9]{16}$/.test(s.id)) continue;
    const header = cleanSurveyHeader(s);
    if (header.error) continue;
    const signs = [];
    for (const sign of Array.isArray(s.signs) ? s.signs : []) {
      if (!sign || typeof sign.id !== 'string' || !/^[a-f0-9]{12}$/.test(sign.id)) continue;
      const cleaned = cleanSign(sign, 'Untitled sign');
      if (cleaned.error) continue;
      const photos = [];
      for (const photo of Array.isArray(sign.photos) ? sign.photos : []) {
        if (!photo || typeof photo.id !== 'string' || !/^[a-f0-9]{12}$/.test(photo.id)) continue;
        const stored = photoRel(s.id, sign.id, photo.id, false);
        if (photo.stored !== stored) continue;
        const mark = photoRel(s.id, sign.id, photo.id, true);
        const annotated = photo.annotated === mark ? mark : '';
        const markup = cleanMarkup(photo.markup || null);
        photos.push({
          id: photo.id,
          originalName: clipLine(photo.originalName, 180) || 'photo.jpg',
          stored,
          annotated,
          size: Number.isFinite(photo.size) ? photo.size : 0,
          at: typeof photo.at === 'string' ? photo.at : now(),
          ...(annotated && photo.markedAt ? { markedAt: String(photo.markedAt) } : {}),
          ...(markup.value ? { markup: markup.value } : {})
        });
      }
      signs.push({ id: sign.id, ...cleaned, photos });
    }
    const jobId = typeof s.jobId === 'string' && /^[a-f0-9]{12}$/.test(s.jobId) ? s.jobId : '';
    const quoteId = typeof s.quoteId === 'string' && /^[a-f0-9]{16}$/.test(s.quoteId) ? s.quoteId : '';
    surveys.push({
      id: s.id,
      ...header,
      signs,
      ...(jobId ? { jobId } : {}),
      ...(quoteId ? { quoteId } : {}),
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : now(),
      updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : now()
    });
  }
  return { surveys };
}
async function writeSurveysDoc(doc) {
  const tmp = surveyPath() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ surveys: doc.surveys }, null, 2));
  await fsp.rename(tmp, surveyPath());
}
async function loadSurveys() {
  return withSurveys(() => readSurveysDoc());
}
function signLine(sign) {
  const type = SURVEY_TYPES[sign.type] || 'Sign';
  const size = sign.widthMm || sign.heightMm ? `${sign.widthMm || '—'} x ${sign.heightMm || '—'} mm` : '';
  const light = sign.illumination ? SURVEY_LIGHTS[sign.illumination] : '';
  return [sign.name, type, size, sign.location, light].filter(Boolean).join(' · ').slice(0, 300);
}
function surveyJobDescription(survey) {
  const signs = survey.signs.map(s => s.name).filter(Boolean);
  return [
    survey.address ? `Site: ${survey.address}` : '',
    survey.notes ? survey.notes.replace(/\s+/g, ' ').trim() : '',
    signs.length ? `Signs: ${signs.join(', ')}` : ''
  ].filter(Boolean).join(' · ').slice(0, 2000);
}
function surveyQuoteNotes(survey) {
  const extra = survey.signs.map(s => {
    const bits = [];
    if (s.installHeightMm) bits.push(`install height ${s.installHeightMm} mm`);
    if (s.depthMm) bits.push(`depth ${s.depthMm} mm`);
    if (s.substrate) bits.push(s.substrate);
    if (s.access) bits.push(s.access.replace(/\s+/g, ' ').trim());
    if (s.notes) bits.push(s.notes.replace(/\s+/g, ' ').trim());
    return bits.length ? `${s.name}: ${bits.join('; ')}` : '';
  }).filter(Boolean);
  const more = survey.signs.length > 20 ? [`This survey has ${survey.signs.length} signs. The quote lists the first 20.`] : [];
  return [...more, ...extra].join('\n').slice(0, 4000);
}
function gpsText(lat, lng) {
  if (lat == null || lng == null) return '';
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)} ${ns}, ${Math.abs(lng).toFixed(5)} ${ew}`;
}
async function presentSurvey(req, survey, summary) {
  let job = null;
  if (survey.jobId) job = await loadJob(survey.jobId);
  const photoCount = survey.signs.reduce((n, s) => n + s.photos.length, 0);
  const quoteId = (job && typeof job.quoteId === 'string' && /^[a-f0-9]{16}$/.test(job.quoteId) && job.quoteId) || survey.quoteId || '';
  const view = {
    id: survey.id,
    client: survey.client,
    address: survey.address || '',
    lat: survey.lat,
    lng: survey.lng,
    date: survey.date,
    surveyor: survey.surveyor || '',
    contact: survey.contact || '',
    notes: survey.notes || '',
    signCount: survey.signs.length,
    photoCount,
    signNames: survey.signs.map(s => s.name).filter(Boolean),
    createdAt: survey.createdAt,
    updatedAt: survey.updatedAt,
    ...(survey.jobId ? { jobId: survey.jobId, jobMissing: !job } : {}),
    ...(job && job.jobNumber ? { jobNumber: job.jobNumber } : {}),
    ...(quoteId ? { quoteId } : {})
  };
  if (summary) return view;
  view.signs = survey.signs.map(sign => ({
    id: sign.id,
    name: sign.name,
    location: sign.location || '',
    type: sign.type,
    widthMm: sign.widthMm,
    heightMm: sign.heightMm,
    installHeightMm: sign.installHeightMm,
    depthMm: sign.depthMm,
    substrate: sign.substrate || '',
    access: sign.access || '',
    illumination: sign.illumination || '',
    quantity: sign.quantity || 1,
    notes: sign.notes || '',
    photos: sign.photos.map(photo => {
      const url = `${base()}/api/surveys/${survey.id}/signs/${sign.id}/photos/${photo.id}`;
      return {
        id: photo.id,
        originalName: photo.originalName,
        size: photo.size || 0,
        at: photo.at,
        ...(photo.markup ? { markup: photo.markup } : {}),
        url,
        ...(photo.annotated ? { annotatedUrl: `${url}?mark=1`, markedAt: photo.markedAt || photo.at } : {})
      };
    })
  }));
  return view;
}
async function resolveSurveyJob(b) {
  const hasId = b && Object.prototype.hasOwnProperty.call(b, 'jobId');
  const hasNum = b && Object.prototype.hasOwnProperty.call(b, 'jobNumber');
  if (!hasId && !hasNum) return { keep: true };
  const jid = String((hasId ? b.jobId : '') ?? '').trim();
  const num = String((hasNum ? b.jobNumber : '') ?? '').trim();
  if (!jid && !num) return { jobId: '', quoteId: '' };
  let job = null;
  if (/^[a-f0-9]{12}$/.test(jid)) job = await loadJob(jid);
  if (!job && num) job = await jobByNumber(num);
  if (!job) return { error: 'No job with that number.' };
  const quoteId = typeof job.quoteId === 'string' && /^[a-f0-9]{16}$/.test(job.quoteId) ? job.quoteId : '';
  return { jobId: job.id, quoteId };
}
async function syncJobSurvey(survey, prevJobId) {
  if (prevJobId && prevJobId !== survey.jobId) {
    const prev = await loadJob(prevJobId);
    if (prev && prev.surveyId === survey.id) {
      delete prev.surveyId;
      await saveJob(prev);
    }
  }
  if (!survey.jobId) return;
  const job = await loadJob(survey.jobId);
  if (job && job.surveyId !== survey.id) {
    job.surveyId = survey.id;
    await saveJob(job);
  }
}
function findSign(doc, surveyId, signId) {
  const survey = doc.surveys.find(s => s.id === surveyId);
  const sign = survey && survey.signs.find(s => s.id === signId);
  return { survey, sign };
}
async function handleSurveys(req, res, p, m, u) {
  let r;
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/signs\/([a-f0-9]{12})\/photos\/([a-f0-9]{12})\/mark$/))) return surveyPhotoMark(req, res, m, r[1], r[2], r[3]);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/signs\/([a-f0-9]{12})\/photos\/([a-f0-9]{12})$/))) return surveyPhotoOne(req, res, m, r[1], r[2], r[3], u);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/signs\/([a-f0-9]{12})\/photos$/))) return surveyPhotoCreate(req, res, m, r[1], r[2], u);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/signs\/([a-f0-9]{12})$/))) return surveySignOne(req, res, m, r[1], r[2]);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/signs$/))) return surveySignCreate(req, res, m, r[1]);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/pdf$/))) return surveyPdf(req, res, m, r[1]);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})\/(quote|job)$/))) return surveySpawn(req, res, m, r[1], r[2]);
  if ((r = p.match(/^\/api\/surveys\/([a-f0-9]{16})$/))) return surveyOne(req, res, m, r[1]);
  if (p === '/api/surveys') return surveyCollection(req, res, m);
  return err(res, 404, 'Not found');
}
async function surveyCollection(req, res, m) {
  if (m === 'GET') {
    const doc = await loadSurveys();
    const surveys = await Promise.all(doc.surveys.map(s => presentSurvey(req, s, true)));
    surveys.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(b.id).localeCompare(String(a.id)));
    return send(res, 200, { surveys });
  }
  if (m === 'POST') {
    const b = await readJSON(req);
    const header = cleanSurveyHeader(b);
    if (header.error) return err(res, 400, header.error);
    const link = await resolveSurveyJob(b);
    if (link.error) return err(res, 400, link.error);
    const created = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      let sid = id(8);
      while (doc.surveys.some(s => s.id === sid)) sid = id(8);
      const stamp = now();
      const survey = { id: sid, ...header, signs: [], ...(link.keep ? {} : { ...(link.jobId ? { jobId: link.jobId } : {}), ...(link.quoteId ? { quoteId: link.quoteId } : {}) }), createdAt: stamp, updatedAt: stamp };
      if (!link.keep && !link.jobId) { delete survey.jobId; delete survey.quoteId; }
      doc.surveys.push(survey);
      await writeSurveysDoc(doc);
      return survey;
    });
    if (!link.keep) await syncJobSurvey(created, '');
    return send(res, 201, await presentSurvey(req, created));
  }
  return err(res, 405, 'Method not allowed');
}
async function surveyOne(req, res, m, sid) {
  if (m === 'GET') {
    const survey = (await loadSurveys()).surveys.find(s => s.id === sid);
    if (!survey) return err(res, 404, 'No survey with that id.');
    return send(res, 200, await presentSurvey(req, survey));
  }
  if (m === 'PUT') {
    const b = await readJSON(req);
    const header = cleanSurveyHeader(b);
    if (header.error) return err(res, 400, header.error);
    const link = await resolveSurveyJob(b);
    if (link.error) return err(res, 400, link.error);
    let prevJobId = '';
    const result = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      const i = doc.surveys.findIndex(s => s.id === sid);
      if (i < 0) return { status: 404, error: 'No survey with that id.' };
      const prev = doc.surveys[i];
      prevJobId = prev.jobId || '';
      const next = { ...prev, ...header, id: prev.id, signs: prev.signs, createdAt: prev.createdAt, updatedAt: now() };
      if (link.keep) {
        if (prev.jobId) next.jobId = prev.jobId;
        if (prev.quoteId) next.quoteId = prev.quoteId;
      } else if (link.jobId) {
        next.jobId = link.jobId;
        if (link.quoteId) next.quoteId = link.quoteId;
        else delete next.quoteId;
      } else {
        delete next.jobId;
        delete next.quoteId;
      }
      if (Array.isArray(b.signs)) {
        if (b.signs.length > MAX_SIGNS) return { status: 400, error: `A survey can hold ${MAX_SIGNS} signs.` };
        for (const incoming of b.signs) {
          const signId = incoming && incoming.id;
          const sign = next.signs.find(s => s.id === signId);
          if (!sign) return { status: 409, error: 'That sign is no longer on this survey. Reload the page.' };
          const cleaned = cleanSign(incoming, sign.name);
          if (cleaned.error) return { status: 400, error: cleaned.error };
          Object.assign(sign, cleaned, { id: sign.id, photos: sign.photos });
        }
      }
      doc.surveys[i] = next;
      await writeSurveysDoc(doc);
      return { survey: next };
    });
    if (result.error) return err(res, result.status, result.error);
    if (!link.keep) await syncJobSurvey(result.survey, prevJobId);
    return send(res, 200, await presentSurvey(req, result.survey));
  }
  if (m === 'DELETE') {
    const result = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      const i = doc.surveys.findIndex(s => s.id === sid);
      if (i < 0) return { status: 404, error: 'No survey with that id.' };
      const row = doc.surveys[i];
      doc.surveys.splice(i, 1);
      await writeSurveysDoc(doc);
      if (row.jobId) {
        const job = await loadJob(row.jobId);
        if (job && job.surveyId === row.id) {
          delete job.surveyId;
          await saveJob(job);
        }
      }
      await fsp.rm(path.join(filesDir(), 'surveys', sid), { recursive: true, force: true }).catch(() => {});
      return { ok: true };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, { ok: true });
  }
  return err(res, 405, 'Method not allowed');
}
async function surveySignCreate(req, res, m, sid) {
  if (m !== 'POST') return err(res, 405, 'Method not allowed');
  const b = await readJSON(req);
  const result = await withSurveys(async () => {
    const doc = await readSurveysDoc();
    const survey = doc.surveys.find(s => s.id === sid);
    if (!survey) return { status: 404, error: 'No survey with that id.' };
    if (survey.signs.length >= MAX_SIGNS) return { status: 400, error: `A survey can hold ${MAX_SIGNS} signs.` };
    const cleaned = cleanSign(b && Object.keys(b).length ? b : {}, `Sign ${survey.signs.length + 1}`);
    if (cleaned.error) return { status: 400, error: cleaned.error };
    let signId = id(6);
    while (survey.signs.some(s => s.id === signId)) signId = id(6);
    survey.signs.push({ id: signId, ...cleaned, photos: [] });
    survey.updatedAt = now();
    await writeSurveysDoc(doc);
    return { survey };
  });
  if (result.error) return err(res, result.status, result.error);
  return send(res, 201, await presentSurvey(req, result.survey));
}
async function surveySignOne(req, res, m, sid, signId) {
  if (m === 'PUT') {
    const b = await readJSON(req);
    const result = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      const { survey, sign } = findSign(doc, sid, signId);
      if (!survey || !sign) return { status: 404, error: 'No sign with that id.' };
      const cleaned = cleanSign(b, sign.name);
      if (cleaned.error) return { status: 400, error: cleaned.error };
      Object.assign(sign, cleaned, { id: sign.id, photos: sign.photos });
      survey.updatedAt = now();
      await writeSurveysDoc(doc);
      return { survey };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, await presentSurvey(req, result.survey));
  }
  if (m === 'DELETE') {
    const result = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      const { survey, sign } = findSign(doc, sid, signId);
      if (!survey || !sign) return { status: 404, error: 'No sign with that id.' };
      survey.signs = survey.signs.filter(s => s.id !== signId);
      survey.updatedAt = now();
      await writeSurveysDoc(doc);
      await fsp.rm(path.join(filesDir(), 'surveys', sid, signId), { recursive: true, force: true }).catch(() => {});
      return { survey };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, await presentSurvey(req, result.survey));
  }
  return err(res, 405, 'Method not allowed');
}
async function surveyPhotoCreate(req, res, m, sid, signId, u) {
  if (m !== 'POST') return err(res, 405, 'Method not allowed');
  const existing = await loadSurveys();
  const survey = existing.surveys.find(s => s.id === sid);
  const sign = survey && survey.signs.find(s => s.id === signId);
  if (!survey || !sign) return err(res, 404, 'No sign with that id.');
  if (sign.photos.length >= MAX_SIGN_PHOTOS) return err(res, 400, `A sign can hold ${MAX_SIGN_PHOTOS} photos.`);
  const dir = path.join(filesDir(), 'surveys', sid, signId);
  await fsp.mkdir(dir, { recursive: true });
  const pid = id(6);
  const abs = path.join(dir, `${pid}.jpg`);
  let size;
  try { size = await streamToFile(req, abs, MAX_SURVEY_PHOTO); }
  catch (e) {
    await fsp.rm(abs, { force: true });
    if (e && (e.code === 413 || e.code === 400)) return err(res, e.code, e.code === 413 ? 'That photo is too large.' : e.message);
    throw e;
  }
  if (!(await isJpeg(abs))) {
    await fsp.rm(abs, { force: true });
    return err(res, 415, 'Photos need to be JPEG.');
  }
  let originalName = displayName(u.searchParams.get('name') || 'photo.jpg').replace(/\.[^.]+$/, '') || 'photo';
  originalName = `${originalName}.jpg`;
  const photo = { id: pid, originalName, stored: photoRel(sid, signId, pid, false), annotated: '', size, at: now() };
  const result = await withSurveys(async () => {
    const doc = await readSurveysDoc();
    const found = findSign(doc, sid, signId);
    if (!found.survey || !found.sign) return { status: 404, error: 'No sign with that id.' };
    if (found.sign.photos.length >= MAX_SIGN_PHOTOS) return { status: 400, error: `A sign can hold ${MAX_SIGN_PHOTOS} photos.` };
    found.sign.photos.push(photo);
    found.survey.updatedAt = now();
    await writeSurveysDoc(doc);
    return { survey: found.survey };
  });
  if (result.error) {
    await fsp.rm(abs, { force: true });
    return err(res, result.status, result.error);
  }
  return send(res, 201, await presentSurvey(req, result.survey));
}
async function surveyPhotoOne(req, res, m, sid, signId, pid, u) {
  if (m === 'GET' || m === 'HEAD') {
    const survey = (await loadSurveys()).surveys.find(s => s.id === sid);
    const sign = survey && survey.signs.find(s => s.id === signId);
    const photo = sign && sign.photos.find(p => p.id === pid);
    if (!photo) return err(res, 404, 'Not found');
    const marked = u.searchParams.has('mark');
    const rel = marked ? photo.annotated : photo.stored;
    if (!rel) return err(res, 404, 'Not found');
    const abs = surveyAbs(rel);
    if (!abs) return err(res, 404, 'Not found');
    const name = String(photo.originalName || 'photo.jpg').replace(/"/g, '');
    return serveFile(req, res, abs, { 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, max-age=86400' });
  }
  if (m === 'PUT') {
    const b = await readJSON(req);
    if (!b || !Object.prototype.hasOwnProperty.call(b, 'markup')) return err(res, 400, 'Those marks aren’t valid.');
    const markup = cleanMarkup(b.markup);
    if (markup.error) return err(res, 400, markup.error);
    const result = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      const found = findSign(doc, sid, signId);
      const photo = found.sign && found.sign.photos.find(p => p.id === pid);
      if (!photo) return { status: 404, error: 'Not found' };
      if (markup.value) photo.markup = markup.value;
      else {
        delete photo.markup;
        if (photo.annotated) {
          const abs = surveyAbs(photo.annotated);
          if (abs) await fsp.rm(abs, { force: true }).catch(() => {});
          photo.annotated = '';
          delete photo.markedAt;
        }
      }
      found.survey.updatedAt = now();
      await writeSurveysDoc(doc);
      return { survey: found.survey };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, await presentSurvey(req, result.survey));
  }
  if (m === 'DELETE') {
    const result = await withSurveys(async () => {
      const doc = await readSurveysDoc();
      const found = findSign(doc, sid, signId);
      const photo = found.sign && found.sign.photos.find(p => p.id === pid);
      if (!photo) return { status: 404, error: 'Not found' };
      found.sign.photos = found.sign.photos.filter(p => p.id !== pid);
      found.survey.updatedAt = now();
      await writeSurveysDoc(doc);
      for (const rel of [photo.stored, photo.annotated]) {
        const abs = rel && surveyAbs(rel);
        if (abs) await fsp.rm(abs, { force: true }).catch(() => {});
      }
      return { survey: found.survey };
    });
    if (result.error) return err(res, result.status, result.error);
    return send(res, 200, await presentSurvey(req, result.survey));
  }
  return err(res, 405, 'Method not allowed');
}
async function surveyPhotoMark(req, res, m, sid, signId, pid) {
  if (m !== 'POST') return err(res, 405, 'Method not allowed');
  const existing = await loadSurveys();
  const photo = (((existing.surveys.find(s => s.id === sid) || {}).signs || []).find(s => s.id === signId) || {}).photos;
  const row = photo && photo.find(p => p.id === pid);
  if (!row) return err(res, 404, 'Not found');
  const abs = surveyAbs(photoRel(sid, signId, pid, true));
  if (!abs) return err(res, 500, 'Could not store that photo.');
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  const tmp = abs + '.part';
  let size;
  try { size = await streamToFile(req, tmp, MAX_SURVEY_PHOTO); }
  catch (e) {
    await fsp.rm(tmp, { force: true });
    if (e && (e.code === 413 || e.code === 400)) return err(res, e.code, e.code === 413 ? 'That photo is too large.' : e.message);
    throw e;
  }
  if (!(await isJpeg(tmp))) {
    await fsp.rm(tmp, { force: true });
    return err(res, 415, 'Photos need to be JPEG.');
  }
  await fsp.rename(tmp, abs);
  const result = await withSurveys(async () => {
    const doc = await readSurveysDoc();
    const found = findSign(doc, sid, signId);
    const current = found.sign && found.sign.photos.find(p => p.id === pid);
    if (!current) return { status: 404, error: 'Not found' };
    current.annotated = photoRel(sid, signId, pid, true);
    current.markedAt = now();
    current.size = current.size;
    void size;
    found.survey.updatedAt = current.markedAt;
    await writeSurveysDoc(doc);
    return { survey: found.survey };
  });
  if (result.error) {
    await fsp.rm(abs, { force: true });
    return err(res, result.status, result.error);
  }
  return send(res, 200, await presentSurvey(req, result.survey));
}
async function surveyPdf(req, res, m, sid) {
  if (m !== 'GET' && m !== 'HEAD') return err(res, 405, 'Method not allowed');
  const survey = (await loadSurveys()).surveys.find(s => s.id === sid);
  if (!survey) return err(res, 404, 'No survey with that id.');
  const job = survey.jobId ? await loadJob(survey.jobId) : null;
  const signs = [];
  for (const sign of survey.signs) {
    const photos = [];
    for (const photo of sign.photos) {
      const prefer = photo.annotated || photo.stored;
      const abs = surveyAbs(prefer);
      if (!abs) continue;
      try {
        const bytes = await fsp.readFile(abs);
        const labels = photo.markup && Array.isArray(photo.markup.items)
          ? photo.markup.items.filter(it => it && it.type === 'dim' && it.label).map(it => String(it.label))
          : [];
        photos.push({ bytes, annotated: !!photo.annotated, labels });
      } catch { /* missing file stays off the report */ }
    }
    signs.push({
      name: sign.name,
      typeLabel: SURVEY_TYPES[sign.type] || 'Sign',
      location: sign.location || '',
      widthMm: sign.widthMm,
      heightMm: sign.heightMm,
      installHeightMm: sign.installHeightMm,
      depthMm: sign.depthMm,
      substrate: sign.substrate || '',
      access: sign.access || '',
      lightLabel: sign.illumination ? (SURVEY_LIGHTS[sign.illumination] || '') : '',
      quantity: sign.quantity || 1,
      notes: sign.notes || '',
      sizeLabel: sign.widthMm || sign.heightMm ? `${sign.widthMm || '—'} x ${sign.heightMm || '—'} mm` : '',
      photos
    });
  }
  const payload = {
    surveyNo: `SV-${survey.id.slice(0, 6).toUpperCase()}`,
    client: survey.client,
    contact: survey.contact || '',
    address: survey.address || '',
    gps: gpsText(survey.lat, survey.lng),
    date: survey.date,
    surveyor: survey.surveyor || '',
    notes: survey.notes || '',
    jobNumber: job && job.jobNumber ? job.jobNumber : '',
    signs
  };
  let pdf;
  try { pdf = await buildSurveyPdf(payload, publicBrand()); }
  catch (e) { console.error('[survey.pdf]', e); return err(res, 500, 'Could not build the survey PDF.'); }
  const fname = `YBI-FX-survey-${safeName(survey.client)}.pdf`;
  const download = uParam(req);
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${fname}"`,
    'Content-Length': pdf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  return m === 'HEAD' ? res.end() : res.end(pdf);
}
function uParam(req) {
  try { return new URL(req.url, 'http://x').searchParams.has('download'); }
  catch { return false; }
}
async function surveySpawn(req, res, m, sid, kind) {
  if (m !== 'POST') return err(res, 405, 'Method not allowed');
  const survey = (await loadSurveys()).surveys.find(s => s.id === sid);
  if (!survey) return err(res, 404, 'No survey with that id.');
  if (survey.jobId) {
    const linked = await loadJob(survey.jobId);
    if (linked) {
      const view = await presentSurvey(req, survey);
      view.job = studioJob(req, linked);
      return send(res, 200, view);
    }
  }
  const b = await readJSON(req);
  const num = String(b.jobNumber || '').trim();
  if (!JOBNUM_RE.test(num) || RESERVED.has(norm(num))) return err(res, 400, 'Job number can only use letters, numbers, - _ or . (max 40), e.g. FX-2201.');
  const dupe = await jobByNumber(num);
  if (dupe) return send(res, 409, { error: `Job ${dupe.jobNumber} already exists — open it and upload a new version instead.`, existing: studioJob(req, dupe) });
  const description = surveyJobDescription(survey);
  const client = survey.client.slice(0, 120);
  const contact = (survey.contact || '').slice(0, 120);
  let job;
  let quoteId = '';
  if (kind === 'quote') {
    const cleaned = await cleanQuote({
      client: survey.client,
      contactName: survey.contact || '',
      date: melbourneDay(new Date()),
      validity: '30 days',
      description: description || `Site survey for ${survey.client}`,
      notes: surveyQuoteNotes(survey),
      terms: 'Valid for the period shown. Prices are in Australian dollars and exclude GST. Artwork proofs start once this quote is approved.',
      lines: (survey.signs.length ? survey.signs : [{ name: 'Site survey', type: 'other', quantity: 1 }]).slice(0, 20).map(sign => ({
        description: signLine(sign),
        qty: String(sign.quantity || 1),
        price: ''
      }))
    });
    if (cleaned.error) return err(res, 400, cleaned.error);
    job = { id: id(6), token: token(), jobNumber: num, description: cleaned.description.slice(0, 2000), clientName: cleaned.client.slice(0, 120), clientCompany: cleaned.contactName.slice(0, 120), clientEmail: '', clientPhone: '', access: 'private', production: 'awaiting_approval', phase: 'quoting', quoteState: 'open', surveyId: survey.id, createdAt: now(), versions: [] };
    const quote = await withQuotes(async () => {
      const doc = await readQuotesDoc();
      let qid = id(8);
      while (doc.quotes.some(q => q.id === qid)) qid = id(8);
      const stamp = now();
      const row = { id: qid, token: token(), responses: [], version: 1, revisions: [], jobId: job.id, ...cleaned, createdAt: stamp, updatedAt: stamp };
      doc.quotes.push(row);
      await writeQuotesDoc(doc);
      return row;
    });
    quoteId = quote.id;
    job.quoteId = quote.id;
  } else {
    job = { id: id(6), token: token(), jobNumber: num, description: description || `Site survey for ${survey.client}`, clientName: client, clientCompany: contact, clientEmail: '', clientPhone: '', access: 'private', production: 'awaiting_approval', surveyId: survey.id, createdAt: now(), versions: [] };
  }
  await fsp.mkdir(path.join(filesDir(), job.id), { recursive: true });
  await saveJob(job);
  const updated = await withSurveys(async () => {
    const doc = await readSurveysDoc();
    const row = doc.surveys.find(s => s.id === sid);
    if (!row) return null;
    row.jobId = job.id;
    if (quoteId) row.quoteId = quoteId;
    row.updatedAt = now();
    await writeSurveysDoc(doc);
    return row;
  });
  const view = await presentSurvey(req, updated || { ...survey, jobId: job.id, ...(quoteId ? { quoteId } : {}) });
  view.job = studioJob(req, job);
  return send(res, 201, view);
}

// ---------- auth ----------
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=').map(decodeURIComponent)).filter(p => p[0]));
const isStudio = req => cookies(req)[studioCookieName()] === studioSession() || req.headers['x-studio-key'] === studioPassword();
const setCookie = () => `${studioCookieName()}=${studioSession()}; Path=${cookiePath()}; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 90}`;
const clearCookie = () => `${studioCookieName()}=; Path=${cookiePath()}; Max-Age=0`;

// ---------- static ----------
// iPhone Safari will not play an MP4 unless the file answers a single byte range.
function videoByteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return { unsatisfiable: true };
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null) {
    if (!Number.isInteger(end) || end <= 0) return { unsatisfiable: true };
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (!Number.isInteger(start) || start < 0) return { unsatisfiable: true };
  else if (end === null || !Number.isInteger(end) || end >= size) end = size - 1;
  if (start >= size || start > end) return { unsatisfiable: true };
  return { start, end };
}
async function serveFile(req, res, file, extra = {}) {
  let st; try { st = await fsp.stat(file); if (!st.isFile()) throw 0; } catch { return err(res, 404, 'Not found'); }
  const type = MIME[extOf(file)] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...extra };
  const range = type.startsWith('video/') ? req.headers.range : '';
  if (range) {
    const part = videoByteRange(range, st.size);
    headers['Accept-Ranges'] = 'bytes';
    if (part.unsatisfiable) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    const { start, end } = part;
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  if (type.startsWith('video/')) headers['Accept-Ranges'] = 'bytes';
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}
const htmlCache = {};
// Link cards always name the public proofs host. PUBLIC_URL is that host in production.
function fxPublicOrigin() {
  return PUBLIC_URL || 'https://proofs.ybicreative.com.au';
}
function fxShareHead() {
  const asset = `${base()}/assets/img`;
  const image = `${fxPublicOrigin()}${asset}/fx-og.png`;
  return `<link rel="icon" href="${asset}/fx-favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="16x16" href="${asset}/fx-icon-16.png"><link rel="icon" type="image/png" sizes="32x32" href="${asset}/fx-icon-32.png"><link rel="icon" type="image/png" sizes="192x192" href="${asset}/fx-icon-192.png"><link rel="icon" type="image/png" sizes="512x512" href="${asset}/fx-icon-512.png"><link rel="apple-touch-icon" sizes="180x180" href="${asset}/fx-icon-180.png"><meta property="og:site_name" content="YBI FX"><meta property="og:title" content="YBI FX"><meta property="og:image" content="${image}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:type" content="image/png"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="YBI FX"><meta name="twitter:image" content="${image}">`;
}
function fxHtml(html) {
  const c = fxContact();
  const ybiFoot = '<span><a href="tel:+61354442127">(03) 5444 2127</a> &nbsp;·&nbsp; <a href="mailto:website@ybicreative.com.au">website@ybicreative.com.au</a> &nbsp;·&nbsp; <a href="https://www.ybicreative.com.au" target="_blank" rel="noopener">ybicreative.com.au</a></span>';
  const fxFoot = `<span>${c.address} &nbsp;·&nbsp; <a href="${phoneHref(c.phone)}">Office ${c.phone}</a> &nbsp;·&nbsp; <a href="${phoneHref(c.direct)}">Direct ${c.direct}</a> &nbsp;·&nbsp; <a href="mailto:${c.email}">${c.email}</a> &nbsp;·&nbsp; <a href="https://www.ybifx.com" target="_blank" rel="noopener">www.ybifx.com</a></span>`;
  const ybiIcons = `<link rel="icon" href="${base()}/assets/img/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="32x32" href="${base()}/assets/img/favicon-32.png"><link rel="apple-touch-icon" href="${base()}/assets/img/favicon-180.png">`;
  return html
    .replaceAll(ybiIcons, fxShareHead())
    .replaceAll(ybiFoot, fxFoot)
    .replace(/<link rel="preload" as="image" href="[^"]*engine-1280\.webp"[^>]*>/, `<link rel="preload" as="image" href="${base()}/assets/img/fx-hero-poster-1920.webp">`)
    .replaceAll('assets/img/logo-white-300.png', 'assets/img/ybifx-logo-white.svg')
    .replaceAll('width="300" height="126" ', '')
    .replace(/<a href="[^"]*\/studio\/calendar">Calendar<\/a>/g, '')
    .replace(/<div class="navdrop" data-tools>[\s\S]*?<\/div><\/div>/, '')
    .replace(/(<a href="[^"]*\/studio">Jobs<\/a>)/, `$1<a href="${base()}/studio/survey">Site survey</a>`)
    .replaceAll('https://www.ybicreative.com.au', 'https://www.ybifx.com')
    .replaceAll('YBI Proofs', 'YBI FX Proofs')
    .replaceAll('Artwork proofs · YBI Creative', 'Artwork proofs · YBI FX Proofs')
    .replaceAll('Artwork proof · YBI Creative', 'Artwork proof · YBI FX Proofs')
    .replaceAll('Quote · YBI Creative', 'Quote · YBI FX Proofs')
    .replaceAll('YBI Creative', 'YBI FX')
    .replaceAll('Brand<br>Engineering', 'Truck Art')
    .replaceAll('Brand Engineering', 'Truck Art')
    .replaceAll('website@ybicreative.com.au', c.email)
    .replaceAll('(03) 5444 2127', c.phone)
    .replaceAll('tel:+61354442127', phoneHref(c.phone))
    .replaceAll('>ybicreative.com.au<', '>ybifx.com<');
}
async function servePage(req, res, name, code = 200) {
  // HTML templates use {{B}} for the mount path, so the app works at /proof (or anywhere)
  let html = (htmlCache[name] ||= (await fsp.readFile(path.join(PUB, name), 'utf8'))).replaceAll('{{B}}', base()).replaceAll('{{BRAND}}', activeBrand());
  if (activeBrand() === 'fx') html = fxHtml(html).replace('data-brand="fx"', `data-brand="fx" data-emails="${fxEmailsEnabled() ? '1' : '0'}"`);
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'same-origin' });
  res.end(html);
}
function notesDownloadName(jobNumber, versionN, original) {
  const job = safeName(jobNumber);
  if (!original) return `YBI-${job}-V${versionN}-notes.pdf`;
  let stem = safeName(original).replace(/\.pdf$/i, '').replace(/-notes$/i, '') || 'proof';
  const prefix = `${job}-V${versionN}-`;
  if (stem.toLowerCase().startsWith(prefix.toLowerCase())) stem = stem.slice(prefix.length) || stem;
  return `YBI-${job}-V${versionN}-${stem}-notes.pdf`;
}
function notesZipName(original) {
  const stem = safeName(displayName(original)).replace(/\.pdf$/i, '').replace(/-notes$/i, '') || 'proof';
  return `${stem}-notes.pdf`;
}
function proofFilePath(job, stored) {
  const root = path.resolve(filesDir(), job.id);
  const filePath = path.resolve(root, stored);
  if (filePath === root || !filePath.startsWith(root + path.sep)) throw Object.assign(new Error('Not found'), { code: 404 });
  return filePath;
}
function sendStreamedPdf(req, res, filePath, appendix, filename) {
  return new Promise((resolve, reject) => {
    fsp.stat(filePath).then(st => {
      const len = st.size + appendix.length;
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': len,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') { res.end(); return resolve(); }
      const rs = fs.createReadStream(filePath);
      const fail = err => { rs.destroy(); reject(err); };
      rs.on('error', fail);
      res.on('error', fail);
      rs.on('end', () => { res.end(appendix); resolve(); });
      rs.pipe(res, { end: false });
    }, reject);
  });
}
function notesLogName(pages, paths) {
  return (pages || []).map((page, i) => {
    let size = '';
    try { if (paths && paths[i]) size = ' ' + fs.statSync(paths[i]).size + 'B'; } catch { /* missing file */ }
    return (page.originalName || 'pdf') + size;
  }).join(', ');
}
async function sendNotesPdf(req, res, jobKey, url) {
  const job = (/^[a-f0-9]{12}$/.test(jobKey) && await loadJob(jobKey)) || await jobByNumber(jobKey);
  if (!job) return err(res, 404, 'No job with that number.');
  const version = job.versions.find(v => v.n === +url.searchParams.get('v'));
  if (!version) return err(res, 404, 'No version on that job.');
  if (version.kind !== 'pdf') return err(res, 404, 'This version is not a PDF.');
  const notes = collectChangeNotes(job, version);
  if (!notes.length) return err(res, 404, 'No client change requests on that version.');
  const pages = versionPages(version);
  let counts;
  let paths;
  try {
    paths = pages.map(f => proofFilePath(job, f.stored));
    counts = [];
    for (const filePath of paths) counts.push(await pageCountOf(filePath));
  } catch (e) {
    console.error('[notes.pdf]', notesLogName(pages, paths), e && e.stack || e);
    return err(res, e.code || 500, e.code === 404 ? 'Not found' : 'Could not add the client notes to this PDF.');
  }
  const buckets = assignNotes(notes, counts);
  const fileQ = url.searchParams.get('file');
  let chosen = buckets.map((list, i) => ({ file: i, notes: list })).filter(f => f.notes.length);
  if (fileQ != null && fileQ !== '') {
    if (!/^[1-9]\d*$/.test(fileQ) || +fileQ > pages.length) return err(res, 404, 'That PDF is not part of this version.');
    chosen = chosen.filter(f => f.file === +fileQ - 1);
    if (!chosen.length) return err(res, 404, 'No client notes on that PDF.');
  }
  if (!chosen.length) return err(res, 404, 'No client notes on that PDF.');
  if (chosen.length === 1) {
    const one = chosen[0];
    let built;
    try { built = await annotateFile(paths[one.file], one.notes); }
    catch (e) { console.error('[notes.pdf]', notesLogName([pages[one.file]], [paths[one.file]]), e && e.stack || e); return err(res, 500, 'Could not add the client notes to this PDF.'); }
    if (built.fallbackFrom) console.error('[notes.pdf] pdf-lib fallback for', pages[one.file].originalName, 'after', built.fallbackFrom);
    const fname = notesDownloadName(job.jobNumber, version.n, pages.length > 1 ? pages[one.file].originalName : '');
    if (built.mode === 'pdf-lib') {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${fname}"`,
        'Content-Length': built.bytes.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      return req.method === 'HEAD' ? res.end() : res.end(built.bytes);
    }
    try { return await sendStreamedPdf(req, res, paths[one.file], built.appendix, fname); }
    catch (e) { console.error('[notes.pdf]', notesLogName([pages[one.file]], [paths[one.file]]), e && e.stack || e); if (!res.headersSent) return err(res, 500, 'Could not add the client notes to this PDF.'); throw e; }
  }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ybi-notes-'));
  try {
    const entries = [];
    for (const f of chosen) {
      const built = await annotateFile(paths[f.file], f.notes);
      if (built.fallbackFrom) console.error('[notes.pdf] pdf-lib fallback for', pages[f.file].originalName, 'after', built.fallbackFrom);
      const filePath = path.join(dir, `part-${f.file}.pdf`);
      if (built.mode === 'pdf-lib') await fsp.writeFile(filePath, built.bytes);
      else {
        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(filePath);
          fs.createReadStream(paths[f.file]).on('error', reject).pipe(ws);
          ws.on('error', reject);
          ws.on('finish', () => fsp.appendFile(filePath, built.appendix).then(resolve, reject));
        });
      }
      entries.push({ name: notesZipName(pages[f.file].originalName), filePath });
    }
    return await sendZip(req, res, `YBI-${safeName(job.jobNumber)}-V${version.n}-notes.zip`, entries);
  } catch (e) {
    console.error('[notes.pdf]', notesLogName(pages, paths), e && e.stack || e);
    if (!res.headersSent) return err(res, 500, 'Could not add the client notes to this PDF.');
    throw e;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

async function reopenProof(req, res, jobKey) {
  const job = (/^[a-f0-9]{12}$/.test(jobKey) && await loadJob(jobKey)) || await jobByNumber(jobKey);
  if (!job) return err(res, 404, 'No job with that number.');
  if (job.phase === 'quoting') return err(res, 409, 'This job is still a quote.');
  const version = job.versions[job.versions.length - 1];
  if (!version) return err(res, 409, 'There is no proof to reopen.');
  const decision = [...(version.feedback || [])].reverse().find(f => f && (f.type === 'approve' || f.type === 'changes') && !f.reopenedAt);
  if (!decision || decision.type !== 'approve') return err(res, 409, 'This version is not approved.');
  const at = now();
  decision.reopenedAt = at;
  decision.reopenedBy = 'Studio';
  version.feedback.push({ id: id(6), type: 'reopen', name: 'Studio', at, note: 'Reopened for changes' });
  applyArchive(job);
  await saveJob(job);
  return send(res, 200, studioJob(req, job));
}

function notesDiagAuthorized(req) {
  const expected = process.env.NOTES_DIAG_TOKEN || '';
  if (!expected) return false;
  const header = req.headers['x-notes-diag-token'];
  const got = String(Array.isArray(header) ? header[0] : (header || ''));
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function noteSnippet(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 160 ? clean.slice(0, 157) + '...' : clean;
}
function decodeDiagText(raw) {
  const hex = /^<([0-9A-Fa-f\s]+)>$/.exec(raw || '');
  if (!hex) {
    const literal = /^\(([\s\S]*)\)$/.exec(raw || '');
    return literal ? literal[1].replace(/\\([()\\])/g, '$1') : '';
  }
  const bytes = Buffer.from(hex[1].replace(/\s+/g, ''), 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let text = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return text;
  }
  return bytes.toString('latin1');
}
function annotationsInAppendix(appendix, refs) {
  const text = appendix.toString('latin1');
  const out = [];
  const re = /\/Subtype\s*\/Text\b([\s\S]*?)>>/g;
  let match;
  while ((match = re.exec(text))) {
    const body = match[1];
    const contents = /\/Contents\s*(<[^>]+>|\([^)]*\))/.exec(body);
    const author = /\/T(?![A-Za-z])\s*(<[^>]+>|\([^)]*\))/.exec(body);
    const pageRef = /\/P\s+(\d+)\s+(\d+)\s+R/.exec(body);
    let page = null;
    if (pageRef) {
      const idx = refs.findIndex(item => item.ref === +pageRef[1] && (item.gen || 0) === +pageRef[2]);
      if (idx >= 0) page = idx + 1;
    }
    out.push({ author: decodeDiagText(author && author[1]), page, text: noteSnippet(decodeDiagText(contents && contents[1])) });
  }
  return out;
}
async function notesDiagReport(filePath, fileNotes) {
  const built = await annotateFile(filePath, fileNotes);
  const size = (await fsp.stat(filePath)).size;
  let annotations;
  if (built.mode === 'pdf-lib') {
    const wanted = new Set(fileNotes.map(note => note.contents));
    annotations = (await readAnnotations(built.bytes))
      .filter(item => item.subtype === 'Text' && wanted.has(item.contents))
      .map(item => ({ author: item.author, page: item.page, text: noteSnippet(item.contents) }));
  } else {
    let refs = [];
    try { refs = listPageRefs(filePath); } catch { refs = []; }
    annotations = annotationsInAppendix(built.appendix, refs);
    if (!annotations.length) {
      annotations = fileNotes.map(note => ({ author: note.author, page: note.page, text: noteSnippet(note.contents) }));
    }
  }
  return { built, size, annotations };
}
async function sendNotesDiag(req, res, jobKey, url) {
  const job = (/^[a-f0-9]{12}$/.test(jobKey) && await loadJob(jobKey)) || await jobByNumber(jobKey);
  if (!job) return err(res, 404, 'No job with that number.');
  const version = job.versions.find(v => v.n === +url.searchParams.get('v'));
  if (!version) return err(res, 404, 'No version on that job.');
  if (version.kind !== 'pdf') return err(res, 404, 'This version is not a PDF.');
  const notes = collectChangeNotes(job, version);
  if (!notes.length) return err(res, 404, 'No client change requests on that version.');
  if (url.searchParams.get('format') === 'pdf') return sendNotesPdf(req, res, jobKey, url);
  const pages = versionPages(version);
  const paths = pages.map(file => proofFilePath(job, file.stored));
  const counts = [];
  for (const filePath of paths) {
    try { counts.push(await pageCountOf(filePath)); }
    catch { counts.push(notes.reduce((max, note) => Math.max(max, note.page || 1), 1)); }
  }
  let chosen = assignNotes(notes, counts).map((list, i) => ({ file: i, notes: list })).filter(item => item.notes.length);
  const fileQ = url.searchParams.get('file');
  if (fileQ != null && fileQ !== '') {
    if (!/^[1-9]\d*$/.test(fileQ) || +fileQ > pages.length) return err(res, 404, 'That PDF is not part of this version.');
    chosen = chosen.filter(item => item.file === +fileQ - 1);
    if (!chosen.length) return err(res, 404, 'No client notes on that PDF.');
  }
  const files = [];
  for (const item of chosen) {
    const report = await notesDiagReport(paths[item.file], item.notes);
    if (report.built.fallbackFrom) console.error('[notes.diag] fallback for', pages[item.file].originalName, report.size + 'B', report.built.fallbackFrom);
    files.push({
      name: pages[item.file].originalName || 'file',
      bytes: report.size,
      fallback: !!report.built.fallbackFrom,
      fallbackReason: report.built.fallbackFrom || null,
      annotations: report.annotations
    });
  }
  return send(res, 200, { job: job.jobNumber, version: version.n, files });
}

function serveStatic(req, res, p) {
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB + path.sep) || f.endsWith('.html')) return err(res, 404, 'Not found');
  const cache = /\/(assets\/(fonts|img)|vendor)\//.test(p) ? 'public, max-age=86400' : 'no-cache';
  return serveFile(req, res, f, { 'Cache-Control': cache });
}
const back = (res, loc, extra = {}) => send(res, 302, '', { Location: loc, ...extra });

// ---------- router ----------
async function handle(req, res) {
  const u = new URL(req.url, 'http://x'); let p; try { p = decodeURIComponent(u.pathname); } catch { return err(res, 400, 'Bad URL'); }
  const m = req.method; let r;
  brandSecret();

  // /fx mirrors the YBI mount. /fx/proof/studio is FX; /proof/studio stays YBI.
  if (isFxPath(p)) p = p.slice(FX_PREFIX.length) || '/';
  // Works whether the proxy keeps the /proof prefix or strips it.
  if (B && (p === B || p.startsWith(B + '/'))) p = p.slice(B.length) || '/';
  else if (B && p === '/') return back(res, base());
  const k = u.searchParams.get('k') || '';

  // legacy links → new shape
  if ((r = p.match(/^\/p\/([\w-]{10,})\/?$/))) { const job = await jobByToken(r[1]); return job ? back(res, `${numPath(job)}?k=${job.token}`) : servePage(req, res, 'review.html', 404); }
  if (p === '/studio.html' || p === '/review.html' || p === '/login.html') return back(res, base() + '/');

  // pages
  if (p === '/' || p === '/login') {
    if (isStudio(req)) return back(res, base() + '/studio');
    return servePage(req, res, 'login.html');
  }
  if (p === '/studio' || p.startsWith('/studio/')) {
    if (u.searchParams.get('key') === studioPassword()) return back(res, base() + p, { 'Set-Cookie': setCookie() });
    if (!isStudio(req)) return back(res, `${base()}/?next=${encodeURIComponent(base() + p)}`);
    if (activeBrand() === 'fx' && fxStudioRemoved(p)) return back(res, base() + '/studio');
    if (activeBrand() !== 'fx' && (p === '/studio/survey' || p.startsWith('/studio/survey/'))) return back(res, base() + '/studio');
    return servePage(req, res, 'studio.html');
  }
  if ((r = p.match(/^\/quote\/([a-f0-9]{16})\/?$/)) && (m === 'GET' || m === 'HEAD')) return servePage(req, res, 'quote.html');

  // auth
  if (p === '/api/brand' && m === 'GET') return send(res, 200, publicBrand());
  if (p === '/api/login' && m === 'POST') { const b = await readJSON(req); if (b.password === studioPassword()) return send(res, 200, { ok: true }, { 'Set-Cookie': setCookie() }); await new Promise(r => setTimeout(r, 600)); return err(res, 401, 'Wrong password'); }
  if (p === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });

  // client API — keyed by job number (+ optional secure key k)
  if ((r = p.match(/^\/api\/review\/([^/]+)(\/attachments|\/decision)?$/))) {
    if (tooManyMisses(req)) return err(res, 429, 'Too many attempts — please try again later.');
    const job = await jobByRef(r[1]);
    if (!job) { miss(req); return err(res, 404, 'We couldn’t find a proof with that job number.'); }
    if (!canView(job, k)) { miss(req); return err(res, 403, 'This proof is private — please use the secure link YBI sent you.'); }
    if (!r[2] && m === 'GET') return send(res, 200, publicJob(job, k || null));
    if (r[2] === '/attachments' && m === 'POST') {
      const orig = safeName(u.searchParams.get('name')); const aid = id(8);
      const dir = path.join(filesDir(), job.id, 'feedback'); await fsp.mkdir(dir, { recursive: true });
      const stored = `${aid}${extOf(orig)}`; const size = await streamToFile(req, path.join(dir, stored), MAX_ATT);
      const fresh = await loadJob(job.id); fresh.pendingAttachments = fresh.pendingAttachments || {};
      fresh.pendingAttachments[aid] = { id: aid, originalName: orig, stored: 'feedback/' + stored, size, at: now() };
      await saveJob(fresh); return send(res, 200, { id: aid, name: orig, size });
    }
    if (r[2] === '/decision' && m === 'POST') {
      const b = await readJSON(req); const v = job.versions[job.versions.length - 1];
      if (!v) return err(res, 400, 'No proof uploaded yet');
      if (b.version && +b.version !== v.n) return err(res, 409, 'A newer version has been uploaded — please refresh.');
      if (!['approve', 'changes'].includes(b.type)) return err(res, 400, 'Bad action');
      const name = String(b.name || '').trim().slice(0, 120), note = String(b.note || '').trim().slice(0, 10000);
      const stickies = b.type === 'changes' ? cleanStickies(b.stickies) : [];
      if (!name) return err(res, 400, 'Please add your name.');
      if (stickies === null) return err(res, 400, 'Add a note to each sticky.');
      if (v.kind === 'zip' && stickies.length) return err(res, 400, 'A ZIP has no pages to mark. Describe the changes, or attach a file.');
      if (b.type === 'changes' && !note && !(b.attachments || []).length && !stickies.length) return err(res, 400, 'Please describe the changes, mark the proof, or attach a file.');
      if (status(job) === 'approved') return err(res, 409, 'This version is already approved.');
      const atts = (b.attachments || []).map(a => job.pendingAttachments && job.pendingAttachments[a]).filter(Boolean);
      atts.forEach(a => delete job.pendingAttachments[a.id]);
      const fb = { id: id(6), type: b.type, name, note, attachments: atts, stickies, at: now(), ip: req.socket.remoteAddress, via: k === job.token ? 'secure-link' : 'job-number' };
      v.feedback.push(fb); await notify(req, job, fb, v); job.unread = true; applyArchive(job); await saveJob(job);
      return send(res, 200, publicJob(job, k || null));
    }
    return err(res, 405, 'Method not allowed');
  }

  if ((r = p.match(/^\/api\/diag\/notes\/([^/]+)$/))) {
    if (!notesDiagAuthorized(req)) return err(res, 404, 'Not found');
    if (m !== 'GET' && m !== 'HEAD') return err(res, 405, 'Method not allowed');
    return sendNotesDiag(req, res, r[1], u);
  }

  if ((r = p.match(/^\/api\/quote\/([a-f0-9]{16})\/pdf$/)) && (m === 'GET' || m === 'HEAD')) return sendQuotePdf(req, res, r[1], k, false);
  if ((r = p.match(/^\/api\/quote\/([a-f0-9]{16})(\/decision)?$/))) return handlePublicQuote(req, res, r[1], r[2] || '', m, k);

  // studio API
  if (p.startsWith('/api/')) {
    if (!isStudio(req)) return err(res, 401, 'Studio login required');
    if (activeBrand() === 'fx' && (p === '/api/calendar' || p.startsWith('/api/calendar/'))) return err(res, 404, 'Not found');
    if (p === '/api/calendar' || p.startsWith('/api/calendar/')) return handleCalendar(req, res, p, m, u);
    if (p === '/api/surveys' || p.startsWith('/api/surveys/')) {
      if (activeBrand() !== 'fx') return err(res, 404, 'Not found');
      return handleSurveys(req, res, p, m, u);
    }
    if ((r = p.match(/^\/api\/quotes\/([a-f0-9]{16})\/pdf$/)) && (m === 'GET' || m === 'HEAD')) return sendQuotePdf(req, res, r[1], '', true);
    if ((r = p.match(/^\/api\/quotes\/([a-f0-9]{16})\/job$/)) && m === 'POST') return openQuoteJob(req, res, r[1]);
    if (p === '/api/quotes' || p.startsWith('/api/quotes/')) return handleQuotes(req, res, p, m);
    if ((r = p.match(/^\/api\/jobs\/([^/]+)\/versions\/(\d+)$/))) {
      if (m !== 'DELETE') return err(res, 405, 'Method not allowed');
      const job = (/^[a-f0-9]{12}$/.test(r[1]) && await loadJob(r[1])) || await jobByNumber(r[1]);
      if (!job) return err(res, 404, 'No job with that number.');
      const n = +r[2];
      const version = job.versions.find(v => v.n === n);
      if (!version) return err(res, 404, `No version V${n} on this job.`);
      await removeVersionFiles(job, version);
      const fresh = await loadJob(job.id);
      if (!fresh) return err(res, 404, 'No job with that number.');
      const idx = fresh.versions.findIndex(v => v.n === n);
      if (idx < 0) return err(res, 404, `No version V${n} on this job.`);
      fresh.versions.splice(idx, 1);
      syncUnread(fresh);
      applyArchive(fresh);
      await saveJob(fresh);
      return send(res, 200, studioJob(req, fresh));
    }
    if ((r = p.match(/^\/api\/jobs\/([^/]+)\/changes\.pdf$/)) && (m === 'GET' || m === 'HEAD')) {
      const job = (/^[a-f0-9]{12}$/.test(r[1]) && await loadJob(r[1])) || await jobByNumber(r[1]);
      if (!job) return err(res, 404, 'No job with that number.');
      const v = job.versions.find(x => x.n === +u.searchParams.get('v'));
      const fb = v && v.feedback.find(f => f.id === u.searchParams.get('f') && f.type === 'changes');
      if (!v || v.kind === 'zip' || !fb || !(fb.stickies || []).length) return err(res, 404, 'No marked-up changes on that version.');
      const meta = { jobNumber: job.jobNumber, version: v.n, clientName: job.clientName, requester: fb.name, note: fb.note, feedbackId: fb.id };
      const pages = versionPages(v);
      let pdf;
      try {
        if (v.kind === 'image' && pages.length > 1) {
          const images = [];
          for (const f of pages) images.push({ bytes: await fsp.readFile(path.join(filesDir(), job.id, f.stored)), ext: extOf(f.stored) });
          pdf = await buildChangesPdf({ kind: 'image', images, stickies: fb.stickies, meta });
        } else if (v.kind === 'pdf' && pages.length > 1) {
          const pdfs = [];
          for (const f of pages) pdfs.push(await fsp.readFile(path.join(filesDir(), job.id, f.stored)));
          pdf = await buildChangesPdf({ kind: 'pdf', pdfs, stickies: fb.stickies, meta });
        } else {
          pdf = await buildChangesPdf({
            kind: v.kind, bytes: await fsp.readFile(path.join(filesDir(), job.id, v.stored)), ext: extOf(v.stored),
            stickies: fb.stickies, meta
          });
        }
      } catch (e) { console.error('[changes.pdf]', e); return err(res, 500, 'Could not build the changes PDF.'); }
      const fname = `YBI-${safeName(job.jobNumber)}-V${v.n}-changes.pdf`;
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${fname}"`, 'Content-Length': pdf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return m === 'HEAD' ? res.end() : res.end(pdf);
    }
    if ((r = p.match(/^\/api\/jobs\/([^/]+)\/notes\.pdf$/)) && (m === 'GET' || m === 'HEAD')) {
      return sendNotesPdf(req, res, r[1], u);
    }
    if ((r = p.match(/^\/api\/jobs\/([^/]+)\/reopen$/)) && m === 'POST') return reopenProof(req, res, r[1]);
    if (p === '/api/jobs' && m === 'GET') { const js = await sweepArchives(); js.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))); return send(res, 200, js.map(j => studioJob(req, j))); }
    if (p === '/api/jobs' && m === 'POST') {
      const b = await readJSON(req);
      if (b && b.mode === 'quote') {
        if (activeBrand() !== 'fx') return err(res, 400, 'Quote-first jobs are part of YBI FX.');
        const num = String(b.jobNumber || '').trim();
        if (!JOBNUM_RE.test(num) || RESERVED.has(norm(num))) return err(res, 400, 'Job number can only use letters, numbers, - _ or . (max 40), e.g. FX-2201.');
        const dupe = await jobByNumber(num);
        if (dupe) return send(res, 409, { error: `Job ${dupe.jobNumber} already exists — open it and upload a new version instead.`, existing: studioJob(req, dupe) });
        const cleaned = await cleanQuote({ ...b, client: b.client || b.clientName });
        if (cleaned.error) return err(res, 400, cleaned.error);
        const job = { id: id(6), token: token(), jobNumber: num, description: cleaned.description.slice(0, 2000), clientName: cleaned.client.slice(0, 120), clientCompany: cleaned.contactName.slice(0, 120), clientEmail: String(b.clientEmail || '').trim().slice(0, 200), clientPhone: String(b.clientPhone || '').trim().slice(0, 60), access: 'private', production: 'awaiting_approval', phase: 'quoting', quoteState: 'open', createdAt: now(), versions: [] };
        const quote = await withQuotes(async () => {
          const doc = await readQuotesDoc();
          let qid = id(8);
          while (doc.quotes.some(q => q.id === qid)) qid = id(8);
          const stamp = now();
          const row = { id: qid, token: token(), responses: [], version: 1, revisions: [], jobId: job.id, ...cleaned, createdAt: stamp, updatedAt: stamp };
          doc.quotes.push(row);
          await writeQuotesDoc(doc);
          return row;
        });
        job.quoteId = quote.id;
        await fsp.mkdir(path.join(filesDir(), job.id), { recursive: true });
        await saveJob(job);
        const out = studioJob(req, job);
        out.quote = await studioQuote(req, quote, await quoteMathReady);
        return send(res, 201, out);
      }
      const num = String(b.jobNumber || '').trim();
      if (!String(b.clientName || '').trim() || !num) return err(res, 400, 'Client name and job number are required.');
      if (!JOBNUM_RE.test(num) || RESERVED.has(norm(num))) return err(res, 400, 'Job number can only use letters, numbers, - _ or . (max 40), e.g. 30434.');
      const colourField = parseColourField(b);
      if (colourField.error) return err(res, 400, colourField.error);
      const dateField = parseCreateCalendarDate(b);
      if (dateField.error) return err(res, 400, dateField.error);
      const dupe = await jobByNumber(num);
      if (dupe) return send(res, 409, { error: `Job ${dupe.jobNumber} already exists — open it and upload a new version instead.`, existing: studioJob(req, dupe) });
      const job = { id: id(6), token: token(), jobNumber: num, description: String(b.description || '').trim().slice(0, 2000), clientName: String(b.clientName).trim().slice(0, 120), clientCompany: String(b.clientCompany || '').trim().slice(0, 120), clientEmail: String(b.clientEmail || '').trim().slice(0, 200), clientPhone: String(b.clientPhone || '').trim().slice(0, 60), access: 'private', production: 'awaiting_approval', createdAt: now(), versions: [] };
      await fsp.mkdir(path.join(filesDir(), job.id), { recursive: true }); await saveJob(job);
      if ((colourField.sent && colourField.colour !== 'grey') || dateField.sent) {
        try {
          await saveJobCalendar(job, {
            colourSent: colourField.sent, colour: colourField.colour,
            hasDate: dateField.sent, calendarDate: dateField.sent ? dateField.calendarDate : null
          });
        } catch (e) {
          await fsp.rm(path.join(filesDir(), job.id), { recursive: true, force: true });
          await fsp.rm(jobPath(job.id), { force: true });
          await forgetJobOverride(job.id);
          throw e;
        }
      }
      return send(res, 201, studioJob(req, job));
    }
    if ((r = p.match(/^\/api\/jobs\/([^/]+)(\/versions)?$/))) {
      const job = (/^[a-f0-9]{12}$/.test(r[1]) && await loadJob(r[1])) || await jobByNumber(r[1]);
      if (!job) return err(res, 404, 'No job with that number.');
      if (!r[2]) {
        if (m === 'GET') {
          await ensurePrivate(job);
          const synced = await persistJobArchive(job);
          const fresh = synced || job;
          return send(res, 200, studioJob(req, fresh));
        }
        if (m === 'PATCH') {
          const b = await readJSON(req);
          if ('jobNumber' in b) {
            const num = String(b.jobNumber ?? '').trim();
            if (!num) {
              if (job.jobNumber) return err(res, 400, 'Job number is required.');
            } else {
              if (!JOBNUM_RE.test(num) || RESERVED.has(norm(num))) return err(res, 400, 'Job number can only use letters, numbers, - _ or . (max 40), e.g. 30434.');
              if (norm(num) !== norm(job.jobNumber) && await jobByNumber(num)) return err(res, 409, `Job ${num} already exists.`);
              job.jobNumber = num;
            }
          }
          if ('clientName' in b) {
            const name = String(b.clientName ?? '').trim().slice(0, 120);
            if (!name) return err(res, 400, 'Client name is required.');
            job.clientName = name;
          }
          if ('description' in b) job.description = String(b.description ?? '').trim().slice(0, 2000);
          if ('clientCompany' in b) job.clientCompany = String(b.clientCompany ?? '').trim().slice(0, 120);
          if ('clientEmail' in b) job.clientEmail = String(b.clientEmail ?? '').trim().slice(0, 200);
          if ('clientPhone' in b) job.clientPhone = String(b.clientPhone ?? '').trim().slice(0, 60);
          if ('production' in b) {
            const production = String(b.production || '');
            if (!PRODUCTION_VALUES.includes(production)) return err(res, 400, 'Production must be awaiting approval, no production required, or approved for production.');
            job.production = production;
          }
          job.access = 'private';
          if (b.rotateToken) job.token = token();
          if (b.markSeen) { job.unread = false; job.seenAt = now(); }
          applyArchive(job);
          await saveJob(job); return send(res, 200, studioJob(req, job));
        }
        if (m === 'DELETE') { await fsp.rm(path.join(filesDir(), job.id), { recursive: true, force: true }); await fsp.rm(jobPath(job.id), { force: true }); await forgetJobOverride(job.id); return send(res, 200, { ok: true }); }
      }
      if (r[2] === '/versions' && m === 'DELETE') return err(res, 404, 'Include the version number to remove.');
      if (r[2] && m === 'POST') {
        const note = String(u.searchParams.get('note') || '').slice(0, 2000);
        const dir = path.join(filesDir(), job.id);
        await fsp.mkdir(dir, { recursive: true });
        const multipart = /^multipart\/form-data\b/i.test(String(req.headers['content-type'] || ''));
        const takeUploadError = e => {
          if (e.code === 400 || e.code === 413 || e.code === 415) return err(res, e.code, e.message);
          throw e;
        };
        if (!multipart) {
          const orig = displayName(u.searchParams.get('name'));
          if (!PROOF_TYPES[extOf(orig)]) return err(res, 415, PROOF_TYPE_ERROR);
          const storedPath = path.join(dir, `incoming-${id(6)}${extOf(orig)}`);
          let size;
          try { size = await streamToFile(req, storedPath, MAX_PROOF); }
          catch (e) { await fsp.rm(storedPath, { force: true }); throw e; }
          return addUploadedVersion(req, res, job, note, [{ originalName: orig, storedPath, size }]);
        }
        let incoming;
        try { incoming = await readMultipartFiles(req, dir, { maxFiles: MAX_VERSION_FILES, maxEach: MAX_PROOF, maxTotal: MAX_PROOF }); }
        catch (e) { return takeUploadError(e); }
        return addUploadedVersion(req, res, job, note, incoming);
      }
    }
    if (p === '/api/settings') {
      if (m === 'GET') { const s = await loadSettings(); return send(res, 200, { ...s, emailEnabled: !!mailer, publicUrl: PUBLIC_URL, basePath: base(), defaultAccess: DEFAULT_ACCESS }); }
      if (m === 'POST') {
        const b = await readJSON(req);
        const notifyEmail = String(b.notifyEmail || '').trim();
        await fsp.writeFile(settingsPath(), JSON.stringify({ notifyEmail }, null, 2));
        const s = await loadSettings();
        return send(res, 200, { ...s, emailEnabled: !!mailer });
      }
    }
    return err(res, 404, 'Not found');
  }

  // static assets
  if ((m === 'GET' || m === 'HEAD') && (p.startsWith('/assets/') || p.startsWith('/vendor/'))) return serveStatic(req, res, p);
  if (p === '/favicon.ico') return serveStatic(req, res, '/assets/img/favicon.ico');

  // proof + attachment files:  /{jobNumber}/file/v{n}  |  /{jobNumber}/file/v{n}/{page}  |  /{jobNumber}/file/v{n}/zip  |  /{jobNumber}/file/a{id}
  if ((r = p.match(/^\/([^/]+)\/file\/(v|a)(\w+)(?:\/([A-Za-z0-9]+))?$/)) && (m === 'GET' || m === 'HEAD')) {
    const job = await jobByRef(r[1]);
    if (!job || !(canView(job, k) || isStudio(req))) { miss(req); return err(res, 404, 'Not found'); }
    if (r[2] === 'a') {
      if (r[4]) return err(res, 404, 'Not found');
      let rec;
      for (const v of job.versions) for (const f of v.feedback) for (const a of f.attachments) if (a.id === r[3]) rec = a;
      if (!rec) return err(res, 404, 'Not found');
      const name = rec.originalName; const inline = /\.(pdf|png|jpe?g|webp|gif)$/i.test(name) && !u.searchParams.has('download');
      return serveFile(req, res, path.join(filesDir(), job.id, rec.stored), { 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/"/g, '')}"`, 'Cache-Control': 'private, max-age=300' });
    }
    if (!/^\d+$/.test(r[3])) return err(res, 404, 'Not found');
    const version = job.versions.find(v => v.n === +r[3]);
    const pages = versionPages(version);
    if (!version || !pages.length) return err(res, 404, 'Not found');
    const part = r[4] || '';
    if (part === 'zip') {
      if (!((version.kind === 'image' || version.kind === 'pdf') && pages.length > 1)) return err(res, 404, 'Not found');
      const root = path.resolve(filesDir(), job.id);
      const entries = [];
      for (const f of pages) {
        const filePath = path.resolve(root, f.stored);
        if (filePath !== root && filePath.startsWith(root + path.sep)) entries.push({ name: f.originalName, filePath });
      }
      if (entries.length !== pages.length) return err(res, 404, 'Not found');
      return sendZip(req, res, `YBI-${safeName(job.jobNumber)}-V${version.n}.zip`, entries);
    }
    let file = pages[0];
    if (part) {
      if (!/^[1-9]\d*$/.test(part) || +part > pages.length) return err(res, 404, 'Not found');
      file = pages[+part - 1];
    }
    const safe = String(file.originalName || 'file').replace(/"/g, '');
    const inline = /\.(pdf|png|jpe?g|webp|gif)$/i.test(safe) && !u.searchParams.has('download');
    const filePath = path.resolve(filesDir(), job.id, file.stored);
    const root = path.resolve(filesDir(), job.id);
    if (filePath === root || !filePath.startsWith(root + path.sep)) return err(res, 404, 'Not found');
    return serveFile(req, res, filePath, { 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safe}"`, 'Cache-Control': 'private, max-age=300' });
  }

  // client review page:  /{jobNumber}
  if ((r = p.match(/^\/([^/]+)\/?$/)) && (m === 'GET' || m === 'HEAD') && JOBNUM_RE.test(r[1]) && !RESERVED.has(norm(r[1]))) return servePage(req, res, 'review.html');

  return err(res, 404, 'Not found');
}

function createAppServer() {
  return http.createServer((req, res) => {
    brandAls.run({ brand: brandForRequest(req) }, () => {
      handle(req, res).catch(e => { console.error(e); if (!res.headersSent) err(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, e.message || 'Server error'); else res.end(); });
    });
  });
}

async function seedFxDemo() {
  if (process.env.DEMO_SEED !== '1' || activeBrand() !== 'fx') return;
  brandSecret();
  if ((await allJobs()).length) return;
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('YBI FX sample artwork proof', { x: 64, y: 760, size: 18, font });
  page.drawText('AJM Transport K220 — door lettering, draft 1', { x: 64, y: 730, size: 12, font });
  const bytes = Buffer.from(await pdf.save());
  const proof = { id: id(6), token: token(), jobNumber: 'FX-2208', description: 'AJM Transport K220 door lettering', clientName: 'AJM Transport', clientCompany: 'Dustin', clientEmail: '', clientPhone: '', access: 'private', production: 'awaiting_approval', phase: 'proofs', createdAt: now(), versions: [] };
  await fsp.mkdir(path.join(filesDir(), proof.id), { recursive: true });
  await fsp.writeFile(path.join(filesDir(), proof.id, 'v1-seed.pdf'), bytes);
  proof.versions.push({ n: 1, kind: 'pdf', originalName: 'AJM-K220-door.pdf', stored: 'v1-seed.pdf', size: bytes.length, uploadedAt: now(), studioNote: 'First draft of the door name.', feedback: [] });
  await saveJob(proof);
  const cleaned = await cleanQuote({
    client: "Hovey's Transport",
    contactName: 'Sam Hovey',
    clientEmail: '',
    date: melbourneDay(new Date()),
    description: 'Full scroll package and town names, both doors.',
    validity: '30 days',
    notes: 'Colours to be confirmed on the truck.',
    terms: 'Valid for the period shown. Prices are in Australian dollars and exclude GST. Artwork proofs start once this quote is approved.',
    lines: [
      { description: 'Hand-painted scrolls, both doors', qty: '1', price: '2400' },
      { description: 'Town names', qty: '2', price: '380' }
    ]
  });
  if (cleaned.error) { console.error('[seed]', cleaned.error); return; }
  const job = { id: id(6), token: token(), jobNumber: 'FX-2201', description: cleaned.description, clientName: cleaned.client, clientCompany: cleaned.contactName, clientEmail: '', clientPhone: '', access: 'private', production: 'awaiting_approval', phase: 'quoting', quoteState: 'open', createdAt: now(), versions: [] };
  const quote = await withQuotes(async () => {
    const doc = await readQuotesDoc();
    let qid = id(8);
    while (doc.quotes.some(q => q.id === qid)) qid = id(8);
    const stamp = now();
    const row = { id: qid, token: token(), responses: [], version: 1, revisions: [], jobId: job.id, ...cleaned, createdAt: stamp, updatedAt: stamp };
    doc.quotes.push(row);
    await writeQuotesDoc(doc);
    return row;
  });
  job.quoteId = quote.id;
  await fsp.mkdir(path.join(filesDir(), job.id), { recursive: true });
  await saveJob(job);
  console.log('  Demo seed: FX-2201 (quote first) and FX-2208 (proof only)');
}

if (require.main === module) {
  startArchiveSweep();
  createAppServer().listen(PORT, HOST, () => {
    const fxMount = B ? FX_PREFIX + B : FX_PREFIX;
    console.log(`\n  YBI Proofs running →  http://localhost:${PORT}${B || '/'}  (studio: ${B}/studio · calendar: ${B}/studio/calendar · quotes: ${B}/studio/quote · halftone: ${B}/studio/halftone · job pages: ${B}/{jobNumber})`);
    console.log(`  YBI FX →  http://localhost:${PORT}${fxMount}/studio  (same service, data in ${path.join(creativeRoot(), 'fx')})`);
    const pw = process.env.STUDIO_PASSWORD || 'ybi-proof';
    console.log(`  Studio password: ${process.env.STUDIO_PASSWORD ? '(from env)' : pw + ' (default — set STUDIO_PASSWORD to change)'}`);
    console.log(`  FX studio password: ${process.env.STUDIO_PASSWORD_FX ? 'STUDIO_PASSWORD_FX' : 'falls back to the YBI studio password'}`);
    console.log(`  Data folder: ${creativeRoot()}`);
    seedFxDemo().catch(e => console.error('[seed]', e));
    console.log(`  Email alerts: ${mailer ? 'ON (SMTP)' : 'off — dashboard + data/notifications.log'}`);
    loadSettings().then(s => {
      const list = parseNotifyAddresses(s.notifyEmail);
      console.log(`  Notify: ${list.join(', ') || '(no valid addresses)'}\n`);
    }).catch(e => console.error('[mail] could not read recipients:', e.message));
  });
}

module.exports = {
  handle, createAppServer, parseNotifyAddresses, DEFAULT_NOTIFY_EMAIL, DEFAULT_NOTIFY_EMAILS,
  loadSettings, notifyRecipients, setMailerForTests, readMultipartFiles,
  ARCHIVE_AFTER_MS, archivedAtFor, productionOf,
};
