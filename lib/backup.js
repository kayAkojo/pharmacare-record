'use strict';
// Daily backups to a folder (usually a USB drive): make a copy, prove it restores, keep the newest 30.
// Only files this app names "pharmacare-backup-YYYY-MM-DD.db" are ever removed from the folder.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const KEEP = 30;
const NAME = /^pharmacare-backup-(\d{4}-\d{2}-\d{2})\.db$/;
const fileName = (ymd) => `pharmacare-backup-${ymd}.db`;

/** Backups of ours in the folder, newest first. */
function listBackups(dir) {
  return fs.readdirSync(dir)
    .map((f) => ({ f, m: NAME.exec(f) }))
    .filter((x) => x.m)
    .map((x) => ({ file: x.f, day: x.m[1], size: fs.statSync(path.join(dir, x.f)).size }))
    .sort((a, b) => b.day.localeCompare(a.day));
}

/** Which of our backups to remove so that only the newest `keep` remain. */
const toPrune = (list, keep = KEEP) => list.slice(keep).map((b) => b.file);

/** Is the folder there and can we write to it? Returns a plain message, or null when fine. */
function folderProblem(dir) {
  if (!dir) return 'No backup folder is chosen.';
  if (!path.isAbsolute(dir)) return 'Give the full path of the folder, e.g. E:\\PharmaCare backups.';
  try {
    if (!fs.statSync(dir).isDirectory()) return `${dir} is not a folder.`;
  } catch {
    return `The backup folder ${dir} cannot be reached. If it is on a USB drive, is the drive plugged in?`;
  }
  const probe = path.join(dir, `.pharmacare-write-test-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
  } catch {
    return `The app cannot save files in ${dir}. Choose another folder, or check the drive is not locked or full.`;
  }
  return null;
}

/** What a database holds, for comparing a backup with the live one. */
function fingerprint(db) {
  const one = (sql) => db.prepare(sql).get();
  return {
    records: one('SELECT COUNT(*) AS c FROM encounters').c,
    patients: one('SELECT COUNT(*) AS c FROM patients').c,
    audit_entries: one('SELECT COUNT(*) AS c FROM audit_log').c,
    last_seal: (one('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1') || {}).hash || '',
  };
}

/**
 * The restore test: open the backup on its own, check SQLite's own integrity check passes and
 * that it holds the same records and the same audit seal as the live database had.
 */
function testRestore(file, expected) {
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = copy.prepare('PRAGMA integrity_check').get();
    const okFile = Object.values(integrity)[0] === 'ok';
    const got = fingerprint(copy);
    const same = !expected || Object.keys(expected).every((k) => got[k] === expected[k]);
    return { ok: okFile && same, integrity: okFile ? 'ok' : 'damaged', ...got, matches_live: same };
  } finally {
    copy.close();
  }
}

/**
 * Make today's backup into `dir` from the open database, test it, and prune old ones.
 * Writes to a temporary name first, so a half-written file never looks like a backup.
 */
function makeBackup(db, dir, ymd) {
  const problem = folderProblem(dir);
  if (problem) throw new Error(problem);
  const final = path.join(dir, fileName(ymd));
  const temp = final + '.part';
  try { fs.unlinkSync(temp); } catch { /* none left over */ }
  const live = fingerprint(db);
  db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`);
  const check = testRestore(temp, live);
  if (!check.ok) {
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
    throw new Error(check.integrity !== 'ok' ? 'The copy came out damaged. Try another folder or drive.' : 'The copy does not match the live records. Try again.');
  }
  fs.renameSync(temp, final);
  const removed = [];
  for (const f of toPrune(listBackups(dir))) {
    fs.unlinkSync(path.join(dir, f));
    removed.push(f);
  }
  return { file: final, size: fs.statSync(final).size, check, removed };
}

module.exports = { KEEP, fileName, listBackups, toPrune, folderProblem, fingerprint, testRestore, makeBackup };
