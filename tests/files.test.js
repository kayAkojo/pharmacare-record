'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectType, safeName, decodeBase64 } = require('../lib/files.js');

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]);

test('file types are judged by their bytes, not their names', () => {
  assert.equal(detectType(PNG), 'image/png');
  assert.equal(detectType(Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(20)])), 'image/jpeg');
  assert.equal(detectType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(detectType(Buffer.from('%PDF-1.7\n%stuff')), 'application/pdf');
  for (const bad of [Buffer.from('MZ\x90\0 this is a program'), Buffer.from('<svg onload=alert(1)>xxxxx'), Buffer.from('<html><script>'), Buffer.alloc(3)]) {
    assert.equal(detectType(bad), null);
  }
});

test('file names are made safe and match the real type', () => {
  assert.equal(safeName('Prescription scan.JPG', 'image/jpeg'), 'Prescription scan.jpg');
  assert.equal(safeName('evil.exe', 'application/pdf'), 'evil.pdf');
  assert.equal(safeName('../../etc/"passwd".png', 'image/png'), '.._.._etc_passwd_.png');
  assert.equal(safeName('', 'image/png'), 'attachment.png');
});

test('base64 decoding refuses junk, empty and oversized files', () => {
  assert.deepEqual(decodeBase64('data:image/png;base64,' + PNG.toString('base64'), 1000), PNG);
  assert.throws(() => decodeBase64('not base64!', 1000), /could not be read/);
  assert.throws(() => decodeBase64('', 1000), /could not be read/);
  assert.throws(() => decodeBase64(Buffer.alloc(2000).toString('base64'), 1000), /too large/);
});
