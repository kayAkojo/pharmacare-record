'use strict';
// PharmaCare Record — browser side. Plain JavaScript, no build step.

const S = { user: null, settings: {}, lists: {}, setupNeeded: false };
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && S.user && url !== '/api/login') lockScreen('expired');
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

/** Print one card of the page on its own. */
function printOnly(el) {
  el.classList.add('print-target');
  document.body.classList.add('print-one');
  window.print();
  document.body.classList.remove('print-one');
  el.classList.remove('print-target');
}

let toastTimer;
function toast(msg, isError) {
  $('#toast').innerHTML = `<div class="${isError ? 'bad' : ''}">${esc(msg)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').innerHTML = ''), isError ? 6000 : 3000);
}
const fail = (e) => toast(e.message || String(e), true);

const fmtDT = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtD = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : '');
const money = (n) => `${S.settings.currency || ''} ${Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();
const localNow = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
function age(dob) {
  if (!dob) return '';
  const b = new Date(dob), n = new Date();
  let y = n.getFullYear() - b.getFullYear();
  if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) y -= 1;
  if (y >= 2) return `${y} yrs`;
  const m = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth() - (n.getDate() < b.getDate() ? 1 : 0);
  return `${Math.max(m, 0)} months`;
}

/** Build one labelled form field. */
function f(label, name, o = {}) {
  const attrs = `name="${name}" ${o.required ? 'required' : ''} ${o.placeholder ? `placeholder="${esc(o.placeholder)}"` : ''}`;
  let input;
  if (o.options) {
    input = `<select ${attrs}>${o.options.map((x) => `<option ${x === (o.value ?? '') ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
  } else if (o.area) {
    input = `<textarea ${attrs} rows="${o.rows || 2}">${esc(o.value)}</textarea>`;
  } else {
    input = `<input ${attrs} type="${o.type || 'text'}" value="${esc(o.value)}" ${o.type === 'number' ? 'step="0.01" min="0"' : ''} ${o.max ? `max="${o.max}"` : ''} ${o.auto ? `autocomplete="${o.auto}"` : ''} ${o.list ? `list="${o.list}"` : ''}>`;
  }
  return `<label class="f ${o.wide ? 'wide' : ''}"><span>${esc(label)}${o.required ? ' *' : ''}</span>${input}${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</label>`;
}
const check = (label, name, checked) => `<label class="check"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}><span>${esc(label)}</span></label>`;

function readForm(form) {
  const out = {};
  for (const el of $$('[name]', form)) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  return out;
}

function claimBadge(r) {
  if (!(S.lists.claimPayers || []).includes(r.payer)) return `<span class="badge">${esc(r.payer)}</span>`;
  const cls = { Paid: 'ok', Rejected: 'bad', Submitted: 'warn', 'Part paid': 'warn' }[r.claim_status] || '';
  return `<span class="badge ${cls}">${esc(r.claim_status)}</span>`;
}

/** The insurer or scheme a typed name belongs to (its name or another spelling), if any. */
function findPayer(text) {
  const n = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const t = n(text);
  return t ? (S.payerData?.payers || []).find((p) => [p.name, ...p.aliases].some((a) => n(a) === t)) : null;
}

const SMS_STATUS = { queued: 'Waiting to send', sent: 'Sent', test: 'Test mode: recorded, not actually sent', failed: 'Not sent: failed' };

function recordsTable(rows, { showPatient = true } = {}) {
  if (!rows.length) return '<p class="muted">No records yet.</p>';
  return `<div class="table-wrap"><table>
    <thead><tr><th>Date</th><th>Ref</th>${showPatient ? '<th>Patient</th>' : ''}<th>Type</th><th>Complaint / problem</th><th class="num">Total</th><th>Payment</th></tr></thead>
    <tbody>${rows.map((r) => `<tr class="click" data-go="#/record/${r.id}">
      <td>${fmtDT(r.encounter_at)}</td><td>${esc(r.ref)}</td>${showPatient ? `<td>${esc(r.patient_name)}</td>` : ''}
      <td>${esc(r.type)}</td><td>${esc((r.summary || '').slice(0, 90))}</td><td class="num">${money(r.total)}</td><td>${claimBadge(r)}</td></tr>`).join('')}
    </tbody></table></div>`;
}

// ------------------------------------------------------------------ shell

const NAV = [['#/', 'Dashboard'], ['#/new', '+ New record'], ['#/records', 'Records'], ['#/patients', 'Patients'], ['#/claims', 'Claims'], ['#/settings', 'Settings']];

async function render() {
  const app = $('#app');
  if (S.setupNeeded) return setupView(app);
  if (!S.user) return loginView(app);
  const hash = location.hash || '#/';
  const [pathPart, queryPart] = hash.slice(1).split('?');
  const seg = pathPart.split('/').filter(Boolean);
  if (!S.payerData) S.payerData = await api('GET', '/api/payers').catch(() => null);
  const active = '#/' + (seg[0] === 'claim-sheet' ? 'claims' : ['record', 'evidence', 'adr', 'patient-copy'].includes(seg[0]) ? 'records' : seg[0] === 'patient' ? 'patients' : seg[0] || '');
  app.innerHTML = `
    <header class="top"><div class="top-in">
      <div class="brand">${esc(S.settings.pharmacy_name || 'PharmaCare Record')}<small>Consultation &amp; intervention records</small></div>
      <div class="who">${esc(S.user.full_name)}<br><button id="logout">Sign out</button></div>
    </div></header>
    <nav><div class="nav-in">${NAV.map(([h, t]) => `<a href="${h}" class="${h === active ? 'on' : ''} ${h === '#/new' ? 'cta' : ''}">${t}</a>`).join('')}</div></nav>
    <main id="view"><p class="loading">Loading…</p></main>
    <datalist id="payerlist">${(S.payerData?.payers || []).filter((p) => p.active).map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>`;
  $('#logout').onclick = async () => { await api('POST', '/api/logout'); S.user = null; S.payerData = null; location.hash = '#/'; render(); };
  const view = $('#view');
  const q = new URLSearchParams(queryPart || '');
  try {
    if (!seg.length) await dashboardView(view);
    else if (seg[0] === 'new') await newRecordView(view, q);
    else if (seg[0] === 'records') await recordsView(view);
    else if (seg[0] === 'record') await recordView(view, seg[1]);
    else if (seg[0] === 'patients') await patientsView(view);
    else if (seg[0] === 'patient') await patientView(view, seg[1]);
    else if (seg[0] === 'claims') await claimsView(view);
    else if (seg[0] === 'claim-sheet') await claimSheetView(view, seg[1], q);
    else if (seg[0] === 'evidence') await evidenceView(view, seg[1]);
    else if (seg[0] === 'adr') await adrView(view, seg[1]);
    else if (seg[0] === 'patient-copy') await patientCopyView(view, seg[1]);
    else if (seg[0] === 'report' && S.user.role === 'admin') await reportView(view, q);
    else if (seg[0] === 'settings') await settingsView(view);
    else view.innerHTML = '<p>Page not found.</p>';
  } catch (e) {
    view.innerHTML = `<div class="note bad">${esc(e.message)}</div>`;
  }
}

document.addEventListener('click', (e) => {
  const row = e.target.closest('[data-go]');
  if (row && !e.target.closest('a,button,select,input')) location.hash = row.dataset.go;
});
window.addEventListener('hashchange', render);

async function boot() {
  Object.assign(S, await api('GET', '/api/state'));
  render();
}

// ------------------------------------------------------------------ sign in / first run

function loginView(app) {
  app.innerHTML = `<div class="auth"><h1>${esc(S.settings.pharmacy_name || 'PharmaCare Record')}</h1>
    <form class="card" id="login"><h2>Sign in</h2><div class="grid">
      ${f('Username', 'username', { required: true, auto: 'username' })}
      ${f('Password', 'password', { type: 'password', required: true, auto: 'current-password' })}
      <div class="codebox"></div><button class="primary big">Sign in</button></div></form></div>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    try { if (await submitSignIn(e.target)) await boot(); } catch (err) { fail(err); }
  };
}

/** Sign in; when two-step sign-in is on, asks for the code first. Resolves true once signed in. */
async function submitSignIn(form) {
  const r = await api('POST', '/api/login', readForm(form));
  if (r.need_code) {
    const box = $('.codebox', form);
    box.innerHTML = f('Code from your authenticator app', 'code', { required: true, auto: 'one-time-code', hint: 'Lost your phone? Type one of your recovery codes instead.' });
    $('input', box).focus();
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ idle sign-out

let locked = false, lastActive = Date.now(), lastPing = Date.now();
const idleMinutes = () => Number(S.settings.idle_minutes) || 30;
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  addEventListener(ev, () => {
    if (locked) return;
    lastActive = Date.now();
    // Typing a long record makes no requests; tell the server the session is in use.
    if (S.user && Date.now() - lastPing > 4 * 60000) { lastPing = Date.now(); api('POST', '/api/ping').catch(() => {}); }
  }, { capture: true, passive: true });
}
setInterval(() => { if (S.user && !locked && Date.now() - lastActive > idleMinutes() * 60000) lockScreen('idle'); }, 10000);

/**
 * Sign out but keep the page underneath, hidden, so unsaved typing survives. The same person
 * signing back in carries on; anyone else starts afresh, so they never see it.
 */
function lockScreen(reason) {
  if (locked || !S.user) return;
  locked = true;
  const who = S.user;
  fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  const app = $('#app');
  app.inert = true;
  app.setAttribute('aria-hidden', 'true');
  document.documentElement.classList.add('is-locked');
  const box = document.createElement('div');
  box.id = 'lock';
  box.innerHTML = `<div class="auth"><form class="card" id="unlock"><h2>Signed out</h2>
    <p class="small">${reason === 'idle' ? `Signed out after ${idleMinutes()} minutes with no activity, to keep patient records private.` : 'Your session has ended.'} Anything you were typing is kept: sign in again to carry on.</p>
    <div class="grid">${f('Username', 'username', { value: who.username, required: true, auto: 'username' })}${f('Password', 'password', { type: 'password', required: true, auto: 'current-password' })}
    <div class="codebox"></div><button class="primary big">Sign in</button></div>
    <p class="small" style="margin-top:.9rem"><button type="button" class="link" id="fresh">Not ${esc(who.full_name)}? Start afresh</button> <span class="muted">(clears anything unsaved)</span></p></form></div>`;
  document.body.append(box);
  $('#unlock [name=password]').focus();
  $('#fresh').onclick = () => location.replace(location.pathname);
  $('#unlock').onsubmit = async (e) => {
    e.preventDefault();
    try {
      if (!(await submitSignIn(e.target))) return;
      const st = await api('GET', '/api/state');
      const same = !!st.user && st.user.id === who.id;
      if (!same) return location.replace(location.pathname);
      Object.assign(S, st);
      box.remove();
      app.inert = false;
      app.removeAttribute('aria-hidden');
      document.documentElement.classList.remove('is-locked');
      locked = false;
      lastActive = lastPing = Date.now();
      toast('Signed in again. Your unsaved work is as you left it.');
    } catch (err) { fail(err); }
  };
}

function setupView(app) {
  app.innerHTML = `<div class="auth"><h1>PharmaCare Record</h1>
    <form class="card" id="setup"><h2>First-time setup</h2>
      <p class="small muted">This creates the pharmacy profile and the administrator account (usually the superintendent pharmacist).</p>
      <div class="grid">
        ${f('Pharmacy name', 'pharmacy_name', { required: true })}
        ${f('Pharmacy address', 'pharmacy_address')}
        ${f('Pharmacy phone', 'pharmacy_phone')}
        ${f('Pharmacy licence / registration no.', 'pharmacy_licence')}
        ${f('Currency', 'currency', { value: 'GHS', hint: 'Shown next to all amounts, e.g. GHS, NGN, KES, USD' })}
        ${f('Your full name', 'full_name', { required: true })}
        ${f('Your professional registration no.', 'licence_no')}
        ${f('Username', 'username', { required: true, auto: 'username' })}
        ${f('Password', 'password', { type: 'password', required: true, hint: 'At least 8 characters', auto: 'new-password' })}
        <button class="primary big">Create and continue</button>
      </div></form></div>`;
  $('#setup').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/setup', readForm(e.target)); await boot(); } catch (err) { fail(err); }
  };
}

// ------------------------------------------------------------------ dashboard

async function dashboardView(view) {
  const [st, recent, due, bk] = await Promise.all([api('GET', '/api/stats'), api('GET', '/api/encounters'), api('GET', '/api/followups'), api('GET', '/api/backup-status')]);
  view.innerHTML = `
    <div class="row spread" style="margin-bottom:1rem"><h1 style="margin:0">Dashboard</h1><div class="row">${S.user.role === 'admin' ? '<a class="btn" href="#/report">Monthly report</a>' : ''}<a class="btn primary big" href="#/new">+ New consultation record</a></div></div>
    ${backupWarning(bk)}
    ${S.user.role === 'admin' && !S.user.totp ? '<div class="note warn" style="margin-bottom:1rem"><b>Protect your administrator account.</b> Turn on two-step sign-in (a code from your phone as well as the password) in <a href="#/settings">Settings</a>.</div>' : ''}
    <div class="stats">
      <div class="stat"><b>${st.today}</b><span>Recorded today</span></div>
      <div class="stat"><b>${st.month.c}</b><span>This month</span></div>
      <div class="stat"><b>${money(st.month.value)}</b><span>Value of services this month</span></div>
      <div class="stat"><b>${money(st.outstanding.value)}</b><span>Insurance claims outstanding (${st.outstanding.c})</span></div>
      <div class="stat"><b>${st.referrals}</b><span>Referrals this month</span></div>
    </div>
    ${followupsCard(due)}
    ${st.byType.length ? `<div class="card"><h2>This month by type</h2><div class="row">${st.byType.map((t) => `<span class="badge">${esc(t.type)}: ${t.c}</span>`).join('')}</div></div>` : ''}
    <div class="card"><h2>Recent records</h2>${recordsTable(recent.slice(0, 15))}</div>`;
  $$('[data-fudone]').forEach((b) => (b.onclick = async () => {
    const note = prompt(`How did the follow-up for ${b.dataset.name} go? (This is added to the record as a dated note.)`);
    if (!note) return;
    try { await api('POST', `/api/encounters/${b.dataset.fudone}/followup-done`, { note }); toast('Follow-up recorded.'); dashboardView(view); } catch (err) { fail(err); }
  }));
}

/** One line saying how the backups stand. */
function backupLine(b) {
  if (!b.configured) return '<p><span class="badge warn">Off</span> No backup folder is chosen yet.</p>';
  const ok = b.last_ok ? `Last good backup: <b>${fmtDT(b.last_ok.at)}</b> (${b.last_ok.records} records, restore check passed).` : 'No backup has been made yet.';
  return `<p>${b.last_error ? `<span class="badge bad">Failed</span> ${esc(b.last_error.error)}<br>` : b.stale ? '<span class="badge warn">Overdue</span> ' : '<span class="badge ok">Working</span> '}<span class="small">${ok}</span></p>`;
}

/** Dashboard warning when backups are off, failing or more than two days old. */
function backupWarning(b) {
  if (b.configured && !b.last_error && !b.stale) return '';
  const fix = S.user.role === 'admin' ? ' Fix it in <a href="#/settings">Settings</a>.' : ' Please tell the administrator.';
  const msg = !b.configured ? '<b>Automatic backups are off.</b> If this computer fails, the records could be lost.'
    : b.last_error ? `<b>The last backup failed.</b> ${esc(b.last_error.error)}`
    : `<b>No backup for more than two days.</b> ${b.last_ok ? 'The last one was ' + fmtDT(b.last_ok.at) + '.' : ''} Is the computer left on, and the backup drive plugged in?`;
  return `<div class="note ${b.configured ? 'bad' : 'warn'}" style="margin-bottom:1rem">${msg}${fix}</div>`;
}

/** Each change of a claim's status, from the audit trail. */
function claimHistory(audit) {
  const rows = audit.filter((a) => a.action === 'claim.update').map((a) => ({ at: a.at, who: a.username, ...JSON.parse(a.detail) }));
  if (!rows.length) return '';
  return `<details style="margin-top:.6rem"><summary>Claim history (${rows.length} change${rows.length === 1 ? '' : 's'})</summary><div class="table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>From</th><th>To</th><th class="num">Received</th><th>Note</th></tr></thead><tbody>
    ${rows.map((h) => `<tr><td>${fmtDT(h.at)}</td><td>${esc(h.who)}</td><td>${esc(h.previous_status || '')}</td><td>${esc(h.status)}</td><td class="num">${money(h.amount_paid)}</td><td>${esc(h.note || '')}</td></tr>`).join('')}</tbody></table></div></details>`;
}

/** Claims page: rejected claims to fix and resubmit, and money owed by age. */
async function moneyCards(view) {
  const [rejected, age] = await Promise.all([api('GET', '/api/encounters?claim=Rejected'), api('GET', '/api/reports/ageing')]);
  $('#rejected').innerHTML = `<h2>Rejected claims (${rejected.length})</h2>${rejected.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Ref</th><th>Patient</th><th>Insurer / scheme</th><th class="num">Total</th><th>Reason</th><th></th></tr></thead><tbody>
    ${rejected.map((r) => `<tr><td>${fmtD(r.encounter_at)}</td><td><a href="#/record/${r.id}">${esc(r.ref)}</a></td><td>${esc(r.patient_name)}</td><td>${esc(r.insurer || '')}</td><td class="num">${money(r.total)}</td><td>${esc(r.claim_note || '')}</td>
      <td><button type="button" data-resubmit="${r.id}">Resubmit</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">None. When an insurer turns a claim down, set its status to Rejected and write the reason; it is listed here until it is resubmitted.</p>'}`;
  const B = age.buckets;
  $('#ageing').innerHTML = `<h2>Money owed on claims, by age</h2><p class="small muted">Unpaid claims (not submitted, submitted, part paid or rejected), counted from the date of the service.</p>
    ${age.payers.length ? `<div class="table-wrap"><table><thead><tr><th>Insurer / scheme</th>${B.map((b) => `<th class="num">${esc(b)}</th>`).join('')}<th class="num">Total owed</th><th class="num">Claims</th></tr></thead><tbody>
    ${age.payers.map((p) => `<tr><td>${esc(p.name)}${p.rejected ? ` <span class="badge bad">${p.rejected} rejected</span>` : ''}</td>${p.buckets.map((v, i) => `<td class="num${i === 3 && v ? ' bad-text' : ''}">${v ? money(v) : '–'}</td>`).join('')}<td class="num"><b>${money(p.owed)}</b></td><td class="num">${p.count}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>All</td>${age.total.buckets.map((v) => `<td class="num">${money(v)}</td>`).join('')}<td class="num">${money(age.total.owed)}</td><td class="num">${age.total.count}</td></tr></tfoot></table></div>` : '<p class="small muted">Nothing is owed on claims.</p>'}`;
  $$('[data-resubmit]').forEach((b) => (b.onclick = async () => {
    const note = prompt('What was corrected before resubmitting?');
    if (!note) return;
    try { await api('PUT', `/api/encounters/${b.dataset.resubmit}/claim`, { status: 'Submitted', amount_paid: 0, note: 'Resubmitted: ' + note }); toast('Claim resubmitted.'); moneyCards(view); } catch (err) { fail(err); }
  }));
}

/** The owner's one-page monthly report: key numbers, then tables by payer and by pharmacist. */
async function reportView(view, q) {
  const month = q.get('month') || new Date().toLocaleDateString('en-CA').slice(0, 7);
  const r = await api('GET', '/api/reports/monthly?month=' + month);
  const title = new Date(month + '-01T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const kpi = (n, label) => `<div class="stat"><b>${n}</b><span>${label}</span></div>`;
  view.innerHTML = `<div class="row spread no-print" style="margin-bottom:1rem"><label class="f" style="max-width:14rem"><span>Month</span><input type="month" id="month" value="${month}"></label><button class="primary" id="print">Print</button></div>
    <div class="card monthly"><h1 style="margin:0">${esc(S.settings.pharmacy_name)}: ${esc(title)}</h1>
      <p class="small muted">Monthly report, prepared ${fmtDT(r.generated_at)} by ${esc(S.user.full_name)}.</p>
      <div class="stats">${kpi(r.visits, 'Consultations')}${kpi(money(r.value), 'Value of services')}${kpi(money(r.cash), 'Paid in cash')}${kpi(money(r.owed_now), 'Owed on claims today (all months)')}${kpi(r.referrals, 'Referrals')}</div>
      <h3>By insurer / scheme (services this month)</h3>${r.by_payer.length ? `<div class="table-wrap"><table><thead><tr><th>Insurer / scheme</th><th class="num">Visits</th><th class="num">Claimed</th><th class="num">Received</th><th class="num">Still owed</th><th class="num">Rejected</th></tr></thead><tbody>
        ${r.by_payer.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.visits}</td><td class="num">${money(p.claimed)}</td><td class="num">${money(p.paid)}</td><td class="num">${money(p.owed)}</td><td class="num">${p.rejected || '–'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">No insurance or company scheme visits this month.</p>'}
      <h3>By pharmacist</h3>${r.by_pharmacist.length ? `<div class="table-wrap"><table><thead><tr><th>Pharmacist</th><th class="num">Consultations</th><th class="num">Value</th></tr></thead><tbody>
        ${r.by_pharmacist.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.visits}</td><td class="num">${money(p.value)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">No consultations this month.</p>'}
      <h3>By type of consultation</h3>${r.by_type.length ? r.by_type.map((t) => `<span class="badge">${esc(t.type)}: ${t.visits}</span>`).join(' ') : ''}
    </div>`;
  $('#month').onchange = () => (location.hash = '#/report?month=' + $('#month').value);
  $('#print').onclick = () => window.print();
}

/** Follow-ups grouped Overdue / Today / This week, each with a Done button. */
function followupsCard(rows) {
  const today = new Date().toLocaleDateString('en-CA');
  const groups = [['Overdue', rows.filter((r) => r.due < today)], ['Today', rows.filter((r) => r.due === today)], ['This week', rows.filter((r) => r.due > today)]];
  return `<div class="card"><h2>Follow-ups</h2>${rows.length ? groups.filter(([, g]) => g.length).map(([t, g]) => `
    <h3 class="${t === 'Overdue' ? 'bad-text' : ''}">${t} (${g.length})</h3><ul class="fu">${g.map((r) => `<li>
      <div><a href="#/record/${r.id}"><b>${esc(r.patient_name)}</b></a> · ${esc(r.plan || r.type)}<br>
        <span class="small muted">Due ${fmtD(r.due)}${r.phone ? ' · ' + esc(r.phone) : ''} · ${esc(r.ref)}</span></div>
      <button type="button" data-fudone="${r.id}" data-name="${esc(r.patient_name)}">Done</button></li>`).join('')}</ul>`).join('')
    : '<p class="small muted">Nothing due this week. Set a “Follow-up due on” date on a record to see it here.</p>'}</div>`;
}

// ------------------------------------------------------------------ patients

function patientFields(p = {}) {
  return `<div class="grid">
    ${f('Full name', 'full_name', { value: p.full_name, required: true })}
    ${f('Date of birth', 'dob', { type: 'date', value: p.dob, max: new Date().toISOString().slice(0, 10) })}
    ${f('Sex', 'sex', { options: ['', 'Female', 'Male'], value: p.sex })}
    ${f('Phone', 'phone', { value: p.phone })}
    ${f('Address / area', 'address', { value: p.address })}
    ${f('Known allergies', 'allergies', { value: p.allergies, placeholder: 'e.g. Penicillin — or "None known"' })}
    ${f('Long-term conditions', 'conditions', { value: p.conditions, placeholder: 'e.g. Hypertension, diabetes' })}
    ${f('Insurer / scheme', 'insurer', { value: p.insurer, list: 'payerlist' })}
    ${f('Insurance / member no.', 'insurance_no', { value: p.insurance_no })}
  </div>`;
}
const patientLine = (p) => [p.sex, age(p.dob), p.phone].filter(Boolean).join(' · ');

async function patientsView(view) {
  view.innerHTML = `<h1>Patients</h1>
    <div class="card"><div class="row"><input id="pq" placeholder="Search by name, phone or insurance number" style="flex:1;min-width:200px">
      <button id="add">+ New patient</button></div>
      <form id="pform" hidden style="margin-top:1rem">${patientFields()}<div class="row" style="margin-top:.8rem"><button class="primary">Save patient</button></div></form></div>
    <div class="card" id="plist"></div>`;
  const load = async () => {
    const rows = await api('GET', '/api/patients?q=' + encodeURIComponent($('#pq').value));
    $('#plist').innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Details</th><th>Allergies</th><th>Insurance</th><th class="num">Records</th></tr></thead><tbody>
      ${rows.map((p) => `<tr class="click" data-go="#/patient/${p.id}"><td><b>${esc(p.full_name)}</b></td><td>${esc(patientLine(p))}</td><td>${esc(p.allergies)}</td>
        <td>${esc([p.insurer, p.insurance_no].filter(Boolean).join(' · '))}</td><td class="num">${p.visits}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No patients found.</p>';
  };
  $('#pq').oninput = load;
  $('#add').onclick = () => { $('#pform').hidden = !$('#pform').hidden; };
  $('#pform').onsubmit = async (e) => {
    e.preventDefault();
    try { const p = await api('POST', '/api/patients', readForm(e.target)); location.hash = '#/patient/' + p.id; } catch (err) { fail(err); }
  };
  await load();
}

async function patientView(view, id) {
  const p = await api('GET', '/api/patients/' + id);
  view.innerHTML = `<div class="row spread" style="margin-bottom:1rem"><h1 style="margin:0">${esc(p.full_name)}</h1>
      <a class="btn primary" href="#/new?patient=${p.id}">+ New record for this patient</a></div>
    <form class="card" id="pform"><h2>Patient details</h2>${patientFields(p)}
      <div class="row" style="margin-top:.8rem"><button>Save changes</button><span class="small muted">Changes here are logged and do not alter records already saved.</span></div></form>
    <div class="card"><h2>History (${p.encounters.length})</h2>${recordsTable(p.encounters, { showPatient: false })}</div>
    ${S.user.role === 'admin' ? `<div class="card" id="access"><h2>Access log</h2>
      <p class="small muted">Every time someone opens, prints or changes this patient's file or records, it is logged with their name and the time. Patients may ask who has seen their information.</p>
      <button type="button" id="accesslog">Show who has opened this file</button><div id="accessout"></div></div>` : ''}`;
  if ($('#accesslog')) $('#accesslog').onclick = async () => {
    try {
      const rows = await api('GET', `/api/patients/${p.id}/access-log`);
      const what = { 'patient.view': 'Opened the patient file', 'record.view': 'Opened a record', 'record.patient_copy': "Opened the patient's copy", 'evidence.prepare': 'Prepared an evidence bundle',
        'patient.create': 'Created the patient file', 'patient.update': 'Changed patient details', 'record.create': 'Wrote a record', 'addendum.create': 'Added a note to a record', 'attachment.create': 'Attached a file' };
      $('#accessout').innerHTML = `<p class="small">${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}, newest first. <button type="button" class="link" id="accessprint">Print</button></p>
        <div class="table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Record</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${fmtDT(r.at)}</td><td>${esc(r.full_name || r.username)}</td><td>${esc(what[r.action] || r.action)}</td><td>${esc(r.ref || '')}</td></tr>`).join('')}</tbody></table></div>`;
      $('#accessprint').onclick = () => printOnly($('#access'));
    } catch (err) { fail(err); }
  };
  $('#pform').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('PUT', '/api/patients/' + id, readForm(e.target)); toast('Patient details saved.'); } catch (err) { fail(err); }
  };
}

// ------------------------------------------------------------------ new record

async function newRecordView(view, q) {
  let patient = null;
  const L = S.lists;
  view.innerHTML = `<h1>New consultation / intervention record</h1>
    <div class="card"><h2>1. Patient</h2>
      <div id="picked"></div>
      <div id="finder">
        <div class="row"><input id="pq" placeholder="Search by name, phone or insurance number" style="flex:1;min-width:200px"><button type="button" id="addp">+ New patient</button></div>
        <div class="results" id="presults"></div>
        <form id="pform" hidden style="margin-top:1rem">${patientFields()}<div class="row" style="margin-top:.8rem"><button class="primary">Save and use this patient</button></div></form>
      </div>
    </div>
    <form id="rec">
      <div class="card"><h2>2. Consultation</h2>
      <div class="tplbar"><span class="small muted">Start from a template:</span><div class="chips" id="chips"></div></div>
      <div id="tplnote"></div>
      <div class="grid">
        ${f('Type', 'type', { options: L.types })}
        ${f('Date and time of consultation', 'encounter_at', { type: 'datetime-local', value: localNow(), max: localNow(), hint: 'Change only if recording after the event' })}
        ${f('Information given by', 'informant', { options: ['Patient in person', 'Parent / caregiver', 'Representative', 'By phone'] })}
        ${f('Time spent (minutes)', 'minutes', { type: 'number' })}
        ${f('Presenting complaint / reason for visit', 'complaint', { area: true, wide: true, placeholder: "In the patient's own words where possible" })}
        ${f('Duration of symptoms', 'duration', { placeholder: 'e.g. 3 days' })}
        ${f('Pregnancy / breastfeeding', 'pregnancy', { options: ['Not applicable', 'Asked — neither', 'Pregnant', 'Breastfeeding', 'Not asked'] })}
        ${f('History and associated symptoms', 'history', { area: true, wide: true, placeholder: 'Other symptoms, what has been tried already, relevant medical history' })}
        ${f('Current medicines', 'current_meds', { area: true, placeholder: 'Prescribed, over-the-counter and herbal' })}
        ${f('Allergies confirmed at this visit', 'allergy_check', { area: true, placeholder: 'e.g. Asked — none known' })}
        ${f('Danger signs / red flags found', 'red_flags', { area: true, wide: true, placeholder: 'e.g. None. Or: neck stiffness, blood in stool, breathlessness…' })}
      </div>
      <div id="dangerbox"></div>
      <div id="screenedbox">${check('I asked about danger signs (red flags) for this condition', 'red_flags_screened')}</div>
      <details><summary>Measurements (blood pressure, glucose, temperature…)</summary><div class="grid">
        ${f('Blood pressure (mmHg)', 'bp', { placeholder: '120/80' })}${f('Pulse (bpm)', 'pulse')}${f('Temperature (°C)', 'temp')}
        ${f('Blood glucose', 'glucose', { placeholder: 'e.g. 6.2 mmol/L fasting' })}${f('Weight (kg)', 'weight')}
      </div></details>
      <details id="rxbox"><summary>Prescription problem (use when you intervened on a prescription)</summary><div class="grid">
        ${f('Prescriber', 'rx_prescriber')}${f('Facility', 'rx_facility')}
        ${f('Type of problem', 'rx_problem_type', { options: ['', 'Wrong dose / frequency', 'Drug interaction', 'Allergy / contraindication', 'Duplicate therapy', 'Wrong drug / formulation', 'Incomplete or illegible prescription', 'Suspected forgery / misuse', 'Out of stock — substitution', 'Adverse drug reaction', 'Other'] })}
        ${f('Problem identified', 'rx_problem', { area: true, wide: true })}
        ${f('Action taken', 'rx_action', { area: true, wide: true })}
        ${f("Prescriber's response", 'rx_response', { area: true, wide: true, placeholder: 'Who you spoke to, when, and what was agreed' })}
      </div>${check('Prescriber was contacted', 'rx_prescriber_contacted')}</details>
      ${adrSection()}
      </div>

      <div class="card"><h2>3. Assessment and action</h2><div class="grid">
        ${f('Pharmacist assessment / impression', 'assessment', { area: true, wide: true })}
      </div>
      <h3>Medicines supplied</h3>
      <div class="table-wrap"><table class="meds"><thead><tr><th>Medicine</th><th>Strength / form</th><th>Directions</th><th>Qty</th><th></th></tr></thead><tbody id="meds"></tbody></table></div>
      <button type="button" id="addmed" class="link">+ Add medicine</button>
      <div id="allergybox" aria-live="polite"></div>
      <div class="grid" style="margin-top:1rem">
        ${f('Advice and counselling given', 'advice', { area: true, wide: true, placeholder: 'How to take, side effects explained, non-drug advice, when to come back or seek care' })}
        ${f('Follow-up plan', 'follow_up', { placeholder: 'e.g. Return in 3 days if no better' })}
        <label class="f"><span>Follow-up due on</span><input type="date" name="follow_up_date"><small class="row" style="gap:.3rem;margin-top:.3rem">${[['+2 days', 2], ['+1 week', 7], ['+2 weeks', 14], ['+1 month', 30]].map(([t, n]) => `<button type="button" class="link" data-fu="${n}">${t}</button>`).join('')}</small></label>
        ${f('Outcome', 'outcome', { options: ['', 'Treated at pharmacy', 'Advice only — no medicine supplied', 'Referred', 'Prescription clarified and dispensed', 'Prescription not dispensed', 'Patient declined advice', 'Other'] })}
      </div>
      ${check('Patient was referred to another provider', 'referred')}
      <div class="grid" id="refbox" hidden>
        ${f('Referred to', 'referral_to', { placeholder: 'Facility or type of provider' })}
        ${f('Reason and urgency', 'referral_reason', { placeholder: 'e.g. Suspected malaria in pregnancy — same day' })}
      </div></div>

      <div class="card"><h2>4. Fees and payment</h2><div class="grid">
        ${f('Consultation / service fee', 'fee_consult', { type: 'number', value: S.settings.default_fee || '' })}
        ${f('Cost of medicines supplied', 'fee_medicines', { type: 'number' })}
        ${f('Who pays', 'payer', { options: L.payers })}
        ${f('Insurer / scheme', 'insurer', { list: 'payerlist' })}
        ${f('Insurance / member no.', 'insurance_no')}
      </div><p><b>Total: <span id="total">${money(0)}</span></b></p></div>

      <div class="card"><h2>5. SMS confirmation</h2>
        ${check('Send the patient a text message confirming this visit (patient agreed)', 'sms_consent')}
        <div id="smsbox" hidden><div class="grid">${f('Phone number for the SMS', 'sms_to', { hint: 'Change it if the patient prefers another number, e.g. a caregiver’s.' })}</div>
          <p class="small muted">The message gives only the pharmacy’s name, the date and time and the record reference. It never mentions the illness or medicines.
          ${(S.settings.sms_provider || 'test') === 'test' ? '<b>Test mode:</b> the message is recorded but not actually sent until an SMS company is set up.' : ''}</p></div>
      </div>

      <div class="card">
        ${check('The patient (or caregiver) agreed to this consultation and to a record being kept', 'consent')}
        <div class="sigbox"><div class="row spread"><span class="small"><b>Signature on screen</b> (optional): the patient or caregiver signs with a finger or the mouse.</span>
          <label class="small">Signed by <select id="signer"><option>Patient</option><option>Caregiver</option></select></label></div>
          <canvas id="sigpad" width="600" height="180" aria-label="Signature pad"></canvas>
          <div class="row"><button type="button" id="sigclear">Clear signature</button><span class="small muted" id="sigstate">Not signed</span></div></div>
        <p class="note warn">Once saved, this record is locked. It cannot be edited or deleted — corrections are added later as dated addenda. It will be saved under your name: <b>${esc(S.user.full_name)}</b>${S.user.licence_no ? ` (${esc(S.user.licence_no)})` : ''}.</p>
        <button class="primary big" id="save">Save and lock record</button>
      </div>
    </form>`;

  const rec = $('#rec');
  const showPatient = () => {
    $('#finder').hidden = !!patient;
    $('#picked').innerHTML = patient ? `<div class="picked"><div><b>${esc(patient.full_name)}</b> <span class="muted">${esc(patientLine(patient))}</span><br>
      <span class="small"><b>Allergies:</b> ${esc(patient.allergies || 'not recorded')} &nbsp; <b>Conditions:</b> ${esc(patient.conditions || 'not recorded')}</span></div>
      <button type="button" id="change">Change</button></div>` : '';
    if (patient) {
      $('#change').onclick = () => { patient = null; showPatient(); };
      rec.sms_to.value = patient.phone || '';
      rec.sms_consent.checked = !!patient.phone;
      $('#smsbox').hidden = !rec.sms_consent.checked;
      rec.insurer.value = patient.insurer || '';
      rec.insurance_no.value = patient.insurance_no || '';
      if (patient.insurance_no) rec.payer.value = findPayer(patient.insurer)?.kind === 'employer' ? 'Company scheme' : 'Insurance';
    }
  };
  const search = async () => {
    const term = $('#pq').value.trim();
    if (!term) return ($('#presults').innerHTML = '');
    const rows = await api('GET', '/api/patients?q=' + encodeURIComponent(term));
    $('#presults').innerHTML = rows.length
      ? rows.map((p, i) => `<button type="button" data-i="${i}"><b>${esc(p.full_name)}</b> <span class="muted">${esc(patientLine(p))}</span></button>`).join('')
      : '<div class="none">No match — use “+ New patient”.</div>';
    $$('#presults button').forEach((b) => (b.onclick = () => { patient = rows[b.dataset.i]; showPatient(); }));
  };
  $('#pq').oninput = search;
  $('#addp').onclick = () => {
    const form = $('#pform');
    form.hidden = !form.hidden;
    if (!form.hidden && !form.full_name.value) form.full_name.value = $('#pq').value;
  };
  $('#pform').onsubmit = async (e) => {
    e.preventDefault();
    try { patient = await api('POST', '/api/patients', readForm(e.target)); showPatient(); } catch (err) { fail(err); }
  };
  if (q.get('patient')) { try { patient = await api('GET', '/api/patients/' + q.get('patient')); } catch { /* ignore */ } }
  showPatient();

  const addMed = () => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input data-m="name" aria-label="Medicine"></td><td><input data-m="strength" aria-label="Strength / form"></td>
      <td><input data-m="directions" aria-label="Directions"></td><td style="width:5.5rem"><input data-m="qty" aria-label="Quantity"></td>
      <td><button type="button" class="link" aria-label="Remove">✕</button></td>`;
    $('button', tr).onclick = () => tr.remove();
    $('#meds').append(tr);
  };
  $('#addmed').onclick = addMed;
  addMed();

  const fees = (() => { try { return JSON.parse(S.settings.service_fees || '{}'); } catch { return {}; } })();
  rec.fee_consult.addEventListener('input', () => (rec.fee_consult.dataset.typed = '1'));
  rec.type.onchange = () => {
    if (fees[rec.type.value] !== undefined && !rec.fee_consult.dataset.typed) { rec.fee_consult.value = fees[rec.type.value]; rec.fee_consult.dispatchEvent(new Event('change', { bubbles: true })); }
    if (rec.type.value === 'Prescription intervention') $('#rxbox').open = true;
    $('#adrbox').hidden = rec.type.value !== S.lists.adr.type;
    if (!$('#adrbox').hidden) $('#adrbox').open = true;
  };
  $$('[data-fu]').forEach((b) => (b.onclick = () => {
    const d = new Date(); d.setDate(d.getDate() + Number(b.dataset.fu));
    rec.follow_up_date.value = d.toLocaleDateString('en-CA');
  }));
  // Live allergy warnings while medicines are typed (the server checks again when saving).
  let allergyTimer;
  const allergyAlerts = async () => {
    if (!patient) return { alerts: [] };
    const medicines = $$('#meds [data-m="name"]').map((i) => ({ name: i.value }));
    return api('POST', '/api/allergy-check', { patient_id: patient.id, allergy_check: rec.allergy_check.value, medicines });
  };
  const showAllergy = async () => {
    const r = await allergyAlerts().catch(() => ({ alerts: [] }));
    $('#allergybox').innerHTML = r.alerts.length ? `<div class="note bad" style="margin-top:.6rem"><b>Allergy warning</b>${r.list === 'draft' ? ' <span class="small">(draft list, not yet approved by a pharmacist)</span>' : ''}<ul>${r.alerts.map((a) => `<li>${esc(a.reason)}</li>`).join('')}</ul></div>` : '';
    return r;
  };
  rec.addEventListener('input', (e) => {
    if (e.target.matches('[data-m="name"], [name="allergy_check"]')) { clearTimeout(allergyTimer); allergyTimer = setTimeout(showAllergy, 400); }
  });
  rec.referred.onchange = () => { $('#refbox').hidden = !rec.referred.checked; };
  rec.sms_consent.onchange = () => { $('#smsbox').hidden = !rec.sms_consent.checked; };
  const sig = signaturePad($('#sigpad'), $('#sigclear'), $('#sigstate'));
  const total = () => { $('#total').textContent = money((Number(rec.fee_consult.value) || 0) + (Number(rec.fee_medicines.value) || 0)); };
  rec.fee_consult.oninput = rec.fee_medicines.oninput = total;
  total();

  // --- condition templates
  const templates = await api('GET', '/api/templates');
  let tpl = null;
  const answers = {}; // danger sign -> 'absent' | 'present'
  let filled = { advice: '', follow_up: '' }; // what the template last put in, so we only replace untouched text
  const defaults = { complaint: rec.complaint.placeholder, history: rec.history.placeholder };
  const chips = $('#chips');
  chips.innerHTML = templates.map((t, i) => `<button type="button" class="chip" data-t="${i}" aria-pressed="false">${esc(t.name)}</button>`).join('')
    + '<button type="button" class="chip" data-t="" aria-pressed="true">None</button>';
  const unasked = () => (tpl ? tpl.danger_signs.filter((s) => !answers[s]).length : 0);

  const renderDanger = (focus) => {
    const box = $('#dangerbox');
    if (!tpl) { box.innerHTML = ''; return; }
    const present = tpl.danger_signs.filter((s) => answers[s] === 'present');
    const left = unasked();
    box.innerHTML = `<div class="danger">
      <div class="row spread"><h3 style="margin:0">Danger signs: ask about each one</h3>
        <button type="button" id="allabsent" ${left ? '' : 'disabled'}>Mark the rest absent</button></div>
      ${tpl.danger_signs.map((s, i) => `<div class="dsign ${answers[s] === 'present' ? 'on' : ''}"><span>${esc(s)}</span>
        <div class="seg" role="group" aria-label="${esc(s)}">${['absent', 'present'].map((r) =>
          `<button type="button" data-i="${i}" data-r="${r}" aria-pressed="${answers[s] === r}">${r === 'absent' ? 'Absent' : 'Present'}</button>`).join('')}</div></div>`).join('')}
      <p class="small ${left ? 'muted' : ''}" style="margin:.6rem 0 0">${left ? `${left} not answered yet. Unanswered signs are recorded as “not asked”.` : 'All danger signs answered.'}</p>
      ${present.length ? `<p class="note bad" style="margin:.6rem 0 0"><b>Danger sign present:</b> ${esc(present.join('; '))}. Consider referral, and record your decision below.</p>` : ''}
    </div>`;
    $$('.seg button', box).forEach((b) => (b.onclick = () => {
      const s = tpl.danger_signs[b.dataset.i];
      if (answers[s] === b.dataset.r) delete answers[s]; else answers[s] = b.dataset.r;
      renderDanger([b.dataset.i, b.dataset.r]);
    }));
    $('#allabsent').onclick = () => { tpl.danger_signs.forEach((s) => { if (!answers[s]) answers[s] = 'absent'; }); renderDanger(); };
    if (focus) $(`[data-i="${focus[0]}"][data-r="${focus[1]}"]`, box).focus();
  };

  const pickTemplate = (t) => {
    tpl = t;
    for (const k of Object.keys(answers)) delete answers[k];
    $$('.chip', chips).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === (t ? String(templates.indexOf(t)) : ''))));
    rec.complaint.placeholder = (t && t.complaint_hint) || defaults.complaint;
    rec.history.placeholder = t ? t.history_prompts.join('\n') : defaults.history;
    rec.history.rows = t ? Math.max(3, t.history_prompts.length) : 2;
    if (t) rec.type.value = t.type;
    for (const k of ['advice', 'follow_up']) {
      if (rec[k].value === filled[k]) { rec[k].value = (t && t[k]) || ''; filled[k] = rec[k].value; }
    }
    $('#screenedbox').hidden = !!t;
    $('#tplnote').innerHTML = !t ? ''
      : t.review ? `<p class="small muted" style="margin-top:0">Template approved by ${esc(t.review.reviewer)} on ${fmtD(t.review.reviewed_at)}.</p>`
      : '<p class="note warn" style="margin-top:0">Draft template: not yet approved by a pharmacist (Settings → Consultation templates). Check the questions and advice yourself before relying on them. The record will show it was a draft.</p>';
    renderDanger();
  };
  $$('.chip', chips).forEach((b) => (b.onclick = () => pickTemplate(b.dataset.t === '' ? null : templates[b.dataset.t])));

  rec.onsubmit = async (e) => {
    e.preventDefault();
    if (!patient) { toast('Choose or add the patient first.', true); window.scrollTo(0, 0); return; }
    const body = readForm(rec);
    body.patient_id = patient.id;
    body.encounter_at = body.encounter_at ? new Date(body.encounter_at).toISOString() : '';
    body.medicines = $$('#meds tr').map((tr) => Object.fromEntries($$('[data-m]', tr).map((i) => [i.dataset.m, i.value])));
    if (tpl) {
      body.template_id = tpl.id;
      body.danger_checks = { ...answers };
      const left = unasked();
      if (left && !confirm(`${left} danger sign${left === 1 ? ' is' : 's are'} not answered and will be recorded as “not asked”. Save anyway?`)) return;
    }
    if (!body.consent && !confirm('Consent is not ticked. Save the record anyway?')) return;
    if (sig.signed()) body.signature = { image: $('#sigpad').toDataURL('image/png'), signer: $('#signer').value };
    if (body.type === S.lists.adr.type) body.adr = readAdr();
    const al = await showAllergy();
    if (al.alerts.length) {
      const lines = ['ALLERGY WARNING', '', ...al.alerts.map((a) => '• ' + a.reason), '', 'Have you checked this with the patient, and do you still want to save?'];
      if (!confirm(lines.join('\n'))) return;
      body.allergy_ack = true;
    }
    $('#save').disabled = true;
    try {
      const out = await api('POST', '/api/encounters', body);
      toast(`Saved as ${out.ref}`);
      location.hash = '#/record/' + out.id;
    } catch (err) { fail(err); $('#save').disabled = false; }
  };
}

const ADR_DATES = ['onset_date', 'stop_date', 'start_date', 'end_date'];
const ADR_WIDE = ['reaction', 'other_medicines', 'relevant_history'];

/** The suspected adverse drug reaction part of the form (shown only for that type of record). */
function adrSection() {
  const A = S.lists.adr;
  return `<details id="adrbox" hidden><summary>Suspected adverse drug reaction (for the national report)</summary>
    <p class="small muted">Headings follow the usual national reporting (“blue”) form. Check them against the current official form before sending a report.</p>
    <div class="grid">${Object.entries(A.fields).map(([k, label]) => `<label class="f ${ADR_WIDE.includes(k) ? 'wide' : ''}"><span>${esc(label)}${['reaction', 'suspect_medicine'].includes(k) ? ' *' : ''}</span>
      ${ADR_WIDE.includes(k) ? `<textarea data-adr="${k}" rows="2"></textarea>` : `<input data-adr="${k}" type="${ADR_DATES.includes(k) ? 'date' : 'text'}">`}</label>`).join('')}
      <label class="f"><span>Outcome</span><select data-adr="outcome">${A.outcomes.map((o) => `<option>${esc(o)}</option>`).join('')}</select></label>
      <label class="f"><span>Action taken with the medicine</span><select data-adr="action">${A.actions.map((o) => `<option>${esc(o)}</option>`).join('')}</select></label></div>
    <p class="small" style="margin-bottom:.2rem"><b>Was it serious?</b> Tick all that apply.</p>
    <div class="row">${A.serious.map((x) => `<label class="check"><input type="checkbox" data-adr-serious value="${esc(x)}"><span>${esc(x)}</span></label>`).join('')}</div></details>`;
}
const readAdr = () => ({
  ...Object.fromEntries($$('[data-adr]').map((i) => [i.dataset.adr, i.value])),
  serious: $$('[data-adr-serious]').filter((i) => i.checked).map((i) => i.value),
});

/** A printable suspected-ADR report from a locked record. */
async function adrView(view, id) {
  const r = await api('GET', '/api/encounters/' + id);
  const c = r.content, a = c.data.adr, p = c.patient, s = S.settings, F = S.lists.adr.fields;
  if (!a) throw new Error('This record is not an adverse drug reaction report.');
  const initials = p.full_name.split(/\s+/).map((w) => w[0]).join('').toUpperCase();
  view.innerHTML = `<div class="row spread no-print" style="margin-bottom:1rem"><a href="#/record/${id}">← Back to the record</a><button class="primary" id="print">Print</button></div>
    <div class="card adrform">
      <h1 style="margin:0 0 .2rem">Suspected adverse drug reaction report</h1>
      <p class="small">Prepared from locked record ${esc(c.ref)}. <span class="badge warn">Layout to check</span> Copy onto, or attach to, the current national reporting form if it differs.</p>
      <h3>1. Patient</h3>${kv([['Initials', initials], ['Date of birth / age', p.dob ? `${fmtD(p.dob)} (${age(p.dob)})` : ''], ['Sex', p.sex], ['Weight', c.data.weight ? c.data.weight + ' kg' : ''], ['Pregnancy', c.data.pregnancy], ['Known allergies', p.allergies]])}
      <h3>2. Reaction</h3>${kv([[F.reaction, a.reaction], [F.onset_date, a.onset_date && fmtD(a.onset_date)], [F.stop_date, a.stop_date && fmtD(a.stop_date)], ['Outcome', a.outcome], ['Serious', a.serious.length ? a.serious.join(', ') : 'No'], [F.rechallenge, a.rechallenge]])}
      <h3>3. Suspected medicine</h3>${kv([[F.suspect_medicine, a.suspect_medicine], [F.suspect_brand, a.suspect_brand], [F.batch_no, a.batch_no], [F.manufacturer, a.manufacturer], [F.dose, a.dose], [F.route, a.route],
        [F.start_date, a.start_date && fmtD(a.start_date)], [F.end_date, a.end_date && fmtD(a.end_date)], [F.indication, a.indication], ['Action taken', a.action]])}
      <h3>4. Other information</h3>${kv([[F.other_medicines, a.other_medicines], [F.relevant_history, a.relevant_history], ['Pharmacist assessment', c.data.assessment], ['Advice given', c.data.advice]])}
      <h3>5. Reporter</h3>${kv([['Name', c.recorded_by.full_name], ['Profession', c.recorded_by.role === 'staff' ? 'Pharmacy staff' : 'Pharmacist'], ['Registration no.', c.recorded_by.licence_no],
        ['Facility', s.pharmacy_name], ['Address', s.pharmacy_address], ['Phone', s.pharmacy_phone], ['Date of report', fmtD(c.recorded_at)]])}
      <div class="sign"><div>Reporter’s signature and date</div><div>Pharmacy stamp</div></div>
    </div>`;
  $('#print').onclick = () => window.print();
}

/** A plain-language copy of a record for the patient to take home (no fees, notes or audit details). */
async function patientCopyView(view, id) {
  const r = await api('GET', `/api/encounters/${id}?for=patient-copy`);
  const c = r.content, d = c.data, s = S.settings;
  const part = (title, text) => (text ? `<h3>${title}</h3><p>${esc(text)}</p>` : '');
  const meds = d.medicines || [];
  const next = [d.follow_up, d.follow_up_date && 'Please come back or call us by ' + fmtD(d.follow_up_date) + '.'].filter(Boolean).join(' ');
  view.innerHTML = `<div class="row spread no-print" style="margin-bottom:1rem"><a href="#/record/${id}">← Back to the record</a><button class="primary" id="print">Print</button></div>
    <div class="card patientcopy">
      <h1 style="margin:0">${esc(s.pharmacy_name)}</h1>
      <p class="small muted" style="margin-top:.2rem">${[s.pharmacy_address, s.pharmacy_phone].filter(Boolean).map(esc).join(' · ')}</p>
      <h2>Your visit on ${fmtDT(c.encounter_at)}</h2>
      <p>For <b>${esc(c.patient.full_name)}</b>. Seen by ${esc(c.recorded_by.full_name)}${c.recorded_by.licence_no ? ' (' + esc(c.recorded_by.licence_no) + ')' : ''}. Reference ${esc(c.ref)}.</p>
      ${part('Why you came', d.complaint)}
      ${part('What the pharmacist found', d.assessment)}
      ${meds.length ? `<h3>Your medicines</h3><div class="table-wrap"><table><thead><tr><th>Medicine</th><th>How to take it</th><th>Amount</th></tr></thead><tbody>
        ${meds.map((m) => `<tr><td>${esc([m.name, m.strength].filter(Boolean).join(' '))}</td><td>${esc(m.directions)}</td><td>${esc(m.qty)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${part('Advice', d.advice)}
      ${d.referred ? part('You have been referred', [d.referral_to, d.referral_reason].filter(Boolean).join(': ')) : ''}
      ${part('Next steps', next)}
      <p class="note warn" style="margin-top:1rem">If you feel worse, or something new worries you, see a doctor or go to the nearest clinic straight away.</p>
      <p class="small muted">This is your copy. The full record is kept safely at the pharmacy, and you can ask to see it.</p>
    </div>`;
  $('#print').onclick = () => window.print();
}

/** A simple pad to sign on with a finger, pen or mouse. */
function signaturePad(canvas, clearBtn, stateEl) {
  const ctx = canvas.getContext('2d');
  let strokes = 0, drawing = false, last = null;
  const reset = () => {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#d0d7d4'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(20, canvas.height - 35); ctx.lineTo(canvas.width - 20, canvas.height - 35); ctx.stroke();
    strokes = 0; stateEl.textContent = 'Not signed';
  };
  const point = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
  canvas.onpointerdown = (e) => { drawing = true; last = point(e); canvas.setPointerCapture(e.pointerId); };
  canvas.onpointermove = (e) => {
    if (!drawing) return;
    const p = point(e);
    ctx.strokeStyle = '#111'; ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke();
    last = p;
    if (!strokes) stateEl.textContent = 'Signed';
    strokes += 1;
  };
  canvas.onpointerup = canvas.onpointercancel = () => { drawing = false; };
  clearBtn.onclick = reset;
  reset();
  return { signed: () => strokes > 3 };
}

// ------------------------------------------------------------------ records

async function recordsView(view) {
  view.innerHTML = `<h1>Records</h1>
    <form class="card" id="filters"><div class="grid">
      ${f('Search', 'q', { placeholder: 'Patient, reference, medicine, complaint…' })}
      ${f('From', 'from', { type: 'date' })}${f('To', 'to', { type: 'date' })}
      ${f('Type', 'type', { options: ['', ...S.lists.types] })}
    </div></form>
    <div class="card" id="list"></div>`;
  const load = async () => {
    const rows = await api('GET', '/api/encounters?' + new URLSearchParams(readForm($('#filters'))));
    $('#list').innerHTML = `<p class="small muted">${rows.length} record${rows.length === 1 ? '' : 's'}</p>` + recordsTable(rows);
  };
  $('#filters').oninput = load;
  $('#filters').onsubmit = (e) => e.preventDefault();
  await load();
}

const kv = (pairs) => {
  const rows = pairs.filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== false);
  return rows.length ? `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v === true ? 'Yes' : esc(v)}</dd>`).join('')}</dl>` : '';
};

/** The printable record itself. In an evidence bundle (o.bundle) addenda and attachments are separate exhibits. */
function recordDoc(r, o = {}) {
  const c = r.content, d = c.data, p = c.patient, s = S.settings;
  const lateMin = Math.round((new Date(c.recorded_at) - new Date(c.encounter_at)) / 60000);
  const rx = kv([['Prescriber', d.rx_prescriber], ['Facility', d.rx_facility], ['Type of problem', d.rx_problem_type], ['Problem identified', d.rx_problem],
    ['Action taken', d.rx_action], ['Prescriber contacted', d.rx_prescriber_contacted], ["Prescriber's response", d.rx_response]]);
  const vitals = kv([['Blood pressure', d.bp], ['Pulse', d.pulse], ['Temperature', d.temp], ['Blood glucose', d.glucose], ['Weight', d.weight]]);
  const files = (r.attachments || []).filter((a) => a.kind === 'file');
  const signed = d.signature ? (r.attachments || []).find((a) => a.kind === 'signature') : null;
  return `
    ${r.intact ? '' : '<div class="note bad"><b>Warning:</b> this record no longer matches the fingerprint taken when it was saved. It may have been altered outside the application.</div>'}
    <div class="card">
      <div class="row spread"><div><b style="font-size:1.15rem">${esc(s.pharmacy_name)}</b><br>
        <span class="small muted">${esc([s.pharmacy_address, s.pharmacy_phone, s.pharmacy_licence && 'Licence ' + s.pharmacy_licence].filter(Boolean).join(' · '))}</span></div>
        <div style="text-align:right"><b>${esc(c.ref)}</b><br><span class="small muted">Pharmacy consultation record</span></div></div>
      <h3>Consultation</h3>
      ${kv([['Type', c.type], ['Date and time', fmtDT(c.encounter_at)], ['Recorded on', fmtDT(c.recorded_at) + (lateMin > 60 ? `  (late entry — written ${lateMin >= 2880 ? Math.round(lateMin / 1440) + ' days' : Math.round(lateMin / 60) + ' hours'} after the consultation)` : '')],
        ['Information given by', d.informant], ['Time spent', d.minutes ? d.minutes + ' minutes' : ''], ['Consent to consultation and record', d.consent ? 'Yes' : 'Not recorded'],
        ['Signed on screen', d.signature ? `Yes, by the ${d.signature.signer.toLowerCase()}` : 'signature' in d ? 'Not signed' : '']])}
      <h3>Patient</h3>
      ${kv([['Name', p.full_name], ['Date of birth', p.dob ? `${fmtD(p.dob)} (${age(p.dob)})` : ''], ['Sex', p.sex], ['Phone', p.phone], ['Known allergies', p.allergies], ['Long-term conditions', p.conditions]])}
      <h3>History</h3>
      ${kv([['Presenting complaint', d.complaint], ['Duration', d.duration], ['History / associated symptoms', d.history], ['Current medicines', d.current_meds],
        ['Allergies confirmed', d.allergy_check], ['Pregnancy / breastfeeding', d.pregnancy], ['Danger signs asked about', d.red_flags_screened ? 'Yes' : 'Not recorded'], ['Danger signs found', d.red_flags]])}
      ${d.template ? `<h3>Template and danger-sign check</h3>
        ${kv([['Template used', d.template.name], ['Template status', d.template.reviewed_by ? `Approved by ${d.template.reviewed_by} on ${fmtD(d.template.reviewed_at)}` : 'Draft: not approved by a pharmacist when this record was made']])}
        <div class="table-wrap" style="margin:.5rem 0"><table><thead><tr><th>Danger sign asked about</th><th>Result</th></tr></thead><tbody>
        ${d.danger_checks.map((x) => `<tr><td>${esc(x.sign)}</td><td>${x.result === 'present' ? '<b>PRESENT</b>' : x.result === 'absent' ? 'Absent' : 'Not asked'}</td></tr>`).join('')}
        </tbody></table></div>` : ''}
      ${vitals ? '<h3>Measurements</h3>' + vitals : ''}
      ${rx ? '<h3>Prescription intervention</h3>' + rx : ''}
      <h3>Assessment and action</h3>
      ${kv([['Assessment', d.assessment]])}
      ${d.medicines.length ? `<div class="table-wrap" style="margin:.5rem 0"><table><thead><tr><th>Medicine supplied</th><th>Strength / form</th><th>Directions</th><th>Qty</th></tr></thead><tbody>
        ${d.medicines.map((m) => `<tr><td>${esc(m.name)}</td><td>${esc(m.strength)}</td><td>${esc(m.directions)}</td><td>${esc(m.qty)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${(d.allergy_alerts || []).length ? `<div class="note warn" style="margin:.5rem 0"><b>Allergy warning shown and checked by the pharmacist before saving</b>${d.allergy_alerts[0].list === 'draft' ? ' (draft list)' : ''}:<ul>${d.allergy_alerts.map((a) => `<li>${esc(a.reason)}</li>`).join('')}</ul></div>` : ''}
      ${kv([['Advice and counselling', d.advice], ['Referred', d.referred], ['Referred to', d.referral_to], ['Referral reason / urgency', d.referral_reason], ['Follow-up plan', d.follow_up],
        ['Follow-up due', d.follow_up_date ? fmtD(d.follow_up_date) + (r.followup_done ? ` (done ${fmtDT(r.followup_done.done_at)}, see addenda)` : '') : ''], ['Outcome', d.outcome]])}
      ${d.adr ? `<h3>Suspected adverse drug reaction</h3>${kv([...Object.entries(S.lists.adr.fields).map(([k, label]) => [label, ADR_DATES.includes(k) && d.adr[k] ? fmtD(d.adr[k]) : d.adr[k]]), ['Outcome', d.adr.outcome], ['Action taken', d.adr.action], ['Serious', d.adr.serious.length ? d.adr.serious.join(', ') : 'No']])}` : ''}
      <h3>Fees</h3>
      ${kv([['Consultation / service fee', money(d.fee_consult)], ['Medicines', money(d.fee_medicines)], ['Total', money(c.total)], ['Payer', c.payer], ['Insurer / scheme', d.insurer], ['Insurance / member no.', d.insurance_no]])}
      ${d.sms ? `<h3>SMS confirmation</h3>${!d.sms.consent ? kv([['SMS', 'Patient did not agree to an SMS']]) : r.sms.map((m) => `
        ${kv([['Sent to', '+' + m.to_phone], ['Status', SMS_STATUS[m.status] + (m.status === 'failed' && m.error ? ` (${m.error})` : '')],
          ['Time', fmtDT(m.sent_at || m.created_at)], ['Message reference', m.provider_ref], ['Message', m.body]])}
        ${m.status === 'failed' ? `<p class="no-print"><button type="button" data-retry="${m.id}">Try sending again</button></p>` : ''}`).join('')}` : ''}
      <h3>Recorded by</h3>
      ${kv([['Name', c.recorded_by.full_name], ['Registration no.', c.recorded_by.licence_no], ['Role', c.recorded_by.role === 'staff' ? 'Pharmacy staff' : 'Pharmacist']])}
      ${!o.bundle && r.addenda.length ? `<h3>Addenda</h3>${r.addenda.map((a) => `<div class="note" style="margin-bottom:.5rem"><div class="small muted">${fmtDT(a.created_at)} — ${esc(a.author)}</div><div style="white-space:pre-wrap">${esc(a.text)}</div></div>`).join('')}` : ''}
      ${!o.bundle && files.length ? `<h3>Attachments</h3><div class="atts">${files.map((a) => `<figure>
        ${a.mime.startsWith('image/') ? `<a href="/api/attachments/${a.id}" target="_blank" rel="noopener"><img src="/api/attachments/${a.id}" alt="${esc(a.filename)}"></a>` : `<a class="pdf" href="/api/attachments/${a.id}" target="_blank" rel="noopener">PDF</a>`}
        <figcaption><b>${esc(a.filename)}</b>${a.note ? ' · ' + esc(a.note) : ''}<br><span class="muted">${fmtDT(a.created_at)} · ${esc(a.author)} · ${Math.ceil(a.size / 1024)} KB</span></figcaption></figure>`).join('')}</div>` : ''}
      ${signed ? `<h3>Signature</h3><div class="sigshow"><img src="/api/attachments/${signed.id}" alt="Signature"><div class="small">Signed on screen by the ${esc(d.signature.signer.toLowerCase())} when the record was saved, ${fmtDT(signed.created_at)}.</div></div>` : ''}
      <div class="sign"><div>Pharmacist signature and date</div>${signed ? '' : '<div>Patient / caregiver signature and date</div>'}</div>
      <h3>Record fingerprint (SHA-256)</h3>
      <div class="hash">${esc(r.content_hash)}</div>
      <p class="small muted">Locked on ${fmtDT(c.recorded_at)}. Any change to this record after that moment would change this fingerprint.</p>
      <p class="small">${r.timestamp ? `<b>Outside timestamp:</b> proven to exist by ${fmtDT(r.timestamp.gen_time)} (independent timestamp by ${esc(r.timestamp.tsa)}). <a class="no-print" href="/api/seals/${r.timestamp.id}/receipt">Download the receipt</a>` : '<span class="muted">Outside timestamp: not yet. The day’s records are timestamped by an independent service once a day.</span>'}</p>
    </div>
`;
}

async function recordView(view, id) {
  const r = await api('GET', '/api/encounters/' + id);
  const c = r.content, p = c.patient;
  view.innerHTML = `
    <div class="row spread no-print" style="margin-bottom:1rem"><a href="#/records">← All records</a>
      <div class="row"><a class="btn" href="#/patient/${p.id}">Patient history</a>${c.data.adr ? `<a class="btn" href="#/adr/${id}">ADR report form</a>` : ''}<a class="btn" href="#/patient-copy/${id}">Patient's copy</a><a class="btn" href="#/evidence/${id}">Evidence bundle</a><button class="primary" id="print">Print / save as PDF</button></div></div>
    ${recordDoc(r)}

    <form class="card no-print" id="addendum"><h2>Add an addendum</h2>
      <p class="small muted">Use this for corrections, follow-up results or anything learned later. The original stays as it was; your note is added below it with your name and the time.</p>
      <textarea name="text" rows="3" required></textarea><div class="row" style="margin-top:.6rem"><button>Add addendum</button></div></form>

    <form class="card no-print" id="attach"><h2>Attach a file</h2>
      <p class="small muted">A photo or scan of a prescription, lab result or referral letter (photo or PDF, up to 5 MB). Once attached it is locked to this record and cannot be removed.</p>
      <div class="grid">${`<label class="f"><span>File</span><input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf" required></label>`}
        ${f('What is it?', 'note', { placeholder: 'e.g. Original prescription' })}</div>
      <div class="row" style="margin-top:.6rem"><button id="attachbtn">Attach</button><span class="small muted" id="attachstate"></span></div></form>

    <form class="card no-print" id="claim"><h2>Payment / claim</h2><div class="grid">
      ${f('Status', 'status', { options: S.lists.claimStatuses, value: r.claim.status })}
      ${f('Amount received', 'amount_paid', { type: 'number', value: r.claim.amount_paid })}
      ${f('Note', 'note', { value: r.claim.note, placeholder: 'Claim batch number, rejection reason…', hint: 'Needed when a claim is rejected: write the reason.' })}
    </div>${claimHistory(r.audit)}<div class="row" style="margin-top:.8rem"><button>Update</button><span class="small muted">Last updated ${fmtDT(r.claim.updated_at)}</span></div></form>

    <details class="no-print"><summary>Audit trail for this record</summary><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>
      ${r.audit.map((a) => `<tr><td>${fmtDT(a.at)}</td><td>${esc(a.username)}</td><td>${esc(a.action)}</td><td class="hash">${esc(a.detail)}</td></tr>`).join('')}</tbody></table></details>`;
  $('#print').onclick = () => window.print();
  $$('[data-retry]').forEach((b) => (b.onclick = async () => {
    try { await api('POST', `/api/sms/${b.dataset.retry}/retry`); toast('Trying again.'); setTimeout(() => recordView(view, id), 800); } catch (err) { fail(err); }
  }));
  $('#addendum').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('POST', `/api/encounters/${id}/addenda`, readForm(e.target)); toast('Addendum added.'); recordView(view, id); } catch (err) { fail(err); }
  };
  $('#claim').onsubmit = async (e) => {
    e.preventDefault();
    const body = readForm(e.target);
    if (body.status === 'Rejected' && r.claim.status !== 'Rejected' && body.note === (r.claim.note || '')) body.note = prompt('Why was the claim rejected?') || '';
    try { await api('PUT', `/api/encounters/${id}/claim`, body); toast('Claim updated.'); recordView(view, id); } catch (err) { fail(err); }
  };
  $('#attach').onsubmit = async (e) => {
    e.preventDefault();
    const file = e.target.file.files[0];
    if (!file) return;
    $('#attachbtn').disabled = true;
    $('#attachstate').textContent = 'Preparing…';
    try {
      const data = await fileForUpload(file);
      $('#attachstate').textContent = 'Uploading…';
      await api('POST', `/api/encounters/${id}/attachments`, { filename: file.name, note: e.target.note.value, data });
      toast('File attached.');
      recordView(view, id);
    } catch (err) { fail(err); $('#attachbtn').disabled = false; $('#attachstate').textContent = ''; }
  };
}

/** A court bundle for one record: an index, then each item as a lettered exhibit on its own page. */
async function evidenceView(view, id) {
  const r = await api('GET', `/api/encounters/${id}/evidence`);
  const c = r.content, s = S.settings;
  const files = r.attachments.filter((a) => a.kind === 'file');
  const ts = r.timestamp;
  const exhibits = [
    ['A', 'Consultation record', 'The record as locked when it was saved, with its fingerprint.'],
    ['B', `Addenda (${r.addenda.length})`, 'Notes added later. The original record is never changed.'],
    ['C', `Attachments (${files.length})`, 'Scans and photos attached to the record, each with its fingerprint.'],
    ['D', `Audit trail (${r.audit_entries.length} entries)`, 'Every action on this record, from the sealed log.'],
    ['E', 'Fingerprints and outside timestamp', ts ? `Proof from ${ts.tsa} that the record existed by ${fmtDT(ts.gen_time)}.` : 'Not yet covered by an outside timestamp.'],
    ['F', 'How to check it yourself', 'Plain steps anyone, including an expert, can follow.'],
  ];
  const ex = (letter, title, body) => `<section class="card exhibit"><div class="exhibit-h"><span>Exhibit ${letter}</span><span>${esc(c.ref)}</span></div><h2>${esc(title)}</h2>${body}</section>`;
  view.innerHTML = `
    <div class="row spread no-print" style="margin-bottom:1rem"><a href="#/record/${id}">← Back to the record</a>
      <div class="row"><a class="btn" href="/api/encounters/${id}/stored">Download the exact stored text</a>${ts ? `<a class="btn" href="/api/seals/${ts.id}/receipt">Download the timestamp receipt</a>` : ''}<button class="primary" id="print">Print / save as PDF</button></div></div>
    <section class="card bundle-index">
      <p class="small muted" style="margin:0">EVIDENCE BUNDLE</p>
      <h1 style="margin:.2rem 0">${esc(c.ref)}</h1>
      <p><b>${esc(s.pharmacy_name)}</b><br><span class="small">${esc([s.pharmacy_address, s.pharmacy_phone, s.pharmacy_licence && 'Licence ' + s.pharmacy_licence].filter(Boolean).join(' · '))}</span></p>
      ${kv([['Patient', c.patient.full_name], ['Consultation', `${c.type}, ${fmtDT(c.encounter_at)}`], ['Recorded by', `${c.recorded_by.full_name}${c.recorded_by.licence_no ? ' (' + c.recorded_by.licence_no + ')' : ''}`]])}
      <h3>Index</h3>
      <table class="index"><tbody>${exhibits.map(([l, t, d]) => `<tr><td><b>${l}</b></td><td><b>${esc(t)}</b><br><span class="small muted">${esc(d)}</span></td></tr>`).join('')}</tbody></table>
      <div class="note ${r.integrity.ok ? 'ok' : 'bad'}" style="margin-top:1rem">${r.integrity.ok
        ? `<b>Integrity check passed</b> when this bundle was prepared: ${r.integrity.records === 1 ? 'the 1 record' : `all ${r.integrity.records} records`} and ${r.integrity.audit_entries} log entries match their fingerprints.`
        : `<b>The integrity check found problems</b> when this bundle was prepared:<ul>${r.integrity.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`}</div>
      <p class="small">Prepared ${fmtDT(r.prepared_at)} by ${esc(r.prepared_by)}.</p>
    </section>
    ${ex('A', 'Consultation record', recordDoc(r, { bundle: true }).replace('<div class="card">', '<div>'))}
    ${ex('B', 'Addenda', r.addenda.length ? r.addenda.map((a) => `<div class="note" style="margin-bottom:.6rem"><div class="small muted">${fmtDT(a.created_at)} · ${esc(a.author)}</div><div style="white-space:pre-wrap">${esc(a.text)}</div></div>`).join('') : '<p>No addenda have been added to this record.</p>')}
    ${ex('C', 'Attachments', files.length ? files.map((a, i) => `<div class="exhibit-file">
      <p><b>C${i + 1}. ${esc(a.filename)}</b>${a.note ? ' · ' + esc(a.note) : ''}<br><span class="small">Added ${fmtDT(a.created_at)} by ${esc(a.author)} · ${Math.ceil(a.size / 1024)} KB</span><br><span class="small">Fingerprint (SHA-256): <span class="hash">${esc(a.sha256)}</span></span></p>
      ${a.mime.startsWith('image/') ? `<img src="/api/attachments/${a.id}" alt="${esc(a.filename)}">` : `<p class="small">This PDF is provided as a separate file. Its fingerprint above lets anyone confirm it is the same file. <a class="no-print" href="/api/attachments/${a.id}?download=1">Download it</a></p>`}</div>`).join('') : '<p>No files are attached to this record.</p>')}
    ${ex('D', 'Audit trail', `<p class="small">Each entry is sealed: its seal is a fingerprint of the entry together with the seal of the entry before it, so no entry can be removed or changed without breaking every seal after it.</p>
      <div class="table-wrap"><table class="audit"><thead><tr><th>#</th><th>When</th><th>Who</th><th>What</th><th>Details</th><th>Seal</th></tr></thead><tbody>
      ${r.audit_entries.map((a) => `<tr><td>${a.id}</td><td>${fmtDT(a.at)}</td><td>${esc(a.username || 'system')}</td><td>${esc(a.action)}</td><td class="hash">${esc(a.detail)}</td><td class="hash">${esc(a.hash.slice(0, 16))}…</td></tr>`).join('')}</tbody></table></div>`)}
    ${ex('E', 'Fingerprints and outside timestamp', `
      ${kv([['Record fingerprint (SHA-256)', r.content_hash], ['Matches the stored text now', r.intact ? 'Yes' : 'NO']])}
      <h3>Outside timestamp</h3>
      ${ts ? kv([['Timestamp service', ts.tsa], ['Time certified by the service', fmtDT(ts.gen_time) + ' (' + ts.gen_time + ')'], ['Fingerprint that was timestamped (the seal)', ts.seal],
        ['Sealed log entry', `#${ts.audit_id}${r.seal_entry ? ', ' + fmtDT(r.seal_entry.at) : ''}`], ['Meaning', `The log entry for this record comes before entry #${ts.audit_id}, so the record existed by the certified time.`]])
        : '<p>This record is not yet covered by an outside timestamp. One is made each day; print the bundle again tomorrow to include it.</p>'}
      <h3>The exact stored text of the record</h3>
      <p class="small">This is the text the record fingerprint was calculated from, character for character.</p>
      <pre class="stored">${esc(r.stored)}</pre>`)}
    ${ex('F', 'How to check it yourself', `<ol class="howto">
      <li><b>The record has not been changed.</b> Download the exact stored text (button on this page, or ask the pharmacy for it) and calculate its SHA-256 fingerprint with any standard tool. On Windows: <code>certutil -hashfile record.txt SHA256</code>. The result must be <span class="hash">${esc(r.content_hash)}</span>.</li>
      <li><b>The record was logged when it was saved.</b> In Exhibit D, the first entry (“record.create”) contains the same fingerprint, and each entry’s seal depends on the one before it.</li>
      <li><b>The record existed by a certain date.</b> ${ts ? `The receipt from ${esc(ts.tsa)}, an independent timestamp service, certifies that seal <span class="hash">${esc(ts.seal)}</span> existed at ${esc(ts.gen_time)}. Check the receipt with OpenSSL: <code>openssl ts -verify -digest ${esc(ts.seal)} -in timestamp-${ts.id}.tsr -CAfile &lt;the service’s root certificate&gt;</code>.` : 'Once the outside timestamp is made, this step uses its receipt.'}</li>
      <li><b>A full independent check.</b> The pharmacy can give an expert a copy of its database. Its built-in integrity check recalculates every fingerprint and every seal in the log.</li></ol>`)}`;
  $('#print').onclick = () => window.print();
}

/** Read a file as base64. Big photos are shrunk to at most 2000 px wide/high first, to save space. */
async function fileForUpload(file) {
  const asDataUrl = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error('The file could not be read.')); fr.readAsDataURL(blob); });
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 700 * 1024) return asDataUrl(file);
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  return asDataUrl(blob);
}

// ------------------------------------------------------------------ claims

async function claimsView(view) {
  const first = new Date(); first.setDate(1); first.setMinutes(first.getMinutes() - first.getTimezoneOffset());
  const payers = (S.payerData?.payers || []).filter((p) => p.active);
  view.innerHTML = `<h1>Claims and payments</h1>
    <form class="card no-print" id="pclaim"><h2>Claim file for one insurer or scheme</h2>
      ${payers.length ? `<p class="small muted">Builds the claim in that payer’s own layout (set up in Settings). Records are matched by the insurer / scheme name typed on them.</p>
      <div class="grid">
        ${`<label class="f"><span>Insurer / scheme</span><select name="payer_id">${payers.map((p) => `<option value="${p.id}">${esc(p.name)}${p.kind === 'employer' ? ' (company scheme)' : ''}</option>`).join('')}</select></label>`}
        ${f('From', 'from', { type: 'date', value: first.toISOString().slice(0, 10) })}${f('To', 'to', { type: 'date' })}
        ${f('Claim status', 'claim', { options: ['', ...S.lists.claimStatuses], value: 'Not submitted' })}
      </div><div class="row" style="margin-top:.8rem">
        <a class="btn primary" id="pcsv" href="#">Download claim spreadsheet</a><a class="btn" id="psheet" href="#">Printable claim sheet</a>
        <button type="button" id="pmark">Mark these as submitted</button></div>`
      : `<p class="small muted">No insurers or company schemes are set up yet. ${S.user.role === 'admin' ? 'Add them in <a href="#/settings">Settings</a>' : 'Ask the administrator to add them in Settings'}, each with the columns its claim form needs.</p>`}
    </form>
    <form class="card no-print" id="filters"><h2>Statement of all services</h2><div class="grid">
      ${f('From', 'from', { type: 'date', value: first.toISOString().slice(0, 10) })}${f('To', 'to', { type: 'date' })}
      ${f('Payer', 'payer', { options: ['', ...S.lists.payers], value: 'Insurance' })}
      ${f('Claim status', 'claim', { options: ['', ...S.lists.claimStatuses] })}
      ${f('Search', 'q', { placeholder: 'Patient, insurer, member no.…' })}
    </div><div class="row" style="margin-top:.8rem"><a class="btn primary" id="csv" href="#">Download for claim submission (CSV / Excel)</a><button type="button" id="print">Print statement</button></div></form>
    <div class="card" id="list"></div>
    <div class="card" id="rejected"></div>
    <div class="card" id="ageing"></div>`;
  moneyCards(view);
  const params = () => new URLSearchParams(readForm($('#filters')));
  const load = async () => {
    const rows = await api('GET', '/api/encounters?' + params());
    $('#csv').href = '/api/export/claims.csv?' + params();
    const sum = (k) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
    const fv = readForm($('#filters'));
    $('#list').innerHTML = `<h2>${esc(S.settings.pharmacy_name)} — statement of services</h2>
      <p class="small muted">${fv.from ? 'From ' + fmtD(fv.from) : 'All dates'}${fv.to ? ' to ' + fmtD(fv.to) : ''}${fv.payer ? ' · ' + esc(fv.payer) : ''}${fv.claim ? ' · ' + esc(fv.claim) : ''} · ${rows.length} record${rows.length === 1 ? '' : 's'}</p>
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Ref</th><th>Patient</th><th>Member no.</th><th>Service</th><th class="num">Consult</th><th class="num">Medicines</th><th class="num">Total</th><th class="num">Received</th><th>Status</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${fmtD(r.encounter_at)}</td><td><a href="#/record/${r.id}">${esc(r.ref)}</a></td><td>${esc(r.patient_name)}</td><td>${esc(r.insurance_no)}</td>
        <td>${esc(r.type)}<br><span class="small muted">${esc((r.summary || '').slice(0, 60))}</span></td>
        <td class="num">${money(r.fee_consult)}</td><td class="num">${money(r.fee_medicines)}</td><td class="num">${money(r.total)}</td><td class="num">${money(r.amount_paid)}</td>
        <td><select data-claim="${r.id}" data-total="${r.total}" class="no-print" aria-label="Claim status">${S.lists.claimStatuses.map((x) => `<option ${x === r.claim_status ? 'selected' : ''}>${x}</option>`).join('')}</select></td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="5">Total</td><td class="num">${money(sum('fee_consult'))}</td><td class="num">${money(sum('fee_medicines'))}</td><td class="num">${money(sum('total'))}</td><td class="num">${money(sum('amount_paid'))}</td><td></td></tr>
      <tr><td colspan="7">Outstanding</td><td class="num" colspan="2">${money(sum('total') - sum('amount_paid'))}</td><td></td></tr></tfoot></table></div>` : '<p class="muted">Nothing matches these filters.</p>'}`;
    $$('[data-claim]').forEach((sel) => (sel.onchange = async () => {
      const body = { status: sel.value };
      if (sel.value === 'Paid') body.amount_paid = Number(sel.dataset.total);
      if (sel.value === 'Not submitted' || sel.value === 'Submitted' || sel.value === 'Rejected') body.amount_paid = 0;
      if (sel.value === 'Rejected') {
        body.note = prompt('Why was the claim rejected?');
        if (!body.note) return load();
      }
      if (sel.value === 'Part paid') {
        const amt = prompt('Amount received so far:');
        if (amt === null || isNaN(Number(amt))) return load();
        body.amount_paid = Number(amt);
      }
      try { await api('PUT', `/api/encounters/${sel.dataset.claim}/claim`, body); toast('Claim updated.'); load(); } catch (err) { fail(err); }
    }));
  };
  $('#filters').oninput = load;
  $('#filters').onsubmit = (e) => e.preventDefault();
  $('#print').onclick = () => window.print();
  if (payers.length) {
    const pform = $('#pclaim');
    const pq = () => { const v = readForm(pform); const id = v.payer_id; delete v.payer_id; return { id, qs: new URLSearchParams(Object.entries(v).filter(([, x]) => x)) }; };
    const links = () => { const { id, qs } = pq(); $('#pcsv').href = `/api/payers/${id}/claims.csv?${qs}`; $('#psheet').href = `#/claim-sheet/${id}?${qs}`; };
    pform.oninput = links;
    pform.onsubmit = (e) => e.preventDefault();
    links();
    $('#pmark').onclick = async () => {
      const { id, qs } = pq();
      const name = payers.find((p) => String(p.id) === id).name;
      if (!confirm(`Mark every “Not submitted” claim for ${name} in these dates as Submitted? Do this after you have sent the claim.`)) return;
      try {
        const r = await api('POST', `/api/payers/${id}/mark-submitted`, { from: qs.get('from') || '', to: qs.get('to') || '' });
        toast(`${r.updated} claim${r.updated === 1 ? '' : 's'} marked as submitted.`);
        load();
      } catch (err) { fail(err); }
    };
  }
  await load();
}

