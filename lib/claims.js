'use strict';
// Payer-specific claim exports: layouts (which columns, what order, what headings),
// matching records to a payer, and building the spreadsheet.
// Pure functions only, so they can be tested without a database.

const KINDS = ['insurer', 'employer'];
const DATE_FORMATS = ['DD/MM/YYYY', 'YYYY-MM-DD', 'D Mon YYYY'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');
const amount = (n) => (Number(n) || 0).toFixed(2);

function ymdIn(iso, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value])
  );
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: p.hour, mm: p.minute };
}

function formatYMD({ y, m, d }, fmt) {
  if (!y) return '';
  if (fmt === 'YYYY-MM-DD') return `${y}-${pad(m)}-${pad(d)}`;
  if (fmt === 'D Mon YYYY') return `${d} ${MONTHS[m - 1]} ${y}`;
  return `${pad(d)}/${pad(m)}/${y}`;
}

/** A date of birth is stored as YYYY-MM-DD with no time, so it is formatted without time zones. */
function formatDob(dob, fmt) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob || '');
  return m ? formatYMD({ y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }, fmt) : '';
}

const medicines = (d) =>
  (d.medicines || []).map((m) => [m.name, m.strength, m.qty && 'x' + m.qty].filter(Boolean).join(' ')).join('; ');

/**
 * Everything a claim column can contain. `get(c, ctx, col)` reads a locked record's content.
 * `clinical: true` marks details an employer should normally not see.
 */
const CLAIM_FIELDS = {
  ref: { label: 'Record reference', heading: 'Reference', get: (c) => c.ref },
  date: { label: 'Date of service', heading: 'Date of service', get: (c, x) => formatYMD(ymdIn(c.encounter_at, x.timeZone), x.dateFormat) },
  time: { label: 'Time of service', heading: 'Time', get: (c, x) => { const t = ymdIn(c.encounter_at, x.timeZone); return `${t.hh}:${t.mm}`; } },
  patient_name: { label: 'Patient name', heading: 'Patient name', get: (c) => c.patient.full_name },
  patient_dob: { label: 'Patient date of birth', heading: 'Date of birth', get: (c, x) => formatDob(c.patient.dob, x.dateFormat) },
  patient_sex: { label: 'Patient sex', heading: 'Sex', get: (c) => c.patient.sex },
  member_no: { label: 'Member / staff number', heading: 'Member number', get: (c) => c.data.insurance_no },
  payer_name: { label: 'Insurer / scheme name (as recorded)', heading: 'Scheme', get: (c) => c.data.insurer },
  service_type: { label: 'Type of service', heading: 'Service', get: (c) => c.type },
  complaint: { label: 'Presenting complaint', heading: 'Presenting complaint', clinical: true, get: (c) => c.data.complaint || c.data.rx_problem },
  assessment: { label: 'Assessment / diagnosis', heading: 'Diagnosis', clinical: true, get: (c) => c.data.assessment },
  medicines: { label: 'Medicines supplied', heading: 'Medicines supplied', clinical: true, get: (c) => medicines(c.data) },
  fee_consult: { label: 'Consultation fee', heading: 'Consultation fee', money: true, get: (c) => amount(c.data.fee_consult) },
  fee_medicines: { label: 'Medicines cost', heading: 'Medicines cost', money: true, get: (c) => amount(c.data.fee_medicines) },
  total: { label: 'Total claimed', heading: 'Amount claimed', money: true, get: (c) => amount(c.total) },
  pharmacist: { label: 'Pharmacist name', heading: 'Pharmacist', get: (c) => c.recorded_by.full_name },
  licence_no: { label: 'Pharmacist registration number', heading: 'Registration no.', get: (c) => c.recorded_by.licence_no },
  provider_name: { label: 'Pharmacy name', heading: 'Provider', get: (c, x) => x.settings.pharmacy_name || '' },
  provider_licence: { label: 'Pharmacy licence number', heading: 'Provider licence no.', get: (c, x) => x.settings.pharmacy_licence || '' },
  fixed: { label: 'Fixed text (e.g. a provider code)', heading: 'Provider code', get: (c, x, col) => col.value },
};

const STANDARD = {
  insurer: ['ref', 'date', 'patient_name', 'patient_dob', 'member_no', 'service_type', 'assessment', 'medicines', 'fee_consult', 'fee_medicines', 'total', 'pharmacist', 'licence_no'],
  // Employers normally should not see diagnoses or medicines, so the standard layout leaves them out.
  employer: ['ref', 'date', 'patient_name', 'member_no', 'service_type', 'total'],
};

function defaultLayout(kind) {
  return {
    date_format: 'DD/MM/YYYY',
    columns: STANDARD[kind === 'employer' ? 'employer' : 'insurer'].map((field) => ({
      field,
      heading: field === 'member_no' && kind === 'employer' ? 'Staff number' : CLAIM_FIELDS[field].heading,
    })),
  };
}

/** Check a layout from the editor. Throws a plain-language message the user can act on. */
function validateLayout(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('The claim layout is missing.');
  if (!DATE_FORMATS.includes(raw.date_format)) throw new Error('Choose a date format for the claim file.');
  if (!Array.isArray(raw.columns) || !raw.columns.length) throw new Error('Add at least one column to the claim file.');
  if (raw.columns.length > 40) throw new Error('A claim file can have at most 40 columns.');
  const columns = raw.columns.map((c, i) => {
    const n = i + 1;
    if (!c || typeof c !== 'object' || !Object.hasOwn(CLAIM_FIELDS, c.field)) throw new Error(`Column ${n}: choose what it contains.`);
    const heading = String(c.heading ?? '').trim();
    if (!heading || heading.length > 80) throw new Error(`Column ${n}: the heading must be 1 to 80 characters.`);
    const col = { field: c.field, heading };
    if (c.field === 'fixed') {
      const value = String(c.value ?? '').trim();
      if (!value || value.length > 100) throw new Error(`Column ${n}: type the fixed text (up to 100 characters).`);
      col.value = value;
    }
    return col;
  });
  return { date_format: raw.date_format, columns };
}

const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Does the insurer text typed on a record belong to this payer (its name or another spelling)? */
function matchesPayer(payer, insurerText) {
  const t = normName(insurerText);
  return !!t && [payer.name, ...(payer.aliases || [])].some((n) => normName(n) === t);
}

/** Build the claim table for one payer from locked record contents. */
function buildClaim(payer, contents, { timeZone, settings = {} } = {}) {
  const x = { timeZone, settings, dateFormat: payer.layout.date_format };
  const cols = payer.layout.columns;
  const money = cols.map((col) => !!CLAIM_FIELDS[col.field].money);
  const rows = contents.map((c) => cols.map((col) => String(CLAIM_FIELDS[col.field].get(c, x, col) ?? '')));
  return {
    headings: cols.map((col) => col.heading),
    money,
    rows,
    // Column totals for the money columns (null for the others), for the printed sheet.
    sums: money.map((m, i) => (m ? amount(rows.reduce((t, r) => t + Number(r[i]), 0)) : null)),
    total: amount(contents.reduce((t, c) => t + (Number(c.total) || 0), 0)),
  };
}

/** One spreadsheet cell; a leading = + - @ is neutralised so Excel cannot run it as a formula. */
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

const toCsv = (headings, rows) => '﻿' + [headings, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');

module.exports = {
  KINDS, DATE_FORMATS, CLAIM_FIELDS, defaultLayout, validateLayout, normName, matchesPayer, buildClaim, csvCell, toCsv,
};
