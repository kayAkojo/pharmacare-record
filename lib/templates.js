'use strict';
// Consultation templates: loading, checking and danger-sign answers.
// Pure functions only, so they can be tested without a database.
const fs = require('node:fs');
const crypto = require('node:crypto');

const CONSULTATION_TYPES = [
  'Minor ailment consultation',
  'Prescription intervention',
  'Medication review / counselling',
  'Health screening / monitoring',
  'Referral',
  'First aid / emergency care',
  'Suspected adverse drug reaction',
  'Other',
];
const RESULTS = ['absent', 'present', 'not_asked'];
const ID = /^[a-z0-9-]{1,64}$/;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** JSON with keys sorted, so the same content always hashes to the same value. */
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

/** Check a parsed templates file. Throws a plain-language error naming the bad template. */
function validateTemplates(raw, types = CONSULTATION_TYPES) {
  if (!raw || !Array.isArray(raw.templates)) throw new Error('the file must have a "templates" list');
  const seen = new Set();
  return raw.templates.map((t, i) => {
    const where = `template ${i + 1}${t && typeof t.id === 'string' ? ` ("${t.id}")` : ''}`;
    const fail = (msg) => { throw new Error(`${where}: ${msg}`); };
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail('is not an object');
    if (typeof t.id !== 'string' || !ID.test(t.id)) fail('id must be lowercase letters, digits and dashes');
    if (seen.has(t.id)) fail('id is used twice');
    seen.add(t.id);
    const text = (key, required) => {
      const v = t[key] ?? '';
      if (typeof v !== 'string') fail(`${key} must be text`);
      if (required && !v.trim()) fail(`${key} is required`);
      return v.trim();
    };
    const list = (key, required) => {
      const v = t[key] ?? [];
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) fail(`${key} must be a list of text`);
      if (required && !v.length) fail(`${key} needs at least one entry`);
      const out = v.map((x) => x.trim());
      if (new Set(out).size !== out.length) fail(`${key} has the same entry twice`);
      return out;
    };
    const tpl = {
      id: t.id,
      name: text('name', true),
      type: text('type', true),
      complaint_hint: text('complaint_hint'),
      history_prompts: list('history_prompts'),
      danger_signs: list('danger_signs', true),
      advice: text('advice'),
      follow_up: text('follow_up'),
    };
    if (!types.includes(tpl.type)) fail(`type "${tpl.type}" is not one of the consultation types`);
    tpl.hash = sha(canonical(tpl)); // fingerprint of the content; an approval is tied to it
    return tpl;
  });
}

function loadTemplates(file, types) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`could not read ${file}: ${e.message}`);
  }
  return validateTemplates(raw, types);
}

/**
 * Turn the pharmacist's answers ({ sign: 'absent' | 'present' }) into a full list in the
 * template's order. Anything unanswered or unrecognised is recorded as 'not_asked';
 * answers for signs that are not in the template are ignored.
 */
function checkDangerSigns(tpl, given) {
  const src = given && typeof given === 'object' && !Array.isArray(given) ? given : {};
  const checks = tpl.danger_signs.map((sign) => ({
    sign,
    result: Object.hasOwn(src, sign) && RESULTS.includes(src[sign]) ? src[sign] : 'not_asked',
  }));
  return {
    checks,
    allAsked: checks.every((c) => c.result !== 'not_asked'),
    present: checks.filter((c) => c.result === 'present').map((c) => c.sign),
  };
}

module.exports = { CONSULTATION_TYPES, canonical, validateTemplates, loadTemplates, checkDangerSigns };