/** A printable claim for one payer, in that payer's own columns, with totals and a signature block. */
async function claimSheetView(view, id, q) {
  const c = await api('GET', `/api/payers/${id}/claims?${q}`);
  const s = S.settings;
  const period = `${c.filters.from ? fmtD(c.filters.from) : 'All dates'}${c.filters.to ? ' to ' + fmtD(c.filters.to) : c.filters.from ? ' to date' : ''}`;
  const moneyIdx = c.money.findIndex(Boolean);
  view.innerHTML = `<style>@media print { @page { size: landscape; margin: 12mm; } }</style>
    <div class="row spread no-print" style="margin-bottom:1rem"><a href="#/claims">← Claims</a>
      <div class="row"><a class="btn" href="/api/payers/${c.payer.id}/claims.csv?${q}">Download spreadsheet</a><button class="primary" id="print">Print</button></div></div>
    <div class="card claimsheet">
      <div class="row spread" style="align-items:flex-start">
        <div><h1 style="margin:0">${esc(s.pharmacy_name)}</h1>
          <p class="small" style="margin:.2rem 0">${esc(s.pharmacy_address)}${s.pharmacy_phone ? ' · ' + esc(s.pharmacy_phone) : ''}${s.pharmacy_licence ? ' · Licence ' + esc(s.pharmacy_licence) : ''}</p></div>
        <div style="text-align:right"><h2 style="margin:0">Claim: ${esc(c.payer.name)}</h2>
          <p class="small" style="margin:.2rem 0">Period: ${period}${c.filters.claim ? ' · ' + esc(c.filters.claim) : ''}<br>Prepared ${fmtDT(c.generated_at)} · ${c.count} item${c.count === 1 ? '' : 's'}</p></div>
      </div>
      ${c.count ? `<div class="table-wrap"><table><thead><tr><th>#</th>${c.headings.map((h, i) => `<th class="${c.money[i] ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${c.rows.map((r, n) => `<tr><td>${n + 1}</td>${r.map((v, i) => `<td class="${c.money[i] ? 'num' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>
        <tfoot>${moneyIdx >= 0 ? `<tr><td colspan="${moneyIdx + 1}">Totals</td>${c.sums.slice(moneyIdx).map((v) => `<td class="num">${v === null ? '' : money(v)}</td>`).join('')}</tr>` : ''}
          <tr><td colspan="${c.headings.length + 1}"><b>Total claimed: ${money(c.total)}</b> (${c.count} item${c.count === 1 ? '' : 's'})</td></tr></tfoot></table></div>`
        : '<p class="muted">No records for this insurer or scheme match these filters.</p>'}
      <p class="small">I confirm that the services listed above were provided at this pharmacy on the dates shown, and that each is supported by a locked record kept here.</p>
      <div class="sign sign3"><div>Pharmacist in charge: name and registration no.</div><div>Signature and date</div><div>Pharmacy stamp</div></div>
    </div>`;
  $('#print').onclick = () => window.print();
}

