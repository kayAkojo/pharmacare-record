'use strict';
// Starts the real server on a throwaway database and drives it over HTTP.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFakeTsa } = require('./helpers/fake-tsa.js');

const PORT = 3400 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const PW = crypto.randomBytes(12).toString('base64url');
let dir;
let proc;

let fakeTsa;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-test-'));
  fakeTsa = await startFakeTsa();
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dir, TSA_URLS: fakeTsa.url },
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
  await fakeTsa.close();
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
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON, e.g. a spreadsheet */ }
    return { status: res.status, body: json, text, type: res.headers.get('content-type') || '' };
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

test('payer claim files: own layout, matching, refusals, batch submit', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const pat = (await admin('POST', '/api/patients', { full_name: 'Claim Patient', insurer: 'Acme Health', insurance_no: 'ACM-1' })).body;
  const rec = (o) => admin('POST', '/api/encounters', { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'Private complaint', assessment: 'Private diagnosis', fee_consult: 20, ...o });
  const a1 = (await rec({ payer: 'Insurance', insurer: 'Acme Health', insurance_no: 'ACM-1', fee_medicines: 10 })).body;
  const a2 = (await rec({ payer: 'Insurance', insurer: 'ACME hmo', insurance_no: 'ACM-1' })).body; // another spelling
  await rec({ payer: 'Cash', insurer: 'Acme Health' }); // paid at the counter: never claimed
  const v1 = (await rec({ payer: 'Company scheme', insurer: 'Volta Bottling', insurance_no: 'STAFF-9' })).body;

  // Setting up payers: admin only, plain refusals, no shared spellings.
  const meta = (await admin('GET', '/api/payers')).body;
  assert.deepEqual(meta.payers, []);
  const acmeLayout = { date_format: 'YYYY-MM-DD', columns: [{ field: 'fixed', heading: 'Provider', value: 'P-77' }, { field: 'ref', heading: 'Ref' }, { field: 'member_no', heading: 'Member' }, { field: 'total', heading: 'Amount' }] };
  let r = await admin('POST', '/api/payers', { name: 'Acme Health', kind: 'insurer', aliases: ['ACME HMO'], layout: acmeLayout });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const acme = r.body;
  r = await admin('POST', '/api/payers', { name: 'Volta Bottling', kind: 'employer' }); // standard company-scheme columns
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const volta = r.body;
  assert.ok(!volta.layout.columns.some((c) => ['complaint', 'assessment', 'medicines'].includes(c.field)));
  r = await admin('POST', '/api/payers', { name: 'Other', kind: 'insurer', aliases: ['acme-hmo'] });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /already belongs to Acme Health/);
  assert.equal((await admin('POST', '/api/payers', { name: 'Bad', kind: 'insurer', layout: { date_format: 'x', columns: [] } })).status, 400);
  assert.equal((await admin('POST', '/api/payers', { name: 'acme health', kind: 'insurer' })).status, 400, 'same name twice');

  // The insurer's file: its own columns, both spellings, not the cash or company records.
  r = await admin('GET', `/api/payers/${acme.id}/claims.csv?claim=Not+submitted`);
  assert.equal(r.status, 200);
  assert.match(r.type, /text\/csv/);
  const lines = r.text.replace(/^\ufeff/, '').split('\r\n');
  assert.equal(lines[0], '"Provider","Ref","Member","Amount"');
  assert.deepEqual(lines.slice(1), [`"P-77","${a1.ref}","ACM-1","30.00"`, `"P-77","${a2.ref}","ACM-1","20.00"`]);
  assert.doesNotMatch(r.text, /Private/);

  // The company scheme's sheet: standard columns, no clinical details.
  r = await admin('GET', `/api/payers/${volta.id}/claims`);
  assert.deepEqual(r.body.headings, ['Reference', 'Date of service', 'Patient name', 'Staff number', 'Service', 'Amount claimed']);
  assert.deepEqual(r.body.ids, [v1.id]);
  assert.equal(r.body.total, '20.00');
  assert.doesNotMatch(JSON.stringify(r.body), /Private/);

  assert.equal((await admin('GET', `/api/payers/${acme.id}/claims?from=yesterday`)).status, 400);
  assert.equal((await admin('GET', `/api/payers/${acme.id}/claims?claim=Lost`)).status, 400);
  assert.equal((await admin('GET', '/api/payers/999/claims')).status, 404);

  // Batch: mark Acme's unsent claims as submitted; the company scheme's stays as it was.
  r = await admin('POST', `/api/payers/${acme.id}/mark-submitted`, {});
  assert.deepEqual(r.body, { updated: 2 });
  assert.equal((await admin('GET', `/api/encounters/${a1.id}`)).body.claim.status, 'Submitted');
  assert.equal((await admin('GET', `/api/encounters/${v1.id}`)).body.claim.status, 'Not submitted');
  assert.equal((await admin('GET', `/api/payers/${acme.id}/claims?claim=Not+submitted`)).body.count, 0);
  assert.deepEqual((await admin('POST', `/api/payers/${acme.id}/mark-submitted`, {})).body, { updated: 0 }, 'running it twice changes nothing');

  // Editing a layout, and staff cannot change payers.
  r = await admin('PUT', `/api/payers/${acme.id}`, { layout: { ...acmeLayout, columns: acmeLayout.columns.slice(1) } });
  assert.equal(r.body.layout.columns.length, 3);
  assert.deepEqual(r.body.aliases, ['ACME HMO'], 'fields left out are kept');
  await admin('POST', '/api/users', { full_name: 'Staff Two', username: 'staff2', role: 'staff', password: 'staffpass123' });
  const staff = client();
  await staff('POST', '/api/login', { username: 'staff2', password: 'staffpass123' });
  assert.equal((await staff('POST', '/api/payers', { name: 'Sneaky', kind: 'insurer' })).status, 403);
  assert.equal((await staff('GET', `/api/payers/${volta.id}/claims`)).status, 200, 'staff can still prepare claims');
});

