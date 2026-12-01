'use strict';
// Read-only check of a stored proof. Prints the sticky notes a notes download
// would embed and writes the annotated copy to a temp directory.
// It does not write into the job directory.
// Usage: DATA_DIR=/var/data node scripts/notes-verify.js 030750 4
const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectChangeNotes, readAnnotations } = require('../notes-pdf');
const { annotateFile, countPages } = require('../pdf-increment');

const data = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '../data');
const jobNumber = String(process.argv[2] || '030750');
const versionN = Number(process.argv[3] || 4);

function norm(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}
function decodePdfText(raw) {
  const hex = /^<([0-9A-Fa-f\s]+)>$/.exec(raw);
  if (hex) {
    const bytes = Buffer.from(hex[1].replace(/\s+/g, ''), 'hex');
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      let text = '';
      for (let i = 2; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      return text;
    }
    return bytes.toString('latin1');
  }
  const literal = /^\(([\s\S]*)\)$/.exec(raw);
  return literal ? literal[1] : raw;
}
function annotationsFromAppendix(appendix, notes) {
  const text = appendix.toString('latin1');
  const found = [];
  const re = /\/Subtype\s*\/Text\b[\s\S]*?\/Contents\s*(<[0-9A-Fa-f\s]+>|\([^)]*\))[\s\S]*?\/T\s*(<[0-9A-Fa-f\s]+>|\([^)]*\))/g;
  let match;
  while ((match = re.exec(text))) {
    found.push({ text: decodePdfText(match[1]), author: decodePdfText(match[2]) });
  }
  return found.map(item => {
    const note = notes.find(candidate => candidate.contents === item.text);
    return { author: item.author, page: note ? note.page : null, text: item.text };
  });
}
function pagesOf(version) {
  if (Array.isArray(version.files) && version.files.length) {
    return version.files.filter(file => file && file.stored).map(file => ({
      name: file.originalName || 'file',
      stored: file.stored
    }));
  }
  if (version.stored) return [{ name: version.originalName || 'file', stored: version.stored }];
  return [];
}

(async () => {
  const jobsDir = path.join(data, 'jobs');
  const filesDir = path.join(data, 'files');
  if (!fs.existsSync(jobsDir)) throw new Error('No jobs directory at ' + jobsDir);
  const jobs = fs.readdirSync(jobsDir).filter(name => name.endsWith('.json')).map(name => {
    return JSON.parse(fs.readFileSync(path.join(jobsDir, name), 'utf8'));
  });
  const job = jobs.find(item => norm(item.jobNumber) === norm(jobNumber));
  if (!job) throw new Error('Job ' + jobNumber + ' is not in ' + jobsDir);
  const version = (job.versions || []).find(item => item.n === versionN);
  if (!version) throw new Error('Job ' + jobNumber + ' has no version ' + versionN);
  const notes = collectChangeNotes(job, version);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-notes-verify-'));
  const files = [];
  for (const page of pagesOf(version)) {
    const filePath = path.join(filesDir, job.id, page.stored);
    const stat = fs.statSync(filePath);
    let pages = null;
    let countError = null;
    try { pages = countPages(filePath); } catch (err) { countError = err.message; }
    const built = await annotateFile(filePath, notes);
    if (fs.statSync(filePath).mtimeMs !== stat.mtimeMs) throw new Error('Stored file was modified: ' + filePath);
    const output = path.join(outDir, page.stored + '.notes.pdf');
    if (built.mode === 'pdf-lib') fs.writeFileSync(output, built.bytes);
    else {
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(output);
        fs.createReadStream(filePath).on('error', reject).pipe(ws);
        ws.on('error', reject);
        ws.on('finish', () => fs.appendFile(output, built.appendix, err => err ? reject(err) : resolve()));
      });
    }
    if (fs.statSync(filePath).mtimeMs !== stat.mtimeMs) throw new Error('Stored file was modified: ' + filePath);
    const annotations = built.mode === 'increment'
      ? annotationsFromAppendix(built.appendix, notes)
      : (await readAnnotations(fs.readFileSync(output))).filter(item => item.subtype === 'Text').map(item => ({
        author: item.author, page: item.page, text: item.contents
      }));
    files.push({
      file: page.name,
      bytes: stat.size,
      pages,
      countError,
      mode: built.mode,
      fallbackFrom: built.fallbackFrom || null,
      output,
      annotations
    });
  }
  process.stdout.write(JSON.stringify({ job: job.jobNumber, version: versionN, notes: notes.length, outDir, files }, null, 2) + '\n');
})().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
