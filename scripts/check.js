'use strict';
// Browser check: runs a pharmacist's day in a real browser (Microsoft Edge, already on Windows)
// against a throwaway copy of the app, and saves a screenshot of each step in .shots/.
// No extra installs: it talks to Edge directly over its built-in remote-control connection.
//
//   npm run check            (or: node scripts/check.js)
//
// Exits with code 1 and a plain message (plus a screenshot) if any step fails.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, '.shots');
const EDGE = [
  process.env.EDGE_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => p && fs.existsSync(p));
const PORT = 3300 + Math.floor(Math.random() * 500);
const CDP_PORT = PORT + 1000;
const BASE = `http://127.0.0.1:${PORT}`;
const USER = { username: 'checker', password: crypto.randomBytes(9).toString('base64url') };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let server, edge, ws, dataDir, edgeDir;

// ------------------------------------------------------------ the browser connection

let msgId = 0;
const pending = new Map();
function cdp(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
}

async function js(expr) {
  const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || r.exceptionDetails.text);
  return r.result.value;
}

async function waitFor(cond, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await js(`return !!(${cond});`)) return; } catch { /* page still loading */ }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

async function shot(name) {
  const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
}

async function go(hash) {
  await js(`location.hash = ${JSON.stringify(hash)}; return 1;`);
  await sleep(200);
  await waitFor(`document.querySelector('#view') && !document.querySelector('#view .loading')`, `page ${hash}`);
}

async function step(name, fn) {
  const t = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true, note: note || '', ms: Date.now() - t });
    console.log(`  PASS  ${name}${note ? ' — ' + note : ''}`);
  } catch (e) {
    results.push({ name, ok: false, note: e.message });
    console.log(`  FAIL  ${name} — ${e.message}`);
    try { await shot('FAILED-' + name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()); } catch { /* ignore */ }
    throw e;
  }
}

// ------------------------------------------------------------ start and stop

