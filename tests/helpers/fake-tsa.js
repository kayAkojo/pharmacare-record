'use strict';
// A pretend timestamp service for tests, so they never use the internet.
// It answers in the real RFC 3161 shape (without a real signature).
const http = require('node:http');
const { der, SHA256_OID } = require('../../lib/timestamp.js');
const { tlv, seq, oid, int, read, children } = der;

/** A reply stamping `hash` with `nonce` (raw bytes) at `genTime` ("20261209120000Z"). */
function fakeResponse(hash, nonce, genTime = '20261209120000Z', status = 0) {
  const tstInfo = seq(
    int([1]), oid('1.2.3.4.5'),
    seq(seq(oid(SHA256_OID), Buffer.from([0x05, 0x00])), tlv(0x04, hash)),
    int([0x2a]), tlv(0x18, Buffer.from(genTime, 'latin1')), int(nonce)
  );
  const signedData = seq(
    int([3]), tlv(0x31, seq(oid(SHA256_OID))),
    seq(oid('1.2.840.113549.1.9.16.1.4'), tlv(0xa0, tlv(0x04, tstInfo))),
    tlv(0x31) // signerInfos (empty in this fake)
  );
  if (status > 1) return seq(seq(int([status])));
  return seq(seq(int([status])), seq(oid('1.2.840.113549.1.7.2'), tlv(0xa0, signedData)));
}

/** Read the hash and nonce out of a request. */
function readRequest(buf) {
  const top = children(buf, read(buf, 0));
  const imprint = children(buf, top[1]);
  return { hash: buf.subarray(imprint[1].start, imprint[1].end), nonce: buf.subarray(top[2].start, top[2].end) };
}

/** Start the pretend service. `mode.value`: 'ok' | 'wrong-hash' | 'refuse' | 'down'. */
async function startFakeTsa() {
  const mode = { value: 'ok', calls: 0 };
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      mode.calls += 1;
      if (mode.value === 'down') { res.writeHead(503); return res.end(); }
      const { hash, nonce } = readRequest(Buffer.concat(parts));
      const body = mode.value === 'refuse' ? fakeResponse(hash, nonce, undefined, 2)
        : fakeResponse(mode.value === 'wrong-hash' ? Buffer.alloc(32, 7) : hash, nonce);
      res.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
      res.end(body);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/tsr`, mode, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { fakeResponse, readRequest, startFakeTsa };
