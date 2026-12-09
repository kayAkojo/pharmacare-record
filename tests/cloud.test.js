'use strict';
// The hosted set-up: HTTPS-only cookie, HSTS, health check, backups folder from the environment.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('cloud settings: COOKIE_SECURE, BACKUP_DIR and the health check', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-cloud-'));
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(backups);
  const port = 3950 + Math.floor(Math.random() * 40);
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: path.join(dir, 'data'), BACKUP_DIR: backups, COOKIE_SECURE: '1', TSA_URLS: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => (out += d));
  try {
    await new Promise((resolve, reject) => {
      proc.stdout.on('data', () => out.includes('running') && resolve());
      proc.on('exit', () => reject(new Error('server stopped')));
    });
    const base = `http://127.0.0.1:${port}`;
    const h = await fetch(base + '/api/health');
    assert.deepEqual(await h.json(), { ok: true, app: 'pharmacare-record' });
    assert.equal(h.headers.get('strict-transport-security'), 'max-age=31536000');
    const setup = await fetch(base + '/api/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pharmacy_name: 'Cloud Pharmacy', full_name: 'Cloud Admin', username: 'cloudadmin', password: 'cloudpass123' }),
    });
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict; .*Secure/);
    const st = await (await fetch(base + '/api/backups', { headers: { cookie: cookie.split(';')[0] } })).json();
    assert.deepEqual([st.configured, st.from_env, st.folder], [true, true, backups]);
    assert.match(out, /Daily backups go to: /);
  } finally {
    const gone = new Promise((r) => proc.once('exit', r));
    proc.kill();
    await gone;
  }
});