async function api(method, url, body, cookie) {
  const res = await fetch(BASE + url, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${url}: ${out?.error || res.status}`);
  return { out, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

async function start() {
  if (!EDGE) throw new Error('Microsoft Edge was not found. Set EDGE_PATH to msedge.exe.');
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const f of fs.readdirSync(SHOTS)) if (f.endsWith('.png')) fs.rmSync(path.join(SHOTS, f));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-check-'));
  edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-edge-'));

  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, TSA_URLS: 'off' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  server.stderr.on('data', (d) => (errors += d));
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('running') && resolve());
    server.on('exit', () => reject(new Error('The app stopped while starting: ' + errors.trim())));
  });

  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${edgeDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ }
  }
  if (!target) throw new Error('Edge did not start in time.');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('Could not connect to Edge.')); });
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
    else p.resolve(msg.result);
  };
  await cdp('Page.enable');
  await cdp('Runtime.enable');
}

async function stop() {
  try { ws?.close(); } catch { /* ignore */ }
  try { edge?.kill(); } catch { /* ignore */ }
  if (server) { const gone = new Promise((r) => server.once('exit', r)); server.kill(); await gone; }
  await sleep(500);
  for (const d of [dataDir, edgeDir]) try { if (d) fs.rmSync(d, { recursive: true, force: true }); } catch { /* Windows may hold files briefly */ }
}

const setWidth = (width, mobile = false) => cdp('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 812 : 900, deviceScaleFactor: 1, mobile });
const noSideways = () => js('return document.documentElement.scrollWidth <= innerWidth + 1;');

// ------------------------------------------------------------ the day

async function day() {
  let cookie;
  await step('first-run setup and sample payer', async () => {
    await api('POST', '/api/setup', {
      pharmacy_name: 'Check Pharmacy', pharmacy_address: '1 Test Road', pharmacy_phone: '030 000 0000', pharmacy_licence: 'CHK-1',
      currency: 'GHS', default_fee: '20', full_name: 'Check Pharmacist', licence_no: 'CHK-PA-1', ...USER,
    });
    cookie = (await api('POST', '/api/login', USER)).cookie;
    await api('POST', '/api/payers', { name: 'Check Health', kind: 'insurer', aliases: ['CHK'] }, cookie);
    await api('POST', '/api/patients', { full_name: 'Kojo Allergic', dob: '1980-01-01', sex: 'Male', allergies: 'Penicillin' }, cookie);
    await api('POST', '/api/patients', { full_name: 'Efua Check', dob: '1990-05-01', sex: 'Female', phone: '024 000 0999', insurer: 'Check Health', insurance_no: 'CH-1' }, cookie);
  });

  await step('sign in through the form', async () => {
    await setWidth(1280);
    await cdp('Page.navigate', { url: BASE + '/' });
    await waitFor(`document.querySelector('#login')`, 'the sign-in form');
    await js(`const f = document.querySelector('#login'); f.username.value = ${JSON.stringify(USER.username)}; f.password.value = ${JSON.stringify(USER.password)}; f.requestSubmit(); return 1;`);
    await waitFor(`document.querySelector('nav') && !document.querySelector('#view .loading')`, 'the dashboard');
    await shot('01-dashboard');
  });

  let recordId;
  await step('new record with a template, danger signs, SMS and signature', async () => {
    await go('#/new');
    await js(`const q = document.querySelector('#pq'); q.value = 'Efua'; q.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await waitFor(`document.querySelector('#presults button')`, 'the patient search result');
    await js(`document.querySelector('#presults button').click(); return 1;`);
    await waitFor(`document.querySelector('#rec') && document.querySelector('#rec').sms_consent.checked`, 'the SMS box to tick itself');
    await js(`[...document.querySelectorAll('#chips .chip')].find((b) => /urin/i.test(b.textContent)).click(); return 1;`);
    await waitFor(`document.querySelector('#dangerbox [data-r="absent"]')`, 'the danger-sign checklist');
    await js(`for (const b of document.querySelectorAll('#dangerbox [data-r="absent"]')) b.click(); return 1;`);
    await js(`const r = document.querySelector('#rec');
      r.complaint.value = 'Burning when passing urine'; r.assessment.value = 'Uncomplicated lower UTI';
      r.fee_consult.value = '30'; r.fee_consult.dispatchEvent(new Event('input', { bubbles: true }));
      r.payer.value = 'Insurance'; r.insurer.value = 'Check Health'; r.insurance_no.value = 'CH-1';
      r.consent.checked = true; return 1;`);
    // Sign with real mouse movements on the pad.
    const box = await js(`const c = document.querySelector('#sigpad'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height };`);
    const at = (fx, fy) => ({ x: box.x + box.w * fx, y: box.y + box.h * fy });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...at(0.1, 0.6), button: 'left', clickCount: 1 });
    for (let i = 1; i <= 20; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at(0.1 + i * 0.035, 0.6 - Math.sin(i / 2) * 0.25), button: 'left', buttons: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at(0.8, 0.5), button: 'left', clickCount: 1 });
    if ((await js(`return document.querySelector('#sigstate').textContent;`)) !== 'Signed') throw new Error('The signature pad did not register the signature.');
    await shot('02-new-record');
    await js(`window.confirm = () => true; document.querySelector('#rec').requestSubmit(); return 1;`);
    await waitFor(`/^#\\/record\\/\\d+$/.test(location.hash) && document.querySelector('#view h3')`, 'the saved record');
    recordId = await js(`return location.hash.split('/')[2];`);
    const text = await js(`return document.querySelector('#view').innerText;`);
    for (const want of ['Test mode: recorded, not actually sent', 'Your record ref is PCR-', 'Uncomplicated lower UTI', 'Yes, by the patient']) {
      if (!text.includes(want)) throw new Error(`The saved record does not show "${want}".`);
    }
    await waitFor(`document.querySelector('.sigshow img')?.naturalWidth > 0`, 'the signature picture');
    await shot('03-record');
    return `record ${recordId}`;
  });

  await step('attach a scanned prescription (PDF)', async () => {
    const pdf = path.join(dataDir, 'prescription.pdf');
    fs.writeFileSync(pdf, ['%PDF-1.4', '1 0 obj << /Type /Catalog >> endobj', 'trailer << /Root 1 0 R >>', '%%EOF', ''].join('\n'));
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#attach input[type=file]' });
    await cdp('DOM.setFileInputFiles', { nodeId, files: [pdf] });
    await js(`const f = document.querySelector('#attach'); f.note.value = 'Original prescription'; f.requestSubmit(); return 1;`);
    await waitFor(`document.querySelector('.atts figcaption')?.textContent.includes('Original prescription')`, 'the attachment on the record');
    await js(`document.querySelector('.atts').scrollIntoView({ block: 'center' }); return 1;`);
    await shot('03b-attachment');
  });

  await step('evidence bundle for a lawyer', async () => {
    await go(`#/evidence/${recordId}`);
    await waitFor(`document.querySelectorAll('.exhibit').length === 6`, 'six exhibits');
    const text = await js(`return document.querySelector('#view').innerText;`);
    for (const want of ['EVIDENCE BUNDLE', 'Integrity check passed', 'Original prescription', 'record.create', 'certutil -hashfile']) {
      if (!text.includes(want)) throw new Error(`The bundle does not show "${want}".`);
    }
    await shot('03c-evidence-index');
    await cdp('Emulation.setEmulatedMedia', { media: 'print' });
    const pages = await js(`return [...document.querySelectorAll('.exhibit')].every((e) => getComputedStyle(e).breakBefore === 'page');`);
    await cdp('Emulation.setEmulatedMedia', { media: '' });
    if (!pages) throw new Error('Exhibits do not start on a new page when printed.');
    return '6 exhibits, each on its own printed page';
  });

  await step('allergy warning, follow-up date and dashboard follow-ups', async () => {
    await go('#/new');
    await js(`const q = document.querySelector('#pq'); q.value = 'Kojo'; q.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await waitFor(`document.querySelector('#presults button')`, 'the allergic patient');
    await js(`document.querySelector('#presults button').click(); return 1;`);
    await waitFor(`document.querySelector('#rec .patient-chosen, #rec') && document.querySelector('#rec').complaint`, 'the form');
    await js(`const r = document.querySelector('#rec'); r.complaint.value = 'Sore throat';
      if (!document.querySelector('#meds [data-m="name"]')) document.querySelector('#addmed').click();
      const m = document.querySelector('#meds [data-m="name"]'); m.value = 'Amoxicillin'; m.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-fu="7"]').click(); r.consent.checked = true; return 1;`);
    await waitFor(`document.querySelector('#allergybox .note.bad')`, 'the allergy warning');
    await js(`document.querySelector('#allergybox').scrollIntoView({ block: 'center' }); return 1;`);
    await shot('04a-allergy-warning');
    await js(`window.confirm = () => true; document.querySelector('#rec').requestSubmit(); return 1;`);
    await waitFor(`/^#\\/record\\/\\d+$/.test(location.hash) && document.querySelector('#view h3')`, 'the saved record');
    const text = await js(`return document.querySelector('#view').innerText;`);
    if (!text.includes('Allergy warning shown and checked by the pharmacist')) throw new Error('The record does not show the allergy warning.');
    if (!text.includes('Follow-up due')) throw new Error('The record does not show the follow-up date.');
    await go('#/');
    await waitFor(`[...document.querySelectorAll('.fu li')].some((li) => li.textContent.includes('Kojo Allergic'))`, 'the follow-up on the dashboard');
    await shot('04b-dashboard-followups');
  });

  await step('adverse drug reaction report form', async () => {
    const pid = (await api('GET', '/api/patients?q=Kojo', null, cookie)).out[0].id;
    const id = (await api('POST', '/api/encounters', { patient_id: pid, type: 'Suspected adverse drug reaction', consent: true,
      adr: { reaction: 'Itchy rash on arms', suspect_medicine: 'Co-trimoxazole', outcome: 'Recovering', serious: [] } }, cookie)).out.id;
    await go(`#/adr/${id}`);
    await waitFor(`document.querySelector('.adrform')`, 'the ADR form');
    const text = await js(`return document.querySelector('.adrform').innerText;`);
    if (!text.includes('Co-trimoxazole') || !text.includes('Initials')) throw new Error('The ADR form is missing details.');
    await shot('04c-adr-form');
  });

  await step('claim file for the insurer', async () => {
    await go('#/claims');
    const href = await js(`const f = document.querySelector('#pclaim'); f.from.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); return document.querySelector('#psheet').getAttribute('href');`);
    await shot('04-claims');
    await go(href);
    await waitFor(`document.querySelector('.claimsheet')`, 'the claim sheet');
    const rows = await js(`return document.querySelectorAll('.claimsheet tbody tr').length;`);
    const total = await js(`return document.querySelector('.claimsheet tfoot').innerText;`);
    if (rows !== 1 || !total.includes('30.00')) throw new Error(`Expected 1 claim of GHS 30.00, saw ${rows} rows and "${total.replace(/\s+/g, ' ')}".`);
    await shot('05-claim-sheet');
    return '1 claim, GHS 30.00';
  });

  await step('money: rejected claim, money owed by age, monthly report', async () => {
    const list = (await api('GET', '/api/encounters?payer=Insurance', null, cookie)).out;
    await api('PUT', `/api/encounters/${list[0].id}/claim`, { status: 'Rejected', note: 'Member number missing' }, cookie);
    await go('#/claims');
    await waitFor(`document.querySelector('[data-resubmit]') && document.querySelector('#ageing table')`, 'rejected claims and the ageing table');
    const text = await js(`return document.querySelector('#rejected').innerText + document.querySelector('#ageing').innerText;`);
    if (!text.includes('Member number missing') || !/0–30 days/i.test(text)) throw new Error('The rejected claim or the age bands are missing.');
    await js(`document.querySelector('#rejected').scrollIntoView(); return 1;`);
    await shot('05a-claims-rejected-ageing');
    await go('#/report');
    await waitFor(`document.querySelector('.monthly .stats')`, 'the monthly report');
    const rep = await js(`return document.querySelector('.monthly').innerText;`);
    if (!/Consultations/i.test(rep) || !/By pharmacist/i.test(rep)) throw new Error('The monthly report is missing parts.');
    await shot('05b-monthly-report');
    return 'GHS figures shown';
  });

  await step("patient's copy and access log", async () => {
    await go(`#/patient-copy/${recordId}`);
    await waitFor(`document.querySelector('.patientcopy')`, "the patient's copy");
    const copy = await js(`return document.querySelector('.patientcopy').innerText;`);
    if (!/why you came/i.test(copy) || /GHS|audit|fingerprint/i.test(copy)) throw new Error("The patient's copy is missing parts or shows internal details.");
    await shot('06a-patient-copy');
    const pid = (await api('GET', '/api/patients?q=Efua', null, cookie)).out[0].id;
    await go(`#/patient/${pid}`);
    await waitFor(`document.querySelector('#accesslog')`, 'the access log button');
    await js(`document.querySelector('#accesslog').click(); return 1;`);
    await waitFor(`document.querySelector('#accessout table')`, 'the access log');
    const log = await js(`return document.querySelector('#accessout').innerText;`);
    if (!/Opened the patient's copy/i.test(log) || !/Wrote a record/i.test(log)) throw new Error('The access log is missing entries.');
    await js(`document.querySelector('#access').scrollIntoView(); return 1;`);
    await shot('06b-access-log');
  });

  await step('idle sign-out keeps unsaved typing for the same person', async () => {
    await go('#/new');
    await waitFor(`document.querySelector('#rec') && document.querySelector('#rec').complaint`, 'the form');
    await js(`const c = document.querySelector('#rec').complaint; c.value = 'Unsaved words 123'; return 1;`);
    await js(`lockScreen('idle'); return 1;`);
    await waitFor(`document.querySelector('#unlock')`, 'the lock screen');
    const hidden = await js(`const r = document.querySelector('#lock').getBoundingClientRect(); return getComputedStyle(document.querySelector('#lock')).backgroundColor !== 'rgba(0, 0, 0, 0)' && r.width >= document.documentElement.clientWidth && document.querySelector('#app').inert && getComputedStyle(document.documentElement).overflow === 'hidden';`);
    if (!hidden) throw new Error('The lock screen does not cover the record underneath.');
    await shot('06c-lock-screen');
    const stillIn = await js(`return fetch('/api/state').then((r) => r.json()).then((j) => !!j.user);`);
    await js(`const f = document.querySelector('#unlock'); f.password.value = ${JSON.stringify(USER.password)}; f.requestSubmit(); return 1;`);
    await waitFor(`!document.querySelector('#lock')`, 'signing back in');
    const kept = await js(`return document.querySelector('#rec').complaint.value;`);
    if (kept !== 'Unsaved words 123') throw new Error('The unsaved text was lost.');
    if (stillIn) throw new Error('The old session was still valid after the lock.');
    return 'old session ended, text kept';
  });

  await step('two-step sign-in set-up screen', async () => {
    await go('#/settings');
    await waitFor(`document.querySelector('#tfaon')`, 'the two-step card');
    await js(`document.querySelector('#tfaon').click(); return 1;`);
    await waitFor(`document.querySelector('#tfasetup code.key')`, 'the set-up key');
    await js(`document.querySelector('#tfa').scrollIntoView(); return 1;`);
    await shot('06d-two-step-setup');
  });

  await step('backups: dashboard warning, choose a folder, back up now', async () => {
    await go('#/');
    await waitFor(`document.querySelector('#view .note')`, 'the dashboard notes');
    const warn = await js(`return document.querySelector('#view').innerText;`);
    if (!/Automatic backups are off/.test(warn)) throw new Error('The dashboard does not warn that backups are off.');
    const usb = path.join(dataDir, 'usb-drive');
    fs.mkdirSync(usb);
    await go('#/settings');
    await waitFor(`document.querySelector('#bkform')`, 'the backup card');
    await js(`const f = document.querySelector('#bkform'); f.backup_dir.value = ${JSON.stringify(usb)}; f.requestSubmit(); return 1;`);
    await waitFor(`document.querySelector('#bknow')`, 'the Back up now button');
    await js(`document.querySelector('#bknow').click(); return 1;`);
    await waitFor(`/Working/.test(document.querySelector('#backups').innerText)`, 'a good backup');
    await js(`document.querySelector('#backups').scrollIntoView(); return 1;`);
    await shot('06e-backups');
    const files = fs.readdirSync(usb);
    if (files.length !== 1 || !/^pharmacare-backup-\d{4}-\d{2}-\d{2}\.db$/.test(files[0])) throw new Error('The backup file is missing: ' + files.join(', '));
    await go('#/');
    await waitFor(`document.querySelector('#view .stats')`, 'the dashboard');
    if (await js(`return /Automatic backups are off|backup failed/i.test(document.querySelector('#view').innerText);`)) throw new Error('The warning is still shown after a good backup.');
    return files[0];
  });

  await step('integrity check', async () => {
    await go('#/settings');
    await js(`document.querySelector('#verify').click(); return 1;`);
    await waitFor(`document.querySelector('#vresult .note')`, 'the integrity result');
    const ok = await js(`return !!document.querySelector('#vresult .note.ok');`);
    await shot('06-integrity');
    if (!ok) throw new Error('The integrity check reported problems.');
  });

  // Buttons and boxes smaller than this are hard to tap with a finger.
  const SMALL_TAPS = `return [...document.querySelectorAll('#view button, #view a.btn, #view input:not([type=checkbox]):not([type=radio]):not([type=hidden]), #view select, #view textarea, nav a, .top button')]
    .filter((el) => el.offsetParent && !el.closest('.no-touch-check'))
    .map((el) => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width > 0 && r.height < 36)
    .map(([el, r]) => (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '')) + ' "' + (el.textContent || el.name || '').trim().slice(0, 20) + '" ' + Math.round(r.height) + 'px');`;

  await step('phone and tablet: no sideways scrolling, buttons big enough to tap', async () => {
    const pid = (await api('GET', '/api/patients?q=Efua', null, cookie)).out[0].id;
    const payerId = (await api('GET', '/api/payers', null, cookie)).out.payers[0].id;
    const pages = ['#/', '#/new', `#/record/${recordId}`, `#/evidence/${recordId}`, `#/patient-copy/${recordId}`, '#/records', '#/patients', `#/patient/${pid}`,
      '#/claims', `#/claim-sheet/${payerId}`, '#/report', '#/settings'];
    const sideways = [], small = [];
    for (const [width, name] of [[375, 'phone'], [768, 'tablet']]) {
      await setWidth(width, true);
      for (const h of pages) {
        await go(h);
        await new Promise((r) => setTimeout(r, 250));
        if (!(await noSideways())) sideways.push(`${name} ${h}`);
        for (const t of await js(SMALL_TAPS)) small.push(`${name} ${h}: ${t}`);
      }
    }
    await setWidth(375, true);
    await go(`#/record/${recordId}`);
    await shot('07a-phone-record');
    await go('#/');
    await shot('07b-phone-dashboard');
    await setWidth(768, true);
    await go('#/new');
    await shot('07c-tablet-new-record');
    await setWidth(1280);
    if (sideways.length) throw new Error('These pages scroll sideways: ' + sideways.join(', '));
    if (small.length) throw new Error(`${small.length} things are too small to tap:\n      ` + [...new Set(small)].slice(0, 40).join('\n      '));
    return `${pages.length} pages at 2 sizes`;
  });
}

(async () => {
  console.log('PharmaCare Record: browser check');
  let failed = false;
  try {
    await start();
    await day();
  } catch (e) {
    failed = true;
    if (!results.some((r) => !r.ok)) console.log('  FAIL  ' + e.message);
  } finally {
    await stop();
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} of ${results.length} steps passed${failed ? '. Screenshots, including the failure, are in .shots/' : '. Screenshots are in .shots/'}`);
  process.exit(failed ? 1 : 0);
})();
