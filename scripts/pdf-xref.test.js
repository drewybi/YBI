'use strict';
// Real print PDFs do not share one xref layout. InDesign on macOS writes
// 19-byte rows. Acrobat and pdf-lib write xref streams, object streams, and
// /Prev chains. A broken table must not be the only way the notes button fails.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { countPages, appendNotes, annotateFile, PDF_LIB_MAX } = require('../pdf-increment');
const { readAnnotations } = require('../notes-pdf');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-xref-'));
const note = { id: 'n1', page: 1, pinned: true, x: 0.25, y: 0.4, contents: 'Move the logo', author: 'Client', date: '2026-06-01T02:00:00.000Z' };

function entry(off, gen, kind, eol) {
  const core = String(off).padStart(10, '0') + ' ' + String(gen).padStart(5, '0') + ' ' + kind;
  if (eol === 'lf') return core + '\n';
  if (eol === 'cr') return core + '\r';
  if (eol === 'crlf') return core + '\r\n';
  return core + ' \n';
}
function classicPdf(eol) {
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OutputIntents [<< /S /GTS_PDFX /OutputConditionIdentifier (sRGB) /Info (PDF/X-4) >>] >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Count 1 /Kids 5 0 R >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /CropBox [10 10 390 490] >>\nendobj\n',
    '4 0 obj\n<< /Length 8 >>\nstream\nBT ET\n\nendstream\nendobj\n',
    '5 0 obj\n[3 0 R]\nendobj\n'
  ];
  let body = '%PDF-1.6\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const start = Buffer.byteLength(body);
  let xref = 'xref\n0 6\n' + entry(0, 65535, 'f', eol);
  for (let n = 1; n <= 5; n++) xref += entry(offsets[n], 0, 'n', eol);
  return Buffer.from(body + xref + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}
function write(name, bytes) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}
async function annotated(file) {
  const src = fs.readFileSync(file);
  const appendix = appendNotes(file, [note]);
  const out = Buffer.concat([src, appendix]);
  assert.ok(out.subarray(0, src.length).equals(src), file + ' keeps the original bytes');
  const notes = (await readAnnotations(out)).filter(a => a.subtype === 'Text');
  assert.strictEqual(notes.length, 1, file);
  assert.strictEqual(notes[0].contents, 'Move the logo');
  assert.strictEqual(notes[0].author, 'Client');
  assert.deepStrictEqual(notes[0].color, [1, 1, 0]);
  assert.ok(notes[0].popup, 'popup');
  return out;
}

