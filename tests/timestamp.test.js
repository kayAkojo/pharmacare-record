'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRequest, parseResponse, requestTimestamp, genTimeToIso } = require('../lib/timestamp.js');
const { fakeResponse, readRequest, startFakeTsa } = require('./helpers/fake-tsa.js');

const HASH = Buffer.from('ab'.repeat(32), 'hex');

test('the request is standard RFC 3161 bytes (answer key typed by hand)', () => {
  const { der, nonce } = buildRequest(HASH, Buffer.from('0102030405060708', 'hex'));
  assert.equal(der.toString('hex'),
    '3043' + '020101' + '3031' + '300d' + '0609608648016503040201' + '0500' + '0420' + 'ab'.repeat(32) +
    '02080102030405060708' + '0101ff');
  assert.equal(nonce, '0102030405060708');
  const { der: d2, nonce: n2 } = buildRequest(HASH, Buffer.from('ff02030405060708', 'hex'));
  assert.match(d2.toString('hex'), /020900ff02030405060708/, 'a high first byte gets a 00 so it stays positive');
  assert.equal(n2, 'ff02030405060708');
  assert.throws(() => buildRequest(Buffer.alloc(31)), /32-byte/);
  assert.deepEqual(readRequest(der).hash, HASH);
});

test('a reply is read: time, fingerprint, nonce, refusal, damage', () => {
  const r = parseResponse(fakeResponse(HASH, Buffer.from('0102030405060708', 'hex'), '20261209235959.5Z'));
  assert.equal(r.granted, true);
  assert.equal(r.genTime, '2026-12-09T23:59:59.500Z');
  assert.equal(r.hash, 'ab'.repeat(32));
  assert.equal(r.nonce, '0102030405060708');
  assert.deepEqual(parseResponse(fakeResponse(HASH, Buffer.from([1]), undefined, 2)), { granted: false, status: 2 });
  assert.throws(() => parseResponse(fakeResponse(HASH, Buffer.from([1])).subarray(0, 40)), /cut short|not valid/);
  assert.equal(genTimeToIso('20261209120000Z'), '2026-12-09T12:00:00.000Z');
  assert.throws(() => genTimeToIso('yesterday'), /unreadable time/);
});

test('asking a service: success, wrong fingerprint, refusal and outage', async () => {
  const fake = await startFakeTsa();
  try {
    const seal = 'cd'.repeat(32);
    const ok = await requestTimestamp(fake.url, seal);
    assert.equal(ok.hash, seal);
    assert.equal(ok.genTime, '2026-12-09T12:00:00.000Z');
    assert.ok(Buffer.isBuffer(ok.token) && ok.token.length > 100);
    fake.mode.value = 'wrong-hash';
    await assert.rejects(requestTimestamp(fake.url, seal), /different fingerprint/);
    fake.mode.value = 'refuse';
    await assert.rejects(requestTimestamp(fake.url, seal), /refused the request \(status 2\)/);
    fake.mode.value = 'down';
    await assert.rejects(requestTimestamp(fake.url, seal), /answered 503/);
  } finally {
    await fake.close();
  }
});
