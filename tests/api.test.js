'use strict';
// Starts the real server on a throwaway database and drives it over HTTP.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3400 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const PW = crypto.randomBytes(12).toString('base64url');
let dir;
let proc;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-test-'));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  proc.stderr.on('data', (d) => (errors += d));
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => String(d).includes('running') && resolve());
    proc.on('exit', () => reject(new Error('server stopped: ' + errors)));
  });
});

after(async () => {
  const gone = new Promise((r) => proc.once('exit', r));
  proc.kill();
  await gone;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold the file briefly */ }
});

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(BASE + url, {
      method,
      headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), cookie },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

test('templates: draft use, pharmacist approval, danger-sign record', async () => {
  const admin = client();
  let r = await admin('POST', '/api/setup', { pharmacy_name: 'Test Pharmacy', full_name: 'Test Pharmacist', licence_no: 'PA-1', username: 'admin', password: PW });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  r = await admin('GET', '/api/templates');
  assert.equal(r.body.length, 8);
  assert.ok(r.body.every((t) => t.review === null), 'every template starts as a draft');
  const fever = r.body.find((t) => t.id === 'fever-malaria');

  const patient = (await admin('POST', '/api/patients', { full_name: 'Test Patient' })).body;

  // 1. A draft template can be used, and the record says it was a draft.
  const answers = Object.fromEntries(fever.danger_signs.map((s) => [s, 'absent']));
  answers[fever.danger_signs[0]] = 'present';
  delete answers[fever.danger_signs[1]];
  r = await admin('POST', '/api/encounters', { patient_id: patient.id, type: fever.type, complaint: 'Fever', template_id: 'fever-malaria', danger_checks: answers });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let rec = (await admin('GET', `/api/encounters/${r.body.id}`)).body.content.data;
  assert.equal(rec.template.reviewed_by, '');
  assert.equal(rec.template.content_hash, fever.hash);
  assert.equal(rec.danger_checks.length, fever.danger_signs.length);
  assert.equal(rec.danger_checks[0].result, 'present');
  assert.equal(rec.danger_checks[1].result, 'not_asked');
  assert.equal(rec.red_flags_screened, false, 'not every sign was asked');
  assert.equal(rec.red_flags, fever.danger_signs[0], 'the present sign is written into the danger-signs field');

  // 2. Approval must match the exact version on screen.
  r = await admin('POST', '/api/templates/fever-malaria/review', { hash: 'stale' });
  assert.equal(r.status, 409);
  r = await admin('POST', '/api/templates/fever-malaria/review', { hash: fever.hash });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await admin('POST', '/api/templates/fever-malaria/review', { hash: fever.hash });
  assert.equal(r.status, 400, 'cannot approve twice');
  r = await admin('POST', '/api/templates/no-such-thing/review', { hash: 'x' });
  assert.equal(r.status, 404);
  r = await admin('GET', '/api/templates');
  assert.equal(r.body.find((t) => t.id === 'fever-malaria').review.reviewer, 'Test Pharmacist (PA-1)');
  assert.equal(r.body.filter((t) => t.review).length, 1);

  // 3. After approval, a record carries the approver; all signs asked ticks "danger signs asked".
  const allAbsent = Object.fromEntries(fever.danger_signs.map((s) => [s, 'absent']));
  r = await admin('POST', '/api/encounters', { patient_id: patient.id, type: fever.type, complaint: 'Fever', template_id: 'fever-malaria', danger_checks: allAbsent });
  rec = (await admin('GET', `/api/encounters/${r.body.id}`)).body.content.data;
  assert.equal(rec.template.reviewed_by, 'Test Pharmacist (PA-1)');
  assert.equal(rec.red_flags_screened, true);
  assert.equal(rec.red_flags, '');

  r = await admin('POST', '/api/encounters', { patient_id: patient.id, type: fever.type, complaint: 'Fever', template_id: 'gone' });
  assert.equal(r.status, 400);

  // 4. Staff, and an administrator with no registration number, cannot approve clinical content.
  await admin('POST', '/api/users', { full_name: 'Shop Staff', username: 'staff1', role: 'staff', licence_no: 'X-9', password: PW });
  await admin('POST', '/api/users', { full_name: 'Business Owner', username: 'owner1', role: 'admin', password: PW });
  const cough = (await admin('GET', '/api/templates')).body.find((t) => t.id === 'cough-cold');
  for (const username of ['staff1', 'owner1']) {
    const u = client();
    assert.equal((await u('POST', '/api/login', { username, password: PW })).status, 200);
    r = await u('POST', '/api/templates/cough-cold/review', { hash: cough.hash });
    assert.equal(r.status, 403, `${username} must not approve`);
  }

  // 5. Everything still verifies, and the approval is in the sealed log.
  r = await admin('GET', '/api/verify');
  assert.equal(r.body.ok, true, JSON.stringify(r.body.problems));
  assert.equal(r.body.records, 2);
});