// ------------------------------------------------------------------ settings

async function settingsView(view) {
  const admin = S.user.role === 'admin';
  const s = S.settings;
  const users = admin ? await api('GET', '/api/users') : [];
  const templates = await api('GET', '/api/templates');
  const canReview = S.user.role !== 'staff' && !!S.user.licence_no;
  const smsLog = await api('GET', '/api/sms');
  const seals = await api('GET', '/api/seals');
  const allergy = await api('GET', '/api/allergy-groups');
  const tfa = admin ? await api('GET', '/api/2fa') : null;
  const bk = admin ? await api('GET', '/api/backups') : null;
  const feeList = (() => { try { return JSON.parse(S.settings.service_fees || '{}'); } catch { return {}; } })();
  const roleName = { admin: 'Administrator', pharmacist: 'Pharmacist', staff: 'Pharmacy staff' };
  view.innerHTML = `<h1>Settings</h1>
    <div class="card"><h2>Check that records are intact</h2>
      <p class="small muted">Every record is fingerprinted when saved, and every action is written to a sealed log where each entry locks the one before it. This check re-computes all of it.</p>
      <button id="verify">Run integrity check</button><div id="vresult" style="margin-top:.8rem"></div>
      <h3>Outside timestamp</h3>
      <p class="small muted">Once a day the seal (a fingerprint only, no patient details) is sent to an independent timestamp service, which signs that it existed at that time. This proves in court that records were not made or changed later.</p>
      <p class="small">${!seals.enabled ? 'Turned off on this computer.'
        : seals.last ? `<b>Last timestamp:</b> ${fmtDT(seals.last.gen_time)} by ${esc(seals.last.tsa)} (${seals.count} in total). <a href="/api/seals/${seals.last.id}/receipt">Download the receipt</a>`
        : 'No timestamp yet.'}
        ${seals.lastError ? `<br><span class="badge bad">Last try failed</span> <span class="muted">${esc(seals.lastError)} It will try again within the hour.</span>` : ''}</p>
      ${admin && seals.enabled ? '<button id="stampnow" type="button">Timestamp now</button>' : ''}</div>
    <div class="card"><h2>Consultation templates</h2>
      <p class="small muted">Templates speed up common consultations. Each one must be checked by a pharmacist against your national treatment guidelines and approved here. Approvals are recorded under the pharmacist’s name. If a template’s content is changed, it goes back to draft and needs approving again.</p>
      <div class="table-wrap"><table><thead><tr><th>Template</th><th>Status</th><th></th></tr></thead><tbody>
      ${templates.map((t, i) => `<tr><td>${esc(t.name)}</td><td>${t.review
        ? `<span class="badge ok">Approved</span> <span class="small muted">${esc(t.review.reviewer)}, ${fmtD(t.review.reviewed_at)}</span>`
        : '<span class="badge warn">Draft: needs review</span>'}</td>
        <td class="num"><button class="link" data-tview="${i}">${t.review || !canReview ? 'View' : 'Review'}</button></td></tr>`).join('')}
      </tbody></table></div><div id="tdetail"></div></div>
    <div class="card"><h2>Allergy warning list</h2>
      <p class="small muted">When a medicine on a record may clash with the patient’s allergies, the app warns before saving. The groups of medicines it uses were written by software and must be checked by a pharmacist (including local brand names) and approved here.</p>
      <p>${allergy.review ? `<span class="badge ok">Approved</span> <span class="small muted">${esc(allergy.review.reviewer)}, ${fmtD(allergy.review.reviewed_at)}</span>` : '<span class="badge warn">Draft: needs review</span>'}</p>
      <details><summary>See the ${allergy.groups.length} groups</summary><div class="table-wrap"><table><thead><tr><th>Group</th><th>Warns when the allergies mention</th><th>Medicines it covers</th></tr></thead><tbody>
        ${allergy.groups.map((g) => `<tr><td>${esc(g.name)}</td><td class="small">${esc(g.allergy_words.join(', '))}</td><td class="small">${esc(g.medicines.join(', '))}</td></tr>`).join('')}</tbody></table></div>
        ${allergy.review ? '' : canReview ? '<button class="primary" id="approveallergy" type="button">I have checked this list and approve it for use</button>' : '<p class="small muted">Only a pharmacist with a registration number on their account can approve the list.</p>'}</details></div>
    <div class="card"><h2>Text messages (SMS)</h2>
      <p><b>Mode:</b> ${(S.settings.sms_provider || 'test') === 'test'
        ? 'Test mode. Messages are written and recorded, but none leave the pharmacy. Real sending needs an account with an SMS company.'
        : esc(S.settings.sms_provider)}</p>
      ${smsLog.length ? `<div class="table-wrap"><table><thead><tr><th>Created</th><th>Record</th><th>To</th><th>Status</th></tr></thead><tbody>
        ${smsLog.map((m) => `<tr><td>${fmtDT(m.created_at)}</td><td><a href="#/record/${m.encounter_id}">${esc(m.ref)}</a></td><td>+${esc(m.to_phone)}</td>
          <td>${m.status === 'failed' ? `<span class="badge bad">Failed</span> <span class="small muted">${esc(m.error)}</span>` : m.status === 'sent' ? '<span class="badge ok">Sent</span>' : m.status === 'test' ? '<span class="badge">Test mode</span>' : '<span class="badge warn">Waiting</span>'}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="small muted">No messages yet.</p>'}</div>
    ${admin ? `<form class="card" id="pharm"><h2>Pharmacy details</h2><div class="grid">
      ${f('Pharmacy name', 'pharmacy_name', { value: s.pharmacy_name, required: true })}${f('Address', 'pharmacy_address', { value: s.pharmacy_address })}
      ${f('Phone', 'pharmacy_phone', { value: s.pharmacy_phone, hint: 'Shown in patient SMS messages' })}${f('Licence / registration no.', 'pharmacy_licence', { value: s.pharmacy_licence })}
      ${f('Country calling code for SMS', 'sms_country_code', { value: s.sms_country_code || '233', hint: 'e.g. 233 for Ghana. Turns 024… into +23324…' })}
      ${f('Currency', 'currency', { value: s.currency })}${f('Default consultation fee', 'default_fee', { type: 'number', value: s.default_fee })}
      ${f('Sign out after this many minutes with no activity', 'idle_minutes', { type: 'number', value: s.idle_minutes || 30, hint: '5 to 240. Anything being typed is kept on screen.' })}
      </div><div class="row" style="margin-top:.8rem"><button class="primary">Save</button></div></form>
    <div class="card" id="tfa"><h2>Two-step sign-in for your account</h2>${S.user.totp
      ? `<p><span class="badge ok">On</span> <span class="small muted">You sign in with your password and a code from your phone. ${tfa.recovery_left} recovery code${tfa.recovery_left === 1 ? '' : 's'} left.</span></p>
        <button type="button" id="tfaoff">Turn it off…</button><div id="tfaoffbox"></div>`
      : `<p><span class="badge warn">Off</span> Administrators can see and change everything, so their accounts need a second lock: a 6-digit code from a phone app (Google Authenticator, Microsoft Authenticator or similar) as well as the password.</p>
        <button class="primary" type="button" id="tfaon">Set up two-step sign-in</button><div id="tfasetup"></div>`}</div>
    <form class="card" id="fees"><h2>Price list</h2>
      <p class="small muted">The consultation fee filled in when a type of record is chosen. It can still be changed on each record. Leave a type blank to use the default fee.</p>
      <div class="grid">${S.lists.types.map((t) => `<label class="f"><span>${esc(t)}</span><input type="number" min="0" step="0.01" data-fee="${esc(t)}" value="${feeList[t] ?? ''}"></label>`).join('')}</div>
      <div class="row" style="margin-top:.8rem"><button class="primary">Save prices</button></div></form>
    <div class="card"><h2>Insurers and company schemes</h2>
      <p class="small muted">Each one gets its own claim file: you choose its columns, their order and their headings to match its claim form. Records are matched to it by the insurer / scheme name typed on them, so add any other spellings staff use.</p>
      ${S.payerData?.payers.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Kind</th><th>Columns</th><th></th></tr></thead><tbody>
        ${S.payerData.payers.map((p) => `<tr><td>${esc(p.name)}${p.aliases.length ? `<br><span class="small muted">Also: ${esc(p.aliases.join(', '))}</span>` : ''}</td>
          <td>${p.kind === 'employer' ? 'Company scheme' : 'Insurer'}${p.active ? '' : ' <span class="badge">Not in use</span>'}</td><td>${p.layout.columns.length}</td>
          <td class="num"><button class="link" data-pedit="${p.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">None yet.</p>'}
      <div class="row" style="margin-top:.8rem"><button type="button" data-padd="insurer">Add an insurer</button><button type="button" data-padd="employer">Add a company scheme</button></div>
      <div id="peditor"></div></div>
    <div class="card"><h2>Staff accounts</h2>
      <p class="small muted">Give each person their own account — never share logins. A record is only good evidence if it shows who actually wrote it.</p>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Registration no.</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td>${esc(u.full_name)}${u.totp ? ' <span class="badge ok">Two-step</span>' : ''}</td><td>${esc(u.username)}</td><td>${roleName[u.role]}</td><td>${esc(u.licence_no)}</td>
        <td class="num">${u.active ? '' : '<span class="badge bad">Deactivated</span> '}<button class="link" data-reset="${u.id}">Reset password</button>
        ${u.id !== S.user.id && u.totp ? ` · <button class="link" data-reset2fa="${u.id}">Turn off two-step</button>` : ''}
        ${u.id === S.user.id ? '' : ` · <button class="link" data-active="${u.id}" data-to="${u.active ? 0 : 1}">${u.active ? 'Deactivate' : 'Reactivate'}</button>`}</td></tr>`).join('')}</tbody></table></div>
      <form id="newuser" style="margin-top:1rem"><h3>Add a staff member</h3><div class="grid">
        ${f('Full name', 'full_name', { required: true })}${f('Username', 'username', { required: true, auto: 'off' })}
        ${f('Role', 'role', { options: ['pharmacist', 'staff', 'admin'] })}${f('Registration no.', 'licence_no')}
        ${f('Temporary password', 'password', { type: 'password', required: true, hint: 'At least 8 characters', auto: 'new-password' })}
      </div><div class="row" style="margin-top:.8rem"><button>Add staff member</button></div></form></div>
    <div class="card" id="backups"><h2>Backups</h2>
      <p class="small muted">Once a day the app saves a complete copy into the folder below (best on a USB drive kept away from this computer) and keeps the newest ${bk.keep}. Each copy is opened and checked against the live records straight after it is made.</p>
      ${bk.from_env ? `<p>Folder (set by the server's settings): <b>${esc(bk.folder)}</b></p>` : `<form id="bkform" class="row" style="align-items:flex-end">${f('Backup folder', 'backup_dir', { value: bk.folder, placeholder: 'e.g. E:\\PharmaCare backups', hint: 'The full path of a folder on a USB drive or another disk.' })}<button>Save folder</button></form>`}
      ${backupLine(bk)}
      ${bk.files.length ? `<details><summary>${bk.files.length} backup${bk.files.length === 1 ? '' : 's'} in the folder</summary><ul class="small">${bk.files.map((x) => `<li>${esc(x.file)} (${(x.size / 1048576).toFixed(1)} MB)</li>`).join('')}</ul></details>` : ''}
      <div class="row" style="margin-top:.8rem">${bk.configured ? '<button type="button" class="primary" id="bknow">Back up now</button>' : ''}<a class="btn" href="/api/backup">Download a copy to this computer</a></div>
      <details style="margin-top:.6rem"><summary>How to restore from a backup</summary><ol class="small">
        <li>Close the PharmaCare Record window (the black server window) so nothing is being saved.</li>
        <li>In the data folder (C:\\PharmaCareData), rename <code>pharmacy.db</code> to <code>pharmacy-old.db</code>. Keep it.</li>
        <li>Copy the backup you want into that folder and rename it <code>pharmacy.db</code>.</li>
        <li>Start PharmaCare Record again, sign in, and run <b>Check record integrity</b> below.</li></ol>
        <p class="small muted">To test any backup file without restoring it: <code>node server.js --check-backup "E:\\PharmaCare backups\\pharmacare-backup-2026-12-09.db"</code></p></details></div>` : ''}
    <form class="card" id="mypw"><h2>Change my password</h2><div class="grid">
      ${f('Current password', 'current', { type: 'password', required: true, auto: 'current-password' })}
      ${f('New password', 'password', { type: 'password', required: true, auto: 'new-password' })}
    </div><div class="row" style="margin-top:.8rem"><button>Change password</button></div></form>`;

  $('#verify').onclick = async () => {
    try {
      const v = await api('GET', '/api/verify');
      $('#vresult').innerHTML = v.ok
        ? `<div class="note ok"><b>All intact.</b> ${v.records} records, ${v.addenda} addenda and ${v.audit_entries} log entries checked on ${fmtDT(v.checked_at)}.</div>
           <p class="small" style="margin-bottom:0"><b>Today's seal:</b></p><div class="hash">${esc(v.seal)}</div>
           <p class="small muted">Tip: write this seal in a bound book or email it to yourself from time to time. It lets you prove later that nothing recorded before that date was changed.</p>`
        : `<div class="note bad"><b>Problems found (${v.problems.length}):</b><ul>${v.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
    } catch (err) { fail(err); }
  };
  const ul = (items) => `<ul class="small">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  $$('[data-tview]').forEach((b) => (b.onclick = () => {
    const t = templates[b.dataset.tview];
    $('#tdetail').innerHTML = `<div class="note" style="margin-top:1rem"><h3 style="margin-top:0">${esc(t.name)}</h3>
      <p class="small"><b>Type:</b> ${esc(t.type)}</p>
      <p class="small"><b>Questions to ask:</b></p>${ul(t.history_prompts)}
      <p class="small"><b>Danger signs:</b></p>${ul(t.danger_signs)}
      <p class="small"><b>Standard advice:</b> ${esc(t.advice)}</p>
      <p class="small"><b>Follow-up:</b> ${esc(t.follow_up)}</p>
      ${t.review ? '' : canReview
        ? '<button class="primary" id="approve">I have checked this template and approve it for use</button>'
        : '<p class="small muted">Only a pharmacist with a registration number on their account can approve templates.</p>'}</div>`;
    const approve = $('#approve');
    if (approve) approve.onclick = async () => {
      if (!confirm(`Approve “${t.name}” under your name, ${S.user.full_name}? This is recorded permanently.`)) return;
      try { await api('POST', `/api/templates/${t.id}/review`, { hash: t.hash }); toast('Template approved.'); settingsView(view); } catch (err) { fail(err); }
    };
    $('#tdetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }));
  if ($('#approveallergy')) $('#approveallergy').onclick = async () => {
    if (!confirm(`Approve the allergy warning list under your name, ${S.user.full_name}? This is recorded permanently.`)) return;
    try { await api('POST', '/api/allergy-groups/review', { hash: allergy.hash }); toast('Allergy list approved.'); settingsView(view); } catch (err) { fail(err); }
  };
  if ($('#stampnow')) $('#stampnow').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('POST', '/api/seals/now');
      toast(r.stamped ? 'Timestamped.' : r.skipped);
      settingsView(view);
    } catch (err) { fail(err); e.target.disabled = false; }
  };
  $('#mypw').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/me/password', readForm(e.target)); e.target.reset(); toast('Password changed.'); } catch (err) { fail(err); }
  };
  if (!admin) return;
  if ($('#fees')) $('#fees').onsubmit = async (e) => {
    e.preventDefault();
    const service_fees = Object.fromEntries($$('[data-fee]').map((i) => [i.dataset.fee, i.value]));
    try { S.settings = await api('PUT', '/api/settings', { service_fees }); toast('Prices saved.'); } catch (err) { fail(err); }
  };
  $('#pharm').onsubmit = async (e) => {
    e.preventDefault();
    try { S.settings = await api('PUT', '/api/settings', readForm(e.target)); toast('Saved.'); render(); } catch (err) { fail(err); }
  };
  $('#newuser').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/users', readForm(e.target)); toast('Staff member added.'); settingsView(view); } catch (err) { fail(err); }
  };
  $$('[data-reset]').forEach((b) => (b.onclick = async () => {
    const pw = prompt('New temporary password (at least 8 characters):');
    if (!pw) return;
    try { await api('PUT', '/api/users/' + b.dataset.reset, { password: pw }); toast('Password reset.'); } catch (err) { fail(err); }
  }));
  if ($('#bkform')) $('#bkform').onsubmit = async (e) => {
    e.preventDefault();
    try { S.settings = await api('PUT', '/api/settings', readForm(e.target)); toast('Backup folder saved.'); settingsView(view); } catch (err) { fail(err); }
  };
  if ($('#bknow')) $('#bknow').onclick = async (e) => {
    e.target.disabled = true;
    try { const r = await api('POST', '/api/backups/now'); toast(`Backed up and checked: ${r.records} records.`); settingsView(view); } catch (err) { fail(err); settingsView(view); }
  };
  $$('[data-reset2fa]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Turn off two-step sign-in for this person (for example, a lost phone)? They can set it up again after signing in with their password.')) return;
    try { await api('POST', `/api/users/${b.dataset.reset2fa}/reset-2fa`); toast('Two-step sign-in turned off.'); settingsView(view); } catch (err) { fail(err); }
  }));
  if ($('#tfaon')) $('#tfaon').onclick = async () => {
    try {
      const r = await api('POST', '/api/2fa/setup');
      $('#tfaon').hidden = true;
      $('#tfasetup').innerHTML = `<ol class="steps">
        <li>On your phone, open the authenticator app and choose <b>Add</b>, then <b>Enter a setup key</b> (not "scan").</li>
        <li>Account name: <b>${esc(S.settings.pharmacy_name || 'PharmaCare Record')}</b>. Key: <code class="key">${r.secret.match(/.{1,4}/g).join(' ')}</code>. Type of key: <b>time based</b>.
          <br><span class="small muted">On a phone or tablet with the app installed, you can <a href="${esc(r.url)}">open the key in the app</a> instead.</span></li>
        <li>Type the 6-digit code the app now shows.</li></ol>
        <form id="tfaform" class="row" style="align-items:flex-end">${f('Code', 'code', { required: true, auto: 'one-time-code' })}<button class="primary">Turn on</button></form>`;
      $('#tfaform').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const out = await api('POST', '/api/2fa/enable', readForm(e.target));
          S.user.totp = true;
          $('#tfa').innerHTML = `<h2>Two-step sign-in is on</h2>
            <p><b>Save these recovery codes now.</b> Each one works once, in place of a phone code, if your phone is lost. They will not be shown again. Print them and keep them somewhere safe, away from this computer.</p>
            <div class="recovery">${out.recovery_codes.map((c) => `<code>${c}</code>`).join('')}</div>
            <div class="row" style="margin-top:.8rem"><button type="button" id="recprint">Print the codes</button><button type="button" class="primary" id="recdone">I have saved them</button></div>`;
          $('#recprint').onclick = () => printOnly($('#tfa'));
          $('#recdone').onclick = () => settingsView(view);
        } catch (err) { fail(err); }
      };
    } catch (err) { fail(err); }
  };
  if ($('#tfaoff')) $('#tfaoff').onclick = () => {
    $('#tfaoffbox').innerHTML = `<form id="tfaoffform" class="row" style="align-items:flex-end;margin-top:.6rem">${f('Your password', 'password', { type: 'password', required: true, auto: 'current-password' })}<button>Turn off two-step sign-in</button></form>`;
    $('#tfaoffform').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('POST', '/api/2fa/disable', readForm(e.target)); S.user.totp = false; toast('Two-step sign-in is off.'); settingsView(view); } catch (err) { fail(err); }
    };
  };
  $$('[data-active]').forEach((b) => (b.onclick = async () => {
    try { await api('PUT', '/api/users/' + b.dataset.active, { active: b.dataset.to === '1' }); settingsView(view); } catch (err) { fail(err); }
  }));
  if (S.payerData) {
    $$('[data-padd]').forEach((b) => (b.onclick = () => payerEditor(view, { kind: b.dataset.padd })));
    $$('[data-pedit]').forEach((b) => (b.onclick = () => payerEditor(view, S.payerData.payers.find((p) => String(p.id) === b.dataset.pedit))));
  }
}

