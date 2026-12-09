'use strict';
/*
 * PharmaCare Record — community pharmacy consultation & intervention records.
 * Zero dependencies: Node.js 22.13+ (uses the built-in node:sqlite module).
 *
 *   node server.js            -> http://localhost:3080
 *   PORT, HOST, DATA_DIR      -> environment overrides (see README)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { CONSULTATION_TYPES, canonical, loadTemplates, checkDangerSigns } = require('./lib/templates.js');
const { MAX_ATTEMPTS, normalisePhone, confirmationText, PROVIDERS, attemptSend } = require('./lib/sms.js');
const claimsLib = require('./lib/claims.js');
const tsa = require('./lib/timestamp.js');
const files = require('./lib/files.js');
const safety = require('./lib/safety.js');
const reports = require('./lib/reports.js');
const totp = require('./lib/totp.js');
const backup = require('./lib/backup.js');

const PORT = Number(process.env.PORT || 3080);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
// Hosted behind HTTPS: COOKIE_SECURE=1 marks the sign-in cookie HTTPS-only and asks browsers to always use HTTPS.
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_HOURS = 12;
const TEMPLATES_FILE = process.env.TEMPLATES_FILE || path.join(__dirname, 'templates', 'conditions.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'pharmacy.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  licence_no TEXT NOT NULL DEFAULT '',
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Each automatic or manual backup attempt, kept for the dashboard warning.
CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  file TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}'
);

-- Two-step sign-in (administrators). enabled_at is empty while being set up.
CREATE TABLE IF NOT EXISTS user_totp (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  secret TEXT NOT NULL,
  enabled_at TEXT,
  last_counter INTEGER NOT NULL DEFAULT 0,
  backup_hashes TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS patients (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL,
  dob TEXT NOT NULL DEFAULT '',
  sex TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  conditions TEXT NOT NULL DEFAULT '',
  insurer TEXT NOT NULL DEFAULT '',
  insurance_no TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by INTEGER NOT NULL
);

-- A consultation / intervention record. Written once, never changed.
CREATE TABLE IF NOT EXISTS encounters (
  id INTEGER PRIMARY KEY,
  ref TEXT UNIQUE NOT NULL,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  recorded_at TEXT NOT NULL,
  encounter_at TEXT NOT NULL,
  type TEXT NOT NULL,
  payer TEXT NOT NULL,
  total REAL NOT NULL DEFAULT 0,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL
);

-- Corrections and later notes are appended, never merged into the original.
CREATE TABLE IF NOT EXISTS addenda (
  id INTEGER PRIMARY KEY,
  encounter_id INTEGER NOT NULL REFERENCES encounters(id),
  user_id INTEGER NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  text TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS claims (
  encounter_id INTEGER PRIMARY KEY REFERENCES encounters(id),
  status TEXT NOT NULL,
  amount_paid REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by INTEGER NOT NULL
);

-- Hash-chained log of everything that happens. Each row seals the one before it.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  username TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT '',
  entity_id INTEGER,
  detail TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);

-- A pharmacist's approval of one exact version of a consultation template.
CREATE TABLE IF NOT EXISTS template_reviews (
  template_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  reviewer TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY (template_id, content_hash)
);

-- Patient SMS confirmations. The message itself is fixed once queued; only its delivery status changes.
CREATE TABLE IF NOT EXISTS sms_messages (
  id INTEGER PRIMARY KEY,
  encounter_id INTEGER NOT NULL REFERENCES encounters(id),
  to_phone TEXT NOT NULL,
  body TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_ref TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sms_enc ON sms_messages(encounter_id);
CREATE TRIGGER IF NOT EXISTS sms_fixed BEFORE UPDATE OF encounter_id, to_phone, body, body_hash ON sms_messages
  BEGIN SELECT RAISE(ABORT, 'an SMS message cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS sms_no_delete BEFORE DELETE ON sms_messages
  BEGIN SELECT RAISE(ABORT, 'the SMS log cannot be deleted'); END;

-- Attachments (scans, photos) and on-screen signatures. Never changed or deleted.
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  encounter_id INTEGER NOT NULL REFERENCES encounters(id),
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BLOB NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL,
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_att_enc ON attachments(encounter_id);
CREATE TRIGGER IF NOT EXISTS att_no_update BEFORE UPDATE ON attachments
  BEGIN SELECT RAISE(ABORT, 'an attachment cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS att_no_delete BEFORE DELETE ON attachments
  BEGIN SELECT RAISE(ABORT, 'an attachment cannot be deleted'); END;

-- Follow-ups that have been done (each closed once, with an addendum saying how).
CREATE TABLE IF NOT EXISTS followups_done (
  encounter_id INTEGER PRIMARY KEY REFERENCES encounters(id),
  addendum_id INTEGER NOT NULL,
  user_id INTEGER,
  done_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS fu_no_update BEFORE UPDATE ON followups_done
  BEGIN SELECT RAISE(ABORT, 'a follow-up cannot be reopened'); END;
CREATE TRIGGER IF NOT EXISTS fu_no_delete BEFORE DELETE ON followups_done
  BEGIN SELECT RAISE(ABORT, 'a follow-up cannot be reopened'); END;

-- Outside timestamps of the audit log's seal (RFC 3161 receipts). Never changed or deleted.
CREATE TABLE IF NOT EXISTS seals (
  id INTEGER PRIMARY KEY,
  audit_id INTEGER NOT NULL,
  seal TEXT NOT NULL,
  tsa TEXT NOT NULL,
  gen_time TEXT NOT NULL,
  token BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS seals_no_update BEFORE UPDATE ON seals
  BEGIN SELECT RAISE(ABORT, 'a timestamp receipt cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS seals_no_delete BEFORE DELETE ON seals
  BEGIN SELECT RAISE(ABORT, 'a timestamp receipt cannot be deleted'); END;

-- Insurers and company schemes, each with its own claim-file layout.
CREATE TABLE IF NOT EXISTS payers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  layout TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_enc_patient ON encounters(patient_id);
CREATE INDEX IF NOT EXISTS idx_enc_at ON encounters(encounter_at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);

CREATE TRIGGER IF NOT EXISTS enc_no_update BEFORE UPDATE ON encounters
  BEGIN SELECT RAISE(ABORT, 'consultation records cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS enc_no_delete BEFORE DELETE ON encounters
  BEGIN SELECT RAISE(ABORT, 'consultation records cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS add_no_update BEFORE UPDATE ON addenda
  BEGIN SELECT RAISE(ABORT, 'addenda cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS add_no_delete BEFORE DELETE ON addenda
  BEGIN SELECT RAISE(ABORT, 'addenda cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'the audit log cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'the audit log cannot be changed'); END;
`);

// ---------------------------------------------------------------- helpers

const TYPES = CONSULTATION_TYPES;
let TEMPLATES;
try {
  TEMPLATES = loadTemplates(TEMPLATES_FILE, TYPES);
} catch (e) {
  console.error(`The consultation templates file has a problem, so the app cannot start:\n  ${e.message}`);
  process.exit(1);
}
const PAYERS = ['Cash', 'Insurance', 'Company scheme', 'No charge'];
const CLAIM_PAYERS = ['Insurance', 'Company scheme']; // payers that are claimed from, not paid at the counter
const CLAIM_STATUSES = ['Not submitted', 'Submitted', 'Paid', 'Part paid', 'Rejected'];
const ROLES = ['admin', 'pharmacist', 'staff'];

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const now = () => new Date().toISOString();

const auditHash = (r) =>
  sha(JSON.stringify([r.prev_hash, r.at, r.user_id ?? null, r.username, r.action, r.entity, r.entity_id ?? null, r.detail]));

function audit(user, action, entity, entityId, detail) {
  const last = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
  const row = {
    prev_hash: last ? last.hash : 'GENESIS',
    at: now(),
    user_id: user ? user.id : null,
    username: user ? user.username : '',
    action,
    entity: entity || '',
    entity_id: entityId ?? null,
    detail: canonical(detail || {}),
  };
  row.hash = auditHash(row);
  db.prepare(
    'INSERT INTO audit_log (at,user_id,username,action,entity,entity_id,detail,prev_hash,hash) VALUES (?,?,?,?,?,?,?,?,?)'
  ).run(row.at, row.user_id, row.username, row.action, row.entity, row.entity_id, row.detail, row.prev_hash, row.hash);
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);

const str = (v, max = 4000) => (v === undefined || v === null ? '' : String(v)).trim().slice(0, max);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
};

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters.');
}

function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}
const SETTING_KEYS = ['pharmacy_name', 'pharmacy_address', 'pharmacy_phone', 'pharmacy_licence', 'currency', 'default_fee', 'sms_country_code', 'service_fees', 'idle_minutes', 'backup_dir'];
function saveSettings(body) {
  const up = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  for (const k of SETTING_KEYS) if (body[k] !== undefined) up.run(k, str(body[k], k === 'service_fees' ? 4000 : k === 'backup_dir' ? 500 : 300));
}

const templateReview = (t) =>
  db.prepare('SELECT reviewer, reviewed_at FROM template_reviews WHERE template_id = ? AND content_hash = ?').get(t.id, t.hash) || null;
// Approving clinical content needs a pharmacist: not a staff member, and someone with a registration number.
const canReviewTemplates = (u) => u.role !== 'staff' && !!u.licence_no;

const totpOn = (id) => !!db.prepare('SELECT 1 FROM user_totp WHERE user_id = ? AND enabled_at IS NOT NULL').get(id);
const publicUser = (u) => u && { id: u.id, username: u.username, full_name: u.full_name, role: u.role, licence_no: u.licence_no, active: u.active, totp: totpOn(u.id) };

// ---------------------------------------------------------------- sessions

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Sessions end after a spell with no activity (Settings: idle_minutes, default 30).
if (!db.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'last_seen')) db.exec('ALTER TABLE sessions ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0');
const idleMs = () => { const m = Number(getSettings().idle_minutes); return (Number.isInteger(m) && m >= 5 && m <= 240 ? m : 30) * 60000; };

function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha(token));
  if (!s || s.expires_at < Date.now()) return null;
  const t = Date.now();
  if (s.last_seen && t - s.last_seen > idleMs()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
    return null;
  }
  if (t - s.last_seen > 15000) db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(t, s.token_hash);
  const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(s.user_id);
  return u || null;
}

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at,last_seen) VALUES (?,?,?,?)').run(
    sha(token), userId, Date.now() + SESSION_HOURS * 3600 * 1000, Date.now()
  );
  const secure = COOKIE_SECURE || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}${secure}`);
}

const loginAttempts = new Map(); // username -> { count, until }
function checkThrottle(name) {
  const a = loginAttempts.get(name);
  if (a && a.count >= 5 && a.until > Date.now()) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
  if (a && a.until <= Date.now()) loginAttempts.delete(name);
}
function failedLogin(name) {
  const a = loginAttempts.get(name) || { count: 0, until: 0 };
  a.count += 1;
  a.until = Date.now() + 5 * 60 * 1000;
  loginAttempts.set(name, a);
}

// ---------------------------------------------------------------- records

const TEXT_FIELDS = [
  'informant', 'complaint', 'duration', 'history', 'current_meds', 'allergy_check', 'pregnancy', 'red_flags',
  'bp', 'pulse', 'temp', 'glucose', 'weight', 'assessment',
  'rx_prescriber', 'rx_facility', 'rx_problem_type', 'rx_problem', 'rx_action', 'rx_response',
  'advice', 'referral_to', 'referral_reason', 'follow_up', 'outcome', 'insurer', 'insurance_no',
];
const BOOL_FIELDS = ['red_flags_screened', 'consent', 'referred', 'rx_prescriber_contacted'];

function cleanPatient(b) {
  const p = {
    full_name: str(b.full_name, 200),
    dob: str(b.dob, 10),
    sex: str(b.sex, 20),
    phone: str(b.phone, 40),
    address: str(b.address, 300),
    allergies: str(b.allergies, 500),
    conditions: str(b.conditions, 500),
    insurer: str(b.insurer, 200),
    insurance_no: str(b.insurance_no, 100),
  };
  if (!p.full_name) throw bad('Patient name is required.');
  if (p.dob && !/^\d{4}-\d{2}-\d{2}$/.test(p.dob)) throw bad('Date of birth is not a valid date.');
  return p;
}

function createEncounter(user, b) {
  const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(Number(b.patient_id));
  if (!patient) throw bad('Choose a patient first.');
  const type = str(b.type, 80);
  if (!TYPES.includes(type)) throw bad('Choose the type of consultation.');
  const payer = str(b.payer, 30) || 'Cash';
  if (!PAYERS.includes(payer)) throw bad('Choose who is paying.');

  const data = {};
  for (const f of TEXT_FIELDS) data[f] = str(b[f]);
  for (const f of BOOL_FIELDS) data[f] = b[f] === true;
  if (type === safety.ADR_TYPE) {
    try { data.adr = safety.cleanAdr(b.adr, str); } catch (e) { throw bad(e.message); }
    if (!data.complaint) data.complaint = `Suspected reaction to ${data.adr.suspect_medicine}: ${data.adr.reaction}`.slice(0, 2000);
  }
  if (!data.complaint && !data.rx_problem) throw bad('Describe the presenting complaint or the problem identified.');
  data.follow_up_date = str(b.follow_up_date, 10);
  if (data.follow_up_date && (!/^\d{4}-\d{2}-\d{2}$/.test(data.follow_up_date) || isNaN(new Date(data.follow_up_date)))) throw bad('The follow-up date is not valid.');

  data.medicines = (Array.isArray(b.medicines) ? b.medicines : [])
    .slice(0, 40)
    .map((m) => ({ name: str(m.name, 200), strength: str(m.strength, 100), directions: str(m.directions, 300), qty: str(m.qty, 40) }))
    .filter((m) => m.name);
  data.minutes = Math.round(num(b.minutes));
  data.fee_consult = num(b.fee_consult);
  data.fee_medicines = num(b.fee_medicines);
  data.sms = { consent: b.sms_consent === true, to: '' };
  if (data.sms.consent) {
    data.sms.to = normalisePhone(b.sms_to, getSettings().sms_country_code || '233');
    if (!data.sms.to) throw bad('The phone number for the SMS does not look right. Check it, or untick the SMS box.');
  }
  const total = Math.round((data.fee_consult + data.fee_medicines) * 100) / 100;
  // Allergy warnings are worked out here (not trusted from the browser) and kept in the locked record.
  const alerts = safety.allergyAlerts([patient.allergies, data.allergy_check], data.medicines);
  if (alerts.length && b.allergy_ack !== true) {
    throw new HttpError(409, 'Allergy warning: ' + alerts.map((a) => a.reason).join(' ') + ' Check with the patient before saving.');
  }
  data.allergy_alerts = alerts.map((a) => ({ ...a, acknowledged: true, list: allergyListReview() ? 'approved' : 'draft' }));
  // Optional on-screen signature: its fingerprint goes into the locked record, the picture into attachments.
  let signature = null;
  data.signature = null;
  if (b.signature && b.signature.image) {
    const signer = ['Patient', 'Caregiver'].includes(b.signature.signer) ? b.signature.signer : null;
    if (!signer) throw bad('Say who signed: the patient or a caregiver.');
    let buf;
    try { buf = files.decodeBase64(b.signature.image, files.MAX_SIGNATURE_BYTES); } catch (e) { throw bad('Signature: ' + e.message); }
    if (files.detectType(buf) !== 'image/png') throw bad('The signature could not be read. Clear it and sign again.');
    signature = buf;
    data.signature = { signer, sha256: sha(buf) };
  }

  if (b.template_id) {
    const tpl = TEMPLATES.find((t) => t.id === b.template_id);
    if (!tpl) throw bad('That template is no longer available. Reload the page and choose again.');
    const review = templateReview(tpl);
    const c = checkDangerSigns(tpl, b.danger_checks);
    data.template = {
      id: tpl.id,
      name: tpl.name,
      content_hash: tpl.hash,
      reviewed_by: review ? review.reviewer : '',
      reviewed_at: review ? review.reviewed_at : '',
    };
    data.danger_checks = c.checks;
    if (c.allAsked) data.red_flags_screened = true;
    if (c.present.length && !data.red_flags) data.red_flags = c.present.join('; ');
  }

  const recordedAt = now();
  let encounterAt = recordedAt;
  if (b.encounter_at) {
    const d = new Date(b.encounter_at);
    if (isNaN(d)) throw bad('Consultation date/time is not valid.');
    if (d.getTime() > Date.now() + 5 * 60 * 1000) throw bad('Consultation date/time cannot be in the future.');
    encounterAt = d.toISOString();
  }

  const out = tx(() => {
    const year = recordedAt.slice(0, 4);
    const n = db.prepare("SELECT COUNT(*) AS c FROM encounters WHERE ref LIKE ?").get(`PCR-${year}-%`).c + 1;
    const ref = `PCR-${year}-${String(n).padStart(6, '0')}`;
    const content = canonical({
      ref,
      recorded_at: recordedAt,
      encounter_at: encounterAt,
      type,
      payer,
      total,
      patient: {
        id: patient.id, full_name: patient.full_name, dob: patient.dob, sex: patient.sex, phone: patient.phone,
        allergies: patient.allergies, conditions: patient.conditions,
      },
      recorded_by: { id: user.id, full_name: user.full_name, role: user.role, licence_no: user.licence_no },
      data,
    });
    const hash = sha(content);
    const info = db.prepare(
      'INSERT INTO encounters (ref,patient_id,user_id,recorded_at,encounter_at,type,payer,total,content,content_hash) VALUES (?,?,?,?,?,?,?,?,?,?)'
    ).run(ref, patient.id, user.id, recordedAt, encounterAt, type, payer, total, content, hash);
    const id = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO claims (encounter_id,status,updated_at,updated_by) VALUES (?,?,?,?)').run(id, 'Not submitted', recordedAt, user.id);
    audit(user, 'record.create', 'encounter', id, { ref, content_hash: hash });
    if (data.sms.consent) queueSms(user, id, ref, encounterAt, data.sms.to);
    if (signature) addAttachment(user, id, { kind: 'signature', filename: 'signature.png', mime: 'image/png', buf: signature, note: `Signed on screen by the ${data.signature.signer.toLowerCase()}` });
    return { id, ref };
  });
  if (data.sms.consent) setImmediate(processSmsQueue);
  return out;
}

// ---------------------------------------------------------------- attachments

const authorOf = (u) => `${u.full_name}${u.licence_no ? ' (' + u.licence_no + ')' : ''}`;

/** Store one attachment and log its fingerprint. Call inside tx(). */
function addAttachment(user, encounterId, { kind, filename, mime, buf, note }) {
  const hash = sha(buf);
  const info = db.prepare('INSERT INTO attachments (encounter_id,kind,filename,mime,size,sha256,data,note,author,user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(encounterId, kind, filename, mime, buf.length, hash, buf, note || '', authorOf(user), user.id, now());
  const id = Number(info.lastInsertRowid);
  audit(user, 'attachment.create', 'encounter', encounterId, { attachment_id: id, kind, filename, sha256: hash, size: buf.length });
  return id;
}

const ATTACHMENT_COLUMNS = 'id, kind, filename, mime, size, sha256, note, author, created_at';

// ---------------------------------------------------------------- SMS

function queueSms(user, encounterId, ref, encounterAt, to) {
  const s = getSettings();
  const body = confirmationText({ pharmacyName: s.pharmacy_name || 'Pharmacy', pharmacyPhone: s.pharmacy_phone || '', ref, at: encounterAt, timeZone: process.env.TZ || undefined });
  const t = now();
  const info = db.prepare('INSERT INTO sms_messages (encounter_id,to_phone,body,body_hash,provider,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(encounterId, to, body, sha(body), s.sms_provider || 'test', 'queued', t, t);
  audit(user, 'sms.queue', 'encounter', encounterId, { sms_id: Number(info.lastInsertRowid), to, body_hash: sha(body) });
}

let smsBusy = false;
/** Send whatever is waiting, and retry failures, up to MAX_ATTEMPTS tries each. */
async function processSmsQueue() {
  if (smsBusy) return;
  smsBusy = true;
  try {
    const rows = db.prepare("SELECT * FROM sms_messages WHERE status IN ('queued','failed') AND attempts < ? ORDER BY id LIMIT 20").all(MAX_ATTEMPTS);
    for (const m of rows) {
      const r = await attemptSend(m, PROVIDERS[m.provider]);
      const at = now();
      tx(() => {
        db.prepare('UPDATE sms_messages SET status=?, provider_ref=?, error=?, attempts=attempts+1, sent_at=?, updated_at=? WHERE id=?')
          .run(r.status, r.provider_ref, r.error, r.status === 'failed' ? '' : at, at, m.id);
        audit(null, 'sms.result', 'encounter', m.encounter_id, { sms_id: m.id, status: r.status, provider_ref: r.provider_ref, error: r.error });
      });
    }
  } catch (e) {
    console.error('SMS queue problem:', e.message);
  } finally {
    smsBusy = false;
  }
}

const SMS_COLUMNS = 'id, encounter_id, to_phone, body, provider, status, provider_ref, error, attempts, created_at, sent_at';

function encounterFilters(q) {
  const where = [];
  const args = [];
  if (q.get('q')) {
    where.push('(p.full_name LIKE ? OR e.ref LIKE ? OR e.content LIKE ?)');
    const like = `%${q.get('q')}%`;
    args.push(like, like, like);
  }
  if (q.get('from')) { where.push('e.encounter_at >= ?'); args.push(new Date(q.get('from') + 'T00:00:00').toISOString()); }
  if (q.get('to')) { where.push('e.encounter_at <= ?'); args.push(new Date(q.get('to') + 'T23:59:59.999').toISOString()); }
  if (q.get('type')) { where.push('e.type = ?'); args.push(q.get('type')); }
  if (q.get('payer')) { where.push('e.payer = ?'); args.push(q.get('payer')); }
  if (q.get('claim')) { where.push('c.status = ?'); args.push(q.get('claim')); }
  if (q.get('patient')) { where.push('e.patient_id = ?'); args.push(Number(q.get('patient'))); }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

function listEncounters(q, limit = 500) {
  const f = encounterFilters(q);
  return db.prepare(
    `SELECT e.id, e.ref, e.encounter_at, e.recorded_at, e.type, e.payer, e.total, e.content,
            p.full_name AS patient_name, e.patient_id,
            c.status AS claim_status, c.amount_paid, c.note AS claim_note
     FROM encounters e
     JOIN patients p ON p.id = e.patient_id
     LEFT JOIN claims c ON c.encounter_id = e.id
     ${f.sql} ORDER BY e.encounter_at DESC, e.id DESC LIMIT ?`
  ).all(...f.args, limit).map((r) => {
    const c = JSON.parse(r.content);
    delete r.content;
    return {
      ...r,
      summary: c.data.complaint || c.data.rx_problem,
      assessment: c.data.assessment,
      pharmacist: c.recorded_by.full_name,
      licence_no: c.recorded_by.licence_no,
      insurer: c.data.insurer,
      insurance_no: c.data.insurance_no,
      fee_consult: c.data.fee_consult,
      fee_medicines: c.data.fee_medicines,
      medicines: c.data.medicines.map((m) => [m.name, m.strength, m.qty && 'x' + m.qty].filter(Boolean).join(' ')).join('; '),
    };
  });
}

function verifyIntegrity() {
  const problems = [];
  const created = new Map(); // encounter id -> logged hash
  const addendaLogged = new Map();
  const smsLogged = new Map();
  const attLogged = new Map();
  let prev = 'GENESIS';
  let count = 0;
  for (const r of db.prepare('SELECT * FROM audit_log ORDER BY id').all()) {
    count += 1;
    if (r.prev_hash !== prev) problems.push(`Audit entry #${r.id}: chain is broken (an entry before it was removed or altered).`);
    if (auditHash(r) !== r.hash) problems.push(`Audit entry #${r.id}: contents do not match its seal.`);
    prev = r.hash;
    if (r.action === 'record.create') created.set(r.entity_id, JSON.parse(r.detail).content_hash);
    if (r.action === 'addendum.create') addendaLogged.set(JSON.parse(r.detail).addendum_id, JSON.parse(r.detail).text_hash);
    if (r.action === 'attachment.create') attLogged.set(JSON.parse(r.detail).attachment_id, JSON.parse(r.detail).sha256);
    if (r.action === 'sms.queue') smsLogged.set(JSON.parse(r.detail).sms_id, JSON.parse(r.detail).body_hash);
  }
  const encounters = db.prepare('SELECT id, ref, content, content_hash FROM encounters').all();
  for (const e of encounters) {
    if (sha(e.content) !== e.content_hash) problems.push(`Record ${e.ref}: content has been altered since it was saved.`);
    if (created.get(e.id) !== e.content_hash) problems.push(`Record ${e.ref}: does not match the audit log entry made when it was saved.`);
    created.delete(e.id);
  }
  for (const id of created.keys()) problems.push(`A record (internal id ${id}) appears in the audit log but is missing from the database.`);
  const addenda = db.prepare('SELECT id, encounter_id, text FROM addenda').all();
  for (const a of addenda) {
    if (addendaLogged.get(a.id) !== sha(a.text)) problems.push(`Addendum #${a.id}: text does not match the audit log.`);
    addendaLogged.delete(a.id);
  }
  for (const id of addendaLogged.keys()) problems.push(`An addendum (internal id ${id}) is in the audit log but missing from the database.`);
  for (const m of db.prepare('SELECT id, body FROM sms_messages').all()) {
    if (smsLogged.get(m.id) !== sha(m.body)) problems.push(`SMS #${m.id}: message text does not match the audit log.`);
    smsLogged.delete(m.id);
  }
  for (const id of smsLogged.keys()) problems.push(`An SMS (internal id ${id}) is in the audit log but missing from the database.`);
  for (const a of db.prepare('SELECT id, encounter_id, kind, sha256, data FROM attachments').all()) {
    const actual = sha(Buffer.from(a.data));
    if (actual !== a.sha256 || attLogged.get(a.id) !== actual) problems.push(`Attachment #${a.id}: the file does not match the fingerprint logged when it was added.`);
    if (a.kind === 'signature') {
      const c = db.prepare('SELECT ref, content FROM encounters WHERE id = ?').get(a.encounter_id);
      if (!c || JSON.parse(c.content).data.signature?.sha256 !== actual) problems.push(`Attachment #${a.id}: the signature does not match its record.`);
    }
    attLogged.delete(a.id);
  }
  for (const id of attLogged.keys()) problems.push(`An attachment (internal id ${id}) is in the audit log but missing from the database.`);
  const auditAt = db.prepare('SELECT hash FROM audit_log WHERE id = ?');
  for (const t of db.prepare('SELECT id, audit_id, seal, token FROM seals').all()) {
    if (auditAt.get(t.audit_id)?.hash !== t.seal) problems.push(`Outside timestamp #${t.id}: the audit log no longer matches the fingerprint that was timestamped.`);
    try { if (tsa.parseResponse(Buffer.from(t.token)).hash !== t.seal) throw new Error(); } catch { problems.push(`Outside timestamp #${t.id}: the receipt does not match its fingerprint.`); }
  }
  return { ok: problems.length === 0, problems, records: encounters.length, addenda: addenda.length, audit_entries: count, seal: prev, checked_at: now() };
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return '"' + s.replace(/"/g, '""') + '"';
}

// ---------------------------------------------------------------- routes

const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });

route('GET', '/api/state', (ctx) => {
  const setupNeeded = db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0;
  return {
    setupNeeded,
    user: publicUser(ctx.user),
    settings: ctx.user ? getSettings() : { pharmacy_name: getSettings().pharmacy_name || '' },
    lists: {
      types: TYPES, payers: PAYERS, claimPayers: CLAIM_PAYERS, claimStatuses: CLAIM_STATUSES, roles: ROLES,
      adr: { type: safety.ADR_TYPE, fields: safety.ADR_TEXT_FIELDS, outcomes: safety.ADR_OUTCOMES, serious: safety.ADR_SERIOUS, actions: safety.ADR_ACTIONS },
    },
  };
}, { open: true });

route('POST', '/api/setup', (ctx) => {
  const b = ctx.body;
  if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0) throw new HttpError(403, 'Setup has already been completed.');
  const username = str(b.username, 60);
  const fullName = str(b.full_name, 200);
  if (!str(b.pharmacy_name)) throw bad('Pharmacy name is required.');
  if (!username || !fullName) throw bad('Your name and a username are required.');
  checkPassword(b.password);
  const id = tx(() => {
    saveSettings({ currency: 'GHS', default_fee: '0', sms_country_code: '233', ...b });
    const salt = crypto.randomBytes(16).toString('hex');
    const info = db.prepare('INSERT INTO users (username,full_name,role,licence_no,pass_hash,salt,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(username, fullName, 'admin', str(b.licence_no, 100), hashPassword(b.password, salt), salt, now());
    const uid = Number(info.lastInsertRowid);
    audit({ id: uid, username }, 'system.setup', 'user', uid, { pharmacy_name: str(b.pharmacy_name, 300) });
    return uid;
  });
  startSession(ctx.req, ctx.res, id);
  return { ok: true };
}, { open: true });

route('POST', '/api/login', (ctx) => {
  const username = str(ctx.body.username, 60).toLowerCase();
  checkThrottle(username);
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
  const given = Buffer.from(hashPassword(String(ctx.body.password || ''), u ? u.salt : 'x'), 'hex');
  if (!u || !crypto.timingSafeEqual(given, Buffer.from(u.pass_hash, 'hex'))) {
    failedLogin(username);
    throw new HttpError(401, 'Wrong username or password.');
  }
  const t2 = db.prepare('SELECT * FROM user_totp WHERE user_id = ? AND enabled_at IS NOT NULL').get(u.id);
  let how = 'password';
  if (t2) {
    const code = str(ctx.body.code, 30);
    if (!code) return { need_code: true };
    const step = totp.verify(t2.secret, code);
    const hashes = JSON.parse(t2.backup_hashes);
    const backup = hashes.indexOf(sha(totp.normBackup(code)));
    if (step !== null && step > t2.last_counter) {
      db.prepare('UPDATE user_totp SET last_counter = ? WHERE user_id = ?').run(step, u.id);
      how = 'password + code';
    } else if (step === null && totp.normBackup(code).length === 8 && backup >= 0) {
      hashes.splice(backup, 1);
      db.prepare('UPDATE user_totp SET backup_hashes = ? WHERE user_id = ?').run(JSON.stringify(hashes), u.id);
      how = 'password + recovery code';
    } else {
      failedLogin(username);
      throw new HttpError(401, codeError(t2.secret, code, step !== null));
    }
  }
  loginAttempts.delete(username);
  startSession(ctx.req, ctx.res, u.id);
  audit(u, 'user.login', 'user', u.id, how === 'password' ? {} : { with: how });
  return { ok: true };
}, { open: true });

function codeError(secret, code, reused) {
  if (reused) return 'That code has just been used. Wait for the next code in your app.';
  const off = totp.clockOffsetMinutes(secret, code);
  if (off) return `That code would be right if this computer's clock were ${Math.abs(off)} minutes ${off > 0 ? 'later' : 'earlier'}. In Windows, turn on "Set time automatically", then try again.`;
  return 'Wrong code. Type the 6-digit code your authenticator app shows now.';
}

route('POST', '/api/ping', () => ({ ok: true }));

// For the desktop shortcut and hosting checks: is this our app, and is it up?
route('GET', '/api/health', () => ({ ok: true, app: 'pharmacare-record' }), { open: true });

// --- two-step sign-in (administrators only)

route('GET', '/api/2fa', (ctx) => {
  const t2 = db.prepare('SELECT enabled_at, backup_hashes FROM user_totp WHERE user_id = ?').get(ctx.user.id);
  return { enabled: !!(t2 && t2.enabled_at), enabled_at: t2 && t2.enabled_at, recovery_left: t2 && t2.enabled_at ? JSON.parse(t2.backup_hashes).length : 0 };
}, { admin: true });

route('POST', '/api/2fa/setup', (ctx) => {
  if (totpOn(ctx.user.id)) throw bad('Two-step sign-in is already on.');
  const secret = totp.newSecret();
  db.prepare('INSERT INTO user_totp (user_id, secret) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, enabled_at = NULL, last_counter = 0, backup_hashes = \'[]\'')
    .run(ctx.user.id, secret);
  return { secret, url: totp.otpauthUrl(secret, ctx.user.username, getSettings().pharmacy_name || 'PharmaCare Record') };
}, { admin: true });

route('POST', '/api/2fa/enable', (ctx) => {
  const t2 = db.prepare('SELECT * FROM user_totp WHERE user_id = ?').get(ctx.user.id);
  if (!t2) throw bad('Start the set-up first.');
  if (t2.enabled_at) throw bad('Two-step sign-in is already on.');
  const step = totp.verify(t2.secret, ctx.body.code);
  if (step === null) throw bad(codeError(t2.secret, ctx.body.code, false));
  const codes = totp.newBackupCodes();
  return tx(() => {
    db.prepare('UPDATE user_totp SET enabled_at = ?, last_counter = ?, backup_hashes = ? WHERE user_id = ?')
      .run(now(), step, JSON.stringify(codes.map((c) => sha(totp.normBackup(c)))), ctx.user.id);
    audit(ctx.user, 'user.2fa_on', 'user', ctx.user.id, {});
    return { recovery_codes: codes };
  });
}, { admin: true });

route('POST', '/api/2fa/disable', (ctx) => {
  const u = ctx.user;
  const given = Buffer.from(hashPassword(String(ctx.body.password || ''), u.salt), 'hex');
  if (!crypto.timingSafeEqual(given, Buffer.from(u.pass_hash, 'hex'))) throw bad('Wrong password.');
  return tx(() => {
    db.prepare('DELETE FROM user_totp WHERE user_id = ?').run(u.id);
    audit(u, 'user.2fa_off', 'user', u.id, {});
    return { ok: true };
  });
}, { admin: true });

route('POST', '/api/users/:id/reset-2fa', (ctx) => {
  const id = Number(ctx.params.id);
  if (id === ctx.user.id) throw bad('Turn your own two-step sign-in off in your settings.');
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw new HttpError(404, 'User not found.');
  return tx(() => {
    db.prepare('DELETE FROM user_totp WHERE user_id = ?').run(id);
    audit(ctx.user, 'user.2fa_reset', 'user', id, {});
    return { ok: true };
  });
}, { admin: true });

route('POST', '/api/logout', (ctx) => {
  const token = parseCookies(ctx.req).sid;
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  ctx.res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  return { ok: true };
}, { open: true });

// --- patients
route('GET', '/api/patients', (ctx) => {
  const q = `%${ctx.query.get('q') || ''}%`;
  return db.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM encounters e WHERE e.patient_id = p.id) AS visits
     FROM patients p WHERE p.full_name LIKE ? OR p.phone LIKE ? OR p.insurance_no LIKE ?
     ORDER BY p.full_name LIMIT 100`
  ).all(q, q, q);
});

route('POST', '/api/patients', (ctx) => {
  const p = cleanPatient(ctx.body);
  return tx(() => {
    const info = db.prepare(
      'INSERT INTO patients (full_name,dob,sex,phone,address,allergies,conditions,insurer,insurance_no,created_at,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    ).run(p.full_name, p.dob, p.sex, p.phone, p.address, p.allergies, p.conditions, p.insurer, p.insurance_no, now(), ctx.user.id);
    const id = Number(info.lastInsertRowid);
    audit(ctx.user, 'patient.create', 'patient', id, p);
    return { id, ...p };
  });
});

route('GET', '/api/patients/:id', (ctx) => {
  const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(Number(ctx.params.id));
  if (!p) throw new HttpError(404, 'Patient not found.');
  audit(ctx.user, 'patient.view', 'patient', p.id, {});
  return { ...p, encounters: listEncounters(new URLSearchParams({ patient: String(p.id) })) };
});

const ACCESS_ACTIONS = ['patient.view', 'record.view', 'record.patient_copy', 'evidence.prepare', 'patient.create', 'patient.update', 'record.create', 'addendum.create', 'attachment.create'];
/** Who opened or changed this patient's file and records, newest first. */
route('GET', '/api/patients/:id/access-log', (ctx) => {
  const id = Number(ctx.params.id);
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(id)) throw new HttpError(404, 'Patient not found.');
  const marks = ACCESS_ACTIONS.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT a.at, a.username, u.full_name, a.action, a.entity, e.ref FROM audit_log a
     LEFT JOIN users u ON u.id = a.user_id LEFT JOIN encounters e ON a.entity = 'encounter' AND e.id = a.entity_id
     WHERE a.action IN (${marks}) AND ((a.entity = 'patient' AND a.entity_id = ?) OR (a.entity = 'encounter' AND e.patient_id = ?))
     ORDER BY a.id DESC LIMIT 1000`
  ).all(...ACCESS_ACTIONS, id, id);
  audit(ctx.user, 'patient.access_log', 'patient', id, { rows: rows.length });
  return rows;
}, { admin: true });

