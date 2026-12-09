'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalisePhone, confirmationText, attemptSend, PROVIDERS } = require('../lib/sms.js');

test('phone numbers are turned into international digits (answer key typed by hand)', () => {
  const cases = [
    ['024 000 0101', '233240000101'],
    ['0240000101', '233240000101'],
    ['+233 24 000 0101', '233240000101'],
    ['00233240000101', '233240000101'],
    ['233240000101', '233240000101'],
    ['(024) 000-0101', '233240000101'],
    ['+44 7700 900123', '447700900123'],
  ];
  for (const [typed, want] of cases) assert.equal(normalisePhone(typed, '233'), want, typed);
  for (const bad of ['', '   ', 'call me', '024 000', '240000101', '+12', '024-000-0101 ext 5']) {
    assert.equal(normalisePhone(bad, '233'), null, `"${bad}" should be refused`);
  }
  assert.equal(normalisePhone('024 000 0101', ''), null, 'a local number needs a country code');
});

test('the message names the pharmacy, time and reference, and nothing clinical', () => {
  const text = confirmationText({
    pharmacyName: 'Goodwill Community Pharmacy', pharmacyPhone: '030 000 0100',
    ref: 'PCR-2026-000008', at: '2026-12-09T10:14:00.000Z', timeZone: 'UTC',
  });
  assert.equal(text, 'Goodwill Community Pharmacy: thank you for visiting on 9 Dec at 10:14. Your record ref is PCR-2026-000008. Questions? Call 030 000 0100.');
  const noPhone = confirmationText({ pharmacyName: 'P', pharmacyPhone: '', ref: 'R', at: '2026-01-05T08:03:00Z', timeZone: 'UTC' });
  assert.equal(noPhone, 'P: thank you for visiting on 5 Jan at 08:03. Your record ref is R.');
});

test('sending: test mode, success, failure and unknown company never throw', async () => {
  const msg = { to_phone: '233240000101', body: 'hi', provider: 'test' };
  const t = await attemptSend(msg, PROVIDERS.test);
  assert.equal(t.status, 'test');
  assert.match(t.provider_ref, /^TEST-[0-9A-F]{8}$/);

  const ok = await attemptSend(msg, { send: async ({ to, text }) => ({ ref: `${to}:${text}` }) });
  assert.deepEqual(ok, { status: 'sent', provider_ref: '233240000101:hi', error: '' });

  const down = await attemptSend(msg, { send: async () => { throw new Error('network unreachable'); } });
  assert.deepEqual(down, { status: 'failed', provider_ref: '', error: 'network unreachable' });

  const missing = await attemptSend({ ...msg, provider: 'acme' }, undefined);
  assert.equal(missing.status, 'failed');
  assert.match(missing.error, /No SMS company called "acme"/);
});