/** Edit one insurer or company scheme: name, other spellings, and the claim file's columns. */
function payerEditor(view, start) {
  const meta = S.payerData;
  const fields = Object.fromEntries(meta.fields.map((x) => [x.key, x]));
  const d = JSON.parse(JSON.stringify({
    name: '', aliases: [], active: true, ...start, layout: start.layout || meta.defaults[start.kind],
  }));
  const box = $('#peditor');
  const draw = () => {
    const employer = d.kind === 'employer';
    const clinical = d.layout.columns.some((c) => fields[c.field].clinical);
    box.innerHTML = `<form class="note" id="pform" style="margin-top:1rem">
      <h3 style="margin-top:0">${d.id ? 'Edit ' + esc(d.name) : employer ? 'New company scheme' : 'New insurer'}</h3>
      <div class="grid">
        ${f('Name', 'name', { value: d.name, required: true, placeholder: employer ? 'e.g. Volta Bottling Ltd staff scheme' : 'e.g. Acme Health Insurance' })}
        <label class="f"><span>Kind</span><select name="kind"><option value="insurer" ${employer ? '' : 'selected'}>Insurer</option><option value="employer" ${employer ? 'selected' : ''}>Company scheme</option></select></label>
        ${f('Other spellings staff type (one per line)', 'aliases', { area: true, value: d.aliases.join('\n') })}
        ${f('Date format in the file', 'date_format', { options: meta.dateFormats, value: d.layout.date_format })}
      </div>
      ${check('In use (shown in the claim screens)', 'active', d.active)}
      <h3>Columns in the claim file</h3>
      ${employer && clinical ? '<div class="note warn small">This company scheme’s file includes clinical details (complaint, diagnosis or medicines). Employers normally should not see these. Keep them only if the scheme requires it and patients have agreed.</div>' : ''}
      <div class="table-wrap"><table class="coled"><thead><tr><th>#</th><th>Contains</th><th>Heading in the file</th><th>Fixed text</th><th></th></tr></thead><tbody>
      ${d.layout.columns.map((c, i) => `<tr><td>${i + 1}</td>
        <td><select data-cf="${i}" aria-label="Column ${i + 1} contains">${meta.fields.map((x) => `<option value="${x.key}" ${x.key === c.field ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
          ${fields[c.field].clinical ? '<span class="small muted">Clinical detail</span>' : ''}</td>
        <td><input data-ch="${i}" value="${esc(c.heading)}" aria-label="Column ${i + 1} heading"></td>
        <td>${c.field === 'fixed' ? `<input data-cv="${i}" value="${esc(c.value || '')}" aria-label="Column ${i + 1} fixed text" placeholder="e.g. your provider code">` : ''}</td>
        <td class="acts"><button type="button" data-up="${i}" aria-label="Move column ${i + 1} up" ${i ? '' : 'disabled'}>↑</button>
          <button type="button" data-down="${i}" aria-label="Move column ${i + 1} down" ${i < d.layout.columns.length - 1 ? '' : 'disabled'}>↓</button>
          <button type="button" class="link" data-del="${i}">Remove</button></td></tr>`).join('')}
      </tbody></table></div>
      <div class="row" style="margin-top:.8rem"><button type="button" id="cadd">Add a column</button>
        <button type="button" id="creset">Reset to the standard ${employer ? 'company scheme' : 'insurer'} columns</button></div>
      <div class="row" style="margin-top:1rem"><button class="primary">Save</button><button type="button" id="pcancel">Cancel</button></div></form>`;
    const form = $('#pform');
    const sync = () => {
      const v = readForm(form);
      d.name = v.name; d.active = v.active; d.layout.date_format = v.date_format;
      d.aliases = v.aliases.split('\n').map((x) => x.trim()).filter(Boolean);
      if (v.kind !== d.kind) { d.kind = v.kind; draw(); }
    };
    form.oninput = sync;
    $$('[data-cf]', form).forEach((el) => (el.onchange = () => {
      const c = d.layout.columns[el.dataset.cf];
      if (!c.heading || c.heading === fields[c.field].heading) c.heading = fields[el.value].heading;
      c.field = el.value;
      draw();
    }));
    $$('[data-ch]', form).forEach((el) => (el.oninput = () => { d.layout.columns[el.dataset.ch].heading = el.value; }));
    $$('[data-cv]', form).forEach((el) => (el.oninput = () => { d.layout.columns[el.dataset.cv].value = el.value; }));
    const move = (i, j) => { const cols = d.layout.columns; [cols[i], cols[j]] = [cols[j], cols[i]]; draw(); };
    $$('[data-up]', form).forEach((el) => (el.onclick = () => move(+el.dataset.up, +el.dataset.up - 1)));
    $$('[data-down]', form).forEach((el) => (el.onclick = () => move(+el.dataset.down, +el.dataset.down + 1)));
    $$('[data-del]', form).forEach((el) => (el.onclick = () => { d.layout.columns.splice(+el.dataset.del, 1); draw(); }));
    $('#cadd').onclick = () => { d.layout.columns.push({ field: 'ref', heading: fields.ref.heading }); draw(); };
    $('#creset').onclick = () => {
      if (confirm('Replace these columns with the standard set?')) { d.layout = JSON.parse(JSON.stringify({ ...meta.defaults[d.kind], date_format: d.layout.date_format })); draw(); }
    };
    $('#pcancel').onclick = () => { box.innerHTML = ''; };
    form.onsubmit = async (e) => {
      e.preventDefault();
      sync();
      const body = { name: d.name, kind: d.kind, aliases: d.aliases, active: d.active, layout: d.layout };
      try {
        await api(d.id ? 'PUT' : 'POST', d.id ? `/api/payers/${d.id}` : '/api/payers', body);
        S.payerData = await api('GET', '/api/payers');
        toast('Saved.');
        settingsView(view);
      } catch (err) { fail(err); }
    };
  };
  draw();
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

boot().catch((e) => { $('#app').innerHTML = `<p class="loading">Could not start: ${esc(e.message)}</p>`; });