test('outside timestamp of the seal: stamp, skip, receipt, record line, tampering', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const pat = (await admin('POST', '/api/patients', { full_name: 'Seal Patient' })).body;
  const rec = (await admin('POST', '/api/encounters', { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'x' })).body;
  assert.equal((await admin('GET', `/api/encounters/${rec.id}`)).body.timestamp, null, 'not covered yet');

  let s = (await admin('GET', '/api/seals')).body;
  assert.equal(s.enabled, true);
  assert.equal(s.last, null);

  fakeTsa.mode.value = 'wrong-hash';
  let r = await admin('POST', '/api/seals/now');
  assert.equal(r.status, 502);
  assert.match(r.body.error, /stamped a different fingerprint/);
  assert.match((await admin('GET', '/api/seals')).body.lastError, /different fingerprint/);

  fakeTsa.mode.value = 'ok';
  r = await admin('POST', '/api/seals/now');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const stamp = r.body.stamped;
  assert.equal(stamp.gen_time, '2026-12-09T12:00:00.000Z');
  assert.match(stamp.seal, /^[0-9a-f]{64}$/);
  assert.equal((await admin('GET', '/api/seals')).body.lastError, '');
  assert.deepEqual((await admin('POST', '/api/seals/now')).body, { skipped: 'Nothing new since the last timestamp.' });

  const enc = (await admin('GET', `/api/encounters/${rec.id}`)).body;
  assert.equal(enc.timestamp.id, stamp.id, 'the record is now covered');
  r = await admin('GET', `/api/seals/${stamp.id}/receipt`);
  assert.equal(r.status, 200);
  assert.match(r.type, /application\/timestamp-reply/);

  const staff = client();
  await staff('POST', '/api/login', { username: 'staff2', password: 'staffpass123' });
  assert.equal((await staff('POST', '/api/seals/now')).status, 403);

  // Only the earlier SMS tampering is reported; the timestamp checks out.
  let v = (await admin('GET', '/api/verify')).body;
  assert.ok(!v.problems.some((p) => p.startsWith('Outside timestamp')), JSON.stringify(v.problems));

  // The database refuses to change a receipt; forcing it is detected.
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(path.join(dir, 'pharmacy.db'));
  assert.throws(() => raw.exec(`DELETE FROM seals WHERE id = ${stamp.id}`), /cannot be deleted/);
  raw.exec('DROP TRIGGER seals_no_update');
  raw.exec(`UPDATE seals SET seal = '${'0'.repeat(64)}' WHERE id = ${stamp.id}`);
  raw.close();
  v = (await admin('GET', '/api/verify')).body;
  assert.ok(v.problems.some((p) => p.startsWith(`Outside timestamp #${stamp.id}`)), JSON.stringify(v.problems));
});

