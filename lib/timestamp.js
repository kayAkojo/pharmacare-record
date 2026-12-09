'use strict';
// Outside timestamps (RFC 3161). Once a day the app sends ONLY the day's seal (a SHA-256
// fingerprint of the whole audit log, no patient data) to a public timestamp service, which
// signs "this fingerprint existed at this time". Anyone can check the receipt later, e.g.
//   openssl ts -verify -digest <seal> -in seal.tsr -CAfile <service's certificate>
// Pure functions plus one network call, so most of it is testable offline.

const crypto = require('node:crypto');

const SHA256_OID = '2.16.840.1.101.3.4.2.1';
// DigiCert's and Sectigo's free services are widely trusted (both tested 2026-12-09). Override with TSA_URLS (comma separated, or "off").
const DEFAULT_TSA_URLS = ['http://timestamp.digicert.com', 'http://timestamp.sectigo.com'];

// ------------------------------------------------------------ minimal DER

function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...parts) => tlv(0x30, ...parts);
function oid(dotted) {
  const n = dotted.split('.').map(Number);
  const out = [40 * n[0] + n[1]];
  for (const v of n.slice(2)) {
    const b = [v & 0x7f];
    for (let x = v >>> 7; x > 0; x >>>= 7) b.unshift(0x80 | (x & 0x7f));
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
/** A positive DER INTEGER from raw bytes. */
function int(bytes) {
  let b = Buffer.from(bytes);
  while (b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

/** Read one TLV at `pos`. Returns { tag, start (of value), end, next }. */
function read(buf, pos) {
  if (pos + 2 > buf.length) throw new Error('The timestamp reply is cut short.');
  const tag = buf[pos];
  let l = buf[pos + 1];
  let p = pos + 2;
  if (l & 0x80) {
    const k = l & 0x7f;
    if (k < 1 || k > 4 || p + k > buf.length) throw new Error('The timestamp reply is not valid.');
    l = 0;
    for (let i = 0; i < k; i++) l = l * 256 + buf[p + i];
    p += k;
  }
  if (p + l > buf.length) throw new Error('The timestamp reply is cut short.');
  return { tag, start: p, end: p + l, next: p + l };
}
function children(buf, node) {
  const out = [];
  for (let p = node.start; p < node.end;) { const c = read(buf, p); out.push(c); p = c.next; }
  return out;
}
const value = (buf, node) => buf.subarray(node.start, node.end);
function oidText(bytes) {
  const out = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  let v = 0;
  for (const b of bytes.subarray(1)) { v = v * 128 + (b & 0x7f); if (!(b & 0x80)) { out.push(v); v = 0; } }
  return out.join('.');
}

// ------------------------------------------------------------ request and reply

/** Build a timestamp request for a 32-byte SHA-256 value. */
function buildRequest(hash, nonce = crypto.randomBytes(8)) {
  if (!Buffer.isBuffer(hash) || hash.length !== 32) throw new Error('A timestamp needs a 32-byte SHA-256 value.');
  const der = seq(
    int([1]),
    seq(seq(oid(SHA256_OID), Buffer.from([0x05, 0x00])), tlv(0x04, hash)),
    int(nonce),
    Buffer.from([0x01, 0x01, 0xff]) // please include the service's certificate
  );
  return { der, nonce: int(nonce).subarray(2).toString('hex').replace(/^00/, '') };
}

/** GeneralizedTime "20261209235959Z" or "20261209235959.123Z" -> ISO time. */
function genTimeToIso(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/.exec(s);
  if (!m) throw new Error('The timestamp reply has an unreadable time.');
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ? m[7].slice(0, 4).padEnd(4, '0') : '.000'}Z`).toISOString();
}

/**
 * Read a timestamp reply. Returns { granted, status, genTime, hash, nonce, policy }.
 * The signature itself is checked by outside tools; here we confirm it is the answer to OUR question.
 */
function parseResponse(buf) {
  const top = read(buf, 0);
  if (top.tag !== 0x30) throw new Error('The timestamp reply is not valid.');
  const [statusInfo, token] = children(buf, top);
  const status = [...value(buf, children(buf, statusInfo)[0])].reduce((a, b) => a * 256 + b, 0);
  if (!token || status > 1) return { granted: false, status };
  // ContentInfo -> [0] -> SignedData -> encapContentInfo -> [0] -> OCTET STRING -> TSTInfo
  const signedData = children(buf, children(buf, token)[1])[0];
  const encap = children(buf, signedData)[2];
  const tstInfoBuf = value(buf, children(buf, children(buf, encap)[1])[0]);
  const tst = read(tstInfoBuf, 0);
  const f = children(tstInfoBuf, tst);
  // TSTInfo: version, policy, messageImprint, serialNumber, genTime, [accuracy], [ordering], [nonce], ...
  const imprint = children(tstInfoBuf, f[2]);
  const hashAlg = oidText(value(tstInfoBuf, children(tstInfoBuf, imprint[0])[0]));
  const genTimeNode = f[4];
  if (genTimeNode.tag !== 0x18) throw new Error('The timestamp reply has no time.');
  const nonceNode = f.slice(5).find((n) => n.tag === 0x02);
  return {
    granted: true,
    status,
    policy: oidText(value(tstInfoBuf, f[1])),
    hashAlg,
    hash: value(tstInfoBuf, imprint[1]).toString('hex'),
    genTime: genTimeToIso(value(tstInfoBuf, genTimeNode).toString('latin1')),
    nonce: nonceNode ? value(tstInfoBuf, nonceNode).toString('hex').replace(/^00/, '') : '',
  };
}

/** Ask one service to timestamp a seal (hex). Throws a plain message on any failure. */
async function requestTimestamp(url, sealHex, { timeoutMs = 15000 } = {}) {
  const { der, nonce } = buildRequest(Buffer.from(sealHex, 'hex'));
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/timestamp-query' }, body: der,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
  const token = Buffer.from(await res.arrayBuffer());
  const r = parseResponse(token);
  if (!r.granted) throw new Error(`${url} refused the request (status ${r.status}).`);
  if (r.hashAlg !== SHA256_OID || r.hash !== sealHex) throw new Error(`${url} stamped a different fingerprint.`);
  if (r.nonce !== nonce) throw new Error(`${url} sent a reply to a different request.`);
  return { ...r, token };
}

module.exports = { DEFAULT_TSA_URLS, SHA256_OID, buildRequest, parseResponse, requestTimestamp, genTimeToIso, der: { tlv, seq, oid, int, read, children } };