route('PUT', '/api/patients/:id', (ctx) => {
  const id = Number(ctx.params.id);
  const before = db.prepare('SELECT * FROM patients WHERE id = ?').get(id);
  if (!before) throw new HttpError(404, 'Patient not found.');
  const p = cleanPatient(ctx.body);
  return tx(() => {
    db.prepare('UPDATE patients SET full_name=?,dob=?,sex=?,phone=?,address=?,allergies=?,conditions=?,insurer=?,insurance_no=? WHERE id=?')
      .run(p.full_name, p.dob, p.sex, p.phone, p.address, p.allergies, p.conditions, p.insurer, p.insurance_no, id);
    const changed = {};
    for (const k of Object.keys(p)) if (p[k] !== before[k]) changed[k] = { from: before[k], to: p[k] };
    audit(ctx.user, 'patient.update', 'patient', id, changed);
    return { id, ...p };
  });
});

// --- consultation templates
route('GET', '/api/templates', () => TEMPLATES.map((t) => ({ ...t, review: templateReview(t) })));

// --- allergy warning list (a draft until a pharmacist approves it, like the templates)

const allergyListReview = () => templateReview(safety.ALLERGY_LIST);

route('GET', '/api/allergy-groups', () => ({ ...safety.ALLERGY_LIST, groups: safety.ALLERGY_GROUPS, review: allergyListReview() }));