test('attachments and on-screen signatures: locked, typed by content, checked', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const pat = (await admin('POST', '/api/patients', { full_name: 'File Patient' })).body;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(200)]);
  const base = { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'x' };

  let r = await admin('POST', '/api/encounters', { ...base, signature: { image: 'data:image/png;base64,' + png.toString('base64'), signer: 'Nobody' } });
  assert.equal(r.status, 400, 'signer must be patient or caregiver');
  r = await admin('POST', '/api/encounters', { ...base, signature: { image: Buffer.from('%PDF-1.4 xxxxxxx').toString('base64'), signer: 'Patient' } });
  assert.equal(r.status, 400, 'a signature must be a picture');
  r = await admin('POST', '/api/encounters', { ...base, signature: { image: 'data:image/png;base64,' + png.toString('base64'), signer: 'Caregiver' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.id;
  let rec = (await admin('GET', `/api/encounters/${id}`)).body;
  assert.equal(rec.content.data.signature.signer, 'Caregiver');
  assert.equal(rec.content.data.signature.sha256, crypto.createHash('sha256').update(png).digest('hex'), 'the signature fingerprint is inside the locked record');
  assert.equal(rec.attachments.length, 1);
  assert.equal(rec.attachments[0].kind, 'signature');
  const unsigned = (await admin('GET', `/api/encounters/${(await admin('POST', '/api/encounters', base)).body.id}`)).body;
  assert.equal(unsigned.content.data.signature, null);

  // Files: real type decides; programs and web pages are refused.
  const pdf = Buffer.from('%PDF-1.4\n' + 'x'.repeat(500));
  r = await admin('POST', `/api/encounters/${id}/attachments`, { filename: 'lab result.exe', note: 'Malaria RDT', data: pdf.toString('base64') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.filename, r.body.mime], ['lab result.pdf', 'application/pdf']);
  const fileId = r.body.id;
  assert.equal((await admin('POST', `/api/encounters/${id}/attachments`, { filename: 'x.png', data: Buffer.from('<svg onload=alert(1)></svg>').toString('base64') })).status, 400);
  assert.equal((await admin('POST', `/api/encounters/999999/attachments`, { filename: 'x.pdf', data: pdf.toString('base64') })).status, 404);
  r = await admin('POST', `/api/encounters/${id}/attachments`, { filename: 'big.pdf', data: Buffer.concat([pdf, Buffer.alloc(5.2 * 1024 * 1024)]).toString('base64') });
  assert.ok([400, 413].includes(r.status), 'too large: ' + r.status);

  r = await admin('GET', `/api/attachments/${fileId}`);
  assert.equal(r.status, 200);
  assert.match(r.type, /application\/pdf/);
  rec = (await admin('GET', `/api/encounters/${id}`)).body;
  assert.deepEqual(rec.attachments.map((a) => [a.kind, a.filename, a.note]), [['signature', 'signature.png', 'Signed on screen by the caregiver'], ['file', 'lab result.pdf', 'Malaria RDT']]);
  assert.ok(!('data' in rec.attachments[0]), 'the list does not carry the file bytes');

  let v = (await admin('GET', '/api/verify')).body;
  assert.ok(!v.problems.some((p) => p.startsWith('Attachment')), JSON.stringify(v.problems));

  // The database refuses changes; a forced swap of the file is detected.
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(path.join(dir, 'pharmacy.db'));
  assert.throws(() => raw.exec(`DELETE FROM attachments WHERE id = ${fileId}`), /cannot be deleted/);
  raw.exec('DROP TRIGGER att_no_update');
  raw.prepare('UPDATE attachments SET data = ? WHERE id = ?').run(Buffer.from('%PDF-1.4 forged'), fileId);
  raw.close();
  v = (await admin('GET', '/api/verify')).body;
  assert.ok(v.problems.some((p) => p.startsWith(`Attachment #${fileId}`)), JSON.stringify(v.problems));
});

test('evidence bundle: exact stored text, audit entries, integrity, logged', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const pat = (await admin('POST', '/api/patients', { full_name: 'Evidence Patient' })).body;
  const rec = (await admin('POST', '/api/encounters', { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'Ama’s cough — “dry”' })).body;
  await admin('POST', `/api/encounters/${rec.id}/addenda`, { text: 'Called back: better.' });

  const ev = (await admin('GET', `/api/encounters/${rec.id}/evidence`)).body;
  assert.equal(crypto.createHash('sha256').update(ev.stored, 'utf8').digest('hex'), ev.content_hash);
  assert.deepEqual(ev.audit_entries.map((a) => a.action), ['record.create', 'addendum.create']);
  assert.equal(JSON.parse(ev.audit_entries[0].detail).content_hash, ev.content_hash, 'the log entry holds the same fingerprint');
  assert.match(ev.audit_entries[0].hash, /^[0-9a-f]{64}$/);
  assert.equal(typeof ev.integrity.ok, 'boolean');
  assert.equal(ev.prepared_by, 'Test Pharmacist (PA-1)');

  // The downloaded text is byte-for-byte what was fingerprinted (accents and quotes included).
  const r = await admin('GET', `/api/encounters/${rec.id}/stored`);
  assert.match(r.type, /text\/plain/);
  assert.equal(crypto.createHash('sha256').update(Buffer.from(r.text, 'utf8')).digest('hex'), ev.content_hash);

  const after = (await admin('GET', `/api/encounters/${rec.id}`)).body;
  assert.ok(after.audit.some((a) => a.action === 'evidence.prepare'), 'preparing a bundle is logged');
  assert.equal((await admin('GET', '/api/encounters/999999/evidence')).status, 404);
});

