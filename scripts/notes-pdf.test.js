'use strict';
// Client change requests become Acrobat sticky notes on a generated PDF copy.
// Job 030750 V4 is a local fixture: production data is not in this checkout.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { PDFDocument, PDFName, PDFString, StandardFonts, degrees, rgb } = require('pdf-lib');
const {
  annotatePdf, annotateProofPdfs, collectChangeNotes, pageView,
  pdfPointToViewerFraction, readAnnotations, pdfDate
} = require('../notes-pdf');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-notes-'));
process.env.DATA_DIR = dataDir;
process.env.BASE_PATH = '';
process.env.STUDIO_PASSWORD = 'test-proof';
process.env.PORT = '0';
delete process.env.SMTP_HOST;
delete process.env.NOTIFY_EMAIL;

const { createAppServer } = require('../server');

function formBody(parts, boundary = '----YbiNotesBoundary') {
  const chunks = [];
  for (const p of parts) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${p.name}"\r\nContent-Type: application/pdf\r\n\r\n`
    ));
    chunks.push(p.body);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
}
function req(server, method, urlPath, { headers = {}, body, studio = true } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (studio) h['X-Studio-Key'] = process.env.STUDIO_PASSWORD;
    if (body != null && !h['Content-Type'] && !Buffer.isBuffer(body)) h['Content-Type'] = 'application/json';
    if (body != null && !h['Content-Length']) h['Content-Length'] = Buffer.byteLength(body);
    const r = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* pdf or zip */ }
        resolve({ status: res.statusCode, headers: res.headers, body: buf, text, json });
      });
    });
    r.on('error', reject);
    if (body == null) r.end();
    else r.end(body);
  });
}
function readZip(buf) {
  let eocd = -1;
  const start = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, 'zip end of central directory');
  const count = buf.readUInt16LE(eocd + 8);
  let p = buf.readUInt32LE(eocd + 16);
  const files = [];
  for (let n = 0; n < count; n++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const localName = buf.readUInt16LE(localOff + 26);
    const localExtra = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localName + localExtra;
    const size = buf.readUInt32LE(localOff + 18);
    files.push({ name, body: buf.subarray(dataStart, dataStart + size) });
    p += 46 + nameLen + extra + comment;
  }
  return files;
}
function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function parsePdfDate(s) {
  const m = /^D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:Z|([+-])(\d{2})'(\d{2})')?$/.exec(s || '');
  assert.ok(m, 'pdf date ' + s);
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (!m[7]) return utc;
  const sign = m[7] === '-' ? -1 : 1;
  return utc - sign * ((+m[8]) * 60 + (+m[9])) * 60000;
}
function center(rect) {
  return [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2];
}
function textNotes(annots) {
  return annots.filter(a => a.subtype === 'Text');
}

async function blankPdf(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  await draw(doc, font);
  return Buffer.from(await doc.save());
}

