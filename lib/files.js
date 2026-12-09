'use strict';
// Attachments: what kinds of file are accepted, judged by their actual bytes (not their name).

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SIGNATURE_BYTES = 300 * 1024;

/** The real type of a file from its first bytes, or null if it is not an accepted kind. */
function detectType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' };

/** A safe file name: letters, digits, spaces, dots, dashes; the extension matches the real type. */
function safeName(name, mime) {
  const base = String(name || 'attachment').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\w .()-]+/g, '_').trim().slice(0, 80) || 'attachment';
  return base + EXT[mime];
}

/** Decode base64 (optionally a data: URL) into bytes, or throw a plain message. */
function decodeBase64(s, max) {
  const text = String(s || '').replace(/^data:[^,]*,/, '');
  if (!text || !/^[A-Za-z0-9+/=\s]+$/.test(text)) throw new Error('The file could not be read.');
  const buf = Buffer.from(text, 'base64');
  if (!buf.length) throw new Error('The file is empty.');
  if (buf.length > max) throw new Error(`The file is too large (most allowed: ${Math.round(max / 1024 / 1024 * 10) / 10} MB).`);
  return buf;
}

module.exports = { MAX_FILE_BYTES, MAX_SIGNATURE_BYTES, detectType, safeName, decodeBase64 };