test('safety: allergy warning must be acknowledged, follow-ups, ADR report', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const pat = (await admin('POST', '/api/patients', { full_name: 'Safety Patient', allergies: 'Penicillin (rash)', phone: '020 000 0001' })).body;
  const base = { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'Sore throat' };
  const amox = [{ name: 'Amoxicillin', strength: '500 mg', qty: '15' }];

  // Allergy: refused until the pharmacist confirms, then the warning is kept in the record.
  let r = await admin('POST', '/api/allergy-check', { patient_id: pat.id, medicines: amox });
  assert.deepEqual([r.body.alerts.length, r.body.list], [1, 'draft']);
  r = await admin('POST', '/api/encounters', { ...base, medicines: amox });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Allergy warning: .*Amoxicillin belongs to penicillins/);
  r = await admin('POST', '/api/encounters', { ...base, medicines: amox, allergy_ack: true });
  assert.equal(r.status, 200);
  let rec = (await admin('GET', `/api/encounters/${r.body.id}`)).body;
  assert.equal(rec.content.data.allergy_alerts.length, 1);
  assert.deepEqual([rec.content.data.allergy_alerts[0].acknowledged, rec.content.data.allergy_alerts[0].list], [true, 'draft']);
  assert.equal((await admin('POST', '/api/encounters', { ...base, medicines: [{ name: 'Paracetamol' }] })).status, 200, 'no clash, no question');

  // The list is approved by a pharmacist; later warnings say so.
  const list = (await admin('GET', '/api/allergy-groups')).body;
  assert.equal(list.review, null);
  assert.equal((await admin('POST', '/api/allergy-groups/review', { hash: 'old' })).status, 409);
  assert.equal((await admin('POST', '/api/allergy-groups/review', { hash: list.hash })).status, 200);
  assert.match((await admin('GET', '/api/allergy-groups')).body.review.reviewer, /Test Pharmacist/);
  r = await admin('POST', '/api/encounters', { ...base, medicines: amox, allergy_ack: true });
  assert.equal((await admin('GET', `/api/encounters/${r.body.id}`)).body.content.data.allergy_alerts[0].list, 'approved');

  // Follow-ups: overdue, today and this week are listed; next month is not.
  const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA');
  const mk = async (n) => (await admin('POST', '/api/encounters', { ...base, follow_up: `Check in ${n}`, follow_up_date: day(n) })).body.id;
  const ids = { past: await mk(-2), today: await mk(0), soon: await mk(3), later: await mk(30) };
  assert.equal((await admin('POST', '/api/encounters', { ...base, follow_up_date: 'next week' })).status, 400);
  let due = (await admin('GET', '/api/followups')).body.map((f) => f.id);
  assert.deepEqual(due, [ids.past, ids.today, ids.soon]);
  assert.equal((await admin('POST', `/api/encounters/${ids.past}/followup-done`, { note: '' })).status, 400, 'a note is needed');
  assert.equal((await admin('POST', `/api/encounters/${ids.past}/followup-done`, { note: 'Phoned: much better.' })).status, 200);
  assert.equal((await admin('POST', `/api/encounters/${ids.past}/followup-done`, { note: 'again' })).status, 400, 'done only once');
  due = (await admin('GET', '/api/followups')).body.map((f) => f.id);
  assert.deepEqual(due, [ids.today, ids.soon]);
  rec = (await admin('GET', `/api/encounters/${ids.past}`)).body;
  assert.equal(rec.addenda.at(-1).text, 'Follow-up done: Phoned: much better.');
  assert.ok(rec.followup_done.done_at);

  // ADR report: essentials required, stored in the locked record.
  const adrType = 'Suspected adverse drug reaction';
  r = await admin('POST', '/api/encounters', { patient_id: pat.id, type: adrType, adr: { suspect_medicine: 'Co-trimoxazole' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Describe the reaction/);
  r = await admin('POST', '/api/encounters', { patient_id: pat.id, type: adrType, adr: { reaction: 'Widespread itchy rash', suspect_medicine: 'Co-trimoxazole', onset_date: day(-1), outcome: 'Recovering', serious: ['Other medically important'] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  rec = (await admin('GET', `/api/encounters/${r.body.id}`)).body;
  assert.equal(rec.content.data.adr.suspect_medicine, 'Co-trimoxazole');
  assert.equal(rec.content.data.complaint, 'Suspected reaction to Co-trimoxazole: Widespread itchy rash');
});

test('money: price list, rejected claims need a reason, ageing and monthly report', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  let r = await admin('PUT', '/api/settings', { service_fees: { 'Minor ailment consultation': '18.50', Referral: '' } });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body.service_fees), { 'Minor ailment consultation': 18.5 });
  assert.equal((await admin('PUT', '/api/settings', { service_fees: { Haircut: 5 } })).status, 400);

  const pat = (await admin('POST', '/api/patients', { full_name: 'Money Patient', insurer: 'Ageing Assurance', insurance_no: 'AA-1' })).body;
  const old = new Date(Date.now() - 45 * 864e5).toISOString();
  const mk = async (fee, at) => (await admin('POST', '/api/encounters', { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'Cough', payer: 'Insurance', insurer: 'Ageing Assurance', fee_consult: fee, ...(at ? { encounter_at: at } : {}) })).body.id;
  const recent = await mk(20);
  const older = await mk(35, old);

  // Rejecting needs a reason; resubmitting is a change of status, kept in the history.
  assert.equal((await admin('PUT', `/api/encounters/${older}/claim`, { status: 'Rejected' })).status, 400);
  assert.equal((await admin('PUT', `/api/encounters/${older}/claim`, { status: 'Rejected', note: 'Member number missing' })).status, 200);
  const rejected = (await admin('GET', '/api/encounters?claim=Rejected')).body;
  assert.deepEqual(rejected.map((x) => [x.id, x.claim_note]), [[older, 'Member number missing']]);

  let age = (await admin('GET', '/api/reports/ageing')).body;
  let row = age.payers.find((p) => p.name === 'Ageing Assurance');
  assert.deepEqual([row.buckets, row.owed, row.rejected], [[20, 35, 0, 0], 55, 1]);

  assert.equal((await admin('PUT', `/api/encounters/${older}/claim`, { status: 'Submitted', amount_paid: 0, note: 'Resubmitted: number added' })).status, 200);
  assert.equal((await admin('PUT', `/api/encounters/${recent}/claim`, { status: 'Paid', amount_paid: 20 })).status, 200);
  age = (await admin('GET', '/api/reports/ageing')).body;
  row = age.payers.find((p) => p.name === 'Ageing Assurance');
  assert.deepEqual([row.buckets, row.owed, row.rejected], [[0, 35, 0, 0], 35, 0]);
  const hist = (await admin('GET', `/api/encounters/${older}`)).body.audit.filter((a) => a.action === 'claim.update').map((a) => JSON.parse(a.detail));
  assert.deepEqual(hist.map((h) => `${h.previous_status} > ${h.status}: ${h.note}`), ['Not submitted > Rejected: Member number missing', 'Rejected > Submitted: Resubmitted: number added']);

  // Monthly report: admin only; this month's numbers include the recent record.
  const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
  const rep = (await admin('GET', '/api/reports/monthly?month=' + month)).body;
  assert.ok(rep.visits >= 1, JSON.stringify(rep));
  assert.equal(rep.by_payer.find((p) => p.name === 'Ageing Assurance').paid, 20);
  assert.equal(rep.owed_now, age.total.owed);
  assert.equal((await admin('GET', '/api/reports/monthly?month=2026-13')).status, 400);
  const staff = client();
  assert.equal((await staff('POST', '/api/login', { username: 'staff2', password: 'staffpass123' })).status, 200);
  assert.equal((await staff('GET', '/api/reports/monthly')).status, 403);
});