route('POST', '/api/allergy-groups/review', (ctx) => {
  const t = safety.ALLERGY_LIST;
  if (!canReviewTemplates(ctx.user)) throw new HttpError(403, 'Only a pharmacist with a registration number on their account can approve the allergy list.');
  if (ctx.body.hash !== t.hash) throw new HttpError(409, 'The allergy list has changed since you opened it. Reload the page and check it again.');
  if (allergyListReview()) throw bad('This version of the allergy list is already approved.');
  return tx(() => {
    db.prepare('INSERT INTO template_reviews (template_id,content_hash,user_id,reviewer,reviewed_at) VALUES (?,?,?,?,?)')
      .run(t.id, t.hash, ctx.user.id, `${ctx.user.full_name} (${ctx.user.licence_no})`, now());
    audit(ctx.user, 'template.review', 'template', null, { template_id: t.id, name: t.name, content_hash: t.hash });
    return { ok: true };
  });
});

/** Preview the allergy warnings for a record being written (the server checks again on save). */
route('POST', '/api/allergy-check', (ctx) => {
  const p = db.prepare('SELECT allergies FROM patients WHERE id = ?').get(Number(ctx.body.patient_id));
  const meds = (Array.isArray(ctx.body.medicines) ? ctx.body.medicines : []).slice(0, 40).map((m) => ({ name: str(m && m.name, 200) }));
  return { alerts: safety.allergyAlerts([p ? p.allergies : '', str(ctx.body.allergy_check)], meds), list: allergyListReview() ? 'approved' : 'draft' };
});

