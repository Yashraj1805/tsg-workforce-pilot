#!/usr/bin/env node
// Publish the current www/ folder as a new OTA bundle (see backend
// src/routes/appOta.js and src/native.js's checkForOtaUpdate()). Every phone running
// the app picks this up on its next launch/foreground — no APK rebuild, no reinstall.
//
// Usage:
//   node scripts/release-ota.js [--base <backend-url>]
//   (reads OTA_EMAIL / OTA_PASSWORD from .env — a dedicated system_admin service
//   account, ota_release@thesachdevgroup.com, created only for this; see rbac.js's
//   app.ota_publish permission. .env is gitignored, never commit it.)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const archiver = require('archiver');

// No dotenv dependency just for two lines - .env here is KEY=VALUE, one per line.
(function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
})();

const ROOT = path.join(__dirname, '..');
const WWW_DIR = path.join(ROOT, 'www');
const DEFAULT_BASE = 'https://tsg-workforce-backend-production.up.railway.app';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

async function zipWwwDir(outPath) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(WWW_DIR, false); // files at zip root, not inside a www/ folder
    archive.finalize();
  });
}

async function main() {
  const base = (arg('--base') || DEFAULT_BASE).replace(/\/$/, '');
  const email = process.env.OTA_EMAIL;
  const password = process.env.OTA_PASSWORD;
  if (!email || !password) {
    console.error('Set OTA_EMAIL and OTA_PASSWORD env vars (an account with the app.ota_publish permission).');
    process.exit(1);
  }

  console.log('[1/5] Rebuilding native-bundle.js from src/native.js...');
  execSync('npm run build:native', { cwd: ROOT, stdio: 'inherit' });

  const version = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14); // YYYYMMDDHHmmss
  const zipPath = path.join(require('os').tmpdir(), `tsg-ota-${version}.zip`);
  console.log(`[2/5] Zipping www/ as version ${version}...`);
  await zipWwwDir(zipPath);
  const zipBuf = fs.readFileSync(zipPath);
  const checksum = crypto.createHash('sha256').update(zipBuf).digest('hex');
  console.log(`      ${(zipBuf.length / 1024).toFixed(0)} KB, sha256 ${checksum.slice(0, 16)}...`);

  console.log('[3/5] Logging in...');
  const loginRes = await fetch(`${base}/api/auth/hr/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const login = await loginRes.json();
  if (!login.token) { console.error('Login failed:', loginRes.status, login); process.exit(1); }

  console.log('[4/5] Publishing...');
  const pubRes = await fetch(`${base}/api/app/ota/publish?version=${version}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip', Authorization: `Bearer ${login.token}` },
    body: zipBuf,
  });
  const pub = await pubRes.json();
  if (!pubRes.ok) { console.error('Publish failed:', pubRes.status, pub); process.exit(1); }
  if (pub.checksum !== checksum) { console.error('Checksum mismatch after upload - aborting, do not trust this release.'); process.exit(1); }

  console.log(`[5/5] Published OTA bundle ${version} - phones will pick it up on next launch/foreground.`);
  fs.unlinkSync(zipPath);
}

main().catch((e) => { console.error(e); process.exit(1); });