test('SMS confirmation: test mode, refusals, and tampering is caught', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  await admin('PUT', '/api/settings', { pharmacy_phone: '030 000 0100' });
  const patient = (await admin('POST', '/api/patients', { full_name: 'Sms Patient', phone: '024 000 0101' })).body;
  const base = { patient_id: patient.id, type: 'Minor ailment consultation', complaint: 'Private complaint text' };

  let r = await admin('POST', '/api/encounters', { ...base, sms_consent: true, sms_to: 'not a number' });
  assert.equal(r.status, 400, 'a bad phone number stops the save');
  assert.match(r.body.error, /phone number for the SMS/);

  r = await admin('POST', '/api/encounters', { ...base, sms_consent: true, sms_to: '024 000 0101' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.id;
  let rec;
  for (let i = 0; i < 20; i++) { // the message is sent just after the save
    rec = (await admin('GET', `/api/encounters/${id}`)).body;
    if (rec.sms[0] && rec.sms[0].status !== 'queued') break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(rec.content.data.sms.to, '233240000101');
  const sentRef = rec.content.ref;
  assert.equal(rec.sms.length, 1);
  const m = rec.sms[0];
  assert.equal(m.status, 'test');
  assert.equal(m.to_phone, '233240000101');
  assert.match(m.body, /^Test Pharmacy: thank you for visiting on .+\. Your record ref is PCR-\d{4}-\d{6}\. Questions\? Call 030 000 0100\.$/);
  assert.doesNotMatch(m.body, /Private complaint/, 'the illness must never be in the SMS');
  assert.equal((await admin('POST', `/api/sms/${m.id}/retry`)).status, 400, 'only failed messages can be retried');

  r = await admin('POST', '/api/encounters', { ...base, sms_consent: false });
  rec = (await admin('GET', `/api/encounters/${r.body.id}`)).body;
  assert.equal(rec.content.data.sms.consent, false);
  assert.equal(rec.sms.length, 0, 'no SMS without consent');

  assert.equal((await admin('PUT', '/api/settings', { sms_country_code: 'abc' })).status, 400);
  const log = (await admin('GET', '/api/sms')).body;
  assert.deepEqual(log.map((x) => [x.ref, x.status]), [[sentRef, 'test']], 'the Settings list shows the one message');

  r = await admin('GET', '/api/verify');
  assert.equal(r.body.ok, true, JSON.stringify(r.body.problems));

  // Tampering: the database refuses to change a message; forcing it past that is detected.
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(path.join(dir, 'pharmacy.db'));
  assert.throws(() => raw.exec(`UPDATE sms_messages SET body = 'changed' WHERE id = ${m.id}`), /cannot be changed/);
  raw.exec('DROP TRIGGER sms_fixed');
  raw.exec(`UPDATE sms_messages SET body = 'changed' WHERE id = ${m.id}`);
  raw.close();
  r = await admin('GET', '/api/verify');
  assert.equal(r.body.ok, false);
  assert.ok(r.body.problems.some((p) => p.startsWith(`SMS #${m.id}`)), JSON.stringify(r.body.problems));
});