// --- follow-ups

route('GET', '/api/followups', () => {
  const until = new Date(Date.now() + 7 * 864e5).toLocaleDateString('en-CA');
  return db.prepare(
    `SELECT e.id, e.ref, e.type, p.full_name AS patient_name, p.phone,
            json_extract(e.content, '$.data.follow_up_date') AS due, json_extract(e.content, '$.data.follow_up') AS plan
     FROM encounters e JOIN patients p ON p.id = e.patient_id LEFT JOIN followups_done f ON f.encounter_id = e.id
     WHERE f.encounter_id IS NULL AND COALESCE(json_extract(e.content, '$.data.follow_up_date'), '') != ''
       AND json_extract(e.content, '$.data.follow_up_date') <= ?
     ORDER BY due, e.id LIMIT 100`
  ).all(until);
});

route('POST', '/api/encounters/:id/followup-done', (ctx) => {
  const id = Number(ctx.params.id);
  const e = db.prepare('SELECT content FROM encounters WHERE id = ?').get(id);
  if (!e) throw new HttpError(404, 'Record not found.');
  if (!JSON.parse(e.content).data.follow_up_date) throw bad('This record has no follow-up date.');
  if (db.prepare('SELECT 1 FROM followups_done WHERE encounter_id = ?').get(id)) throw bad('This follow-up is already done.');
  const note = str(ctx.body.note, 2000);
  if (!note) throw bad('Say briefly how the follow-up went.');
  return tx(() => {
    const text = 'Follow-up done: ' + note;
    const info = db.prepare('INSERT INTO addenda (encounter_id,user_id,author,created_at,text) VALUES (?,?,?,?,?)').run(id, ctx.user.id, authorOf(ctx.user), now(), text);
    const addendumId = Number(info.lastInsertRowid);
    audit(ctx.user, 'addendum.create', 'encounter', id, { addendum_id: addendumId, text_hash: sha(text) });
    db.prepare('INSERT INTO followups_done (encounter_id,addendum_id,user_id,done_at) VALUES (?,?,?,?)').run(id, addendumId, ctx.user.id, now());
    audit(ctx.user, 'followup.done', 'encounter', id, { addendum_id: addendumId });
    return { ok: true };
  });
});

