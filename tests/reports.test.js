'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ageing, monthly, cleanFees } = require('../lib/reports.js');

test('ageing: owed money lands in the right age band (answer key typed by hand)', () => {
  const today = '2026-12-09';
  const rows = [
    { service_day: '2026-12-09', total: 25, amount_paid: 0, status: 'Not submitted', payer_name: 'Unity' },   // 0 days
    { service_day: '2026-11-09', total: 30, amount_paid: 0, status: 'Submitted', payer_name: 'Unity' },       // 30 days: 0–30
    { service_day: '2026-11-08', total: 40, amount_paid: 10, status: 'Part paid', payer_name: 'Unity' },      // 31 days: owes 30
    { service_day: '2026-09-10', total: 50, amount_paid: 0, status: 'Rejected', payer_name: 'Premier' },      // 90 days: 61–90
    { service_day: '2026-09-09', total: 60, amount_paid: 0, status: 'Submitted', payer_name: 'Premier' },     // 91 days: over 90
    { service_day: '2026-01-01', total: 99, amount_paid: 99, status: 'Paid', payer_name: 'Premier' },         // paid: left out
    { service_day: '2026-12-01', total: 0.1, amount_paid: 0, status: 'Written off', payer_name: 'Premier' },  // written off: left out
  ];
  const a = ageing(rows, today);
  assert.deepEqual(a.payers.map((p) => [p.name, p.buckets, p.owed, p.count, p.rejected]), [
    ['Premier', [0, 0, 50, 60], 110, 2, 1],
    ['Unity', [55, 30, 0, 0], 85, 3, 0],
  ]);
  assert.deepEqual([a.total.buckets, a.total.owed, a.total.count, a.total.not_submitted], [[55, 30, 50, 60], 195, 5, 1]);
});

test('ageing: pennies add up exactly', () => {
  const rows = Array.from({ length: 3 }, () => ({ service_day: '2026-12-01', total: 0.1, amount_paid: 0, status: 'Submitted', payer_name: 'X' }));
  assert.equal(ageing(rows, '2026-12-09').total.owed, 0.3);
});

test('monthly: key numbers and tables', () => {
  const recs = [
    { total: 20, payer: 'Cash', payer_name: 'Cash', pharmacist: 'Ama', type: 'Minor ailment consultation', referred: false, claim_status: 'Paid', amount_paid: 20 },
    { total: 25, payer: 'Insurance', payer_name: 'Unity', pharmacist: 'Ama', type: 'Minor ailment consultation', referred: true, claim_status: 'Paid', amount_paid: 25 },
    { total: 30, payer: 'Insurance', payer_name: 'Unity', pharmacist: 'Kofi', type: 'Referral', referred: true, claim_status: 'Part paid', amount_paid: 10 },
    { total: 40, payer: 'Company scheme', payer_name: 'Volta', pharmacist: 'Kofi', type: 'Health screening / monitoring', referred: false, claim_status: 'Rejected', amount_paid: 0 },
    { total: 0, payer: 'No charge', payer_name: 'No charge', pharmacist: 'Kofi', type: 'Referral', referred: false, claim_status: 'Paid', amount_paid: 0 },
  ];
  const m = monthly(recs, 123.45);
  assert.deepEqual([m.visits, m.value, m.cash, m.referrals, m.owed_now], [5, 115, 20, 2, 123.45]);
  assert.deepEqual(m.by_payer, [
    { name: 'Unity', visits: 2, claimed: 55, paid: 35, owed: 20, rejected: 0 },
    { name: 'Volta', visits: 1, claimed: 40, paid: 0, owed: 40, rejected: 1 },
  ]);
  assert.deepEqual(m.by_pharmacist, [{ name: 'Kofi', visits: 3, value: 70 }, { name: 'Ama', visits: 2, value: 45 }]);
  assert.deepEqual(m.by_type[0], { type: 'Minor ailment consultation', visits: 2 });
});

test('price list: only real types, sensible numbers', () => {
  const types = ['Minor ailment consultation', 'Referral'];
  assert.deepEqual(cleanFees({ 'Minor ailment consultation': '25', Referral: '' }, types), { 'Minor ailment consultation': 25 });
  assert.deepEqual(cleanFees('{"Referral": 12.345}', types), { Referral: 12.35 });
  assert.throws(() => cleanFees({ Haircut: 5 }, types), /not a type/);
  assert.throws(() => cleanFees({ Referral: -1 }, types), /0 or more/);
  assert.throws(() => cleanFees({ Referral: 'abc' }, types), /0 or more/);
  assert.throws(() => cleanFees('not json', types), /could not be read/);
});
