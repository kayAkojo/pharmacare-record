'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { defaultLayout, validateLayout, matchesPayer, buildClaim, toCsv, CLAIM_FIELDS } = require('../lib/claims.js');

// One locked record's content, shaped like the server saves it.
const rec = (o = {}) => ({
  ref: 'PCR-2026-000001', encounter_at: '2026-12-01T09:05:00.000Z', type: 'Minor ailment consultation', total: 62,
  patient: { id: 1, full_name: 'Ama Mensah', dob: '1990-03-07', sex: 'Female' },
  recorded_by: { full_name: 'Kofi Boateng', licence_no: 'PA-123' },
  data: {
    insurer: 'Acme Health', insurance_no: 'ACM-555', complaint: 'Sore throat', assessment: 'Viral pharyngitis',
    medicines: [{ name: 'Paracetamol', strength: '500 mg', qty: '20' }], fee_consult: 20, fee_medicines: 42,
  },
  ...o,
});

test('standard layouts: employers do not get clinical columns', () => {
  const emp = defaultLayout('employer').columns;
  assert.deepEqual(emp.map((c) => c.field), ['ref', 'date', 'patient_name', 'member_no', 'service_type', 'total']);
  assert.ok(emp.every((c) => !CLAIM_FIELDS[c.field].clinical));
  assert.equal(emp.find((c) => c.field === 'member_no').heading, 'Staff number');
  assert.ok(defaultLayout('insurer').columns.some((c) => c.field === 'assessment'));
  for (const k of ['insurer', 'employer']) assert.deepEqual(validateLayout(defaultLayout(k)), defaultLayout(k));
});

test('layout checks give plain messages', () => {
  const ok = { date_format: 'DD/MM/YYYY', columns: [{ field: 'ref', heading: 'Ref' }] };
  assert.throws(() => validateLayout({ ...ok, date_format: 'MM/DD' }), /date format/);
  assert.throws(() => validateLayout({ ...ok, columns: [] }), /at least one column/);
  assert.throws(() => validateLayout({ ...ok, columns: [{ field: 'secret', heading: 'X' }] }), /Column 1: choose what it contains/);
  assert.throws(() => validateLayout({ ...ok, columns: [{ field: 'ref', heading: '  ' }] }), /Column 1: the heading/);
  assert.throws(() => validateLayout({ ...ok, columns: [{ field: 'ref', heading: 'A' }, { field: 'fixed', heading: 'Code' }] }), /Column 2: type the fixed text/);
  assert.throws(() => validateLayout({ ...ok, columns: [{ field: 'toString', heading: 'X' }] }), /choose what it contains/);
  // Extra keys are dropped; fixed text is kept.
  assert.deepEqual(validateLayout({ ...ok, columns: [{ field: 'fixed', heading: ' Code ', value: ' P-77 ', evil: 1 }] }).columns, [{ field: 'fixed', heading: 'Code', value: 'P-77' }]);
});

test('records match a payer by name or another spelling, ignoring case and punctuation', () => {
  const p = { name: 'Acme Health', aliases: ['ACME HMO', 'Acme Health Ins.'] };
  for (const t of ['Acme Health', 'acme  health', 'ACME-HEALTH', 'Acme HMO', 'acme health ins']) assert.ok(matchesPayer(p, t), t);
  for (const t of ['', 'Acme', 'Acme Health Insurance', 'Other Co']) assert.ok(!matchesPayer(p, t), t);
});

test('a claim is built in the payer’s own columns (answer key typed by hand)', () => {
  const payer = { layout: { date_format: 'DD/MM/YYYY', columns: [
    { field: 'fixed', heading: 'Provider code', value: 'P-77' }, { field: 'member_no', heading: 'Member ID' },
    { field: 'date', heading: 'DOS' }, { field: 'patient_dob', heading: 'DOB' }, { field: 'medicines', heading: 'Drugs' },
    { field: 'fee_consult', heading: 'Consult' }, { field: 'total', heading: 'Amount' }, { field: 'licence_no', heading: 'Reg' },
    { field: 'provider_name', heading: 'Provider' },
  ] } };
  const two = [rec(), rec({ ref: 'PCR-2026-000002', total: 20.5, data: { ...rec().data, fee_consult: 20.5, medicines: [] } })];
  const c = buildClaim(payer, two, { timeZone: 'UTC', settings: { pharmacy_name: 'Goodwill Pharmacy' } });
  assert.deepEqual(c.headings, ['Provider code', 'Member ID', 'DOS', 'DOB', 'Drugs', 'Consult', 'Amount', 'Reg', 'Provider']);
  assert.deepEqual(c.rows[0], ['P-77', 'ACM-555', '01/12/2026', '07/03/1990', 'Paracetamol 500 mg x20', '20.00', '62.00', 'PA-123', 'Goodwill Pharmacy']);
  assert.equal(c.rows[1][4], '');
  assert.deepEqual(c.money, [false, false, false, false, false, true, true, false, false]);
  assert.deepEqual(c.sums, [null, null, null, null, null, '40.50', '82.50', null, null]);
  assert.equal(c.total, '82.50');

  const iso = buildClaim({ layout: { ...payer.layout, date_format: 'YYYY-MM-DD' } }, [rec()], { timeZone: 'UTC' });
  assert.equal(iso.rows[0][2], '2026-12-01');
  assert.equal(iso.rows[0][3], '1990-03-07', 'a date of birth never shifts with the time zone');
  const long = buildClaim({ layout: { date_format: 'D Mon YYYY', columns: [{ field: 'date', heading: 'D' }, { field: 'time', heading: 'T' }] } }, [rec()], { timeZone: 'UTC' });
  assert.deepEqual(long.rows[0], ['1 Dec 2026', '09:05']);
});

test('the spreadsheet opens in Excel and cannot run formulas', () => {
  const csv = toCsv(['Name', 'Note'], [['=HYPERLINK("x")', 'a "quoted", comma'], ['+1', '-2']]);
  assert.ok(csv.startsWith('﻿'), 'starts with a marker so Excel reads accents correctly');
  assert.equal(csv.slice(1), '"Name","Note"\r\n"\'=HYPERLINK(""x"")","a ""quoted"", comma"\r\n"\'+1","\'-2"');
});