route('POST', '/api/templates/:tid/review', (ctx) => {
  const t = TEMPLATES.find((x) => x.id === ctx.params.tid);
  if (!t) throw new HttpError(404, 'Template not found.');
  if (!canReviewTemplates(ctx.user)) {
    throw new HttpError(403, 'Only a pharmacist with a registration number on their account can approve templates.');
  }
  if (ctx.body.hash !== t.hash) throw new HttpError(409, 'This template has changed since you opened it. Reload the page and check it again.');
  if (templateReview(t)) throw bad('This version of the template is already approved.');
  return tx(() => {
    const reviewer = `${ctx.user.full_name} (${ctx.user.licence_no})`;
    db.prepare('INSERT INTO template_reviews (template_id,content_hash,user_id,reviewer,reviewed_at) VALUES (?,?,?,?,?)')
      .run(t.id, t.hash, ctx.user.id, reviewer, now());
    audit(ctx.user, 'template.review', 'template', null, { template_id: t.id, name: t.name, content_hash: t.hash });
    return { ok: true };
  });
});

// --- consultation records
route('GET', '/api/encounters', (ctx) => listEncounters(ctx.query));
route('POST', '/api/encounters', (ctx) => createEncounter(ctx.user, ctx.body));

route('GET', '/api/encounters/:id', (ctx) => {
  const d = encounterDetail(Number(ctx.params.id));
  const purpose = ctx.query.get('for') === 'patient-copy' ? 'record.patient_copy' : 'record.view';
  audit(ctx.user, purpose, 'encounter', d.id, {});
  return d;
});

route('GET', '/api/encounters/:id/stored', (ctx) => {
  const e = db.prepare('SELECT ref, content FROM encounters WHERE id = ?').get(Number(ctx.params.id));
  if (!e) throw new HttpError(404, 'Record not found.');
  ctx.res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${e.ref}.txt"` });
  ctx.res.end(e.content);
});

/** Everything needed to prove one record in court, gathered at one moment. */
route('GET', '/api/encounters/:id/evidence', (ctx) => {
  const id = Number(ctx.params.id);
  const detail = encounterDetail(id);
  const e = db.prepare('SELECT content FROM encounters WHERE id = ?').get(id);
  const entries = db.prepare("SELECT id, at, username, action, detail, prev_hash, hash FROM audit_log WHERE entity = 'encounter' AND entity_id = ? AND action NOT IN ('record.view', 'record.patient_copy', 'evidence.prepare') ORDER BY id").all(id);
  const sealEntry = detail.timestamp ? db.prepare('SELECT id, at, hash FROM audit_log WHERE id = ?').get(detail.timestamp.audit_id) : null;
  const check = verifyIntegrity();
  audit(ctx.user, 'evidence.prepare', 'encounter', id, { ref: detail.content.ref, integrity_ok: check.ok });
  return {
    ...detail,
    stored: e.content,
    audit_entries: entries,
    seal_entry: sealEntry,
    integrity: { ok: check.ok, problems: check.problems, records: check.records, audit_entries: check.audit_entries, seal: check.seal, checked_at: check.checked_at },
    prepared_by: authorOf(ctx.user),
    prepared_at: now(),
  };
});

function encounterDetail(id) {
  const e = db.prepare('SELECT * FROM encounters WHERE id = ?').get(id);
  if (!e) throw new HttpError(404, 'Record not found.');
  return {
    id: e.id,
    content: JSON.parse(e.content),
    content_hash: e.content_hash,
    intact: sha(e.content) === e.content_hash,
    addenda: db.prepare('SELECT id, author, created_at, text FROM addenda WHERE encounter_id = ? ORDER BY id').all(id),
    claim: db.prepare('SELECT status, amount_paid, note, updated_at FROM claims WHERE encounter_id = ?').get(id),
    sms: db.prepare(`SELECT ${SMS_COLUMNS} FROM sms_messages WHERE encounter_id = ? ORDER BY id`).all(id),
    audit: db.prepare("SELECT at, username, action, detail FROM audit_log WHERE entity = 'encounter' AND entity_id = ? ORDER BY id").all(id),
    timestamp: recordTimestamp(id),
    followup_done: db.prepare('SELECT done_at, addendum_id FROM followups_done WHERE encounter_id = ?').get(id) || null,
    attachments: db.prepare(`SELECT ${ATTACHMENT_COLUMNS} FROM attachments WHERE encounter_id = ? ORDER BY id`).all(id),
  };
}

route('POST', '/api/encounters/:id/addenda', (ctx) => {
  const id = Number(ctx.params.id);
  if (!db.prepare('SELECT id FROM encounters WHERE id = ?').get(id)) throw new HttpError(404, 'Record not found.');
  const text = str(ctx.body.text, 4000);
  if (!text) throw bad('Write the addendum first.');
  return tx(() => {
    const author = `${ctx.user.full_name}${ctx.user.licence_no ? ' (' + ctx.user.licence_no + ')' : ''}`;
    const info = db.prepare('INSERT INTO addenda (encounter_id,user_id,author,created_at,text) VALUES (?,?,?,?,?)').run(id, ctx.user.id, author, now(), text);
    audit(ctx.user, 'addendum.create', 'encounter', id, { addendum_id: Number(info.lastInsertRowid), text_hash: sha(text) });
    return { ok: true };
  });
});

