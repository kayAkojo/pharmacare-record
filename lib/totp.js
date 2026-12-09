'use strict';
// Two-step sign-in codes (TOTP, RFC 6238): the 6-digit codes shown by Google Authenticator,
// Microsoft Authenticator and similar phone apps. No outside packages.

const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('Not a valid key.');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const newSecret = () => base32Encode(crypto.randomBytes(20));

/** The code for one 30-second step (RFC 4226 HOTP over the step counter). */
function codeAt(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}

const counterAt = (ms) => Math.floor(ms / 1000 / STEP);

/**
 * Check a code, allowing one step either side for slow typing.
 * Returns the matching step counter (so a code cannot be used twice), or null.
 */
function verify(secret, code, nowMs = Date.now(), window = 1) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = counterAt(nowMs);
  for (let d = -window; d <= window; d++) {
    if (now + d >= 0 && crypto.timingSafeEqual(Buffer.from(codeAt(secret, now + d)), Buffer.from(c))) return now + d;
  }
  return null;
}

/** If a code is wrong only because this computer's clock is off, by how many minutes (within 2 hours). */
function clockOffsetMinutes(secret, code, nowMs = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = counterAt(nowMs);
  for (let d = 2; d <= 240; d++) {
    for (const s of [d, -d]) if (now + s >= 0 && codeAt(secret, now + s) === c) return Math.round((s * STEP) / 60);
  }
  return null;
}

const otpauthUrl = (secret, account, issuer) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/** Ten one-time recovery codes, e.g. "4F7K-92QD". */
function newBackupCodes() {
  return Array.from({ length: 10 }, () => {
    const s = base32Encode(crypto.randomBytes(5)).slice(0, 8);
    return s.slice(0, 4) + '-' + s.slice(4);
  });
}
const normBackup = (s) => String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '');

module.exports = { base32Encode, base32Decode, newSecret, codeAt, counterAt, verify, clockOffsetMinutes, otpauthUrl, newBackupCodes, normBackup, STEP };
