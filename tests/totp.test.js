'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const totp = require('../lib/totp.js');

test('codes match the published RFC 6238 test values', () => {
  const key = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(key, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  // RFC 6238 appendix B (SHA-1), last 6 of the 8 digits.
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']]) {
    assert.equal(totp.codeAt(key, totp.counterAt(seconds * 1000)), code, String(seconds));
  }
  assert.deepEqual(totp.base32Decode(key), Buffer.from('12345678901234567890'));
});

test('a code is accepted for about a minute either side, and wrong codes are not', () => {
  const key = totp.newSecret();
  const t = Date.parse('2026-12-09T12:00:10Z');
  const at = (ms) => totp.codeAt(key, totp.counterAt(ms));
  assert.equal(totp.verify(key, at(t), t), totp.counterAt(t));
  assert.notEqual(totp.verify(key, at(t - 30000), t), null);
  assert.equal(totp.verify(key, at(t - 90000), t), null);
  assert.equal(totp.verify(key, '12345', t), null);
  assert.equal(totp.verify(key, 'abcdef', t), null);
  assert.equal(totp.verify(key, at(t).slice(0, 3) + ' ' + at(t).slice(3), t), totp.counterAt(t), 'a space in the middle is fine');
});

test('a wrong clock is spotted and measured', () => {
  const key = totp.newSecret();
  const t = Date.parse('2026-12-09T12:00:10Z');
  const phoneCode = totp.codeAt(key, totp.counterAt(t + 19 * 60000)); // this computer is 19 minutes behind
  assert.equal(totp.verify(key, phoneCode, t), null);
  assert.equal(totp.clockOffsetMinutes(key, phoneCode, t), 19);
});

test('recovery codes look right and normalise', () => {
  const codes = totp.newBackupCodes();
  assert.equal(codes.length, 10);
  for (const c of codes) assert.match(c, /^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
  assert.equal(new Set(codes).size, 10);
  assert.equal(totp.normBackup(' ab2c-d3ef '), 'AB2CD3EF');
});