(async () => {
  // --- coordinate conversion, including rotation, crop offset and UserUnit ---
  const unit = await blankPdf(async (doc, font) => {
    const plain = doc.addPage([595.28, 841.89]);
    plain.drawText('plain', { x: 48, y: 800, size: 12, font });
    const turned = doc.addPage([900, 600]);
    turned.setRotation(degrees(90));
    turned.setCropBox(36, 24, 828, 552);
    turned.drawText('rotated crop', { x: 80, y: 80, size: 14, font });
    const scaled = doc.addPage([400, 200]);
    scaled.node.set(PDFName.of('UserUnit'), doc.context.obj(2));
    scaled.drawText('user unit', { x: 40, y: 100, size: 12, font });
  });
  const unitNotes = [
    { id: 'p1', page: 1, pinned: true, x: 0.22, y: 0.31, contents: 'Plain pin', author: 'Priya Raman', date: '2026-03-15T01:30:00.000Z' },
    { id: 'p2', page: 2, pinned: true, x: 0.7, y: 0.25, contents: 'Rotated pin', author: 'Priya Raman', date: '2026-03-15T01:30:00.000Z' },
    { id: 'p3', page: 3, pinned: true, x: 0.5, y: 0.5, contents: 'Scaled pin', author: 'Priya Raman', date: '2026-03-15T01:30:00.000Z' },
    { id: 'loose-a', page: 1, pinned: false, contents: 'First loose note', author: 'Priya Raman', date: '2026-03-15T01:30:00.000Z' },
    { id: 'loose-b', page: 1, pinned: false, contents: 'Second loose note', author: 'Priya Raman', date: '2026-03-15T01:30:00.000Z' }
  ];
  const unitOut = await annotatePdf(unit, unitNotes);
  assert.notStrictEqual(sha(unit), sha(unitOut.bytes), 'annotate returns a new buffer');
  const unitDoc = await PDFDocument.load(unitOut.bytes);
  const unitAnnots = textNotes(await readAnnotations(unitOut.bytes));
  assert.strictEqual(unitAnnots.length, 5, 'one sticky per note');
  const byText = Object.fromEntries(unitAnnots.map(a => [a.contents, a]));

  function assertSpot(label, annot, pageIndex, expected) {
    const [x, y] = center(annot.rect);
    assert.ok(Math.abs(x - expected[0]) < 0.8 && Math.abs(y - expected[1]) < 0.8, `${label} center ${x},${y} want ${expected}`);
    const view = pageView(unitDoc.getPage(pageIndex));
    const back = pdfPointToViewerFraction(view, x, y);
    const pin = unitNotes.find(n => n.contents === annot.contents);
    if (pin.pinned) {
      assert.ok(Math.abs(back.x - pin.x) < 0.01 && Math.abs(back.y - pin.y) < 0.01, `${label} maps back to the pin`);
    }
  }
  assertSpot('page 1', byText['Plain pin'], 0, [0.22 * 595.28, 841.89 - 0.31 * 841.89]);
  assertSpot('rotated crop', byText['Rotated pin'], 1, [243, 410.4]);
  assertSpot('user unit', byText['Scaled pin'], 2, [200, 100]);
  const loose = [byText['First loose note'], byText['Second loose note']];
  assert.ok(loose.every(a => a.page === 1));
  const [ax, ay] = center(loose[0].rect);
  const [bx, by] = center(loose[1].rect);
  assert.ok(Math.hypot(ax - bx, ay - by) >= 24, 'stacked notes do not overlap');
  const view1 = pageView(unitDoc.getPage(0));
  const top = pdfPointToViewerFraction(view1, ax, ay);
  assert.ok(top.x < 0.12 && top.y < 0.12, 'an unpinned note sits in the visual top-left');
  for (const a of unitAnnots) {
    assert.deepStrictEqual(a.color, [1, 1, 0], 'yellow');
    assert.strictEqual(a.subject, 'Client change');
    assert.strictEqual(a.icon, 'Comment');
    assert.strictEqual(a.flags, 28);
    assert.strictEqual(a.author, 'Priya Raman');
    assert.ok(a.popup && a.popup.rect, 'popup annotation');
    assert.strictEqual(a.popup.parent, a.ref, 'popup parent is the sticky');
    assert.strictEqual(a.created, a.modified);
    assert.ok(Math.abs(parsePdfDate(a.created) - Date.parse('2026-03-15T01:30:00.000Z')) < 1500, a.created + ' vs ' + pdfDate('2026-03-15T01:30:00.000Z'));
  }
  const popups = (await readAnnotations(unitOut.bytes)).filter(a => a.subtype === 'Popup');
  assert.strictEqual(popups.length, unitAnnots.length, 'one popup per sticky');
  console.log('  ✓ coordinates, crop, rotation, user unit, stack, yellow /Text + /Popup');

  // --- job 030750 V4 fixture through the studio API ---
  const cover = await blankPdf(async (doc, font) => {
    const p1 = doc.addPage([595.28, 841.89]);
    p1.drawText('Job 030750  ·  V4 cover', { x: 48, y: 780, size: 18, font });
    p1.drawText('Window vinyl, Harbour Signs', { x: 48, y: 748, size: 12, font });
    const ctx = doc.context;
    const existing = ctx.obj({
      Type: 'Annot', Subtype: 'Text', Rect: [400, 760, 424, 784],
      Contents: PDFString.of("Prepress crop mark"), T: PDFString.of('Prepress'),
      Name: 'Note', F: 4, C: [0, 0, 1], Open: false
    });
    const ref = ctx.register(existing);
    p1.node.set(PDFName.of('Annots'), ctx.obj([ref]));
    const p2 = doc.addPage([900, 600]);
    p2.setRotation(degrees(90));
    p2.setCropBox(36, 24, 828, 552);
    p2.drawRectangle({ x: 36, y: 24, width: 828, height: 552, borderWidth: 1.2, color: rgb(1, 1, 1), borderColor: rgb(0.2, 0.2, 0.2) });
    p2.drawText('Rotated panel — crop inset', { x: 70, y: 480, size: 18, font });
    p2.drawText('Job 030750 · V4', { x: 70, y: 448, size: 12, font });
  });
  const panels = await blankPdf(async (doc, font) => {
    const p = doc.addPage([700, 400]);
    p.drawText('Job 030750  ·  V4 panels', { x: 36, y: 360, size: 16, font });
    p.drawText('Two columns of window copy', { x: 36, y: 330, size: 12, font });
  });
  const earlier = await blankPdf(async (doc, font) => {
    const p = doc.addPage([400, 300]);
    p.drawText('earlier round', { x: 24, y: 260, size: 12, font });
  });

  const server = createAppServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const created = await req(server, 'POST', '/api/jobs', {
      body: JSON.stringify({
        jobNumber: '030750',
        clientName: 'Harbour Signs',
        clientCompany: 'Priya Raman',
        clientEmail: 'accounts@harboursigns.example',
        description: 'Window vinyl — cover and two panels'
      })
    });
    assert.strictEqual(created.status, 201, created.text);
    const token = created.json.token;
    for (let n = 1; n <= 3; n++) {
      const up = await req(server, 'POST', `/api/jobs/030750/versions?name=030750-V${n}.pdf`, {
        headers: { 'Content-Type': 'application/pdf' }, body: earlier
      });
      assert.strictEqual(up.status, 201, 'V' + n + ' ' + up.text);
    }
    const multi = formBody([
      { name: '030750-V4-panels.pdf', body: panels },
      { name: '030750-V4-cover.pdf', body: cover }
    ]);
    const v4 = await req(server, 'POST', '/api/jobs/030750/versions', {
      headers: { 'Content-Type': multi.type }, body: multi.body
    });
    assert.strictEqual(v4.status, 201, v4.text);
    assert.strictEqual(v4.json.versions.length, 4);
    assert.strictEqual(v4.json.versions[3].n, 4);
    assert.deepStrictEqual(v4.json.versions[3].files.map(f => f.name), ['030750-V4-cover.pdf', '030750-V4-panels.pdf']);

    const first = await req(server, 'POST', `/api/review/030750/decision?k=${encodeURIComponent(token)}`, {
      studio: false,
      body: JSON.stringify({
        type: 'changes', name: 'Priya Raman', version: 4,
        note: 'Use the client’s phone — 03 5444 2100 — on the cover.',
        stickies: [
          { page: 1, x: 0.22, y: 0.31, text: 'Move the wordmark up so it clears the score.' },
          { page: 2, x: 0.7, y: 0.25, text: 'The bleed on this rotated panel is tight.' }
        ]
      })
    });
    assert.strictEqual(first.status, 200, first.text);
    const second = await req(server, 'POST', `/api/review/030750/decision?k=${encodeURIComponent(token)}`, {
      studio: false,
      body: JSON.stringify({
        type: 'changes', name: 'Priya Raman', version: 4,
        note: 'Also check the colour of the yellow bar.',
        stickies: [{ page: 3, x: 0.4, y: 0.55, text: 'Swap the two columns on the panel.' }]
      })
    });
    assert.strictEqual(second.status, 200, second.text);
    const approved = await req(server, 'POST', `/api/review/030750/decision?k=${encodeURIComponent(token)}`, {
      studio: false,
      body: JSON.stringify({ type: 'approve', name: 'Priya Raman', version: 4, note: 'Approved with the marked changes' })
    });
    assert.strictEqual(approved.status, 200, approved.text);

    const jobPath = path.join(dataDir, 'jobs', created.json.id + '.json');
    const stored = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    const v4rec = stored.versions.find(v => v.n === 4);
    assert.strictEqual(v4rec.feedback.filter(f => f.type === 'changes').length, 2);
    v4rec.feedback[1].name = '';
    fs.writeFileSync(jobPath, JSON.stringify(stored));
    const originals = {};
    for (const f of v4rec.files) originals[f.stored] = sha(fs.readFileSync(path.join(dataDir, 'files', created.json.id, f.stored)));

    const denied = await req(server, 'GET', '/api/jobs/030750/notes.pdf?v=4', { studio: false });
    assert.strictEqual(denied.status, 401, 'studio login required');
    const none = await req(server, 'GET', '/api/jobs/030750/notes.pdf?v=1');
    assert.strictEqual(none.status, 404, 'a version with no change request has no notes PDF');
    const missingFile = await req(server, 'GET', '/api/jobs/030750/notes.pdf?v=4&file=9');
    assert.strictEqual(missingFile.status, 404);

    const job = await req(server, 'GET', '/api/jobs/030750');
    assert.strictEqual(job.status, 200);
    assert.ok(!job.json.versions.find(v => v.n === 4).notePdfs, 'opening the job does not parse the proof PDFs');
    assert.ok(fs.readFileSync(path.join(__dirname, '../public/assets/studio.js'), 'utf8').includes('Download PDF with client notes'));

    const zipRes = await req(server, 'GET', '/api/jobs/030750/notes.pdf?v=4');
    assert.strictEqual(zipRes.status, 200, zipRes.text.slice(0, 200));
    assert.match(zipRes.headers['content-type'], /zip/);
    assert.match(zipRes.headers['content-disposition'], /YBI-030750-V4-notes\.zip/);
    const packed = readZip(zipRes.body);
    assert.deepStrictEqual(packed.map(f => f.name).sort(), ['030750-V4-cover-notes.pdf', '030750-V4-panels-notes.pdf']);

    const coverRes = await req(server, 'GET', '/api/jobs/030750/notes.pdf?v=4&file=1');
    const panelRes = await req(server, 'GET', '/api/jobs/030750/notes.pdf?v=4&file=2');
    assert.strictEqual(coverRes.status, 200);
    assert.strictEqual(panelRes.status, 200);
    assert.match(coverRes.headers['content-type'], /pdf/);
    assert.match(coverRes.headers['content-disposition'], /YBI-030750-V4-cover-notes\.pdf/);
    assert.ok(coverRes.body.slice(0, 5).toString() === '%PDF-');

    for (const f of v4rec.files) {
      const nowHash = sha(fs.readFileSync(path.join(dataDir, 'files', created.json.id, f.stored)));
      assert.strictEqual(nowHash, originals[f.stored], 'stored original ' + f.originalName + ' was not modified');
    }
    const coverOriginal = fs.readFileSync(path.join(dataDir, 'files', created.json.id, v4rec.files[0].stored));
    assert.ok(coverRes.body.subarray(0, coverOriginal.length).equals(coverOriginal), 'the download keeps the original bytes and appends the notes');
    assert.ok(coverRes.body.length > coverOriginal.length);

    const fresh = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    const notes = collectChangeNotes(fresh, fresh.versions.find(v => v.n === 4));
    const coverAnnots = await readAnnotations(coverRes.body);
    const coverText = textNotes(coverAnnots).filter(a => a.author !== 'Prepress');
    const coverTexts = coverText.map(a => a.contents).sort();
    assert.deepStrictEqual(coverTexts, [
      'Also check the colour of the yellow bar.',
      'Move the wordmark up so it clears the score.',
      'The bleed on this rotated panel is tight.',
      'Use the client’s phone — 03 5444 2100 — on the cover.'
    ].sort());
    assert.ok(!coverTexts.some(t => /Approved with the marked changes/.test(t)), 'an approval is not a comment');
    const prepress = textNotes(coverAnnots).find(a => a.contents === 'Prepress crop mark');
    assert.ok(prepress && prepress.author === 'Prepress', 'an existing comment on the proof is kept');
    const wordmark = coverText.find(a => a.contents.startsWith('Move the wordmark'));
    const bleed = coverText.find(a => a.contents.startsWith('The bleed'));
    const phone = coverText.find(a => a.contents.startsWith('Use the client'));
    const bar = coverText.find(a => a.contents.startsWith('Also check'));
    assert.strictEqual(wordmark.author, 'Priya Raman');
    assert.strictEqual(bleed.author, 'Priya Raman');
    assert.strictEqual(phone.author, 'Priya Raman');
    assert.strictEqual(bar.author, 'accounts@harboursigns.example', 'a blank name falls back to the client email');
    for (const a of [wordmark, bleed, phone, bar]) {
      assert.deepStrictEqual(a.color, [1, 1, 0]);
      assert.strictEqual(a.subject, 'Client change');
      assert.strictEqual(a.icon, 'Comment');
      assert.ok(a.popup && a.popup.parent === a.ref);
      assert.ok(a.created && a.modified);
    }
    const fb = fresh.versions.find(v => v.n === 4).feedback.filter(f => f.type === 'changes');
    assert.ok(Math.abs(parsePdfDate(wordmark.created) - Date.parse(fb[0].at)) < 1500);
    assert.ok(Math.abs(parsePdfDate(bar.created) - Date.parse(fb[1].at)) < 1500);
    const coverDoc = await PDFDocument.load(coverRes.body);
    const [wx, wy] = center(wordmark.rect);
    assert.ok(Math.abs(wx - 0.22 * 595.28) < 0.8 && Math.abs(wy - (841.89 - 0.31 * 841.89)) < 0.8, 'cover pin');
    const back1 = pdfPointToViewerFraction(pageView(coverDoc.getPage(0)), wx, wy);
    assert.ok(Math.abs(back1.x - 0.22) < 0.01 && Math.abs(back1.y - 0.31) < 0.01);
    const [bx2, by2] = center(bleed.rect);
    assert.ok(Math.abs(bx2 - 243) < 0.8 && Math.abs(by2 - 410.4) < 0.8, `rotated crop pin ${bx2},${by2}`);
    const back2 = pdfPointToViewerFraction(pageView(coverDoc.getPage(1)), bx2, by2);
    assert.ok(Math.abs(back2.x - 0.7) < 0.01 && Math.abs(back2.y - 0.25) < 0.01, 'rotated pin maps back to the viewer');
    const looseCenters = [phone, bar].map(a => center(a.rect));
    assert.ok(Math.hypot(looseCenters[0][0] - looseCenters[1][0], looseCenters[0][1] - looseCenters[1][1]) >= 24);

    const panelAnnots = textNotes(await readAnnotations(panelRes.body));
    assert.strictEqual(panelAnnots.length, 1);
    assert.strictEqual(panelAnnots[0].contents, 'Swap the two columns on the panel.');
    assert.strictEqual(panelAnnots[0].author, 'accounts@harboursigns.example');
    assert.strictEqual(panelAnnots[0].page, 1);
    const [px, py] = center(panelAnnots[0].rect);
    assert.ok(Math.abs(px - 0.4 * 700) < 0.8 && Math.abs(py - (400 - 0.55 * 400)) < 0.8, 'panel pin');

    const zipCover = packed.find(f => f.name.includes('cover'));
    const zipPanel = packed.find(f => f.name.includes('panels'));
    assert.deepStrictEqual(textNotes(await readAnnotations(zipCover.body)).filter(a => a.author !== 'Prepress').map(a => a.contents).sort(), coverTexts);
    assert.strictEqual(textNotes(await readAnnotations(zipPanel.body))[0].contents, panelAnnots[0].contents);
    assert.strictEqual(notes.length, 5, 'two general notes and three stickies');

    fs.writeFileSync('/tmp/ybi-030750-v4-cover-notes.pdf', coverRes.body);
    fs.writeFileSync('/tmp/ybi-030750-v4-panels-notes.pdf', panelRes.body);
    fs.writeFileSync('/tmp/ybi-030750-v4-notes.zip', zipRes.body);
    console.log('  ✓ job 030750 V4 fixture: originals untouched, both PDFs annotated, approval omitted');

    // Renders and the studio screenshot are optional. The assertions above are the check.
    try {
      const { execFileSync } = require('child_process');
      const art = process.env.NOTES_ART || '/tmp/ybi-notes-art';
      fs.mkdirSync(art, { recursive: true });
      const renderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-notes-png-'));
      execFileSync('pdftoppm', ['-png', '-r', '120', '/tmp/ybi-030750-v4-cover-notes.pdf', path.join(renderDir, 'cover')]);
      execFileSync('pdftoppm', ['-png', '-r', '120', '/tmp/ybi-030750-v4-panels-notes.pdf', path.join(renderDir, 'panels')]);
      fs.copyFileSync(path.join(renderDir, 'cover-1.png'), path.join(art, '030750-v4-cover-page1-notes.png'));
      fs.copyFileSync(path.join(renderDir, 'cover-2.png'), path.join(art, '030750-v4-cover-page2-notes.png'));
      fs.copyFileSync(path.join(renderDir, 'panels-1.png'), path.join(art, '030750-v4-panels-notes.png'));
      const puppeteer = require('/tmp/shot/node_modules/puppeteer-core');
      const { port } = server.address();
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME || '/usr/local/bin/google-chrome',
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage']
      });
      try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1440, height: 1100, deviceScaleFactor: 1 });
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
        const loginStatus = await page.evaluate(async password => {
          const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
          return r.status;
        }, process.env.STUDIO_PASSWORD);
        if (loginStatus !== 200) throw new Error('studio login ' + loginStatus);
        await page.goto(`http://127.0.0.1:${port}/studio/030750`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-notes]', { timeout: 15000 });
        await page.waitForSelector('[data-viewer] canvas', { timeout: 20000 });
        await page.screenshot({ path: path.join(art, 'studio-030750-v4-notes-button.png'), fullPage: true });
        const button = await page.$('[data-viewer] ~ .notes-dl');
        await button.screenshot({ path: path.join(art, 'studio-notes-button-closeup.png') });
        const history = await page.$('.ver .notes-dl');
        await history.screenshot({ path: path.join(art, 'studio-notes-button-history.png') });
        console.log('  ✓ screenshots written to ' + art);
      } finally {
        await browser.close();
      }
    } catch (e) {
      console.log('  · screenshots skipped (' + e.message + ')');
    }
  } finally {
    server.close();
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