test('access log and the patient copy', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const pat = (await admin('POST', '/api/patients', { full_name: 'Access Patient' })).body;
  const enc = (await admin('POST', '/api/encounters', { patient_id: pat.id, type: 'Minor ailment consultation', complaint: 'Headache' })).body;
  const staff = client();
  assert.equal((await staff('POST', '/api/login', { username: 'staff2', password: 'staffpass123' })).status, 200);
  assert.equal((await staff('GET', `/api/patients/${pat.id}`)).status, 200);
  assert.equal((await staff('GET', `/api/encounters/${enc.id}`)).status, 200);
  assert.equal((await admin('GET', `/api/encounters/${enc.id}?for=patient-copy`)).status, 200);
  assert.equal((await staff('GET', `/api/patients/${pat.id}/access-log`)).status, 403);
  const log = (await admin('GET', `/api/patients/${pat.id}/access-log`)).body;
  assert.deepEqual(log.map((r) => `${r.username} ${r.action} ${r.ref || ''}`.trim()), [
    `admin record.patient_copy ${enc.ref}`, `staff2 record.view ${enc.ref}`, 'staff2 patient.view', `admin record.create ${enc.ref}`, 'admin patient.create',
  ]);
});

test('idle sign-out: the session ends after the set minutes with no activity', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  assert.equal((await admin('PUT', '/api/settings', { idle_minutes: 3 })).status, 400);
  assert.equal((await admin('PUT', '/api/settings', { idle_minutes: '20' })).body.idle_minutes, '20');
  const db = new DatabaseSync(path.join(dir, 'pharmacy.db'));
  const age = (min) => db.prepare('UPDATE sessions SET last_seen = ?').run(Date.now() - min * 60000);
  age(19);
  assert.equal((await admin('POST', '/api/ping')).status, 200, 'still inside 20 minutes');
  age(21);
  assert.equal((await admin('GET', '/api/state')).body.user, null, 'signed out after 20 quiet minutes');
  db.close();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  assert.equal((await admin('PUT', '/api/settings', { idle_minutes: '30' })).status, 200);
});

