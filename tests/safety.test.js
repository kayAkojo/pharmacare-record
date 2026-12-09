'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ALLERGY_GROUPS, ALLERGY_LIST, allergyAlerts, cleanAdr, ADR_TYPE } = require('../lib/safety.js');
const { CONSULTATION_TYPES } = require('../lib/templates.js');

const alerts = (allergies, meds) => allergyAlerts(allergies, meds.map((name) => ({ name }))).map((a) => `${a.medicine} | ${a.group}`);

test('allergy warnings (answer key typed by hand)', () => {
  assert.deepEqual(alerts(['Penicillin'], ['Amoxicillin 500 mg caps', 'Paracetamol', 'Cefuroxime']),
    ['Amoxicillin 500 mg caps | Penicillins', 'Cefuroxime | Cephalosporins (possible cross-reaction with penicillin)']);
  assert.deepEqual(alerts(['No known allergies except penicillin'], ['Augmentin 625']), ['Augmentin 625 | Penicillins']);
  assert.deepEqual(alerts(['Sulfa drugs'], ['Septrin', 'SP (Fansidar)', 'Artemether-lumefantrine']),
    ['Septrin | Sulfonamides ("sulfa")', 'SP (Fansidar) | Sulfonamides ("sulfa")']);
  assert.deepEqual(alerts(['Aspirin — wheeze'], ['Ibuprofen 400 mg', 'Paracetamol']), ['Ibuprofen 400 mg | Aspirin and anti-inflammatory painkillers (NSAIDs)']);
  assert.deepEqual(alerts(['Rash with metronidazole'], ['Metronidazole 400 mg']), ['Metronidazole 400 mg | Named in the allergies']);
});

test('no warning when there are no allergies, or no clash', () => {
  for (const none of [[''], ['None known'], ['NKDA'], ['Asked — none known', 'nil'], ['No known drug allergies.']]) {
    assert.deepEqual(alerts(none, ['Amoxicillin']), [], JSON.stringify(none));
  }
  assert.deepEqual(alerts(['Penicillin'], ['Paracetamol', 'ORS', '']), []);
  assert.deepEqual(alerts(['Penicillin'], []), []);
});

test('the allergy list is well formed and fingerprinted', () => {
  const ids = ALLERGY_GROUPS.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const g of ALLERGY_GROUPS) {
    assert.ok(g.name && g.allergy_words.length && g.medicines.length, g.id);
    for (const w of [...g.allergy_words, ...g.medicines]) assert.equal(w, w.toLowerCase(), `${g.id}: "${w}" must be lower case`);
  }
  assert.match(ALLERGY_LIST.hash, /^[0-9a-f]{64}$/);
});

test('ADR report: required parts, dates and choices are checked', () => {
  const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
  assert.ok(CONSULTATION_TYPES.includes(ADR_TYPE));
  assert.throws(() => cleanAdr({ suspect_medicine: 'X' }, str), /Describe the reaction/);
  assert.throws(() => cleanAdr({ reaction: 'Rash' }, str), /Name the suspected medicine/);
  assert.throws(() => cleanAdr({ reaction: 'Rash', suspect_medicine: 'X', onset_date: 'last week' }, str), /use a date/);
  const a = cleanAdr({ reaction: ' Itchy rash ', suspect_medicine: 'Co-trimoxazole', outcome: 'Recovering', action: 'Medicine stopped', serious: ['Life-threatening', 'made up'], extra: 'x' }, str);
  assert.equal(a.reaction, 'Itchy rash');
  assert.equal(a.outcome, 'Recovering');
  assert.deepEqual(a.serious, ['Life-threatening']);
  assert.ok(!('extra' in a));
  assert.equal(cleanAdr({ reaction: 'R', suspect_medicine: 'M', outcome: 'Fine' }, str).outcome, 'Unknown');
});
