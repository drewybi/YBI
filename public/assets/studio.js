import { B, $, $$, esc, chip, fmtDate, fmtSize, api, upload, uploadFiles, toast, copy, dropzone, mountViewer, engineBand, pinsFrom, STATUS } from './common.js';
import { bootRadio, radioPage, syncRadio } from './radio.js';
import { addDays, compareEvents, hhmm, isoParts, mergeOrder, minutesOf, movedOrder, movedTimes, sameSpan } from './cal-move.mjs';
import { QUOTE_LINES, QUOTE_VALIDITY, centsToInput, milliToQty, priceToCents, qtyToMilli, quoteTotals } from './quote-math.mjs';
const app = $('#app');
const jobKey = j => j.jobNumber || j.id;
const jobHref = j => `${B}/studio/${encodeURIComponent(jobKey(j))}`;
const ARROW = '<svg class="ar" viewBox="0 0 18 10" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M0 5h17M12.5 .5 17 5l-4.5 4.5"/></svg>';
let filter = 'all', q = '';
let brand = { id: 'creative', name: 'YBI Creative', email: 'website@ybicreative.com.au', lockup: 'Brand Engineering', site: 'https://www.ybicreative.com.au', siteLabel: 'ybicreative.com.au' };
const fx = () => document.documentElement.dataset.brand === 'fx' || brand.id === 'fx';
const fxMail = () => document.documentElement.dataset.emails !== '0';
const JOB_FILTERS = [['all', 'All'], ['awaiting_review', STATUS.awaiting_review], ['changes_requested', STATUS.changes_requested], ['approved', STATUS.approved], ['archive', 'Archive']];
// Staff tools. Add an entry here to show it in the Tools menu.
const STUDIO_TOOLS = [
  { label: 'DTF Halftone Converter', href: `${B}/studio/halftone` },
  { label: 'YBI Radio', href: `${B}/studio/radio` },
];
const PRODUCTION = [
  ['awaiting_approval', 'Awaiting approval'],
  ['no_production', 'No production required'],
  ['approved_for_production', 'Approved for production'],
];
function productionValue(j) {
  return PRODUCTION.some(([k]) => k === j.production) ? j.production : 'awaiting_approval';
}
function productionSelect(j) {
  const v = productionValue(j);
  const label = j.jobNumber ? `Production for ${j.jobNumber}` : 'Production';
  return `<select class="prod prod--${v}" data-prod="${esc(j.id)}" data-value="${v}" aria-label="${esc(label)}">${PRODUCTION.map(([k, name]) => `<option value="${k}"${k === v ? ' selected' : ''}>${name}</option>`).join('')}</select>`;
}
function bindProduction(scope, after) {
  $$('[data-prod]', scope).forEach(sel => {
    sel.addEventListener('click', e => e.stopPropagation());
    sel.addEventListener('mousedown', e => e.stopPropagation());
    sel.addEventListener('change', async e => {
      e.stopPropagation();
      const id = sel.dataset.prod;
      const prev = sel.dataset.value;
      sel.disabled = true;
      try {
        await api(`${B}/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ production: sel.value }) });
        toast('Production updated');
        after();
      } catch (err) {
        toast(err.message || 'Could not update production');
        sel.value = prev;
        sel.className = `prod prod--${prev}`;
        sel.disabled = false;
      }
    });
  });
}

function band(eyebrow, title, sub = '', right = '') {
  return engineBand(`<div class="eband__row"><div><p class="eyebrow">${eyebrow}</p><h1 class="h1">${title}</h1>${sub ? `<p class="lede">${sub}</p>` : ''}</div>${right}</div>`);
}
const PROOF_ACCEPT = '.pdf,.jpg,.jpeg,.png,.zip,application/pdf,image/jpeg,image/png,application/zip,application/x-zip-compressed';
const PROOF_EMPTY = '<b>Choose a PDF, JPG / PNG, or a ZIP</b> or drop here';
function proofError(files) {
  if (!files.length) return 'Choose one or more PDFs, one or more JPG or PNG files, or a ZIP.';
  if (files.some(f => !/\.(pdf|jpe?g|png|zip)$/i.test(f.name))) return 'Proofs must be PDF, JPG, PNG, or a ZIP.';
  if (files.some(f => /\.zip$/i.test(f.name)) && files.length > 1) return 'A ZIP is one file per version. Upload it on its own, or upload JPG and PNG files together.';
  if (files.some(f => /\.pdf$/i.test(f.name)) && files.some(f => !/\.pdf$/i.test(f.name))) return 'Upload PDFs together, or JPG and PNG files together — not both in one version.';
  return '';
}
function proofSetWord(files, v) {
  const pdfs = v ? v.kind === 'pdf' : files.every(f => /\.pdf$/i.test(f.name));
  return pdfs ? 'PDFs' : 'images';
}
function byFileName(a, b) {
  return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
}
function proofLabel(files) {
  const ordered = [...files].sort(byFileName);
  if (ordered.length === 1) return `<b>${esc(ordered[0].name)}</b> · ${fmtSize(ordered[0].size)}`;
  const names = ordered.map(f => esc(f.name));
  const shown = names.slice(0, 4).join(', ');
  const more = names.length > 4 ? ` + ${names.length - 4} more` : '';
  const total = ordered.reduce((s, f) => s + f.size, 0);
  return `<b>${files.length} ${proofSetWord(files)}</b> · ${fmtSize(total)}<span class="small dim" style="display:block;margin-top:4px">${shown}${more}</span>`;
}
function versionTitle(v) {
  const files = Array.isArray(v.files) ? v.files : [];
  if (files.length < 2) return v.originalName;
  const names = files.map(f => f.name || f.originalName).filter(Boolean).sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }));
  const shown = names.slice(0, 4).join(', ');
  const more = names.length > 4 ? ` + ${names.length - 4} more` : '';
  return `${files.length} ${proofSetWord(files, v)} · ${shown}${more}`;
}
function versionHasChangeText(v) {
  return (v.feedback || []).some(f => f.type === 'changes' && (String(f.note || '').trim() || (f.stickies || []).some(s => String(s.text || '').trim())));
}
function notesDownload(v, jobId) {
  if (!v || v.kind !== 'pdf' || !versionHasChangeText(v)) return '';
  const base = `${B}/api/jobs/${encodeURIComponent(jobId)}/notes.pdf?v=${v.n}`;
  const files = Array.isArray(v.files) ? v.files : [];
  if (files.length < 2) {
    return `<div class="btns notes-dl" style="margin-top:12px"><a class="btn btn--sm" data-notes href="${esc(base)}">Download PDF with client notes</a></div>`;
  }
  const each = files.map((f, i) => `<a class="btn btn--sm btn--ghost" data-notes href="${esc(base + '&file=' + (i + 1))}">${esc(f.name)}</a>`).join('');
  return `<div class="dlall notes-dl"><a class="btn btn--sm" data-notes href="${esc(base)}">Download PDF with client notes</a>${each}<span class="small dim">A zip of each PDF, with Acrobat comments</span></div>`;
}
function downloadRow(v) {
  if (!v.downloadAll || !v.files || v.files.length < 2) return '';
  const word = v.kind === 'pdf' ? 'PDFs' : 'images';
  const each = v.kind === 'pdf' ? v.files.map(f => {
    const href = f.url + (String(f.url).includes('?') ? '&' : '?') + 'download';
    return `<a class="btn btn--sm btn--ghost" href="${esc(href)}">${esc(f.name)}</a>`;
  }).join('') : '';
  return `<div class="dlall"><a class="btn btn--sm" href="${esc(v.downloadAll)}">Download all</a>${each}<span class="small dim">${v.files.length} ${word} · ${fmtSize(v.size)}</span></div>`;
}
function sendProof(jobId, files, note, onProgress) {
  if (files.length === 1) {
    const q = new URLSearchParams({ name: files[0].name });
    if (note) q.set('note', note);
    return upload(`${B}/api/jobs/${jobId}/versions?${q}`, files[0], onProgress);
  }
  const q = new URLSearchParams();
  if (note) q.set('note', note);
  const qs = q.toString();
  return uploadFiles(`${B}/api/jobs/${jobId}/versions${qs ? '?' + qs : ''}`, files, onProgress);
}

async function dashboard() {
  const jobs = await api(B + '/api/jobs');
  const active = jobs.filter(j => !j.archivedAt);
  const counts = { all: active.length, archive: jobs.length - active.length };
  active.forEach(j => counts[j.status] = (counts[j.status] || 0) + 1);
  const heads = fx()
    ? '<th>Job no.</th><th>Client</th><th class="hide-m">Description</th><th>Artwork status</th><th class="hide-m">Version</th><th class="hide-m">Updated</th>'
    : '<th>Job no.</th><th>Client</th><th class="hide-m">Description</th><th>Artwork status</th><th>Production</th><th class="hide-m">Version</th><th class="hide-m">Updated</th>';
  const cols = fx() ? 6 : 7;
  app.innerHTML = band(fx() ? 'YBI FX Studio' : 'YBI Studio · Proofs', fx() ? 'Jobs <span class="ol">list.</span>' : 'Artwork <span class="ol">approvals.</span>', fx() ? 'Quote first, or go straight to artwork proofs. Clients approve on a private link.' : 'Upload a proof, send the link, get a yes — or the changes.', `<button class="btn" data-new>+ New job ${ARROW}</button>`) +
  `<div class="wrap">
   <div class="toolbar"><div class="tabs">${JOB_FILTERS.map(([s, label]) => `<button data-f="${s}" class="${filter === s ? 'on' : ''}">${label} ${counts[s] || 0}</button>`).join('')}</div>
   <input class="search" placeholder="Search job no., client, description…" value="${esc(q)}"></div>
   <table class="jobs"><thead><tr>${heads}</tr></thead><tbody></tbody></table>
  </div>`;
  const tb = $('tbody', app);
  const draw = () => {
    const query = q.trim().toLowerCase();
    const hay = j => `${j.jobNumber} ${j.clientName} ${j.clientCompany} ${j.description}`.toLowerCase();
    const inView = j => filter === 'all' || filter === 'archive' || j.status === filter;
    // A query searches active jobs and Archive together. An empty box stays on the selected filter.
    const list = query
      ? jobs.filter(j => hay(j).includes(query))
      : (filter === 'archive' ? jobs.filter(j => j.archivedAt) : active).filter(inView);
    const empty = !jobs.length ? 'No proofs yet — hit “New job” to create the first one.' : (!query && filter === 'archive' ? (fx() ? 'Nothing in the archive yet.' : 'Nothing in the archive yet. An approved job moves here two days after the client approves it, once production is No production required or Approved for production.') : 'No jobs match.');
    tb.innerHTML = list.length ? list.map(j => {
      const prod = fx() ? '' : `<td class="prodcell">${productionSelect(j)}</td>`;
      return `<tr class="row" data-href="${jobHref(j)}"><td class="num">${j.jobNumber ? esc(j.jobNumber) : '—'}${j.unread ? '<span class="dot" title="New client feedback"></span>' : ''}</td><td class="who">${esc(j.clientName)}${j.clientCompany ? `<div class="small dim">${esc(j.clientCompany)}</div>` : ''}</td><td class="hide-m mute">${esc(j.description.slice(0, 80))}${j.description.length > 80 ? '…' : ''}</td><td>${chip(j.status)}${query && j.archivedAt ? ' <span class="small dim">Archive</span>' : ''}</td>${prod}<td class="hide-m">${j.versions.length ? 'V' + j.versions.at(-1).n : '—'}</td><td class="hide-m small dim">${fmtDate(j.updatedAt)}</td></tr>`;
    }).join('')
      : `<tr><td colspan="${cols}" class="empty">${empty}</td></tr>`;
    $$('tr.row', tb).forEach(r => r.onclick = () => go(r.dataset.href));
    bindProduction(tb, () => dashboard());
  };
  draw();
  $$('[data-f]', app).forEach(b => b.onclick = () => { filter = b.dataset.f; $$('[data-f]', app).forEach(x => x.classList.toggle('on', x === b)); draw(); });
  $('.search', app).oninput = e => { q = e.target.value; draw(); };
  bindNew();
}

function fbHtml(f, v, jobId) {
  const t = f.type === 'approve' ? 'Approved' : 'Changes requested';
  const imgs = f.attachments.filter(a => /\.(png|jpe?g|webp|gif)$/i.test(a.name));
  return `<div class="fb fb--${f.type}"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><span><b>${t}</b> · ${esc(f.name)}</span><span class="small dim">${fmtDate(f.at)}</span></div>
   ${f.note ? `<p>${esc(f.note)}</p>` : ''}
   ${f.stickies?.length ? `<ol class="notelist notelist--ro">${f.stickies.map(s => `<li class="note"><button type="button" class="note__hit" data-sid="${f.id}-${s.n}" data-fb="${f.id}"><span class="note__n" aria-hidden="true">${s.n}</span><span class="note__body"><span class="note__t">${esc(s.text)}</span><span class="note__meta">Page ${s.page}</span></span></button></li>`).join('')}</ol><div class="btns" style="margin-top:14px"><a class="btn btn--sm btn--ghost" href="${B}/api/jobs/${encodeURIComponent(jobId)}/changes.pdf?v=${v.n}&f=${encodeURIComponent(f.id)}">Download changes PDF</a></div>` : ''}
   ${imgs.length ? `<div class="thumbatt">${imgs.map(a => `<a href="${a.url}" target="_blank" rel="noopener"><img src="${a.url}" alt="${esc(a.name)}"></a>`).join('')}</div>` : ''}
   ${f.attachments.length ? `<div class="att">${f.attachments.map(a => `<a href="${a.url}?download">↓ ${esc(a.name)} <span class="dim">${fmtSize(a.size)}</span></a>`).join('')}</div>` : ''}</div>`;
}

function removeProofCopy(j, v) {
  const latest = j.versions.at(-1);
  const only = j.versions.length === 1;
  const had = v.feedback.length > 0;
  const keep = only
    ? 'The job and client link stay, with no proof until you upload a new one.'
    : 'The job, client link and other versions stay.';
  const sees = !only && v === latest ? ' The client will see the previous version.' : '';
  const extra = had ? ' Client notes, stickies and files on this version will be removed too.' : '';
  return `Remove proof V${v.n} (${versionTitle(v)}) from job ${j.jobNumber}? ${keep}${sees}${extra}`;
}

async function jobPage(key, showV) {
  let j = await api(`${B}/api/jobs/${encodeURIComponent(key)}`); const id = j.id;
  if (j.unread) api(`${B}/api/jobs/${id}`, { method: 'PATCH', body: JSON.stringify({ markSeen: true }) }).catch(() => {});
  const latest = j.versions.at(-1); const sel = j.versions.find(v => v.n === +showV) || latest;
  let linkedQuote = null;
  if (j.quoteId) { try { linkedQuote = await api(`${B}/api/quotes/${j.quoteId}`); } catch { /* quote list still works without it */ } }
  const signOff = fx() ? 'YBI FX' : 'YBI Creative';
  const mail = j.clientEmail && fxMail() ? `mailto:${encodeURIComponent(j.clientEmail)}?subject=${encodeURIComponent(`Artwork proof ${j.jobNumber}${latest ? ' — V' + latest.n : ''} ready for review`)}&body=${encodeURIComponent(`Hi ${j.clientName.split(' ')[0]},\n\nYour artwork proof for ${j.jobNumber}${j.description ? ' (' + j.description.split('\n')[0] + ')' : ''} is ready to review:\n\n${j.secureUrl}\n\nYou can approve it or request changes (and attach a file) straight from that page.\n\nThanks,\n${signOff}`)}` : '';
  const phone = j.clientPhone ? `<br><a href="tel:${esc(j.clientPhone)}" class="mute">${esc(j.clientPhone)}</a>` : '';
  const heading = j.jobNumber || String(j.description || '').split('\n')[0].trim().slice(0, 80);
  const reopenBtn = j.status === 'approved' && latest ? `<button type="button" class="btn btn--sm btn--ghost" data-reopen>Reopen for changes</button>` : '';
  const flags = fx()
    ? `<div class="jobflags"><div class="prodlabel"><span class="k">Artwork status</span>${chip(j.status)}</div>${reopenBtn}</div>`
    : `<div class="jobflags"><div class="prodlabel"><span class="k">Artwork status</span>${chip(j.status)}</div><div class="prodlabel"><span class="k">Production</span>${productionSelect(j)}</div>${reopenBtn}</div>`;
  app.innerHTML = band(`<a href="${B}/studio" style="text-decoration:none">← All jobs</a> &nbsp;/&nbsp; Job`, esc(heading), esc(j.clientName) + (j.clientCompany ? ' · ' + esc(j.clientCompany) : ''), flags) +
  `<div class="wrap">
   <div class="panel" style="margin-top:36px"><div class="ver__h"><span class="k" style="margin:0">Client page — send this to ${esc(j.clientName)}</span><button type="button" class="btn btn--sm btn--ghost" data-edit>Edit job</button></div>
    <div class="linkbox"><input readonly value="${esc(j.secureUrl)}" aria-label="Client link" data-main><button class="btn btn--sm" data-copy>Copy link</button><a class="btn btn--sm btn--ghost" href="${esc(j.secureUrl)}" target="_blank" rel="noopener">Open</a>${mail ? `<a class="btn btn--sm btn--ghost" href="${mail}">Email client</a>` : ''}</div>
    <p class="small mute" style="margin:10px 0 0">${j.jobNumber ? 'Private link only. The job number alone won’t open this proof — send this link.' : 'No job number yet. Add one in Edit job and the client link will use it.'}</p>
    <div class="meta">
     <div><span class="k">Description</span>${esc(j.description) || '<span class="dim">—</span>'}</div>
     <div><span class="k">Client</span>${esc(j.clientName)}${phone}${j.clientEmail ? `<br><a href="mailto:${esc(j.clientEmail)}" class="mute">${esc(j.clientEmail)}</a>` : ''}</div>
     <div><span class="k">Contact</span>${esc(j.clientCompany) || '<span class="dim">—</span>'}</div>
     <div><span class="k">Versions</span>${j.versions.length || 0}</div>
     <div><span class="k">Created</span>${fmtDate(j.createdAt)}</div>
     ${fx() && j.surveyId ? `<div><span class="k">Site survey</span><a class="lnk" href="${B}/studio/survey/${esc(j.surveyId)}">Open survey</a></div>` : ''}
     ${j.archivedAt ? `<div><span class="k">Archived</span>${fmtDate(j.archivedAt)}</div>` : ''}
    </div></div>
   <div class="jgrid">
    <div>${sel ? `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:12px;flex-wrap:wrap"><span class="vtag">V${sel.n}${sel === latest ? ' <span class="small dim" style="font-family:var(--sans);font-weight:400;letter-spacing:.1em">LATEST · CLIENT SEES THIS</span>' : ''}</span>
      ${j.versions.length > 1 ? `<select class="vsel" data-vsel>${[...j.versions].reverse().map(v => `<option value="${v.n}" ${v === sel ? 'selected' : ''}>V${v.n} — ${fmtDate(v.uploadedAt)}</option>`).join('')}</select>` : ''}</div><div data-viewer></div>${downloadRow(sel)}${notesDownload(sel, j.id)}` : '<div class="panel empty">No proof uploaded yet. Upload V1 →</div>'}</div>
    <div class="stack">
     ${j.phase === 'quoting' ? `<div class="panel"><p class="eyebrow" style="margin-bottom:10px">Quote${linkedQuote ? ` · V${linkedQuote.version || 1}` : ''}</p><p class="mute" style="margin:0 0 14px">Artwork proofs stay locked until the client approves this quote. Alterations come back here so you can save a revised version.</p>${linkedQuote ? `<p><a class="lnk" href="${B}/studio/quote/${linkedQuote.id}">Open the quote</a></p><div class="btns" style="margin-top:14px"><a class="btn btn--sm" href="${B}/api/quotes/${linkedQuote.id}/pdf">Download PDF</a><button type="button" class="btn btn--sm btn--ghost" data-qcopy>Copy client link</button></div><p class="small mute" style="margin:12px 0 0">${esc(linkedQuote.clientUrl || '')}</p>` : '<p class="dim">Quote details could not be loaded.</p>'}</div>` : `<div class="panel"><p class="eyebrow" style="margin-bottom:16px">${latest ? `Upload new version (V${latest.n + 1})` : 'Upload V1'}</p>
      <p class="small mute" style="margin:0 0 16px">The client link always shows the newest version. Several PDFs, or several JPG or PNG files, become one version in file-name order. Names stay as you uploaded them. A ZIP is kept as that file and downloaded as it was uploaded.</p>
      <div class="drop" tabindex="0" data-vdrop><span class="ico"><svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M7 10V1M3 5l4-4 4 4M1 13h12"/></svg></span><span data-vname>${PROOF_EMPTY}</span><input type="file" multiple accept="${PROOF_ACCEPT}"></div>
      <div class="field" style="margin-top:18px"><label>Note to client <span class="opt">(optional — shown on their page)</span></label><textarea data-vnote style="min-height:70px" placeholder="e.g. Logo enlarged, phone number fixed."></textarea></div>
      <div class="btns" style="margin-top:20px"><button class="btn btn--sm" data-vgo disabled>Upload version</button></div><p class="msg" data-vmsg></p></div>`}
     <div class="panel"><p class="eyebrow" style="margin-bottom:6px">Client feedback &amp; history</p>
      ${j.versions.length ? [...j.versions].reverse().map(v => `<div class="ver"><div class="ver__h"><span class="ver__id"><span class="vtag">V${v.n}</span><span class="small dim">${esc(versionTitle(v))} · ${fmtSize(v.size)} · ${fmtDate(v.uploadedAt)}</span></span><button type="button" class="lnk" data-rmv="${v.n}">Remove proof</button></div>
        ${v.studioNote ? `<p class="small mute" style="margin:8px 0 0">YBI note: ${esc(v.studioNote)}</p>` : ''}
        ${notesDownload(v, j.id)}
        ${v.feedback.length ? [...v.feedback].reverse().map(f => fbHtml(f, v, j.id)).join('') : `<p class="small dim" style="margin:10px 0 0">${v === latest ? 'Waiting on client…' : 'No feedback on this version.'}</p>`}
        ${(v.reopened || []).map(r => `<p class="small mute" style="margin:8px 0 0">Reopened for changes · ${esc(r.name)} · ${fmtDate(r.at)}</p>`).join('')}</div>`).join('') : '<p class="dim small">Nothing yet.</p>'}
     </div>
     <div style="text-align:right"><button class="lnk" data-del>Delete job</button></div>
    </div></div></div>`;
  $('[data-copy]', app).onclick = () => copy($('[data-main]', app).value);
  bindProduction(app, () => jobPage(key, sel && sel.n));
  if (sel) {
    const pinFb = [...sel.feedback].reverse().find(f => f.stickies?.length);
    mountViewer($('[data-viewer]', app), sel, {
      labelledDownload: true,
      pins: pinsFrom(pinFb),
      onSelect: id => $$('.note', app).forEach(li => li.classList.toggle('on', !!li.querySelector(`[data-sid="${id}"]`))),
      onReady: api => {
        $$('[data-sid]', app).forEach(btn => btn.onclick = () => {
          const fb = sel.feedback.find(f => f.id === btn.dataset.fb);
          if (fb) api.setPins(pinsFrom(fb));
          api.select(btn.dataset.sid);
        });
      }
    }).catch(e => $('[data-viewer]', app).innerHTML = `<div class="panel">Could not render: ${esc(e.message)}</div>`);
  }
  const vs = $('[data-vsel]', app); if (vs) vs.onchange = () => jobPage(key, vs.value);
  const qCopy = $('[data-qcopy]', app);
  if (qCopy && linkedQuote) qCopy.onclick = () => copy(linkedQuote.clientUrl);
  let picked = []; const vgo = $('[data-vgo]', app), msg = $('[data-vmsg]', app);
  if (vgo) {
  dropzone($('[data-vdrop]', app), fs => {
    const problem = proofError(fs);
    if (problem) { picked = []; vgo.disabled = true; msg.className = 'msg err'; msg.textContent = problem; $('[data-vname]', app).innerHTML = PROOF_EMPTY; return; }
    picked = fs; msg.className = 'msg'; msg.textContent = ''; $('[data-vname]', app).innerHTML = proofLabel(fs); vgo.disabled = false;
  });
  vgo.onclick = async () => {
    if (!picked.length) return; vgo.disabled = true; msg.className = 'msg';
    const label = picked.length > 1 ? `Uploading ${picked.length} images…` : 'Uploading…';
    try { await sendProof(id, picked, $('[data-vnote]', app).value, p => msg.textContent = `${label} ${Math.round(p * 100)}%`); toast('New version uploaded'); jobPage(key); }
    catch (e) { msg.className = 'msg err'; msg.textContent = e.message; vgo.disabled = false; }
  };
  }
  $('[data-del]', app).onclick = async () => { if (!confirm(`Delete job ${j.jobNumber} and all its files? The client link will stop working.`)) return; await api(`${B}/api/jobs/${id}`, { method: 'DELETE' }); go(B + '/studio'); };
  const reopen = $('[data-reopen]', app);
  if (reopen) reopen.onclick = async () => {
    if (!confirm(`Reopen V${latest.n} for changes? ${j.clientName} can approve or request changes again on the same link. They will not be emailed.`)) return;
    try { await api(`${B}/api/jobs/${id}/reopen`, { method: 'POST' }); toast('Reopened for changes'); jobPage(key, sel && sel.n); }
    catch (e) { toast(e.message); }
  };
  $('[data-edit]', app).onclick = () => openEdit(j);
  $$('[data-rmv]', app).forEach(btn => btn.onclick = async () => {
    const n = +btn.dataset.rmv;
    const v = j.versions.find(x => x.n === n);
    if (!v || !confirm(removeProofCopy(j, v))) return;
    btn.disabled = true;
    try {
      await api(`${B}/api/jobs/${encodeURIComponent(id)}/versions/${n}`, { method: 'DELETE' });
      toast(`V${n} removed`);
      await jobPage(key, sel && sel.n !== n ? sel.n : undefined);
    } catch (e) { toast(e.message); btn.disabled = false; }
  });
}

// Staff calendar — proof jobs, deadlines, meetings and notes. Times are Australia/Melbourne wall-clock values.
const CAL_TZ = 'Australia/Melbourne';
const CAL_COLOURS = [['red', 'Red'], ['blue', 'Blue'], ['green', 'Green'], ['yellow', 'Yellow'], ['purple', 'Purple'], ['grey', 'Grey']];
const CAL_DOW = [0, 1, 2, 3, 4, 5, 6].map(i => new Intl.DateTimeFormat('en-AU', { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 5 + i))));
let calEvents = [], calMode = 'month', calAnchor = '', calSelected = '', editingId = null, editingJobId = null, calGen = 0;
let calDrag = null, calSuppressClick = false, calSaving = 0, moveQueue = Promise.resolve(), confirmedEvents = [];
const DRAG_PX = 6;
const SLOT_H = 22; // keep in sync with .calslot / .caltick height
const weekGridMq = window.matchMedia('(min-width: 801px)');
const colourOf = ev => CAL_COLOURS.some(([name]) => name === ev?.colour) ? ev.colour : 'grey';
const colourSwatches = ({ name = 'ev-colour', labelledBy = 'ev-colour-label', selected = 'grey' } = {}) => `<div class="swatches" role="radiogroup" aria-labelledby="${labelledBy}">${CAL_COLOURS.map(([cname, label]) => `<label class="swatch"><input type="radio" name="${name}" value="${cname}"${cname === selected ? ' checked' : ''}><span class="swatch__box tone-${cname}">${label}</span></label>`).join('')}</div>`;

function melbourneToday() {
  const parts = new Intl.DateTimeFormat('en-AU', { timeZone: CAL_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const g = t => parts.find(p => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function fmtUTC(iso, opts) { const { y, m, d } = isoParts(iso); return new Intl.DateTimeFormat('en-AU', { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d))); }
const longDay = iso => fmtUTC(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = iso => fmtUTC(iso, { day: 'numeric', month: 'short' });
function mondayOf(iso) { const { y, m, d } = isoParts(iso); const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); return addDays(iso, -((wd + 6) % 7)); }
function shiftMonth(iso, delta) {
  const { y, m, d } = isoParts(iso);
  const first = new Date(Date.UTC(y, m - 1 + delta, 1));
  const dim = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, dim))).toISOString().slice(0, 10);
}
function fmtClock(hhmm) {
  const h = +hhmm.slice(0, 2), mi = +hhmm.slice(3, 5);
  const ap = h >= 12 ? 'pm' : 'am';
  return `${h % 12 || 12}:${String(mi).padStart(2, '0')} ${ap}`;
}
function eventSpan(ev) { return { s: String(ev.start).slice(0, 10), e: String(ev.end || ev.start).slice(0, 10) }; }
function eventsOn(iso) {
  return calEvents.filter(ev => { const { s, e } = eventSpan(ev); return iso >= s && iso <= e; }).sort(compareEvents);
}
function timeRange(ev) {
  if (ev.kind === 'job') return 'Proof job';
  const { s, e } = eventSpan(ev);
  if (ev.allDay) return s === e ? 'All day' : `All day · ${shortDay(s)} – ${shortDay(e)}`;
  const st = fmtClock(String(ev.start).slice(11, 16));
  if (!ev.end) return st;
  const en = fmtClock(String(ev.end).slice(11, 16));
  return s === e ? `${st} – ${en}` : `${st} – ${shortDay(e)} ${en}`;
}
function visibleDays() {
  if (calMode === 'week') { const mon = mondayOf(calAnchor); return Array.from({ length: 7 }, (_, i) => addDays(mon, i)); }
  const first = calAnchor.slice(0, 8) + '01';
  const start = mondayOf(first);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
function rangeLabel(days) {
  if (calMode === 'month') return fmtUTC(calAnchor, { month: 'long', year: 'numeric' });
  const a = days[0], b = days[days.length - 1];
  if (a.slice(0, 7) === b.slice(0, 7)) return `${+a.slice(8)}–${+b.slice(8)} ${fmtUTC(a, { month: 'short' })} ${a.slice(0, 4)}`;
  if (a.slice(0, 4) === b.slice(0, 4)) return `${shortDay(a)} – ${shortDay(b)} ${a.slice(0, 4)}`;
  return `${shortDay(a)} ${a.slice(0, 4)} – ${shortDay(b)} ${b.slice(0, 4)}`;
}
function eventButton(ev, iso, pos) {
  const colour = colourOf(ev);
  const onStart = String(ev.start).slice(0, 10) === iso;
  const job = ev.kind === 'job';
  const time = job ? '' : (!ev.allDay && onStart ? fmtClock(String(ev.start).slice(11, 16)) : '');
  const kind = job ? 'job' : 'event';
  const style = pos ? ` style="top:${pos.top}px;height:${pos.height}px;left:calc(${pos.col} * (100% / ${pos.cols}) + 2px);width:calc(100% / ${pos.cols} - 4px)"` : '';
  const tip = job ? ev.title : `${timeRange(ev)} — ${ev.title} — ${colour}`;
  return `<button type="button" class="calev tone-${colour}${ev.allDay ? ' calev--all' : ''}"${style} data-ev="${esc(ev.id)}" data-kind="${kind}" data-colour="${colour}" title="${esc(tip)}">${time ? `<span class="calev__t">${esc(time)}</span>` : ''}<span class="calev__n">${esc(ev.title)}</span></button>`;
}
function splitDay(iso) {
  const all = [], timed = [];
  for (const ev of eventsOn(iso)) {
    if (!ev.allDay && ev.kind !== 'job' && String(ev.start).slice(0, 10) === iso) timed.push(ev);
    else all.push(ev);
  }
  return { all, timed };
}
function weekHasTimed(days) { return days.some(iso => splitDay(iso).timed.length); }
function hourLabel(stamp) {
  const h = +stamp.slice(0, 2);
  return `${h % 12 || 12}${h >= 12 ? 'pm' : 'am'}`;
}
function weekSlots(days) {
  let start = 8 * 60, end = 18 * 60;
  for (const iso of days) {
    for (const ev of splitDay(iso).timed) {
      const st = minutesOf(String(ev.start).slice(11, 16));
      start = Math.min(start, Math.floor(st / 30) * 30);
      let en = st + 30;
      if (ev.end && String(ev.end).slice(0, 10) === iso) en = minutesOf(String(ev.end).slice(11, 16));
      else if (ev.end) en = 24 * 60;
      if (en <= st) en = st + 30;
      end = Math.max(end, Math.ceil(en / 30) * 30);
    }
  }
  start = Math.max(0, start);
  end = Math.min(24 * 60, Math.max(end, start + 60));
  const out = [];
  for (let m = start; m < end; m += 30) out.push(hhmm(m));
  return out;
}
function layoutTimed(events, origin) {
  const items = events.map(ev => {
    const st = minutesOf(String(ev.start).slice(11, 16));
    const startDay = String(ev.start).slice(0, 10);
    const endDay = ev.end ? String(ev.end).slice(0, 10) : '';
    let en;
    if (ev.end && endDay === startDay) en = minutesOf(String(ev.end).slice(11, 16));
    else if (ev.end) en = 24 * 60;
    else en = st + 30;
    if (en <= st) en = st + 30;
    return { ev, start: st, end: en, col: 0, cols: 1 };
  }).sort((a, b) => a.start - b.start || b.end - a.end);
  const colEnds = [];
  for (const it of items) {
    let c = colEnds.findIndex(end => end <= it.start);
    if (c < 0) { c = colEnds.length; colEnds.push(it.end); }
    else colEnds[c] = it.end;
    it.col = c;
  }
  for (const it of items) {
    let n = it.col + 1;
    for (const other of items) {
      if (other.start < it.end && it.start < other.end) n = Math.max(n, other.col + 1);
    }
    it.cols = n;
  }
  return items.map(it => ({
    ev: it.ev,
    col: it.col,
    cols: it.cols,
    top: ((it.start - origin) / 30) * SLOT_H,
    height: Math.max(18, ((it.end - it.start) / 30) * SLOT_H - 2)
  }));
}
function monthHtml(days) {
  const month = calAnchor.slice(0, 7), today = melbourneToday();
  const head = CAL_DOW.map(d => `<div class="caldow">${d}</div>`).join('');
  const cells = days.map(iso => {
    const list = eventsOn(iso);
    const cls = ['calcell', iso.slice(0, 7) !== month ? 'is-out' : '', iso === today ? 'is-today' : '', iso === calSelected ? 'is-sel' : '', list.length ? 'is-busy' : ''].filter(Boolean).join(' ');
    const dots = list.slice(0, 4).map(ev => `<span class="caldot tone-${colourOf(ev)}" aria-hidden="true"></span>`).join('');
    return `<div class="${cls}" data-day="${iso}" aria-label="${esc(longDay(iso))}"><span class="calcell__d">${+iso.slice(8)}</span>${list.length ? `<span class="caldots">${dots}</span>` : ''}${list.map(ev => eventButton(ev, iso)).join('')}</div>`;
  }).join('');
  return `<div class="calgrid" aria-label="${esc(rangeLabel(days))}">${head}${cells}</div>`;
}
function weekDay(iso, today, grid) {
  const cls = ['calday', iso === today ? 'is-today' : '', iso === calSelected ? 'is-sel' : ''].filter(Boolean).join(' ');
  const list = grid ? splitDay(iso).all : eventsOn(iso);
  const body = list.length ? list.map(ev => eventButton(ev, iso)).join('') : (grid ? '' : '<p class="small dim calday__empty">Nothing scheduled</p>');
  return `<section class="${cls}" data-day="${iso}"><div class="calday__h"><button type="button" data-pick="${iso}">${esc(fmtUTC(iso, { weekday: 'short', day: 'numeric', month: 'short' }))}</button><button type="button" class="lnk" data-add-day="${iso}">Add</button></div><div class="calday__all">${body}</div></section>`;
}
function weekHtml(days) {
  const today = melbourneToday();
  const grid = weekGridMq.matches && weekHasTimed(days);
  if (!grid) return `<div class="calweek">${days.map(iso => weekDay(iso, today, false)).join('')}</div>`;
  const slots = weekSlots(days);
  const origin = minutesOf(slots[0]);
  const heads = `<div class="calgutter" aria-hidden="true"></div>${days.map(iso => weekDay(iso, today, true)).join('')}`;
  const ticks = `<div class="calgutter calgutter--times" aria-hidden="true">${slots.map(s => `<div class="caltick${s.slice(3) === '00' ? ' is-hour' : ''}">${s.slice(3) === '00' ? esc(hourLabel(s)) : ''}</div>`).join('')}</div>`;
  const cols = days.map(iso => {
    const mark = [iso === today ? 'is-today' : '', iso === calSelected ? 'is-sel' : ''].filter(Boolean).join(' ');
    const slotDivs = slots.map(s => `<div class="calslot${s.slice(3) === '00' ? ' is-hour' : ''}" data-slot="${s}"></div>`).join('');
    const chips = layoutTimed(splitDay(iso).timed, origin).map(pos => eventButton(pos.ev, iso, pos)).join('');
    return `<div class="calhours ${mark}" data-day="${iso}">${slotDivs}${chips}</div>`;
  }).join('');
  return `<div class="calweek has-hours"><div class="calweek__heads">${heads}</div><div class="caltimescroll"><div class="caltimesheet">${ticks}${cols}</div></div></div>`;
}
function dayRow(ev) {
  const colour = colourOf(ev);
  const open = ev.kind === 'job' && ev.href ? `<a class="lnk" href="${esc(ev.href)}">Open job</a>` : '';
  return `<div class="calpick__row tone-${colour}" data-kind="${ev.kind === 'job' ? 'job' : 'event'}" data-colour="${colour}"><button type="button" class="calpick__ev" data-ev="${esc(ev.id)}"><span class="k">${esc(timeRange(ev))}</span><b>${esc(ev.title)}</b>${ev.notes ? `<p>${esc(ev.notes)}</p>` : ''}</button>${open}</div>`;
}
function dayPanel(iso) {
  const list = eventsOn(iso);
  const rows = list.length ? list.map(dayRow).join('') : '<p class="dim" style="margin:8px 0 0">Nothing on this day. Add a deadline, meeting or note.</p>';
  return `<section class="panel calpick" aria-live="polite"><div class="calpick__h"><h2 class="h3">${esc(longDay(iso))}</h2><button type="button" class="btn btn--sm" data-add-day="${iso}">Add event</button></div>${rows}</section>`;
}
function renderCal() {
  const days = visibleDays();
  if (!days.includes(calSelected)) calSelected = days.includes(calAnchor) ? calAnchor : days[0];
  if (!$('[data-cal-root]', app)) {
    app.innerHTML = band(`<a href="${B}/studio" style="text-decoration:none">← All jobs</a>`, 'Staff <span class="ol">calendar.</span>', 'Proof jobs show up on their own, with deadlines and meetings. Drag an event to another day, or slide it within the day to change the order. Times are Australia/Melbourne.', `<button class="btn" type="button" data-cal-new>New event ${ARROW}</button>`) +
      '<div class="wrap cal" data-cal-root><div data-cal-body></div></div>';
  }
  const root = $('[data-cal-root]', app);
  root.dataset.cal = calMode;
  $('[data-cal-body]', root).innerHTML = `<div class="calbar">
      <div class="calnav"><button class="ibtn" type="button" data-cal-prev aria-label="${calMode === 'week' ? 'Previous week' : 'Previous month'}">‹</button><h2 class="caltitle">${esc(rangeLabel(days))}</h2><button class="ibtn" type="button" data-cal-next aria-label="${calMode === 'week' ? 'Next week' : 'Next month'}">›</button></div>
      <div class="calbar__r">
        <div class="tabs" role="tablist"><button type="button" data-cal-mode="month" class="${calMode === 'month' ? 'on' : ''}" role="tab" aria-selected="${calMode === 'month'}">Month</button><button type="button" data-cal-mode="week" class="${calMode === 'week' ? 'on' : ''}" role="tab" aria-selected="${calMode === 'week'}">Week</button></div>
        <button type="button" class="btn btn--sm btn--ghost" data-cal-today>Today</button>
        <button type="button" class="btn btn--sm" data-cal-new>New event</button>
      </div>
    </div>
    <p class="small dim calhint">Drag an event onto a day to reschedule it. Slide a chip up or down on the same day to change the order. In week view, drop a timed event on a time to change the clock.</p>
    ${calMode === 'month' ? monthHtml(days) : weekHtml(days)}
    ${dayPanel(calSelected)}`;
  const pick = iso => { calSelected = iso; if (calMode === 'month' && iso.slice(0, 7) !== calAnchor.slice(0, 7)) calAnchor = iso; renderCal(); };
  $('[data-cal-prev]', root).onclick = () => { calAnchor = calMode === 'week' ? addDays(calAnchor, -7) : shiftMonth(calAnchor, -1); renderCal(); };
  $('[data-cal-next]', root).onclick = () => { calAnchor = calMode === 'week' ? addDays(calAnchor, 7) : shiftMonth(calAnchor, 1); renderCal(); };
  $('[data-cal-today]', root).onclick = () => { calAnchor = calSelected = melbourneToday(); renderCal(); };
  $$('[data-cal-mode]', root).forEach(b => b.onclick = () => { calMode = b.dataset.calMode; renderCal(); });
  $$('[data-cal-new]', app).forEach(b => b.onclick = () => openEvent(null, calSelected || calAnchor));
  $$('[data-day]', root).forEach(cell => cell.onclick = e => {
    if (calSuppressClick) return;
    if (e.target.closest('[data-ev],[data-add-day],[data-pick]')) return;
    pick(cell.dataset.day);
  });
  $$('[data-pick]', root).forEach(b => b.onclick = () => pick(b.dataset.pick));
  $$('[data-add-day]', root).forEach(b => b.onclick = () => openEvent(null, b.dataset.addDay));
  $$('[data-ev]', root).forEach(b => b.onclick = e => {
    if (calSuppressClick) return;
    e.stopPropagation();
    const ev = calEvents.find(x => x.id === b.dataset.ev);
    if (ev) openEvent(ev);
  });
}
async function calendar() {
  const gen = ++calGen;
  const data = await api(B + '/api/calendar/events');
  if (gen !== calGen || (calDrag && calDrag.moved) || calSaving) return;
  calEvents = data.events || [];
  confirmedEvents = calEvents.map(x => ({ ...x }));
  if (!calAnchor) calAnchor = melbourneToday();
  renderCal();
}
function spansMatch(ev, start, end) {
  return !!ev && String(ev.start) === String(start) && String(ev.end || '') === String(end || '');
}
function cssEscape(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1'); }
function swallowNextClick() {
  calSuppressClick = true;
  setTimeout(() => { calSuppressClick = false; }, 0);
}
function teardownDrag() {
  document.querySelectorAll('.calev.is-dragging').forEach(el => el.classList.remove('is-dragging'));
  document.querySelectorAll('.is-drop, .is-drop-day, .is-insert-before, .is-insert-after').forEach(el => el.classList.remove('is-drop', 'is-drop-day', 'is-insert-before', 'is-insert-after'));
  if (calDrag && calDrag.ghost) calDrag.ghost.remove();
  document.body.classList.remove('is-cal-drag');
  calDrag = null;
}
function dayList(root, day) {
  const cell = $(`.calcell[data-day="${day}"]`, root);
  if (cell) return cell;
  return $(`.calday[data-day="${day}"] .calday__all`, root);
}
function reorderAt(x, y, drag) {
  const root = $('[data-cal-root]');
  if (!root || !drag || !drag.reorderable) return null;
  const stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
  let day = null;
  for (const el of stack) {
    if (!el || !el.closest || !root.contains(el)) continue;
    if (el.closest('.calhours')) return null;
    const host = el.closest('.calcell[data-day], .calday[data-day]');
    if (!host || !root.contains(host)) continue;
    day = host.dataset.day;
    break;
  }
  if (day !== drag.fromDay) return null;
  const list = dayList(root, day);
  if (!list) return null;
  const chips = [...list.querySelectorAll('.calev')].filter(el => !el.classList.contains('calev--ghost'));
  const ids = chips.map(el => el.dataset.ev).filter(Boolean);
  if (!ids.includes(drag.id)) return null;
  const others = chips.filter(el => el.dataset.ev !== drag.id);
  let index = others.length;
  for (let i = 0; i < others.length; i++) {
    const r = others[i].getBoundingClientRect();
    if (y < r.top + Math.max(r.height, 1) / 2) { index = i; break; }
  }
  return { day, index, ids };
}
function paintInsert(reorder) {
  document.querySelectorAll('.is-insert-before, .is-insert-after').forEach(el => el.classList.remove('is-insert-before', 'is-insert-after'));
  if (!reorder || !calDrag) return;
  const root = $('[data-cal-root]');
  const list = root && dayList(root, reorder.day);
  if (!list) return;
  const others = [...list.querySelectorAll('.calev')].filter(el => el.dataset.ev !== calDrag.id && !el.classList.contains('calev--ghost'));
  if (reorder.index < others.length) others[reorder.index].classList.add('is-insert-before');
  else if (others.length) others[others.length - 1].classList.add('is-insert-after');
}
function dropTargetAt(x, y) {
  const root = $('[data-cal-root]');
  if (!root) return null;
  const stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
  for (const el of stack) {
    if (!el || !el.closest) continue;
    const day = el.closest('[data-day]');
    if (!day || !root.contains(day)) continue;
    const hours = el.closest('.calhours');
    const slotEl = el.closest('[data-slot]');
    const slot = hours && slotEl && hours.contains(slotEl) ? slotEl.dataset.slot : null;
    return { day: day.dataset.day, slot };
  }
  return null;
}
function paintDrop(drop) {
  document.querySelectorAll('.is-drop, .is-drop-day').forEach(el => el.classList.remove('is-drop', 'is-drop-day'));
  const root = $('[data-cal-root]');
  if (!drop || !root) return;
  $$(`[data-day="${drop.day}"]`, root).forEach(el => el.classList.add(drop.slot ? 'is-drop-day' : 'is-drop'));
  if (drop.slot) {
    const slot = $(`.calhours[data-day="${drop.day}"] [data-slot="${drop.slot}"]`, root);
    if (slot) slot.classList.add('is-drop');
  }
}
function beginCalDrag(e) {
  const drag = calDrag;
  drag.moved = true;
  document.body.classList.add('is-cal-drag');
  const root = $('[data-cal-root]');
  const ev = calEvents.find(x => x.id === drag.id);
  drag.timed = !!(ev && !ev.allDay && ev.kind !== 'job');
  if (root) $$(`.calev[data-ev="${cssEscape(drag.id)}"]`, root).forEach(el => el.classList.add('is-dragging'));
  const ghost = drag.chip.cloneNode(true);
  ghost.classList.remove('is-dragging');
  ghost.removeAttribute('style');
  ghost.classList.add('calev--ghost');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.tabIndex = -1;
  document.body.append(ghost);
  drag.ghost = ghost;
  drag.timeLabel = ghost.querySelector('.calev__t')?.textContent || '';
  try { drag.chip.setPointerCapture(e.pointerId); } catch { /* detached chip */ }
}
function moveGhost(e, drop) {
  const drag = calDrag;
  if (!drag || !drag.ghost) return;
  const w = drag.ghost.offsetWidth || 168;
  const h = drag.ghost.offsetHeight || 36;
  let left = e.clientX + 12, top = e.clientY + 10;
  if (left + w > window.innerWidth - 8) left = Math.max(8, e.clientX - w - 12);
  if (top + h > window.innerHeight - 8) top = Math.max(8, e.clientY - h - 12);
  drag.ghost.style.left = `${Math.round(left)}px`;
  drag.ghost.style.top = `${Math.round(top)}px`;
  const label = drag.timed && drag.ghost.querySelector('.calev__t');
  if (label) label.textContent = drop && drop.slot ? fmtClock(drop.slot) : drag.timeLabel;
}
function daySpanChanged(ev, next) {
  return String(ev.start).slice(0, 10) !== String(next.start).slice(0, 10)
    || String(ev.end || ev.start).slice(0, 10) !== String(next.end || next.start).slice(0, 10);
}
function commitReorder(day, ids) {
  if (!ids.length || ids.some(id => !calEvents.some(ev => ev.id === id))) {
    toast('That event is no longer on the calendar');
    return;
  }
  const rank = new Map(ids.map((id, i) => [id, i]));
  const changed = ids.some(id => (calEvents.find(ev => ev.id === id).dayOrder ?? null) !== rank.get(id));
  if (!changed) return;
  calEvents = calEvents.map(ev => rank.has(ev.id) ? { ...ev, dayOrder: rank.get(ev.id) } : ev);
  renderCal();
  calSaving++;
  moveQueue = moveQueue.then(async () => {
    try {
      await api(`${B}/api/calendar/order`, { method: 'PATCH', body: JSON.stringify({ date: day, ids }) });
      confirmedEvents = confirmedEvents.map(ev => rank.has(ev.id) ? { ...ev, dayOrder: rank.get(ev.id) } : ev);
      const still = ids.every(id => (calEvents.find(ev => ev.id === id)?.dayOrder ?? null) === rank.get(id));
      if (still) toast('Order saved');
    } catch (err) {
      const still = ids.every(id => (calEvents.find(ev => ev.id === id)?.dayOrder ?? null) === rank.get(id));
      if (still) {
        calEvents = calEvents.map(ev => {
          if (!rank.has(ev.id)) return ev;
          const prev = confirmedEvents.find(x => x.id === ev.id);
          return prev ? { ...ev, dayOrder: prev.dayOrder ?? null } : ev;
        });
        renderCal();
      }
      toast(err.message || 'Couldn’t save that order');
    } finally { calSaving--; }
  }).catch(() => {});
}
function applyReorder(from, reorder) {
  const nextContainer = movedOrder(reorder.ids, from.id, reorder.index);
  if (nextContainer.every((id, i) => id === reorder.ids[i])) return false;
  const full = eventsOn(reorder.day).map(ev => ev.id);
  commitReorder(reorder.day, mergeOrder(full, reorder.ids, nextContainer));
  return true;
}
function commitMove(from, drop) {
  const ev = calEvents.find(x => x.id === from.id);
  if (!ev) { toast('That event is no longer on the calendar'); return; }
  const slot = ev.allDay || ev.kind === 'job' ? null : drop.slot;
  const next = movedTimes(ev, from.fromDay, drop.day, slot);
  if (sameSpan(ev, next)) return;
  const prevSelected = calSelected;
  const kind = ev.kind, allDay = !!ev.allDay, id = ev.id;
  const jobKey = ev.jobId || ev.jobNumber;
  const dayChanged = daySpanChanged(ev, next);
  calEvents = calEvents.map(x => x.id === id ? { ...x, start: next.start, end: next.end, ...(dayChanged ? { dayOrder: null } : {}) } : x);
  calSelected = drop.day;
  renderCal();
  const day = shortDay(String(next.start).slice(0, 10));
  const label = kind === 'job' ? `Job moved to ${day}` : (allDay ? `Moved to ${day}` : `Moved to ${day} · ${fmtClock(String(next.start).slice(11, 16))}`);
  const url = kind === 'job'
    ? `${B}/api/calendar/jobs/${encodeURIComponent(jobKey)}`
    : `${B}/api/calendar/events/${encodeURIComponent(id)}`;
  const body = kind === 'job' ? { date: String(next.start).slice(0, 10) } : { start: next.start, end: next.end };
  if (dayChanged) body.dayOrder = null;
  calSaving++;
  moveQueue = moveQueue.then(async () => {
    try {
      await api(url, { method: 'PATCH', body: JSON.stringify(body) });
      confirmedEvents = confirmedEvents.map(x => x.id === id ? { ...x, start: next.start, end: next.end, ...(dayChanged ? { dayOrder: null } : {}) } : x);
      if (spansMatch(calEvents.find(x => x.id === id), next.start, next.end)) toast(label);
    } catch (err) {
      if (!spansMatch(calEvents.find(x => x.id === id), next.start, next.end)) return;
      const prev = confirmedEvents.find(x => x.id === id);
      if (prev) calEvents = calEvents.map(x => x.id === id ? { ...prev } : x);
      if (calSelected === drop.day) calSelected = prevSelected;
      renderCal();
      toast(err.message || 'Couldn’t move that');
    } finally { calSaving--; }
  }).catch(() => {});
}
function onCalPointerDown(e) {
  if (e.button !== 0 || calDrag) return;
  const chip = e.target.closest && e.target.closest('.calev[data-ev]');
  const root = $('[data-cal-root]');
  if (!chip || !root || !root.contains(chip)) return;
  const dayEl = chip.closest('[data-day]');
  if (!dayEl) return;
  calDrag = { id: chip.dataset.ev, fromDay: dayEl.dataset.day, x: e.clientX, y: e.clientY, pointerId: e.pointerId, moved: false, chip, reorderable: !chip.closest('.calhours') };
}
function onCalPointerMove(e) {
  const drag = calDrag;
  if (!drag || e.pointerId !== drag.pointerId) return;
  if (!drag.moved) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (dx * dx + dy * dy < DRAG_PX * DRAG_PX) return;
    beginCalDrag(e);
  }
  e.preventDefault();
  const drop = dropTargetAt(e.clientX, e.clientY);
  const reorder = reorderAt(e.clientX, e.clientY, drag);
  if (reorder) { paintDrop(null); paintInsert(reorder); }
  else { paintInsert(null); paintDrop(drop); }
  moveGhost(e, reorder ? null : drop);
}
function onCalPointerUp(e) {
  const drag = calDrag;
  if (!drag || e.pointerId !== drag.pointerId) return;
  const moved = drag.moved;
  const reorder = moved ? reorderAt(e.clientX, e.clientY, drag) : null;
  const drop = moved ? dropTargetAt(e.clientX, e.clientY) : null;
  const from = { id: drag.id, fromDay: drag.fromDay };
  teardownDrag();
  if (!moved) return;
  swallowNextClick();
  if (reorder && applyReorder(from, reorder)) return;
  if (drop) commitMove(from, drop);
}
function onCalPointerCancel(e) {
  if (!calDrag || (e && e.pointerId !== calDrag.pointerId)) return;
  const moved = calDrag.moved;
  teardownDrag();
  if (moved) swallowNextClick();
}
document.addEventListener('pointerdown', onCalPointerDown);
document.addEventListener('pointermove', onCalPointerMove, { passive: false });
document.addEventListener('pointerup', onCalPointerUp);
document.addEventListener('pointercancel', onCalPointerCancel);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && calDrag) onCalPointerCancel({ pointerId: calDrag.pointerId }); });
document.addEventListener('click', e => {
  if (!calSuppressClick) return;
  calSuppressClick = false;
  e.preventDefault();
  e.stopPropagation();
}, true);
function ensureEventModal() {
  let modal = $('#evModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.className = 'modal'; modal.id = 'evModal'; modal.hidden = true;
  modal.innerHTML = `<form class="panel" id="evForm" novalidate autocomplete="off">
    <div class="modal__h"><h2 class="h3" data-ev-h>New event</h2><button type="button" class="ibtn" data-ev-close aria-label="Close">✕</button></div>
    <p class="small mute" data-ev-job hidden>This proof is on the calendar automatically. Change its day or colour here — the job stays on its studio page.</p>
    <p class="small" data-ev-job-notes hidden></p>
    <div class="grid2">
      <div class="field field--full"><label for="ev-title">Title</label><input id="ev-title" maxlength="200" placeholder="Deadline, meeting, note…"></div>
      <label class="check field--full" data-ev-allday-row><input id="ev-allday" type="checkbox"> All day</label>
      <div class="field"><label for="ev-sd" id="ev-sd-label">Start date</label><input id="ev-sd" type="date" min="2000-01-01" max="2100-12-31" required></div>
      <div class="field" data-ev-st><label for="ev-st">Start time <span class="opt">(Melbourne)</span></label><input id="ev-st" type="time"></div>
      <div class="field" data-ev-ed><label for="ev-ed">End date <span class="opt">(optional)</span></label><input id="ev-ed" type="date" min="2000-01-01" max="2100-12-31"></div>
      <div class="field" data-ev-et><label for="ev-et">End time <span class="opt">(optional)</span></label><input id="ev-et" type="time"></div>
      <div class="field field--full" data-ev-notes-row><label for="ev-notes">Notes <span class="opt">(optional)</span></label><textarea id="ev-notes" maxlength="4000" style="min-height:90px" placeholder="Who’s coming, where, what to bring…"></textarea></div>
      <div class="field field--full"><span class="k" id="ev-colour-label">Colour</span>${colourSwatches()}</div>
    </div>
    <div class="btns" style="margin-top:30px"><button class="btn" type="submit" id="ev-save">Save event</button><a class="btn btn--ghost" data-ev-open href="${B}/studio" hidden>Open job</a><button type="button" class="btn btn--ghost" data-ev-close>Cancel</button><button type="button" class="btn btn--ghost" data-ev-del hidden>Delete</button></div>
    <p class="msg" data-ev-msg></p>
  </form>`;
  document.body.append(modal);
  const close = () => { modal.hidden = true; };
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  $$('[data-ev-close]', modal).forEach(b => b.onclick = close);
  $('#ev-allday', modal).onchange = syncEventFields;
  $('#evForm', modal).onsubmit = saveEvent;
  $('[data-ev-del]', modal).onclick = deleteEvent;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) close(); });
  return modal;
}
function selectedColour() {
  const el = $('#evForm input[name="ev-colour"]:checked');
  return CAL_COLOURS.some(([name]) => name === el?.value) ? el.value : 'grey';
}
function setColour(c) {
  const want = CAL_COLOURS.some(([name]) => name === c) ? c : 'grey';
  $$('#evForm input[name="ev-colour"]').forEach(el => { el.checked = el.value === want; });
}
function syncEventFields() {
  const jobMode = !!editingJobId;
  const allDay = $('#ev-allday').checked;
  $('[data-ev-job]').hidden = !jobMode;
  const jobNotes = $('[data-ev-job-notes]');
  jobNotes.hidden = !jobMode || !jobNotes.textContent;
  $('[data-ev-allday-row]').hidden = jobMode;
  $('[data-ev-ed]').hidden = jobMode;
  $('[data-ev-notes-row]').hidden = jobMode;
  $('[data-ev-st]').hidden = jobMode || allDay;
  $('[data-ev-et]').hidden = jobMode || allDay;
}
function openEvent(ev, day) {
  const modal = ensureEventModal();
  const jobMode = !!(ev && ev.kind === 'job');
  editingId = ev && !jobMode ? ev.id : null;
  editingJobId = jobMode ? ev.jobId : null;
  $('[data-ev-h]', modal).textContent = jobMode ? 'Proof on the calendar' : (ev ? 'Edit event' : 'New event');
  $('[data-ev-del]', modal).hidden = !editingId;
  $('#ev-save').textContent = jobMode ? 'Save' : 'Save event';
  const open = $('[data-ev-open]', modal);
  open.hidden = !jobMode;
  if (jobMode) open.href = ev.href || `${B}/studio`;
  const jobNotes = $('[data-ev-job-notes]', modal);
  jobNotes.textContent = jobMode ? (ev.notes || '') : '';
  jobNotes.hidden = !jobMode || !ev.notes;
  const msg = $('[data-ev-msg]', modal); msg.className = 'msg'; msg.textContent = '';
  const dayIso = day || (ev ? String(ev.start).slice(0, 10) : melbourneToday());
  const title = $('#ev-title');
  title.readOnly = jobMode;
  title.value = ev ? ev.title : '';
  $('#ev-sd-label').textContent = jobMode ? 'Calendar date' : 'Start date';
  $('#ev-allday').checked = jobMode ? true : !!(ev && ev.allDay);
  $('#ev-sd').value = ev ? String(ev.start).slice(0, 10) : dayIso;
  $('#ev-st').value = ev && !ev.allDay ? String(ev.start).slice(11, 16) : '09:00';
  $('#ev-ed').value = ev && ev.end ? String(ev.end).slice(0, 10) : '';
  $('#ev-et').value = ev && ev.end && !ev.allDay ? String(ev.end).slice(11, 16) : '';
  $('#ev-notes').value = ev && !jobMode ? (ev.notes || '') : '';
  setColour(ev ? ev.colour : 'grey');
  syncEventFields();
  modal.hidden = false;
  (jobMode ? $('#ev-sd') : title).focus();
}
function eventPayload() {
  const allDay = $('#ev-allday').checked;
  const title = $('#ev-title').value.trim();
  const sd = $('#ev-sd').value, st = $('#ev-st').value, ed = $('#ev-ed').value, et = $('#ev-et').value;
  const colour = selectedColour();
  if (editingJobId) {
    if (!sd) return { error: 'Add a date.' };
    return { body: { date: sd, colour }, day: sd };
  }
  if (!title) return { error: 'Add a title.' };
  if (!sd) return { error: 'Add a start date.' };
  if (!allDay && !st) return { error: 'Add a start time, or mark it as all day.' };
  let end = null;
  if (allDay) { if (ed) end = ed; }
  else if (ed || et) {
    if (!ed || !et) return { error: 'Add both an end date and time, or leave the end blank.' };
    end = `${ed}T${et}`;
  }
  return { body: { title, allDay, start: allDay ? sd : `${sd}T${st}`, end, notes: $('#ev-notes').value, colour }, day: sd };
}
async function saveEvent(e) {
  e.preventDefault();
  const msg = $('[data-ev-msg]'), built = eventPayload();
  msg.className = 'msg'; msg.textContent = '';
  if (built.error) { msg.className = 'msg err'; msg.textContent = built.error; return; }
  const go = $('#ev-save'); go.disabled = true;
  try {
    const url = editingJobId ? `${B}/api/calendar/jobs/${encodeURIComponent(editingJobId)}` : (editingId ? `${B}/api/calendar/events/${editingId}` : B + '/api/calendar/events');
    const method = editingJobId || editingId ? 'PATCH' : 'POST';
    await api(url, { method, body: JSON.stringify(built.body) });
    $('#evModal').hidden = true;
    toast(editingJobId ? 'Job updated on the calendar' : (editingId ? 'Event updated' : 'Event added'));
    calAnchor = calSelected = built.day;
    await calendar();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
  finally { go.disabled = false; }
}
async function deleteEvent() {
  if (!editingId || !confirm('Delete this event?')) return;
  const btn = $('[data-ev-del]'), msg = $('[data-ev-msg]');
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '';
  try {
    await api(`${B}/api/calendar/events/${editingId}`, { method: 'DELETE' });
    $('#evModal').hidden = true;
    toast('Event deleted');
    await calendar();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
  finally { btn.disabled = false; }
}

async function settings() {
  const s = await api(B + '/api/settings');
  const placeholder = 'drew@ybicreative.com.au, nicola@ybicreative.com.au, rob@ybicreative.com.au';
  app.innerHTML = band('YBI Studio', 'Settings') + `<div class="wrap"><div class="panel" style="margin-top:36px;max-width:760px">
   <div class="field"><label>Notification emails</label><input data-email type="text" value="${esc(s.notifyEmail)}" placeholder="${placeholder}" autocomplete="off" spellcheck="false"></div>
   <p class="small mute">Alerts go to these addresses when a client approves or requests changes. Separate more than one with a comma or a semicolon. Addresses that are not valid emails are skipped. Uploading a proof does not send an alert. Clear the field and save to use the default list.</p>
   <p class="small mute">Email alerts: <b>${s.emailEnabled ? 'ON (SMTP configured)' : 'OFF'}</b>. ${s.emailEnabled ? '' : 'Approvals and change requests still show on the Jobs dashboard and in <code>data/notifications.log</code>. To switch email on, set the SMTP_* variables — see README.'}</p>
   <p class="small mute">Clients only open a proof from the private link on the job (<b>…?k=</b>). A job number on its own does not work.</p>
   <div class="btns" style="margin-top:20px"><button class="btn btn--sm" data-save>Save</button><button class="btn btn--sm btn--ghost" data-out>Log out</button></div></div></div>`;
  $('[data-save]', app).onclick = async () => {
    const saved = await api(B + '/api/settings', { method: 'POST', body: JSON.stringify({ notifyEmail: $('[data-email]', app).value }) });
    const input = $('[data-email]', app);
    if (saved && saved.notifyEmail != null) input.value = saved.notifyEmail;
    toast('Saved');
  };
  $('[data-out]', app).onclick = async () => { await api(B + '/api/logout', { method: 'POST' }); location.href = B + '/'; };
}

// ---- new job modal ----
const modal = $('#newModal'), form = $('#newForm'); let newFiles = [];
const nSwatches = $('[data-n-swatches]', form);
if (nSwatches) nSwatches.outerHTML = colourSwatches({ name: 'colour', labelledBy: 'n-colour-label' });
const editModal = $('#editModal'), editForm = $('#editForm');
const eSwatches = editForm && $('[data-e-swatches]', editForm);
if (eSwatches) eSwatches.outerHTML = colourSwatches({ name: 'colour', labelledBy: 'e-colour-label' });
let editingDetails = null;
function pickedColour() {
  const el = $('#newForm input[name="colour"]:checked');
  return CAL_COLOURS.some(([name]) => name === el?.value) ? el.value : 'grey';
}
function defaultCalendarDay() {
  const due = form.querySelector('#n-due, [name="dueAt"], [name="dueDate"], [name="deadline"], [name="due"]');
  const value = due && due.id !== 'n-caldate' ? String(due.value || '').slice(0, 10) : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return melbourneToday();
}
function showNewStep(step) {
  const choice = $('[data-fx-choice]', modal);
  const quoteForm = $('#quoteJobForm');
  if (choice) choice.hidden = step !== 'choice';
  if (quoteForm) quoteForm.hidden = step !== 'quote';
  form.hidden = step !== 'proof';
}
function openNew() {
  form.reset();
  newFiles = [];
  $('#n-fname').innerHTML = PROOF_EMPTY;
  $('#n-msg').textContent = '';
  const date = $('#n-caldate');
  if (date) date.value = defaultCalendarDay();
  const qDate = $('#qj-date');
  if (qDate && !qDate.value) qDate.value = melbourneToday();
  const qMsg = $('#qj-msg');
  if (qMsg) { qMsg.className = 'msg'; qMsg.textContent = ''; }
  modal.hidden = false;
  qjEnsure();
  if (fx()) { showNewStep('choice'); }
  else { showNewStep('proof'); $('#n-num').focus(); }
}
function bindNew() { $$('[data-new]').forEach(b => b.onclick = openNew); }
$$('[data-close]', modal).forEach(b => b.onclick = () => modal.hidden = true);
modal.addEventListener('click', e => { if (e.target === modal) modal.hidden = true; });
dropzone($('#n-drop'), fs => {
  const problem = proofError(fs);
  const m = $('#n-msg');
  if (problem) { newFiles = []; $('#n-fname').innerHTML = PROOF_EMPTY; m.className = 'msg err'; m.textContent = problem; return; }
  newFiles = fs; m.className = 'msg'; m.textContent = ''; $('#n-fname').innerHTML = proofLabel(fs);
});
form.onsubmit = async e => {
  e.preventDefault(); const m = $('#n-msg'), go = $('#n-go'); m.className = 'msg';
  const data = Object.fromEntries(new FormData(form));
  data.colour = pickedColour();
  if (!data.jobNumber.trim() || !data.clientName.trim()) { m.className = 'msg err'; m.textContent = 'Job number and client are required.'; return; }
  const problem = newFiles.length ? proofError(newFiles) : '';
  if (problem) { m.className = 'msg err'; m.textContent = problem; return; }
  go.disabled = true;
  try {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(data.jobNumber.trim())) { m.className = 'msg err'; m.textContent = 'Job number can only use letters, numbers, - _ or . (no spaces).'; return; }
    let j; try { j = await api(B + '/api/jobs', { method: 'POST', body: JSON.stringify(data) }); }
    catch (er) { if (er.status === 409) { m.className = 'msg err'; m.innerHTML = `${esc(er.message)} <a class="lnk" href="${B}/studio/${encodeURIComponent(data.jobNumber.trim())}">Open it</a>`; go.disabled = false; return; } throw er; }
    if (newFiles.length) {
      const label = newFiles.length > 1 ? `Uploading ${newFiles.length} images…` : 'Uploading…';
      await sendProof(j.id, newFiles, '', p => m.textContent = `${label} ${Math.round(p * 100)}%`);
    }
    modal.hidden = true; toast('Proof created — copy the link to send'); go(jobHref(j));
  } catch (er) { m.className = 'msg err'; m.textContent = er.message; } finally { go.disabled = false; }
};
bindNew();
modal.addEventListener('click', e => {
  const modeBtn = e.target.closest && e.target.closest('[data-fx-mode]');
  if (modeBtn) {
    showNewStep(modeBtn.dataset.fxMode === 'quote' ? 'quote' : 'proof');
    const focus = modeBtn.dataset.fxMode === 'quote' ? $('#qj-num') : $('#n-num');
    if (focus) focus.focus();
    return;
  }
  if (e.target.closest && e.target.closest('[data-fx-back]')) showNewStep('choice');
});
function qjMoney(cents) { return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format((Number(cents) || 0) / 100); }
function qjRow() {
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input class="qj-d" maxlength="300" placeholder="Description"></td><td><input class="qj-q" inputmode="decimal" placeholder="1"></td><td><input class="qj-p" inputmode="decimal" placeholder="0.00"></td><td class="amt qj-amt">—</td><td><button type="button" class="lnk" data-qj-rm>Remove</button></td>`;
  return tr;
}
function qjPaint() {
  const body = $('#qj-lines');
  if (!body) return;
  const lines = [...body.querySelectorAll('tr')].map(tr => ({
    description: tr.querySelector('.qj-d').value,
    qty: tr.querySelector('.qj-q').value,
    price: tr.querySelector('.qj-p').value
  }));
  const totals = quoteTotals(lines);
  body.querySelectorAll('tr').forEach((tr, i) => {
    const amt = totals.amounts[i];
    tr.querySelector('.qj-amt').textContent = amt == null ? '—' : qjMoney(amt);
  });
  const sub = $('[data-qj-sub]'), gst = $('[data-qj-gst]'), grand = $('[data-qj-grand]');
  if (sub) sub.textContent = qjMoney(totals.subtotal);
  if (gst) gst.textContent = qjMoney(totals.gst);
  if (grand) grand.textContent = qjMoney(totals.total);
  return totals;
}
function qjEnsure() {
  const body = $('#qj-lines');
  if (!body || body.children.length) return;
  body.append(qjRow(), qjRow());
  qjPaint();
}
const quoteJobForm = $('#quoteJobForm');
if (quoteJobForm) {
  quoteJobForm.addEventListener('input', e => { if (e.target.closest('#qj-lines')) qjPaint(); });
  quoteJobForm.addEventListener('click', e => {
    if (e.target.closest('[data-qj-add]')) {
      const body = $('#qj-lines');
      if (body && body.children.length < QUOTE_LINES) body.append(qjRow());
      qjPaint();
    }
    const rm = e.target.closest('[data-qj-rm]');
    if (rm) {
      const body = $('#qj-lines');
      if (body && body.children.length > 1) rm.closest('tr').remove();
      qjPaint();
    }
  });
}
if (quoteJobForm) quoteJobForm.onsubmit = async e => {
  e.preventDefault();
  const m = $('#qj-msg'), goBtn = $('#qj-go');
  m.className = 'msg'; m.textContent = '';
  const data = Object.fromEntries(new FormData(quoteJobForm));
  const rows = [...$('#qj-lines').querySelectorAll('tr')].map(tr => ({
    description: tr.querySelector('.qj-d').value,
    qty: tr.querySelector('.qj-q').value,
    price: tr.querySelector('.qj-p').value
  }));
  const totals = qjPaint();
  if (totals.errors.length) { m.className = 'msg err'; m.textContent = totals.errors[0]; return; }
  const lines = Array.from({ length: QUOTE_LINES }, (_, i) => rows[i] || { description: '', qty: '', price: '' });
  if (!String(data.jobNumber || '').trim() || !String(data.client || '').trim()) { m.className = 'msg err'; m.textContent = 'Job number and client are required.'; return; }
  goBtn.disabled = true;
  try {
    const job = await api(B + '/api/jobs', { method: 'POST', body: JSON.stringify({ mode: 'quote', jobNumber: data.jobNumber.trim(), client: data.client.trim(), clientName: data.client.trim(), contactName: data.contactName || '', clientEmail: data.clientEmail || '', date: data.date, validity: data.validity, description: data.description || '', notes: data.notes || '', terms: data.terms || '', lines }) });
    modal.hidden = true;
    toast('Quote saved — send the client link');
    go(jobHref(job));
  } catch (err) { m.className = 'msg err'; m.textContent = err.message; }
  finally { goBtn.disabled = false; }
};

function setEditColour(value) {
  const want = CAL_COLOURS.some(([name]) => name === value) ? value : 'grey';
  $$('#editForm input[name="colour"]').forEach(el => { el.checked = el.value === want; });
}
async function openEdit(j) {
  editingDetails = { id: j.id, jobNumber: j.jobNumber, cal: null, calOk: false };
  editForm.reset();
  $('#e-num').value = j.jobNumber || '';
  $('#e-client').value = j.clientName || '';
  $('#e-co').value = j.clientCompany || '';
  $('#e-email').value = j.clientEmail || '';
  $('#e-phone').value = j.clientPhone || '';
  $('#e-desc').value = j.description || '';
  const msg = $('#e-msg'); msg.className = 'msg'; msg.textContent = '';
  const note = $('#e-calnote'); note.hidden = true; note.textContent = '';
  const date = $('#e-caldate');
  const goBtn = $('#e-go');
  date.disabled = true;
  goBtn.disabled = true;
  $$('#editForm input[name="colour"]').forEach(el => { el.disabled = true; });
  editModal.hidden = false;
  $('#e-num').focus();
  try {
    const cal = await api(`${B}/api/calendar/jobs/${encodeURIComponent(j.id)}`);
    if (!editingDetails || editingDetails.id !== j.id) return;
    editingDetails.cal = cal;
    editingDetails.calOk = true;
    date.disabled = false;
    date.value = String(cal.start || '').slice(0, 10);
    $$('#editForm input[name="colour"]').forEach(el => { el.disabled = false; });
    setEditColour(cal.colour || 'grey');
  } catch (err) {
    if (!editingDetails || editingDetails.id !== j.id) return;
    date.value = '';
    note.hidden = false;
    note.textContent = 'Calendar date and colour could not be loaded, so saving will leave them as they are.';
  } finally {
    if (editingDetails && editingDetails.id === j.id) goBtn.disabled = false;
  }
}
$$('[data-close]', editModal).forEach(b => b.onclick = () => { editModal.hidden = true; });
editModal.addEventListener('click', e => { if (e.target === editModal) editModal.hidden = true; });
editForm.onsubmit = async e => {
  e.preventDefault();
  const ctx = editingDetails;
  if (!ctx) return;
  const m = $('#e-msg'), go = $('#e-go');
  if (go.disabled) return;
  m.className = 'msg'; m.textContent = '';
  const data = {
    jobNumber: $('#e-num').value.trim(),
    clientName: $('#e-client').value.trim(),
    clientCompany: $('#e-co').value.trim(),
    clientEmail: $('#e-email').value.trim(),
    clientPhone: $('#e-phone').value.trim(),
    description: $('#e-desc').value.trim()
  };
  if (!data.clientName) { m.className = 'msg err'; m.textContent = 'Client is required.'; return; }
  if (data.jobNumber && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(data.jobNumber)) { m.className = 'msg err'; m.textContent = 'Job number can only use letters, numbers, - _ or . (no spaces).'; return; }
  if (!data.jobNumber && ctx.jobNumber) { m.className = 'msg err'; m.textContent = 'Job number is required.'; return; }
  let colour = 'grey', dateVal = '';
  if (ctx.calOk) {
    const picked = $('#editForm input[name="colour"]:checked');
    colour = CAL_COLOURS.some(([name]) => name === picked?.value) ? picked.value : 'grey';
    dateVal = $('#e-caldate').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) { m.className = 'msg err'; m.textContent = 'Pick a date on the calendar.'; return; }
  }
  if (ctx.jobNumber && data.jobNumber.toLowerCase() !== ctx.jobNumber.toLowerCase()) {
    if (!confirm(`Change the job number from ${ctx.jobNumber} to ${data.jobNumber}? The client link will use the new number. The secure key stays the same — send the updated link.`)) return;
  }
  go.disabled = true;
  try {
    const updated = await api(`${B}/api/jobs/${encodeURIComponent(ctx.id)}`, { method: 'PATCH', body: JSON.stringify(data) });
    if (ctx.calOk) {
      const prevDate = String(ctx.cal.start || '').slice(0, 10);
      const prevColour = ctx.cal.colour || 'grey';
      const patch = {};
      if (colour !== prevColour) patch.colour = colour;
      if (dateVal !== prevDate) { patch.date = dateVal; patch.dayOrder = null; }
      if (patch.colour || patch.date) await api(`${B}/api/calendar/jobs/${encodeURIComponent(ctx.id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
    }
    editModal.hidden = true;
    toast('Job details saved');
    const next = jobHref(updated);
    if (location.pathname !== next) history.replaceState(null, '', next);
    await jobPage(jobKey(updated));
  } catch (err) { m.className = 'msg err'; m.textContent = err.message; }
  finally { go.disabled = false; }
};

const aud = cents => new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format((Number(cents) || 0) / 100);

function quoteLinesFrom(quote) {
  const src = quote && Array.isArray(quote.lines) ? quote.lines : [];
  const lines = [];
  for (let i = 0; i < QUOTE_LINES; i++) {
    const line = src[i] || {};
    lines.push({ description: line.description || '', qty: line.qty || '', price: line.price || '' });
  }
  return lines;
}
function quoteLineRow(i, line) {
  const n = i + 1;
  return `<tr data-q-line><td class="num">${n}</td><td><input data-q-desc aria-label="Line ${n} description" maxlength="300" value="${esc(line.description)}"></td><td class="qty"><input data-q-qty inputmode="decimal" aria-label="Line ${n} quantity" maxlength="12" value="${esc(line.qty)}" placeholder="1"></td><td class="price"><input data-q-price inputmode="decimal" aria-label="Line ${n} price in Australian dollars" maxlength="14" value="${esc(line.price)}"></td><td class="amt" data-q-amt></td></tr>`;
}
function readQuoteForm(root) {
  return {
    client: $('#q-client', root).value.trim(),
    contactName: $('#q-contact', root).value.trim(),
    date: $('#q-date', root).value,
    description: $('#q-desc', root).value.trim(),
    validity: $('#q-valid', root).value,
    lines: $$('[data-q-line]', root).map(tr => ({
      description: $('[data-q-desc]', tr).value,
      qty: $('[data-q-qty]', tr).value,
      price: $('[data-q-price]', tr).value
    }))
  };
}
function paintQuoteTotals(root) {
  const rows = $$('[data-q-line]', root);
  const lines = rows.map(tr => ({
    description: $('[data-q-desc]', tr).value,
    qty: $('[data-q-qty]', tr).value,
    price: $('[data-q-price]', tr).value
  }));
  const totals = quoteTotals(lines);
  rows.forEach((tr, i) => {
    const line = lines[i];
    const touched = line.description.trim() || line.qty.trim() || line.price.trim();
    const cell = $('[data-q-amt]', tr);
    cell.textContent = totals.amounts[i] == null ? (touched ? '—' : '') : (touched ? aud(totals.amounts[i]) : '');
    tr.classList.toggle('is-empty', !touched);
  });
  $('[data-q-sub]', root).textContent = aud(totals.subtotal);
  $('[data-q-gst]', root).textContent = aud(totals.gst);
  $('[data-q-grand]', root).textContent = aud(totals.total);
  return totals;
}
function quoteShare(quote) {
  if (!quote || !quote.clientUrl) return '';
  const notes = (quote.responses || []).map(r => `<div class="fb fb--${r.type === 'accept' ? 'approve' : 'changes'}"><div class="small dim">${r.type === 'accept' ? 'Accepted' : 'Changes requested'} · ${esc(r.name)} · ${fmtDate(r.at)}</div>${r.note ? `<p>${esc(r.note)}</p>` : ''}</div>`).join('');
  const jobRef = quote.jobNumber || quote.jobId;
  const jobLink = jobRef ? `<p class="small" data-quote-job style="margin:14px 0 0"><a class="lnk" href="${B}/studio/${encodeURIComponent(jobRef)}">${quote.jobNumber ? `Job ${esc(quote.jobNumber)}` : 'Job'}</a> is in the job list${quote.jobNumber ? '' : ' — add the job number there'}. Proofs stay empty until a file is uploaded.</p>` : '';
  return `<section class="q-share panel" style="margin-top:28px"><span class="k">Client link</span><p class="small mute" style="margin:6px 0 12px">Send this private link. The client can accept the quote or request changes. Without the key, the page stays closed.</p><div class="linkbox"><input readonly value="${esc(quote.clientUrl)}" aria-label="Client quote link"><button type="button" class="btn btn--sm" data-q-copy>Copy link</button><a class="btn btn--sm btn--ghost" href="${esc(quote.clientUrl)}" target="_blank" rel="noopener">Open</a></div>${notes}${jobLink}</section>`;
}
async function quotePage(rawId) {
  const id = rawId || '';
  const badId = !!(id && !/^[a-f0-9]{16}$/.test(id));
  const list = await api(B + '/api/quotes');
  let quote = null;
  let missing = badId;
  if (id && !badId) {
    try { quote = await api(`${B}/api/quotes/${id}`); }
    catch (e) { if (e.status !== 404) throw e; missing = true; }
  }
  const lines = quoteLinesFrom(quote);
  const validity = QUOTE_VALIDITY.includes(quote && quote.validity) ? quote.validity : '30 days';
  const dateValue = quote ? quote.date : melbourneToday();
  const quotes = list.quotes || [];
  app.innerHTML = band('YBI Studio', 'Staff <span class="ol">quote.</span>', 'A blank quantity counts as 1, so a line with only a price is charged once. Enter a quantity when the price is each. GST is 10% of the subtotal.', `<button class="btn" type="button" data-q-new>New quote ${ARROW}</button>`) +
  `<div class="wrap q-page">
    <section class="q-recent">
      <div class="toolbar"><p class="eyebrow" style="margin:0">Recent quotes</p></div>
      <table class="jobs"><thead><tr><th>Client</th><th class="hide-m">Contact</th><th>Date</th><th class="hide-m">Valid</th><th>Total</th><th class="hide-m">Updated</th></tr></thead>
      <tbody>${quotes.length ? quotes.map(q => `<tr class="row${quote && q.id === quote.id ? ' on' : ''}" data-href="${B}/studio/quote/${q.id}"><td><b>${esc(q.client)}</b>${q.description ? `<div class="small dim">${esc(q.description.slice(0, 80))}${q.description.length > 80 ? '…' : ''}</div>` : ''}</td><td class="hide-m">${esc(q.contactName || '—')}</td><td>${esc(fmtUTC(q.date, { day: 'numeric', month: 'short', year: 'numeric' }))}</td><td class="hide-m">${esc(q.validity)}</td><td class="num">${aud(q.total)}${q.status && q.status !== 'open' ? `<div class="small dim">${esc(q.status === 'accepted' ? 'Accepted' : 'Changes requested')}${q.jobNumber ? ` · ${esc(q.jobNumber)}` : ''}</div>` : ''}</td><td class="hide-m small dim">${fmtDate(q.updatedAt)}</td></tr>`).join('') : `<tr><td colspan="6" class="empty">No quotes yet. Save one here and the rest of the studio can reopen it.</td></tr>`}</tbody></table>
    </section>
    ${missing ? '<p class="msg err">No quote with that id.</p>' : ''}
    ${quoteShare(quote)}
    <form class="panel q-sheet" id="quoteForm" novalidate>
      <header class="q-brand">
        <div class="q-brand__media" aria-hidden="true"><img src="${B}/assets/img/${fx() ? 'fx-hero-poster-1920.webp' : 'engine-1280.webp'}" alt=""></div>
        <div class="q-brand__in">
          <div class="q-brand__row">
            <div class="logo">${fx() ? `<img src="${B}/assets/img/ybifx-logo-white.svg" alt="YBI FX">` : `<img src="${B}/assets/img/logo-white-300.png" width="300" height="126" alt="YBI"><span>Brand<br>Engineering</span>`}</div>
            <p class="q-brand__title">Quote<span class="ol">.</span></p>
          </div>
        </div>
      </header>
      <div class="q-body">
      <div class="q-fields">
        <div class="field"><label for="q-client">Client</label><input id="q-client" name="client" required maxlength="160" autocomplete="organization" value="${esc(quote ? quote.client : '')}"></div>
        <div class="field"><label for="q-contact">Contact</label><input id="q-contact" name="contactName" maxlength="160" autocomplete="name" value="${esc(quote ? quote.contactName : '')}"></div>
        <div class="field"><label for="q-date">Date</label><input id="q-date" name="date" type="date" required min="2000-01-01" max="2100-12-31" value="${esc(dateValue)}"></div>
        <div class="field"><label for="q-valid">Quote validation</label><select id="q-valid" name="validity">${QUOTE_VALIDITY.map(v => `<option value="${esc(v)}"${v === validity ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
        <div class="field field--full"><label for="q-desc">Job description</label><textarea id="q-desc" name="description" maxlength="4000" placeholder="What’s being quoted — size, stock, finish…">${esc(quote ? quote.description : '')}</textarea></div>
      </div>
      <div class="q-scroll"><table class="qlines"><thead><tr><th class="num">#</th><th>Description</th><th class="qty">Qty</th><th class="price">Price</th><th class="amt">Amount</th></tr></thead><tbody>${lines.map((line, i) => quoteLineRow(i, line)).join('')}</tbody></table></div>
      <p class="small mute q-note">Leave Qty blank to charge the price once (treated as 1). Fill Qty when the price is each — the amount is Qty × Price. A Qty of 0 is free. Prices are ex GST, in Australian dollars. GST is 10% of the subtotal, rounded to the nearest cent.</p>
      <div class="qtotals" aria-live="polite">
        <div><span>Subtotal <span class="dim">(ex GST)</span></span><b data-q-sub>$0.00</b></div>
        <div><span>GST 10%</span><b data-q-gst>$0.00</b></div>
        <div class="grand"><span>Total <span class="dim">(inc GST)</span></span><b data-q-grand>$0.00</b></div>
      </div>
      <div class="q-actions"><div class="q-save"><button class="btn" type="submit" id="q-go">Save quote</button><button class="btn btn--ghost" type="submit" id="q-open">Save quote &amp; open job</button></div><div class="btns"><button class="btn btn--ghost" type="button" data-q-print>Print / PDF</button>${quote && fx() ? `<a class="btn btn--ghost" href="${B}/api/quotes/${quote.id}/pdf">Download PDF</a>` : ''}${quote ? '<button class="btn btn--ghost" type="button" data-q-del>Delete</button>' : ''}</div></div>
      <p class="msg" id="q-msg"></p>
      </div>
      <footer class="q-brandfoot">
        <div class="q-brandfoot__cols">
          ${fx() ? `<div><span class="k">YBI FX</span><address>51 Pratts Park Road<br>Strathdale VIC 3550</address></div>
          <div><span class="k">Phone</span><address><a href="tel:+61354442127">Office (03) 5444 2127</a><a href="tel:+61419386142">Direct 0419 386 142</a></address></div>
          <div><span class="k">Get in touch</span><a href="mailto:fx@ybicreative.com.au">Email fx@ybicreative.com.au</a><a href="https://www.ybifx.com">Website www.ybifx.com</a></div>` : `<div><span class="k">YBI VIC</span><address>51 Pratts Park Road<br>Bendigo VIC 3551<br><a href="tel:+61354442127">(03) 5444 2127</a></address></div>
          <div><span class="k">YBI SA</span><address>PO Box 188<br>Williamstown SA 5351<br><a href="tel:+61885246345">(08) 8524 6345</a></address></div>
          <div><span class="k">Get in touch</span><a href="mailto:website@ybicreative.com.au">website@ybicreative.com.au</a><a href="https://www.ybicreative.com.au">ybicreative.com.au</a></div>`}
        </div>
        <p class="q-brandfoot__base">${fx() ? 'Fleet & Commercial Signage • Hand Painted Truck Art & Signage • Custom Graphics & Wrapping' : 'Brand Engineering · Bendigo VIC · Williamstown SA'}</p>
      </footer>
    </form>
  </div>`;
  const form = $('#quoteForm', app);
  const copyBtn = $('[data-q-copy]', app);
  if (copyBtn && quote && quote.clientUrl) copyBtn.onclick = () => copy(quote.clientUrl);
  paintQuoteTotals(form);
  const snapshot = () => JSON.stringify(readQuoteForm(form));
  const savedSnap = snapshot();
  const leave = () => snapshot() === savedSnap || confirm('Leave this quote? Changes that aren’t saved will be dropped.');
  $$('tr.row', app).forEach(r => r.onclick = () => { if (!leave()) return; go(r.dataset.href); });
  $('[data-q-new]', app).onclick = () => {
    if (!leave()) return;
    const here = location.pathname.replace(/\/$/, '');
    if (here === `${B}/studio/quote`) { quotePage('').catch(e => { if (e.status === 401) location.href = B + '/'; }); return; }
    go(`${B}/studio/quote`);
  };
  form.addEventListener('input', () => paintQuoteTotals(form));
  form.addEventListener('focusout', e => {
    const t = e.target;
    if (t.matches('[data-q-price]')) {
      const cents = priceToCents(t.value);
      if (cents != null) t.value = centsToInput(cents);
    } else if (t.matches('[data-q-qty]')) {
      const milli = qtyToMilli(t.value);
      if (milli != null) t.value = milliToQty(milli);
    } else return;
    paintQuoteTotals(form);
  });
  $('[data-q-print]', form).onclick = () => window.print();
  const del = $('[data-q-del]', form);
  if (del) del.onclick = async () => {
    if (!quote || !confirm(`Delete the quote for ${quote.client}?`)) return;
    del.disabled = true;
    try {
      await api(`${B}/api/quotes/${quote.id}`, { method: 'DELETE' });
      toast('Quote deleted');
      go(`${B}/studio/quote`);
    } catch (err) {
      const msg = $('#q-msg', form);
      msg.className = 'msg err';
      msg.textContent = err.message;
      del.disabled = false;
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const openJob = e.submitter && e.submitter.id === 'q-open';
    const msg = $('#q-msg', form), buttons = $$('#q-go, #q-open', form);
    msg.className = 'msg'; msg.textContent = '';
    const data = readQuoteForm(form);
    if (!data.client) { msg.className = 'msg err'; msg.textContent = 'Add a client.'; $('#q-client', form).focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) { msg.className = 'msg err'; msg.textContent = 'Pick a date.'; $('#q-date', form).focus(); return; }
    const totals = paintQuoteTotals(form);
    if (totals.errors.length) { msg.className = 'msg err'; msg.textContent = totals.errors[0]; return; }
    buttons.forEach(b => { b.disabled = true; });
    try {
      const saved = await api(quote ? `${B}/api/quotes/${quote.id}` : `${B}/api/quotes`, { method: quote ? 'PUT' : 'POST', body: JSON.stringify(data) });
      toast(quote ? 'Quote updated' : 'Quote saved');
      if (openJob) {
        const job = await api(`${B}/api/quotes/${saved.id}/job`, { method: 'POST', body: '{}' });
        go(`${B}/studio/${encodeURIComponent(job.jobNumber || job.id)}`);
        return;
      }
      const next = `${B}/studio/quote/${saved.id}`;
      if (location.pathname.replace(/\/$/, '') !== next) history.replaceState(null, '', next);
      markNav();
      await quotePage(saved.id);
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = err.message;
      buttons.forEach(b => { b.disabled = false; });
    }
  };
  if (quote) form.scrollIntoView({ block: 'start' });
  else $('#q-client', form).focus({ preventScroll: true });
}

function mountToolsMenu() {
  const slot = $('[data-tools]');
  if (!slot || slot.dataset.ready) return;
  slot.dataset.ready = '1';
  const btn = $('.navdrop__btn', slot);
  const menu = $('.navdrop__menu', slot);
  menu.innerHTML = STUDIO_TOOLS.map(t => `<a role="menuitem" href="${esc(t.href)}">${esc(t.label)}</a>`).join('');
  const items = () => $$('[role="menuitem"]', menu);
  let open = false, pinned = false, openedAt = 0;
  const fine = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const place = () => {
    const pad = 8;
    const b = btn.getBoundingClientRect();
    const width = Math.min(280, window.innerWidth - pad * 2);
    let left = b.left;
    if (left + width > window.innerWidth - pad) left = window.innerWidth - pad - width;
    if (left < pad) left = pad;
    menu.style.position = 'fixed';
    menu.style.top = Math.round(b.bottom + 10) + 'px';
    menu.style.left = Math.round(left) + 'px';
    menu.style.right = 'auto';
    menu.style.width = width + 'px';
    menu.style.minWidth = '0';
  };
  const setOpen = on => {
    if (on && !open) openedAt = performance.now();
    open = on;
    if (!on) pinned = false;
    slot.classList.toggle('is-open', on);
    btn.setAttribute('aria-expanded', on ? 'true' : 'false');
    menu.hidden = !on;
    if (on) place();
  };
  slot.addEventListener('mouseenter', () => { if (fine() && !pinned) setOpen(true); });
  slot.addEventListener('mouseleave', () => { if (fine() && !pinned) setOpen(false); });
  btn.addEventListener('click', e => {
    e.stopPropagation();
    // Hover opens the menu before this click. Keep that click from closing it at once.
    if (open && performance.now() - openedAt < 280) { pinned = true; return; }
    pinned = !open;
    setOpen(!open);
  });
  document.addEventListener('click', e => { if (open && !slot.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); btn.focus(); }
  });
  btn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pinned = true;
      setOpen(true);
      items()[0]?.focus();
    }
  });
  menu.addEventListener('keydown', e => {
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (i <= 0 ? btn : list[i - 1]).focus(); }
    else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); list.at(-1)?.focus(); }
    else if (e.key === ' ' && e.target.matches('a')) { e.preventDefault(); e.target.click(); }
    else if (e.key === 'Tab') setOpen(false);
  });
  slot.addEventListener('focusout', e => { if (!slot.contains(e.relatedTarget)) setOpen(false); });
  window.addEventListener('resize', () => { if (open) place(); });
}
function markNav() {
  const here = location.pathname.replace(/\/$/, '');
  const toolPaths = STUDIO_TOOLS.map(t => {
    try { return new URL(t.href, location.origin).pathname.replace(/\/$/, ''); } catch { return ''; }
  });
  $$('.hdr__r a').forEach(a => {
    const path = a.pathname.replace(/\/$/, '');
    const nested = path.endsWith('/studio/quote') || path.endsWith('/studio/survey') || toolPaths.includes(path);
    const on = nested ? (here === path || here.startsWith(path + '/')) : path === here;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const tools = $('[data-tools]');
  const btn = tools && $('.navdrop__btn', tools);
  if (btn) {
    const on = !!$('.navdrop__menu a.on', tools);
    btn.classList.toggle('on', on);
    if (on) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
  }
}
async function route() {
  markNav();
  let rest = decodeURIComponent(location.pathname.slice(B.length).replace(/^\/studio\/?/, '').replace(/\/$/, ''));
  document.body.classList.toggle('is-quote', rest === 'quote' || rest.startsWith('quote/'));
  document.body.classList.toggle('is-survey', fx() && (rest === 'survey' || rest.startsWith('survey/')));
  document.body.classList.toggle('is-halftone', rest === 'halftone');
  document.body.classList.toggle('is-radio', rest === 'radio');
  if (fx() && (rest === 'calendar' || rest === 'halftone' || rest === 'radio')) {
    history.replaceState(null, '', `${B}/studio`);
    rest = '';
  }
  if (!fx() && (rest === 'survey' || rest.startsWith('survey/'))) {
    history.replaceState(null, '', `${B}/studio`);
    rest = '';
  }
  try {
    if (rest === 'settings') await settings();
    else if (rest === 'calendar') await calendar();
    else if (fx() && (rest === 'survey' || rest.startsWith('survey/'))) {
      const { surveyRoute } = await import('./survey.js');
      await surveyRoute(rest);
    }
    else if (rest === 'quote') await quotePage('');
    else if (rest.startsWith('quote/')) await quotePage(rest.slice('quote/'.length));
    else if (rest === 'halftone') {
      const { halftonePage } = await import('./halftone.js');
      await halftonePage();
    }
    else if (rest === 'radio') await radioPage();
    else if (rest) await jobPage(rest);
    else await dashboard();
  } catch (e) { if (e.status === 401) location.href = B + '/'; else app.innerHTML = `<div class="wrap" style="padding-top:80px;padding-bottom:80px"><p class="msg err">${esc(e.message)}</p><a class="lnk" href="${B}/studio">Back to jobs</a></div>`; }
  syncRadio();
}
function go(href) {
  const url = new URL(href, location.origin);
  const path = url.pathname.replace(/\/$/, '');
  const studio = `${B}/studio`;
  if (url.origin === location.origin && (path === studio || path.startsWith(studio + '/'))) {
    const next = url.pathname + url.search + url.hash;
    if (next !== location.pathname + location.search + location.hash) history.pushState(null, '', next);
    return route();
  }
  location.href = url.href;
}
document.addEventListener('click', e => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || a.target === '_blank' || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return;
  const url = new URL(a.href, location.origin);
  const path = url.pathname.replace(/\/$/, '');
  const studio = `${B}/studio`;
  if (url.origin !== location.origin || (path !== studio && !path.startsWith(studio + '/'))) return;
  e.preventDefault();
  go(url.pathname + url.search + url.hash);
});
window.addEventListener('popstate', () => route());
if (!fx()) bootRadio();
if (!fx()) mountToolsMenu();
api(B + '/api/brand').then(b => { brand = b || brand; }).catch(() => {}).finally(() => route());
// light polling so new client feedback shows up on the dashboard
const onDash = () => !location.pathname.slice(B.length).replace(/^\/studio\/?/, '');
const onCal = () => location.pathname.replace(/\/$/, '').endsWith('/studio/calendar');
weekGridMq.addEventListener('change', () => {
  if (calDrag && calDrag.moved) return;
  if (onCal() && $('[data-cal-root]')) renderCal();
});
setInterval(() => { const typing = document.activeElement && document.activeElement.matches && document.activeElement.matches('input,textarea'); if (onDash() && modal.hidden && document.visibilityState === 'visible' && !typing) dashboard().catch(() => {}); }, 30000);
document.addEventListener('visibilitychange', () => {
  const ev = $('#evModal');
  if (document.visibilityState === 'visible' && onCal() && !(ev && !ev.hidden)) calendar().catch(() => {});
});