(async () => {
  for (const eol of ['lf', 'cr', 'crlf', 'spec']) {
    const file = write('indesign-' + eol + '.pdf', classicPdf(eol));
    assert.strictEqual(countPages(file), 1, eol);
    await annotated(file);
  }
  console.log('  ✓ InDesign-style xref rows (LF, CR, CRLF, 20-byte)');

  const lib = await PDFDocument.create();
  const font = await lib.embedFont(StandardFonts.Helvetica);
  const cover = lib.addPage([595, 842]);
  cover.drawText('Acrobat / pdf-lib object streams', { x: 48, y: 760, size: 16, font });
  lib.addPage([420, 420]);
  const streamFile = write('xref-stream.pdf', Buffer.from(await lib.save()));
  assert.strictEqual(countPages(streamFile), 2);
  const streamed = await annotated(streamFile);
  assert.ok(streamed.includes(Buffer.from('/Type /XRef')), 'a stream-based file gets an xref stream update');
  console.log('  ✓ xref stream and object streams, update is an xref stream');

  // A second incremental save still finds the page and the first note.
  const once = streamed;
  const secondFile = write('twice.pdf', once);
  const again = appendNotes(secondFile, [{ ...note, id: 'n2', contents: 'Second pass', x: 0.6 }]);
  const twice = Buffer.concat([once, again]);
  const both = (await readAnnotations(twice)).filter(a => a.subtype === 'Text').map(a => a.contents).sort();
  assert.deepStrictEqual(both, ['Move the logo', 'Second pass']);
  console.log('  ✓ a file that was already updated incrementally');

  // /Prev chain: the page object is listed only in the older xref.
  {
    const objs = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n'
    ];
    let body = '%PDF-1.4\n';
    const offsets = [0];
    for (const obj of objs) { offsets.push(Buffer.byteLength(body)); body += obj; }
    const first = Buffer.byteLength(body);
    let xref1 = 'xref\n0 3\n' + entry(0, 65535, 'f', 'spec') + entry(offsets[1], 0, 'n', 'spec') + entry(offsets[2], 0, 'n', 'spec');
    xref1 += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${first}\n%%EOF\n`;
    body += xref1;
    const second = Buffer.byteLength(body);
    let xref2 = 'xref\n3 1\n' + entry(offsets[3], 0, 'n', 'spec');
    xref2 += `trailer\n<< /Size 4 /Prev ${first} /Root 1 0 R >>\nstartxref\n${second}\n%%EOF\n`;
    const file = write('prev.pdf', Buffer.from(body + xref2));
    assert.strictEqual(countPages(file), 1);
    await annotated(file);
    console.log('  ✓ linearised /Prev chain');
  }

  // Hybrid: the page lives only in /XRefStm.
  {
    const chunks = [Buffer.from('%PDF-1.5\n')];
    const at = () => chunks.reduce((n, c) => n + c.length, 0);
    const offsets = [0];
    for (const obj of [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>\nendobj\n'
    ]) {
      offsets.push(at());
      chunks.push(Buffer.from(obj));
    }
    const row = Buffer.alloc(7);
    row[0] = 1;
    row.writeUInt32BE(offsets[3], 1);
    const data = zlib.deflateSync(row);
    const stmAt = at();
    chunks.push(Buffer.from(`6 0 obj\n<< /Type /XRef /Size 6 /W [1 4 2] /Index [3 1] /Filter /FlateDecode /Length ${data.length} >>\nstream\n`));
    chunks.push(data);
    chunks.push(Buffer.from('\nendstream\nendobj\n'));
    const xrefAt = at();
    let xref = 'xref\n0 3\n' + entry(0, 65535, 'f', 'spec') + entry(offsets[1], 0, 'n', 'spec') + entry(offsets[2], 0, 'n', 'spec');
    xref += '6 1\n' + entry(stmAt, 0, 'n', 'spec');
    xref += `trailer\n<< /Size 7 /Root 1 0 R /XRefStm ${stmAt} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
    chunks.push(Buffer.from(xref));
    const file = write('hybrid.pdf', Buffer.concat(chunks));
    assert.strictEqual(countPages(file), 1);
    await annotated(file);
    console.log('  ✓ hybrid /XRefStm');
  }

  // Predictor 12, the form Acrobat puts on xref streams.
  {
    const chunks = [Buffer.from('%PDF-1.5\n')];
    const at = () => chunks.reduce((n, c) => n + c.length, 0);
    const offsets = [0];
    for (const obj of [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n'
    ]) {
      offsets.push(at());
      chunks.push(Buffer.from(obj));
    }
    const rows = [0, 1, 2, 3].map(n => {
      const row = Buffer.alloc(7);
      row[0] = n === 0 ? 0 : 1;
      row.writeUInt32BE(n === 0 ? 0 : offsets[n], 1);
      row.writeUInt16BE(n === 0 ? 65535 : 0, 5);
      return row;
    });
    let prev = Buffer.alloc(7);
    const predicted = [];
    for (const row of rows) {
      predicted.push(2);
      for (let i = 0; i < 7; i++) predicted.push((row[i] - prev[i]) & 255);
      prev = row;
    }
    const data = zlib.deflateSync(Buffer.from(predicted));
    const stmAt = at();
    chunks.push(Buffer.from(`4 0 obj\n<< /Type /XRef /Size 4 /W [1 4 2] /Index [0 4] /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 7 >> /Length ${data.length} /Root 1 0 R >>\nstream\n`));
    chunks.push(data);
    chunks.push(Buffer.from(`\nendstream\nendobj\nstartxref\n${stmAt}\n%%EOF\n`));
    const file = write('predictor.pdf', Buffer.concat(chunks));
    assert.strictEqual(countPages(file), 1);
    await annotated(file);
    console.log('  ✓ xref stream with PNG predictor 12');
  }

  // A classic (InDesign-style) page that already has a comment. The new array
  // must keep that ref, and the rewrite must not chew into the next key.
  {
    const objs = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Annots [6 0 R] /Contents 4 0 R >>\nendobj\n',
      '4 0 obj\n<< /Length 8 >>\nstream\nBT ET\n\nendstream\nendobj\n',
      '6 0 obj\n<< /Type /Annot /Subtype /Text /Rect [10 10 34 34] /Contents (Keep me) /T (Prepress) /C [1 1 0] /F 28 /Name /Comment >>\nendobj\n'
    ];
    let body = '%PDF-1.4\n';
    const offsets = { 0: 0 };
    for (const obj of objs) {
      const num = Number(/^(\d+)/.exec(obj)[1]);
      offsets[num] = Buffer.byteLength(body);
      body += obj;
    }
    const start = Buffer.byteLength(body);
    let xref = 'xref\n0 7\n' + entry(0, 65535, 'f', 'lf');
    for (let n = 1; n <= 6; n++) xref += entry(offsets[n] || 0, n === 5 ? 65535 : 0, n === 5 ? 'f' : 'n', 'lf');
    const file = write('existing.pdf', Buffer.from(body + xref + `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`));
    const src = fs.readFileSync(file);
    const out = Buffer.concat([src, appendNotes(file, [note])]);
    assert.ok(out.subarray(0, src.length).equals(src));
    const texts = (await readAnnotations(out)).filter(a => a.subtype === 'Text').map(a => a.contents).sort();
    assert.deepStrictEqual(texts, ['Keep me', 'Move the logo']);
    console.log('  ✓ an existing comment on a classic page is kept');
  }

  const sample = path.join(__dirname, '../samples/catalogue-V1.pdf');
  assert.strictEqual(countPages(sample), 3);
  await annotated(sample);
  console.log('  ✓ ReportLab catalogue');

  const brokenSrc = classicPdf('lf');
  const at = brokenSrc.lastIndexOf('startxref');
  const broken = Buffer.concat([brokenSrc.subarray(0, at), Buffer.from('startxref\n0\n%%EOF\n')]);
  const brokenFile = write('broken.pdf', broken);
  assert.throws(() => countPages(brokenFile));
  const fell = await annotateFile(brokenFile, [note]);
  assert.strictEqual(fell.mode, 'pdf-lib');
  assert.ok(fell.fallbackFrom);
  const recovered = (await readAnnotations(fell.bytes)).filter(a => a.subtype === 'Text');
  assert.strictEqual(recovered[0].contents, 'Move the logo');
  console.log('  ✓ a small file pdf-lib can still read falls back instead of erroring');

  // A print PDF over the cap must not be handed to pdf-lib: that is the load
  // that exhausted the host heap. A broken trailer past the cap stays an error.
  const fat = Buffer.concat([broken, Buffer.alloc(PDF_LIB_MAX)]);
  const fatFile = write('too-big.pdf', fat);
  await assert.rejects(annotateFile(fatFile, [note]), /bytes/);
  console.log('  ✓ a file over 8 MB is not loaded into pdf-lib');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
