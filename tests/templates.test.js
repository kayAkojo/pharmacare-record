'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTemplates, validateTemplates, checkDangerSigns } = require('../lib/templates.js');

const FILE = path.join(__dirname, '..', 'templates', 'conditions.json');
const good = () => ({
  id: 'demo', name: 'Demo', type: 'Minor ailment consultation',
  history_prompts: ['Q1'], danger_signs: ['Sign A', 'Sign B', 'Sign C'], advice: 'Rest.', follow_up: '',
});

test('the shipped templates file is valid and complete', () => {
  const list = loadTemplates(FILE);
  // Answer key, typed by hand: the 8 conditions this release ships with.
  assert.deepEqual(list.map((t) => t.id), [
    'fever-malaria', 'cough-cold', 'diarrhoea', 'urinary', 'headache', 'skin-rash', 'bp-check', 'glucose-check',
  ]);
  for (const t of list) {
    assert.ok(t.danger_signs.length >= 5, `${t.id}: at least 5 danger signs`);
    assert.ok(t.history_prompts.length >= 3, `${t.id}: at least 3 questions`);
    assert.ok(t.advice.length > 40, `${t.id}: has advice`);
    assert.match(t.hash, /^[0-9a-f]{64}$/);
  }
});

test('a template fingerprint is stable, and changes when any content changes', () => {
  const [a] = validateTemplates({ templates: [good()] });
  const [b] = validateTemplates({ templates: [good()] });
  assert.equal(a.hash, b.hash);
  const edited = good();
  edited.danger_signs[1] = 'Sign B changed';
  const [c] = validateTemplates({ templates: [edited] });
  assert.notEqual(a.hash, c.hash, 'editing a danger sign must reset approval');
  const reworded = { ...good(), advice: 'Rest well.' };
  assert.notEqual(a.hash, validateTemplates({ templates: [reworded] })[0].hash, 'editing advice must reset approval');
});

test('a broken templates file is refused with a message naming the template', () => {
  const bad = (t, msg) => assert.throws(() => validateTemplates({ templates: [t] }), msg);
  bad({ ...good(), id: 'Bad Id' }, /template 1 \("Bad Id"\): id must be/);
  bad({ ...good(), type: 'Surgery' }, /is not one of the consultation types/);
  bad({ ...good(), danger_signs: [] }, /danger_signs needs at least one entry/);
  bad({ ...good(), danger_signs: ['X', 'X'] }, /same entry twice/);
  bad({ ...good(), name: '' }, /name is required/);
  assert.throws(() => validateTemplates({ templates: [good(), good()] }), /id is used twice/);
  assert.throws(() => validateTemplates({}), /must have a "templates" list/);
});

test('danger-sign answers: unanswered or unknown become "not asked", extras are ignored', () => {
  const [t] = validateTemplates({ templates: [good()] });
  const r = checkDangerSigns(t, { 'Sign A': 'present', 'Sign B': 'maybe', 'Not a sign': 'absent' });
  assert.deepEqual(r.checks, [
    { sign: 'Sign A', result: 'present' },
    { sign: 'Sign B', result: 'not_asked' },
    { sign: 'Sign C', result: 'not_asked' },
  ]);
  assert.equal(r.allAsked, false);
  assert.deepEqual(r.present, ['Sign A']);

  const all = checkDangerSigns(t, { 'Sign A': 'absent', 'Sign B': 'absent', 'Sign C': 'absent' });
  assert.equal(all.allAsked, true);
  assert.deepEqual(all.present, []);
  assert.equal(checkDangerSigns(t, null).checks.length, 3);
  assert.equal(checkDangerSigns(t, { toString: 'absent' }).checks[0].result, 'not_asked');
});