route('POST', '/api/encounters/:id/attachments', (ctx) => {
  const id = Number(ctx.params.id);
  if (!db.prepare('SELECT id FROM encounters WHERE id = ?').get(id)) throw new HttpError(404, 'Record not found.');
  let buf;
  try { buf = files.decodeBase64(ctx.body.data, files.MAX_FILE_BYTES); } catch (e) { throw bad(e.message); }
  const mime = files.detectType(buf);
  if (!mime) throw bad('Only photos (JPEG, PNG, WebP) and PDF files can be attached.');
  const filename = files.safeName(ctx.body.filename, mime);
  const note = str(ctx.body.note, 300);
  const attId = tx(() => addAttachment(ctx.user, id, { kind: 'file', filename, mime, buf, note }));
  return { id: attId, filename, mime, size: buf.length };
}, { maxBody: 8e6 });

route('GET', '/api/attachments/:id', (ctx) => {
  const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(Number(ctx.params.id));
  if (!a) throw new HttpError(404, 'Attachment not found.');
  ctx.res.writeHead(200, {
    'Content-Type': a.mime,
    'Content-Disposition': `${ctx.query.get('download') ? 'attachment' : 'inline'}; filename="${a.filename.replace(/"/g, '')}"`,
    'Cache-Control': 'private, max-age=3600',
  });
  ctx.res.end(Buffer.from(a.data));
});

route('PUT', '/api/encounters/:id/claim', (ctx) => {
  const id = Number(ctx.params.id);
  const before = db.prepare('SELECT * FROM claims WHERE encounter_id = ?').get(id);
  if (!before) throw new HttpError(404, 'Record not found.');
  const status = str(ctx.body.status, 30);
  if (!CLAIM_STATUSES.includes(status)) throw bad('Unknown claim status.');
  const paid = ctx.body.amount_paid === undefined ? before.amount_paid : num(ctx.body.amount_paid);
  const note = ctx.body.note === undefined ? before.note : str(ctx.body.note, 500);
  if (status === 'Rejected' && before.status !== 'Rejected' && !str(ctx.body.note, 500)) throw bad('Write the reason the claim was rejected.');
  return tx(() => {
    db.prepare('UPDATE claims SET status=?, amount_paid=?, note=?, updated_at=?, updated_by=? WHERE encounter_id=?')
      .run(status, paid, note, now(), ctx.user.id, id);
    audit(ctx.user, 'claim.update', 'encounter', id, { status, amount_paid: paid, note, previous_status: before.status });
    return { ok: true };
  });
});

route('GET', '/api/sms', () => db.prepare(
  `SELECT s.id, s.encounter_id, e.ref, s.to_phone, s.status, s.error, s.attempts, s.created_at, s.sent_at
   FROM sms_messages s JOIN encounters e ON e.id = s.encounter_id ORDER BY s.id DESC LIMIT 30`
).all());

route('POST', '/api/sms/:id/retry', (ctx) => {
  const id = Number(ctx.params.id);
  const m = db.prepare('SELECT * FROM sms_messages WHERE id = ?').get(id);
  if (!m) throw new HttpError(404, 'Message not found.');
  if (m.status !== 'failed') throw bad('Only a failed message can be retried.');
  tx(() => {
    db.prepare("UPDATE sms_messages SET status='queued', attempts=0, error='', updated_at=? WHERE id=?").run(now(), id);
    audit(ctx.user, 'sms.retry', 'encounter', m.encounter_id, { sms_id: id });
  });
  setImmediate(processSmsQueue);
  return { ok: true };
});

route('GET', '/api/stats', () => {
  const d = new Date();
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  return {
    today: db.prepare('SELECT COUNT(*) AS c FROM encounters WHERE encounter_at >= ?').get(dayStart).c,
    month: db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(total),0) AS value FROM encounters WHERE encounter_at >= ?').get(monthStart),
    all: db.prepare('SELECT COUNT(*) AS c FROM encounters').get().c,
    byType: db.prepare('SELECT type, COUNT(*) AS c FROM encounters WHERE encounter_at >= ? GROUP BY type ORDER BY c DESC').all(monthStart),
    outstanding: db.prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(e.total - c.amount_paid),0) AS value FROM encounters e JOIN claims c ON c.encounter_id = e.id
       WHERE e.payer IN ('Insurance','Company scheme') AND c.status IN ('Not submitted','Submitted','Part paid')`
    ).get(),
    referrals: db.prepare(`SELECT COUNT(*) AS c FROM encounters WHERE encounter_at >= ? AND content LIKE '%"referred":true%'`).get(monthStart).c,
  };
});

route('GET', '/api/export/claims.csv', (ctx) => {
  const rows = listEncounters(ctx.query, 100000);
  const head = ['Reference', 'Date', 'Patient', 'Insurer', 'Insurance / member no.', 'Type', 'Complaint / problem', 'Assessment',
    'Medicines supplied', 'Consultation fee', 'Medicines cost', 'Total', 'Payer', 'Claim status', 'Amount paid', 'Recorded by', 'Licence no.'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([r.ref, r.encounter_at, r.patient_name, r.insurer, r.insurance_no, r.type, r.summary, r.assessment, r.medicines,
      r.fee_consult, r.fee_medicines, r.total, r.payer, r.claim_status, r.amount_paid, r.pharmacist, r.licence_no].map(csvCell).join(','));
  }
  audit(ctx.user, 'export.claims', '', null, { rows: rows.length, filters: ctx.query.toString() });
  ctx.res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="claims-${now().slice(0, 10)}.csv"`,
  });
  ctx.res.end('﻿' + lines.join('\r\n'));
});

// --- payers and their claim files

const payerRow = (r) => r && ({ id: r.id, name: r.name, kind: r.kind, aliases: JSON.parse(r.aliases), layout: JSON.parse(r.layout), active: !!r.active });
const getPayer = (id) => {
  const p = payerRow(db.prepare('SELECT * FROM payers WHERE id = ?').get(id));
  if (!p) throw new HttpError(404, 'Insurer or scheme not found.');
  return p;
};

function payerInput(b, existing) {
  const name = str(b.name ?? existing?.name, 120);
  if (!name) throw bad('Type the insurer or scheme name.');
  const kind = b.kind ?? existing?.kind ?? 'insurer';
  if (!claimsLib.KINDS.includes(kind)) throw bad('Choose whether this is an insurer or a company scheme.');
  const rawAliases = b.aliases ?? existing?.aliases ?? [];
  if (!Array.isArray(rawAliases) || rawAliases.length > 20) throw bad('Up to 20 other spellings are allowed.');
  const aliases = [...new Set(rawAliases.map((a) => str(a, 120)).filter(Boolean))];
  let layout;
  try { layout = claimsLib.validateLayout(b.layout ?? existing?.layout ?? claimsLib.defaultLayout(kind)); } catch (e) { throw bad(e.message); }
  const active = b.active === undefined ? (existing ? existing.active : true) : b.active === true;
  // A record must never belong to two payers, or it could be claimed twice.
  const mine = new Set([name, ...aliases].map(claimsLib.normName));
  for (const other of db.prepare('SELECT * FROM payers WHERE id != ?').all(existing ? existing.id : 0).map(payerRow)) {
    const clash = [other.name, ...other.aliases].find((n) => mine.has(claimsLib.normName(n)));
    if (clash) throw bad(`"${clash}" already belongs to ${other.name}. Each name or spelling can belong to only one insurer or scheme.`);
  }
  return { name, kind, aliases, layout, active };
}

route('GET', '/api/payers', () => ({
  payers: db.prepare('SELECT * FROM payers ORDER BY name').all().map(payerRow),
  fields: Object.entries(claimsLib.CLAIM_FIELDS).map(([key, x]) => ({ key, label: x.label, heading: x.heading, clinical: !!x.clinical })),
  dateFormats: claimsLib.DATE_FORMATS,
  defaults: Object.fromEntries(claimsLib.KINDS.map((k) => [k, claimsLib.defaultLayout(k)])),
}));