test('two-step sign-in for administrators: set up, code, recovery code, reset', async () => {
  const totp = require('../lib/totp.js');
  const { spawnSync } = require('node:child_process');
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const staff = client();
  assert.equal((await staff('POST', '/api/login', { username: 'staff2', password: 'staffpass123' })).status, 200);
  assert.equal((await staff('POST', '/api/2fa/setup')).status, 403, 'administrators only');

  const { secret, url } = (await admin('POST', '/api/2fa/setup')).body;
  assert.match(url, /^otpauth:\/\/totp\//);
  const codeAt = (stepsAhead) => totp.codeAt(secret, totp.counterAt(Date.now()) + stepsAhead);
  assert.equal((await admin('POST', '/api/2fa/enable', { code: '000000' === codeAt(0) ? '111111' : '000000' })).status, 400);
  const on = await admin('POST', '/api/2fa/enable', { code: codeAt(0) });
  assert.equal(on.status, 200);
  assert.equal(on.body.recovery_codes.length, 10);
  assert.equal((await admin('GET', '/api/state')).body.user.totp, true);

  const fresh = client();
  let r = await fresh('POST', '/api/login', { username: 'admin', password: PW });
  assert.deepEqual([r.status, r.body], [200, { need_code: true }]);
  assert.equal((await fresh('GET', '/api/state')).body.user, null, 'no session from the password alone');
  r = await fresh('POST', '/api/login', { username: 'admin', password: PW, code: codeAt(0) });
  assert.equal(r.status, 401, 'the code used to switch it on cannot be used again');
  assert.match(r.body.error, /just been used/);
  r = await fresh('POST', '/api/login', { username: 'admin', password: PW, code: codeAt(19 * 2) });
  assert.match(r.body.error, /clock were 19 minutes later/);
  assert.equal((await fresh('POST', '/api/login', { username: 'admin', password: PW, code: codeAt(1) })).status, 200);
  assert.equal((await fresh('GET', '/api/state')).body.user.username, 'admin');

  const rec = on.body.recovery_codes[0];
  const other = client();
  assert.equal((await other('POST', '/api/login', { username: 'admin', password: PW, code: rec.toLowerCase() })).status, 200);
  assert.equal((await other('POST', '/api/login', { username: 'admin', password: PW, code: rec })).status, 401, 'each recovery code works once');
  assert.equal((await admin('GET', '/api/2fa')).body.recovery_left, 9);

  // Lost phone and codes: the command line turns it off, and the log says so.
  const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js'), '--reset-2fa', 'admin'], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Two-step sign-in is off for admin/);
  assert.deepEqual((await client()('POST', '/api/login', { username: 'admin', password: PW })).body, { ok: true });
  const v = (await admin('GET', '/api/verify')).body;
  assert.deepEqual(v.problems.filter((p) => /Audit entry|audit log is|chain/i.test(p)), [], 'the audit chain is intact');
});

test('backups: folder check, back up now with a restore check, status for everyone, command-line check', async () => {
  const { spawnSync } = require('node:child_process');
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
  const staff = client();
  assert.equal((await staff('POST', '/api/login', { username: 'staff2', password: 'staffpass123' })).status, 200);
  assert.equal((await staff('GET', '/api/backup-status')).body.configured, false);
  assert.equal((await admin('POST', '/api/backups/now')).status, 400);
  let r = await admin('PUT', '/api/settings', { backup_dir: path.join(dir, 'missing-usb') });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /is the drive plugged in/);
  const usb = path.join(dir, 'usb');
  fs.mkdirSync(usb);
  assert.equal((await admin('PUT', '/api/settings', { backup_dir: usb })).status, 200);
  r = await admin('POST', '/api/backups/now');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const records = (await admin('GET', '/api/verify')).body.records;
  assert.equal(r.body.records, records);
  const st = (await staff('GET', '/api/backup-status')).body;
  assert.deepEqual([st.configured, st.stale, st.last_error, st.last_ok.records], [true, false, null, records]);
  assert.equal((await staff('GET', '/api/backups')).status, 403);
  const list = (await admin('GET', '/api/backups')).body;
  assert.equal(list.files.length, 1);
  const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js'), '--check-backup', path.join(usb, list.files[0].file)], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`not damaged\. It holds ${records} records`));
  // The USB drive is unplugged: the attempt is recorded and shown as a failure.
  fs.rmSync(usb, { recursive: true });
  assert.equal((await admin('POST', '/api/backups/now')).status, 400);
  assert.match((await staff('GET', '/api/backup-status')).body.last_error.error, /cannot be reached/);
  assert.equal((await admin('PUT', '/api/settings', { backup_dir: '' })).status, 200);
});
