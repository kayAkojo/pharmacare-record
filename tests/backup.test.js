'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const backup = require('../lib/backup.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-bk-'));
function liveDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE encounters (id INTEGER PRIMARY KEY); CREATE TABLE patients (id INTEGER PRIMARY KEY);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY, hash TEXT);
    INSERT INTO encounters VALUES (1),(2),(3); INSERT INTO patients VALUES (1); INSERT INTO audit_log (hash) VALUES ('aa'),('bb');`);
  return db;
}

test('a backup is made, passes its restore check, and matches the live records', () => {
  const dir = tmp();
  const r = backup.makeBackup(liveDb(), dir, '2026-12-09');
  assert.equal(path.basename(r.file), 'pharmacare-backup-2026-12-09.db');
  assert.deepEqual([r.check.ok, r.check.records, r.check.patients, r.check.audit_entries, r.check.last_seal], [true, 3, 1, 2, 'bb']);
  assert.deepEqual(fs.readdirSync(dir), ['pharmacare-backup-2026-12-09.db'], 'no temporary file left behind');
});

test('only the newest 30 of our own backups are kept; other files are never touched', () => {
  const dir = tmp();
  for (let d = 1; d <= 31; d++) fs.writeFileSync(path.join(dir, `pharmacare-backup-2026-10-${String(d).padStart(2, '0')}.db`), 'x');
  fs.writeFileSync(path.join(dir, 'family photos.zip'), 'keep me');
  fs.writeFileSync(path.join(dir, 'pharmacare-backup-old-copy.db'), 'keep me too');
  const r = backup.makeBackup(liveDb(), dir, '2026-12-09');
  assert.deepEqual(r.removed.sort(), ['pharmacare-backup-2026-10-01.db', 'pharmacare-backup-2026-10-02.db']);
  const ours = backup.listBackups(dir);
  assert.equal(ours.length, 30);
  assert.equal(ours[0].day, '2026-12-09');
  assert.ok(fs.existsSync(path.join(dir, 'family photos.zip')));
  assert.ok(fs.existsSync(path.join(dir, 'pharmacare-backup-old-copy.db')));
});

test('a damaged or different backup fails its restore check', () => {
  const dir = tmp();
  const r = backup.makeBackup(liveDb(), dir, '2026-12-09');
  const live = { records: 3, patients: 1, audit_entries: 2, last_seal: 'bb' };
  assert.equal(backup.testRestore(r.file, live).ok, true);
  assert.equal(backup.testRestore(r.file, { ...live, records: 4 }).matches_live, false);
  const buf = fs.readFileSync(r.file);
  buf.fill(0x55, 4096, 6144); // scribble over part of the file
  const bad = path.join(dir, 'damaged.db');
  fs.writeFileSync(bad, buf);
  let result;
  try { result = backup.testRestore(bad, live); } catch { result = { ok: false }; }
  assert.equal(result.ok, false);
});

test('folder problems are explained in plain words', () => {
  assert.match(backup.folderProblem(''), /No backup folder/);
  assert.match(backup.folderProblem('backups'), /full path/);
  assert.match(backup.folderProblem(path.join(os.tmpdir(), 'no-such-folder-pcr-xyz')), /is the drive plugged in/);
  assert.equal(backup.folderProblem(tmp()), null);
});