route('POST', '/api/payers', (ctx) => {
  const p = payerInput(ctx.body, null);
  return tx(() => {
    const t = now();
    const info = db.prepare('INSERT INTO payers (name,kind,aliases,layout,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(p.name, p.kind, JSON.stringify(p.aliases), JSON.stringify(p.layout), p.active ? 1 : 0, t, t);
    const id = Number(info.lastInsertRowid);
    audit(ctx.user, 'payer.create', 'payer', id, p);
    return getPayer(id);
  });
}, { admin: true });

route('PUT', '/api/payers/:id', (ctx) => {
  const before = getPayer(Number(ctx.params.id));
  const p = payerInput(ctx.body, before);
  return tx(() => {
    db.prepare('UPDATE payers SET name=?, kind=?, aliases=?, layout=?, active=?, updated_at=? WHERE id=?')
      .run(p.name, p.kind, JSON.stringify(p.aliases), JSON.stringify(p.layout), p.active ? 1 : 0, now(), before.id);
    audit(ctx.user, 'payer.update', 'payer', before.id, p);
    return getPayer(before.id);
  });
}, { admin: true });

/** The locked records that belong in this payer's claim, oldest first, with their claim status. */
function payerRecords(payer, query) {
  const q = new URLSearchParams();
  for (const k of ['from', 'to', 'claim']) if (query.get(k)) q.set(k, query.get(k));
  for (const k of ['from', 'to']) if (q.get(k) && !/^\d{4}-\d{2}-\d{2}$/.test(q.get(k))) throw bad('Dates must look like 2026-12-31.');
  if (q.get('claim') && !CLAIM_STATUSES.includes(q.get('claim'))) throw bad('Unknown claim status.');
  const f = encounterFilters(q);
  const where = (f.sql ? f.sql + ' AND ' : 'WHERE ') + `e.payer IN (${CLAIM_PAYERS.map(() => '?').join(',')})`;
  return db.prepare(
    `SELECT e.id, e.content, c.status AS claim_status FROM encounters e
     JOIN patients p ON p.id = e.patient_id LEFT JOIN claims c ON c.encounter_id = e.id
     ${where} ORDER BY e.encounter_at, e.id`
  ).all(...f.args, ...CLAIM_PAYERS)
    .map((r) => ({ id: r.id, claim_status: r.claim_status, content: JSON.parse(r.content) }))
    .filter((r) => claimsLib.matchesPayer(payer, r.content.data.insurer));
}

function payerClaim(ctx, format) {
  const payer = getPayer(Number(ctx.params.id));
  const recs = payerRecords(payer, ctx.query);
  const claim = claimsLib.buildClaim(payer, recs.map((r) => r.content), { timeZone: process.env.TZ || undefined, settings: getSettings() });
  const filters = Object.fromEntries(['from', 'to', 'claim'].map((k) => [k, ctx.query.get(k) || '']));
  audit(ctx.user, 'export.payer_claims', 'payer', payer.id, { format, rows: recs.length, total: claim.total, filters });
  return { payer, recs, claim, filters };
}

route('GET', '/api/payers/:id/claims', (ctx) => {
  const { payer, recs, claim, filters } = payerClaim(ctx, 'sheet');
  return { payer: { id: payer.id, name: payer.name, kind: payer.kind }, filters, ...claim, count: recs.length, ids: recs.map((r) => r.id), generated_at: now() };
});

route('GET', '/api/payers/:id/claims.csv', (ctx) => {
  const { payer, claim } = payerClaim(ctx, 'csv');
  const slug = claimsLib.normName(payer.name).replace(/ /g, '-').slice(0, 40) || 'payer';
  ctx.res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="claim-${slug}-${now().slice(0, 10)}.csv"`,
  });
  ctx.res.end(claimsLib.toCsv(claim.headings, claim.rows));
});

route('POST', '/api/payers/:id/mark-submitted', (ctx) => {
  const payer = getPayer(Number(ctx.params.id));
  const q = new URLSearchParams();
  for (const k of ['from', 'to']) if (ctx.body[k]) q.set(k, str(ctx.body[k], 10));
  q.set('claim', 'Not submitted'); // only ever moves "Not submitted" to "Submitted"
  const recs = payerRecords(payer, q);
  tx(() => {
    for (const r of recs) {
      db.prepare("UPDATE claims SET status='Submitted', updated_at=?, updated_by=? WHERE encounter_id=?").run(now(), ctx.user.id, r.id);
      audit(ctx.user, 'claim.update', 'encounter', r.id, { status: 'Submitted', previous_status: r.claim_status, payer: payer.name, batch: true });
    }
  });
  return { updated: recs.length };
});

// --- outside timestamps of the daily seal

const TSA_URLS = process.env.TSA_URLS === 'off' ? [] : (process.env.TSA_URLS ? process.env.TSA_URLS.split(',').map((u) => u.trim()).filter(Boolean) : tsa.DEFAULT_TSA_URLS);
const sealState = { lastTry: '', lastError: '' };
const localDay = (iso) => new Date(iso).toLocaleDateString('en-CA');
const sealRow = (r) => r && { id: r.id, audit_id: r.audit_id, seal: r.seal, tsa: r.tsa, gen_time: r.gen_time, created_at: r.created_at };

/** Timestamp the current seal, at most once a day and only if something new was recorded. */
async function stampSeal(force = false) {
  if (!TSA_URLS.length) return { skipped: 'Outside timestamps are turned off.' };
  const head = db.prepare('SELECT id, hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
  if (!head) return { skipped: 'Nothing recorded yet.' };
  const last = db.prepare('SELECT * FROM seals ORDER BY id DESC LIMIT 1').get();
  if (last && db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE id > ? AND action != 'seal.timestamp'").get(last.audit_id).c === 0) {
    return { skipped: 'Nothing new since the last timestamp.' };
  }
  if (!force && last && localDay(last.created_at) === localDay(now())) return { skipped: 'Already timestamped today.' };
  sealState.lastTry = now();
  const errors = [];
  for (const url of TSA_URLS) {
    try {
      const r = await tsa.requestTimestamp(url, head.hash);
      const host = new URL(url).host;
      const id = tx(() => {
        const info = db.prepare('INSERT INTO seals (audit_id, seal, tsa, gen_time, token, created_at) VALUES (?,?,?,?,?,?)')
          .run(head.id, head.hash, host, r.genTime, r.token, now());
        audit(null, 'seal.timestamp', 'seal', Number(info.lastInsertRowid), { audit_id: head.id, seal: head.hash, tsa: host, gen_time: r.genTime });
        return Number(info.lastInsertRowid);
      });
      sealState.lastError = '';
      return { stamped: sealRow(db.prepare('SELECT * FROM seals WHERE id = ?').get(id)) };
    } catch (e) {
      errors.push(e.name === 'TimeoutError' ? `${url} did not answer in time.` : e.message);
    }
  }
  sealState.lastError = errors.join(' ');
  throw new HttpError(502, 'Could not reach a timestamp service. ' + sealState.lastError);
}

/** The first outside timestamp that covers this record, if any. */
function recordTimestamp(encounterId) {
  const created = db.prepare("SELECT id FROM audit_log WHERE action = 'record.create' AND entity_id = ? ORDER BY id LIMIT 1").get(encounterId);
  return created ? sealRow(db.prepare('SELECT * FROM seals WHERE audit_id >= ? ORDER BY id LIMIT 1').get(created.id)) || null : null;
}

route('GET', '/api/seals', () => ({
  enabled: TSA_URLS.length > 0,
  services: TSA_URLS.map((u) => new URL(u).host),
  last: sealRow(db.prepare('SELECT * FROM seals ORDER BY id DESC LIMIT 1').get()) || null,
  count: db.prepare('SELECT COUNT(*) AS c FROM seals').get().c,
  ...sealState,
}));

route('POST', '/api/seals/now', async () => stampSeal(true), { admin: true });

route('GET', '/api/seals/:id/receipt', (ctx) => {
  const t = db.prepare('SELECT id, token FROM seals WHERE id = ?').get(Number(ctx.params.id));
  if (!t) throw new HttpError(404, 'Timestamp receipt not found.');
  ctx.res.writeHead(200, { 'Content-Type': 'application/timestamp-reply', 'Content-Disposition': `attachment; filename="timestamp-${t.id}.tsr"` });
  ctx.res.end(Buffer.from(t.token));
});

// --- money reports

const localYmd = (iso) => new Date(iso).toLocaleDateString('en-CA');
/** The payer a claimed record belongs to: a set-up payer's name, else the insurer as typed. */
function payerNamer() {
  const payers = db.prepare('SELECT * FROM payers').all().map(payerRow);
  return (insurer) => (payers.find((p) => claimsLib.matchesPayer(p, insurer)) || {}).name || String(insurer || '').trim() || '(no insurer named)';
}

function claimRows(whereSql = '', args = []) {
  const nameOf = payerNamer();
  return db.prepare(
    `SELECT e.id, e.encounter_at, e.total, e.payer, e.type, e.content, c.status, c.amount_paid
     FROM encounters e LEFT JOIN claims c ON c.encounter_id = e.id ${whereSql}`
  ).all(...args).map((r) => {
    const content = JSON.parse(r.content);
    return {
      id: r.id, service_day: localYmd(r.encounter_at), total: r.total, amount_paid: r.amount_paid || 0, status: r.status, claim_status: r.status,
      payer: r.payer, type: r.type, payer_name: CLAIM_PAYERS.includes(r.payer) ? nameOf(content.data.insurer) : r.payer,
      pharmacist: content.recorded_by.full_name, referred: !!content.data.referred,
    };
  });
}
const ageingNow = () => reports.ageing(claimRows(`WHERE e.payer IN ('Insurance','Company scheme')`), localYmd(now()));

route('GET', '/api/reports/ageing', () => ageingNow());

route('GET', '/api/reports/monthly', (ctx) => {
  const month = ctx.query.get('month') || localYmd(now()).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad('Choose a month.');
  const [y, m] = month.split('-').map(Number);
  const from = new Date(y, m - 1, 1).toISOString();
  const to = new Date(y, m, 1).toISOString();
  const rows = claimRows('WHERE e.encounter_at >= ? AND e.encounter_at < ?', [from, to]);
  audit(ctx.user, 'report.monthly', '', null, { month });
  return { month, ...reports.monthly(rows, ageingNow().total.owed), generated_at: now() };
}, { admin: true });

// --- administration
route('GET', '/api/verify', () => verifyIntegrity());

route('PUT', '/api/settings', (ctx) => {
  if (ctx.body.pharmacy_name !== undefined && !str(ctx.body.pharmacy_name)) throw bad('Pharmacy name is required.');
  if (ctx.body.sms_country_code !== undefined && !/^\d{1,4}$/.test(str(ctx.body.sms_country_code).replace(/^\+/, ''))) {
    throw bad('The country calling code should be 1 to 4 digits, e.g. 233.');
  }
  if (ctx.body.sms_country_code !== undefined) ctx.body.sms_country_code = str(ctx.body.sms_country_code).replace(/^\+/, '');
  if (ctx.body.backup_dir !== undefined) {
    ctx.body.backup_dir = str(ctx.body.backup_dir, 500);
    const problem = ctx.body.backup_dir && backup.folderProblem(ctx.body.backup_dir);
    if (problem) throw bad(problem);
  }
  if (ctx.body.idle_minutes !== undefined) {
    const m = Number(ctx.body.idle_minutes);
    if (!Number.isInteger(m) || m < 5 || m > 240) throw bad('Sign out after: choose between 5 and 240 minutes.');
    ctx.body.idle_minutes = String(m);
  }
  if (ctx.body.service_fees !== undefined) {
    try { ctx.body.service_fees = JSON.stringify(reports.cleanFees(ctx.body.service_fees, TYPES)); } catch (e) { throw bad(e.message); }
  }
  tx(() => {
    saveSettings(ctx.body);
    audit(ctx.user, 'settings.update', '', null, getSettings());
  });
  return getSettings();
}, { admin: true });

route('GET', '/api/users', () => db.prepare('SELECT * FROM users ORDER BY full_name').all().map(publicUser), { admin: true });

route('POST', '/api/users', (ctx) => {
  const b = ctx.body;
  const username = str(b.username, 60);
  const fullName = str(b.full_name, 200);
  const role = ROLES.includes(b.role) ? b.role : 'pharmacist';
  if (!username || !fullName) throw bad('Name and username are required.');
  checkPassword(b.password);
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) throw bad('That username is already taken.');
  return tx(() => {
    const salt = crypto.randomBytes(16).toString('hex');
    const info = db.prepare('INSERT INTO users (username,full_name,role,licence_no,pass_hash,salt,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(username, fullName, role, str(b.licence_no, 100), hashPassword(b.password, salt), salt, now());
    const id = Number(info.lastInsertRowid);
    audit(ctx.user, 'user.create', 'user', id, { username, full_name: fullName, role });
    return { id };
  });
}, { admin: true });

route('PUT', '/api/users/:id', (ctx) => {
  const id = Number(ctx.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) throw new HttpError(404, 'User not found.');
  const b = ctx.body;
  return tx(() => {
    const change = {};
    if (b.active !== undefined) {
      if (id === ctx.user.id && !b.active) throw bad('You cannot deactivate your own account.');
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, id);
      if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      change.active = !!b.active;
    }
    if (b.password !== undefined) {
      checkPassword(b.password);
      const salt = crypto.randomBytes(16).toString('hex');
      db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').run(hashPassword(b.password, salt), salt, id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND ? <> ?').run(id, id, ctx.user.id);
      change.password_reset = true;
    }
    audit(ctx.user, 'user.update', 'user', id, { username: u.username, ...change });
    return { ok: true };
  });
}, { admin: true });

route('POST', '/api/me/password', (ctx) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
  if (hashPassword(String(ctx.body.current || ''), u.salt) !== u.pass_hash) throw bad('Current password is wrong.');
  checkPassword(ctx.body.password);
  const salt = crypto.randomBytes(16).toString('hex');
  tx(() => {
    db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').run(hashPassword(ctx.body.password, salt), salt, u.id);
    audit(ctx.user, 'user.password_change', 'user', u.id, {});
  });
  return { ok: true };
});

route('GET', '/api/backup', (ctx) => {
  const file = path.join(DATA_DIR, `backup-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  audit(ctx.user, 'backup.download', '', null, {});
  const buf = fs.readFileSync(file);
  fs.unlinkSync(file);
  ctx.res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="pharmacy-backup-${now().slice(0, 10)}.db"`,
  });
  ctx.res.end(buf);
}, { admin: true });

// ---------------------------------------------------------------- server

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

function readBody(req, max = 1e6) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new HttpError(413, 'Request too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch { reject(bad('Invalid request.')); }
    });
    req.on('error', reject);
  });
}

function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const a = r.pattern.split('/');
    const b = pathname.split('/');
    if (a.length !== b.length) continue;
    const params = {};
    const ok = a.every((seg, i) => {
      if (!seg.startsWith(':')) return seg === b[i];
      params[seg.slice(1)] = b[i];
      return seg === ':id' ? /^\d+$/.test(b[i]) : /^[a-z0-9-]{1,64}$/.test(b[i]);
    });
    if (ok) return { r, params };
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (COOKIE_SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url.pathname);
  }
  try {
    const m = matchRoute(req.method, url.pathname);
    if (!m) throw new HttpError(404, 'Not found.');
    if (req.method !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON.');
    const user = currentUser(req);
    if (!m.r.open && !user) throw new HttpError(401, 'Please sign in.');
    if (m.r.admin && user.role !== 'admin') throw new HttpError(403, 'Only an administrator can do that.');
    const body = req.method === 'GET' ? {} : await readBody(req, m.r.maxBody);
    const out = await m.r.handler({ req, res, user, body, query: url.searchParams, params: m.params });
    if (!res.writableEnded && !res.headersSent) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out ?? null));
    }
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong on the server.' : e.message }));
  }
});

// --- daily backups to a folder (usually a USB drive)

/** The backup folder: BACKUP_DIR (for hosted set-ups) or the one chosen in Settings. */
const backupDir = () => process.env.BACKUP_DIR || getSettings().backup_dir || '';

function runBackup(user, force) {
  const dir = backupDir();
  if (!dir) throw bad('Choose a backup folder first.');
  const day = localDay(now());
  if (!force && db.prepare('SELECT 1 FROM backups WHERE day = ? AND ok = 1').get(day)) return null;
  try {
    const r = backup.makeBackup(db, dir, day);
    const detail = { records: r.check.records, audit_entries: r.check.audit_entries, last_seal: r.check.last_seal, removed: r.removed.length };
    db.prepare('INSERT INTO backups (at, day, file, size, ok, detail) VALUES (?,?,?,?,1,?)').run(now(), day, r.file, r.size, JSON.stringify(detail));
    audit(user || { id: null, username: 'automatic' }, 'backup.create', '', null, { file: path.basename(r.file), size: r.size, restore_test: 'passed', ...detail });
    return { ok: true, file: r.file, size: r.size, ...detail };
  } catch (e) {
    db.prepare('INSERT INTO backups (at, day, file, ok, error) VALUES (?,?,?,0,?)').run(now(), day, dir, e.message);
    throw bad(e.message);
  }
}

function backupStatus() {
  const dir = backupDir();
  const lastOk = db.prepare('SELECT at, file, size, detail FROM backups WHERE ok = 1 ORDER BY id DESC LIMIT 1').get();
  const last = db.prepare('SELECT at, ok, error FROM backups ORDER BY id DESC LIMIT 1').get();
  const stale = !lastOk || Date.now() - new Date(lastOk.at).getTime() > 48 * 3600 * 1000;
  return {
    configured: !!dir, folder: dir, from_env: !!process.env.BACKUP_DIR,
    last_ok: lastOk ? { at: lastOk.at, file: path.basename(lastOk.file), size: lastOk.size, ...JSON.parse(lastOk.detail) } : null,
    last_error: last && !last.ok ? { at: last.at, error: last.error } : null,
    stale,
  };
}

route('GET', '/api/backup-status', () => backupStatus());

route('GET', '/api/backups', () => {
  const st = backupStatus();
  let files = [];
  if (st.configured && !backup.folderProblem(st.folder)) files = backup.listBackups(st.folder);
  return { ...st, keep: backup.KEEP, files, history: db.prepare('SELECT at, file, size, ok, error FROM backups ORDER BY id DESC LIMIT 10').all() };
}, { admin: true });

route('POST', '/api/backups/now', (ctx) => runBackup(ctx.user, true), { admin: true });

function autoBackup() {
  try { if (backupDir()) runBackup(null, false); } catch { /* recorded in the backups table; the dashboard shows it */ }
}

setInterval(processSmsQueue, 2 * 60 * 1000).unref();
setTimeout(autoBackup, 30 * 1000).unref();
setInterval(autoBackup, 60 * 60 * 1000).unref();
setTimeout(() => stampSeal().catch(() => {}), 20 * 1000).unref();
setInterval(() => stampSeal().catch(() => {}), 60 * 60 * 1000).unref();
processSmsQueue();

if (process.argv[2] === '--check-backup') {
  const file = process.argv[3];
  if (!file || !fs.existsSync(file)) { console.error('Usage: node server.js --check-backup <backup file>'); process.exit(1); }
  const r = backup.testRestore(file);
  console.log(r.integrity === 'ok'
    ? `This backup opens and is not damaged. It holds ${r.records} records, ${r.patients} patients and ${r.audit_entries} audit entries. Last seal: ${r.last_seal}`
    : 'This backup is DAMAGED. Do not restore from it; use an earlier one.');
  process.exit(r.integrity === 'ok' ? 0 : 1);
}

if (process.argv[2] === '--reset-2fa') {
  const name = String(process.argv[3] || '').toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  if (!u) { console.error(`No user called "${name}". Usage: node server.js --reset-2fa <username>`); process.exit(1); }
  tx(() => {
    db.prepare('DELETE FROM user_totp WHERE user_id = ?').run(u.id);
    audit({ id: null, username: 'command line' }, 'user.2fa_reset', 'user', u.id, { from: 'command line' });
  });
  console.log(`Two-step sign-in is off for ${u.username}. They can sign in with their password and set it up again in Settings.`);
  process.exit(0);
}

// Stop cleanly when the computer or the hosting service asks (finish writes, close the database).
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close();
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
}

server.listen(PORT, HOST, () => {
  console.log(`PharmaCare Record is running:  http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Data is stored in: ${DATA_DIR}`);
  if (process.env.BACKUP_DIR) console.log(`Daily backups go to: ${process.env.BACKUP_DIR}`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(HOST) && !COOKIE_SECURE) {
    console.log('WARNING: other devices can reach this server. If it is on the internet, put it behind HTTPS and set COOKIE_SECURE=1.');
  }
});
