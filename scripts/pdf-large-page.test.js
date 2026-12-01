'use strict';
// The live 030750 manual is 65,520,309 bytes. Walking its page tree threw
// "Unclosed PDF dict" because an InDesign page dictionary (Page / Resources /
// XObject) is larger than the 256 KB window the reader used to take.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { countPages, appendNotes, annotateFile, appendSummary, pageCountOf, PDF_LIB_MAX } = require('../pdf-increment');
const { readAnnotations } = require('../notes-pdf');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-large-page-'));
const note = { id: 'n1', page: 1, pinned: true, x: 0.2, y: 0.3, contents: 'Move the logo', author: 'Priya Raman', date: '2026-06-01T02:00:00.000Z' };

function xrefFor(objects) {
  let body = '%PDF-1.4\n';
  const offsets = {};
  let max = 0;
  for (const [num, text] of objects) {
    offsets[num] = Buffer.byteLength(body);
    body += text;
    if (num > max) max = num;
  }
  const start = Buffer.byteLength(body);
  let xref = 'xref\n0 ' + (max + 1) + '\n';
  xref += '0000000000 65535 f \n';
  for (let n = 1; n <= max; n++) {
    const off = offsets[n] || 0;
    const kind = offsets[n] == null ? 'f' : 'n';
    const gen = kind === 'f' ? 65535 : 0;
    xref += String(off).padStart(10, '0') + ' ' + String(gen).padStart(5, '0') + ' ' + kind + ' \n';
  }
  return Buffer.from(body + xref + `trailer\n<< /Size ${max + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

(async () => {
  let xobj = '';
  for (let i = 0; i < 20000; i++) xobj += '/Im' + i + ' 10 0 R ';
  const page = '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << /XObject << ' + xobj + ' >> >> >>\nendobj\n';
  assert.ok(Buffer.byteLength(page) > 256 * 1024, 'the page dictionary has to clear the old 256 KB cap');
  const file = path.join(dir, 'huge-resources.pdf');
  const bytes = xrefFor([
    [1, '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'],
    [2, '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n'],
    [3, page],
    [10, '10 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 0 >>\nstream\n\nendstream\nendobj\n']
  ]);
  fs.writeFileSync(file, bytes);
  assert.strictEqual(countPages(file), 1);
  assert.strictEqual(await pageCountOf(file), 1);
  const appendix = appendNotes(file, [note]);
  const out = Buffer.concat([bytes, appendix]);
  assert.ok(out.subarray(0, bytes.length).equals(bytes));
  const notes = (await readAnnotations(out)).filter(item => item.subtype === 'Text');
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].contents, 'Move the logo');
  assert.strictEqual(notes[0].author, 'Priya Raman');
  assert.deepStrictEqual(notes[0].color, [1, 1, 0]);
  assert.ok(notes[0].popup);
  console.log('  ✓ page dictionary larger than 256 KB, three dicts deep');

  // InDesign packs "/Fm1 12 0 R/Fm2 13 0 R" with no space. A 64 KB read can
  // end on the generation digit; that must not be reported as a bad key.
  {
    const head = '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /XObject << ';
    let packed = '';
    let n = 0;
    while (Buffer.byteLength(head + packed) < 65534) {
      packed += '/Fm' + n + ' ' + (1000 + n) + ' 0 R';
      n++;
    }
    packed += '/Last 9999 0 R >> >> >>\nendobj\n';
    const tight = path.join(dir, 'tight-refs.pdf');
    fs.writeFileSync(tight, xrefFor([
      [1, '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'],
      [2, '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n'],
      [3, head + packed]
    ]));
    assert.ok(Buffer.byteLength(head + packed) > 65536);
    assert.strictEqual(countPages(tight), 1);
    const tightOut = Buffer.concat([fs.readFileSync(tight), appendNotes(tight, [note])]);
    const tightNotes = (await readAnnotations(tightOut)).filter(item => item.subtype === 'Text');
    assert.strictEqual(tightNotes[0].contents, 'Move the logo');
    console.log('  ✓ packed object references that cross a 64 KB boundary');
  }

  const summary = Buffer.concat([bytes, appendSummary(file, [note])]);
  assert.strictEqual(countPages(pathOf(summary, 'summary.pdf')), 2);
  assert.ok(summary.includes(Buffer.from('Move the logo')));
  assert.ok(summary.includes(Buffer.from('Priya Raman')));
  console.log('  ✓ summary page keeps the artwork and lists the note');

  // The broken page dictionary is larger than the pdf-lib cap, and the trailer
  // stays at the end of the file so the page count can still be read.
  const preface = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [4 0 R] >>\nendobj\n4 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << ');
  const off1 = Buffer.from('%PDF-1.4\n').length;
  const off2 = off1 + Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n').length;
  const brokenBody = Buffer.concat([preface, Buffer.alloc(PDF_LIB_MAX, 0x20)]);
  const start = brokenBody.length;
  const xref = 'xref\n0 5\n' +
    '0000000000 65535 f \n' +
    String(off1).padStart(10, '0') + ' 00000 n \n' +
    String(off2).padStart(10, '0') + ' 00000 n \n' +
    '0000000000 65535 f \n' +
    String(preface.length).padStart(10, '0') + ' 00000 n \n' +
    `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  const broken = Buffer.concat([brokenBody, Buffer.from(xref)]);
  const brokenFile = path.join(dir, 'broken-large.pdf');
  fs.writeFileSync(brokenFile, broken);
  assert.ok(broken.length > PDF_LIB_MAX);
  assert.strictEqual(await pageCountOf(brokenFile), 1);
  const rescued = await annotateFile(brokenFile, [note]);
  assert.strictEqual(rescued.mode, 'increment');
  assert.ok(rescued.fallbackFrom);
  const rescuedBytes = Buffer.concat([broken, rescued.appendix]);
  assert.ok(rescuedBytes.subarray(0, broken.length).equals(broken));
  assert.ok(rescued.appendix.includes(Buffer.from('Move the logo')));
  assert.ok(rescued.appendix.includes(Buffer.from('/Count 2')));
  console.log('  ✓ a large file that still cannot be annotated downloads with a summary page');
})().catch(err => {
  console.error(err);
  process.exit(1);
});

function pathOf(bytes, name) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}
