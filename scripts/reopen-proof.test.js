'use strict';
// Staff can reopen an approved proof so the client can review it again.
// Uses a temp data dir. No SMTP.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybi-reopen-'));
process.env.DATA_DIR = dataDir;
process.env.BASE_PATH = '';
process.env.STUDIO_PASSWORD = 'test-proof';
process.env.PORT = '0';
delete process.env.SMTP_HOST;
delete process.env.NOTIFY_EMAIL;

const { createAppServer, ARCHIVE_AFTER_MS, archivedAtFor, setMailerForTests } = require('../server');

assert.strictEqual(archivedAtFor({
  production: 'no_production',
  versions: [{ feedback: [{ type: 'approve', at: '2020-01-01T00:00:00.000Z', reopenedAt: '2020-01-02T00:00:00.000Z' }] }],
}, Date.now()), null, 'a reopened approval does not keep the job archived');

const studioJs = fs.readFileSync(path.join(__dirname, '../public/assets/studio.js'), 'utf8');
assert.ok(studioJs.includes('data-reopen'), 'the studio job page has a reopen control');
assert.ok(studioJs.includes('Reopen for changes'), 'the button is labelled Reopen for changes');
assert.ok(studioJs.includes('They will not be emailed'), 'the confirm says the client is not emailed');

const sent = [];
setMailerForTests({ sendMail(msg) { sent.push(msg.subject); return Promise.resolve(); } });

function req(server, method, urlPath, { headers = {}, body, studio = true } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (studio) h['X-Studio-Key'] = process.env.STUDIO_PASSWORD;
    if (body != null && !h['Content-Type'] && !Buffer.isBuffer(body)) h['Content-Type'] = 'application/json';
    const r = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    r.end(body == null ? undefined : body);
  });
}
const jobFile = id => path.join(dataDir, 'jobs', id + '.json');
const readJob = id => JSON.parse(fs.readFileSync(jobFile(id), 'utf8'));
const logFile = path.join(dataDir, 'notifications.log');
const logText = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';

(async () => {
  const server = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const fail = m => { console.error('  ✗ ' + m); server.close(); process.exit(1); };
  const check = (cond, m) => { if (!cond) fail(m); console.log('  ✓ ' + m); };
  const pdf = Buffer.from('%PDF-1.1\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  try {
    const num = 'R' + Date.now().toString(36);
    const created = await req(server, 'POST', '/api/jobs', { body: JSON.stringify({ jobNumber: num, clientName: 'Harbour Signs', clientEmail: 'client@example.com', description: 'Window vinyl' }) });
    check(created.status === 201, 'job created');
    const job = created.json;
    const up = await req(server, 'POST', `/api/jobs/${job.id}/versions?name=vinyl.pdf`, { headers: { 'Content-Type': 'application/pdf' }, body: pdf });
    check(up.status === 201, 'proof uploaded');
    const approved = await req(server, 'POST', `/api/review/${num}/decision?k=${job.token}`, {
      studio: false,
      body: JSON.stringify({ type: 'approve', name: 'Priya Raman', note: 'Looks good', version: 1 }),
    });
    check(approved.status === 200 && approved.json.status === 'approved', 'client approval saves');
    const mailAfterApproval = sent.length;
    const logAfterApproval = logText();
    check(mailAfterApproval >= 1, 'approval still notifies staff');

    const locked = await req(server, 'POST', `/api/jobs/${job.id}/reopen`, { studio: false });
    check(locked.status === 401, 'reopen requires the studio login');

    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    const disk = readJob(job.id);
    disk.production = 'no_production';
    disk.versions[0].feedback[0].at = old;
    fs.writeFileSync(jobFile(job.id), JSON.stringify(disk, null, 2));
    const list = await req(server, 'GET', '/api/jobs');
    const archived = list.json.find(j => j.id === job.id);
    const expectArchive = new Date(Date.parse(old) + ARCHIVE_AFTER_MS).toISOString();
    check(archived.archivedAt === expectArchive && archived.status === 'approved', 'the approved job is in the archive');

    const opened = await req(server, 'POST', `/api/jobs/${num}/reopen`);
    check(opened.status === 200 && opened.json.status === 'awaiting_review', 'reopen sets the proof back to awaiting review');
    check(opened.json.archivedAt === null && !Object.prototype.hasOwnProperty.call(readJob(job.id), 'archivedAt'), 'reopen leaves the archive');
    check(opened.json.production === 'no_production', 'production is left as staff set it');
    const approval = opened.json.versions[0].feedback.find(f => f.type === 'approve');
    check(approval && approval.name === 'Priya Raman' && approval.at === old, 'the approval name and time stay in the history');
    check(opened.json.versions[0].reopened && opened.json.versions[0].reopened[0].name === 'Studio' && opened.json.versions[0].reopened[0].at, 'the studio history records who reopened it and when');
    const stored = readJob(job.id);
    const storedApproval = stored.versions[0].feedback.find(f => f.type === 'approve');
    check(storedApproval.reopenedAt && storedApproval.reopenedBy === 'Studio', 'the approval is marked reopened on disk');
    check(stored.versions[0].feedback.some(f => f.type === 'reopen' && f.name === 'Studio' && f.at), 'a reopen entry is stored');
    check(sent.length === mailAfterApproval && logText() === logAfterApproval, 'reopen does not send email');

    const client = await req(server, 'GET', `/api/review/${num}?k=${job.token}`, { studio: false });
    check(client.status === 200 && client.json.status === 'awaiting_review', 'the client link is waiting for a decision again');
    check(!client.json.versions[0].feedback.some(f => f.type === 'reopen'), 'the client payload does not include the studio reopen entry');
    check(client.json.versions[0].feedback.some(f => f.type === 'approve' && f.name === 'Priya Raman'), 'the client history still shows the earlier approval');

    const again = await req(server, 'POST', `/api/jobs/${job.id}/reopen`);
    check(again.status === 409, 'a proof that is not approved cannot be reopened');

    const changes = await req(server, 'POST', `/api/review/${num}/decision?k=${job.token}`, {
      studio: false,
      body: JSON.stringify({ type: 'changes', name: 'Priya Raman', note: 'One more tweak', version: 1 }),
    });
    check(changes.status === 200 && changes.json.status === 'changes_requested', 'the client can request changes after a reopen');
    const denied = await req(server, 'POST', `/api/jobs/${job.id}/reopen`);
    check(denied.status === 409, 'a changes request is not reopened');
    console.log('reopen tests passed');
  } finally {
    server.close();
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
