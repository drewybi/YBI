'use strict';
// The notes diagnostic is private. A missing or wrong NOTES_DIAG_TOKEN is a 404,
// and a valid token reads a copy of the proof without changing the stored file.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { readAnnotations } = require('../notes-pdf');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-diag-'));
process.env.DATA_DIR = dataDir;
process.env.BASE_PATH = '/proof';
process.env.STUDIO_PASSWORD = 'test-proof';
process.env.PORT = '0';
process.env.NOTES_DIAG_TOKEN = 'diag-test-token';
delete process.env.SMTP_HOST;
delete process.env.NOTIFY_EMAIL;

const { createAppServer } = require('../server');

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function req(server, method, urlPath, { headers = {}, body, studio = false } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (studio) h['X-Studio-Key'] = process.env.STUDIO_PASSWORD;
    if (body != null && !h['Content-Type']) h['Content-Type'] = 'application/json';
    if (body != null) h['Content-Length'] = Buffer.byteLength(body);
    const r = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* pdf */ }
        resolve({ status: res.statusCode, headers: res.headers, body: buf, text, json });
      });
    });
    r.on('error', reject);
    if (body == null) r.end();
    else r.end(body);
  });
}
function storedHashes() {
  const root = path.join(dataDir, 'files');
  const out = [];
  const walk = dir => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else out.push(sha(fs.readFileSync(full)));
    }
  };
  walk(root);
  return out.sort();
}

(async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([400, 300]).drawText('diag page', { x: 40, y: 240, size: 12, font });
  const pdf = Buffer.from(await doc.save());
  const server = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const created = await req(server, 'POST', '/proof/api/jobs', {
      studio: true,
      body: JSON.stringify({ jobNumber: '030750', clientName: 'Harbour Signs', description: 'diag' })
    });
    assert.strictEqual(created.status, 201, created.text);
    const uploaded = await req(server, 'POST', '/proof/api/jobs/030750/versions?name=manual.pdf', {
      studio: true, headers: { 'Content-Type': 'application/pdf' }, body: pdf
    });
    assert.strictEqual(uploaded.status, 201, uploaded.text);
    const noted = await req(server, 'POST', `/proof/api/review/030750/decision?k=${encodeURIComponent(created.json.token)}`, {
      body: JSON.stringify({
        type: 'changes', name: 'Priya Raman', version: 1,
        note: 'A general note that is long enough to be clipped in the diagnostic snippet. '.repeat(6),
        stickies: [{ page: 1, x: 0.25, y: 0.4, text: 'Move the logo' }]
      })
    });
    assert.strictEqual(noted.status, 200, noted.text);
    const before = storedHashes();
    const url = '/proof/api/diag/notes/030750?v=1';
    const hidden = await req(server, 'GET', url);
    assert.strictEqual(hidden.status, 404);
    assert.strictEqual(hidden.json.error, 'Not found');
    const wrong = await req(server, 'GET', url, { headers: { 'X-Notes-Diag-Token': 'nope' } });
    assert.strictEqual(wrong.status, 404);
    assert.strictEqual(wrong.json.error, 'Not found');
    assert.ok(!wrong.text.includes('diag-test-token'));
    const denied = await req(server, 'POST', url, { headers: { 'X-Notes-Diag-Token': 'nope' }, body: '{}' });
    assert.strictEqual(denied.status, 404);

    const ok = await req(server, 'GET', url, { headers: { 'X-Notes-Diag-Token': 'diag-test-token' } });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual(ok.json.job, '030750');
    assert.strictEqual(ok.json.version, 1);
    assert.strictEqual(ok.json.files.length, 1);
    assert.strictEqual(ok.json.files[0].name, 'manual.pdf');
    assert.strictEqual(ok.json.files[0].bytes, pdf.length);
    assert.strictEqual(ok.json.files[0].fallback, false);
    assert.strictEqual(ok.json.files[0].fallbackReason, null);
    const texts = ok.json.files[0].annotations.map(item => item.text);
    assert.ok(texts.includes('Move the logo'));
    const logo = ok.json.files[0].annotations.find(item => item.text === 'Move the logo');
    assert.strictEqual(logo.author, 'Priya Raman');
    assert.strictEqual(logo.page, 1);
    const general = ok.json.files[0].annotations.find(item => item.text.startsWith('A general note'));
    assert.ok(general);
    assert.ok(general.text.endsWith('...'));
    assert.ok(general.text.length <= 160);
    assert.deepStrictEqual(storedHashes(), before);

    const file = await req(server, 'GET', url + '&format=pdf', { headers: { 'X-Notes-Diag-Token': 'diag-test-token' } });
    assert.strictEqual(file.status, 200, file.text.slice(0, 200));
    assert.strictEqual(file.headers['content-type'], 'application/pdf');
    assert.ok(file.body.subarray(0, pdf.length).equals(pdf));
    const read = (await readAnnotations(file.body)).filter(item => item.subtype === 'Text').map(item => item.contents);
    assert.ok(read.includes('Move the logo'));
    assert.deepStrictEqual(storedHashes(), before);

    delete process.env.NOTES_DIAG_TOKEN;
    const closed = await req(server, 'GET', url, { headers: { 'X-Notes-Diag-Token': 'diag-test-token' } });
    assert.strictEqual(closed.status, 404);
    assert.strictEqual(closed.json.error, 'Not found');
    console.log('  ✓ notes diagnostic requires the token and does not change the stored PDF');
  } finally {
    server.close();
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
