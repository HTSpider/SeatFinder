// Signs the add-on with Mozilla (private, unlisted), puts the signed .xpi on a GitHub release,
// and adds it to updates.json so Zen/Firefox update by themselves.
// Usage: node tools/release.js        (bump "version" in extension/manifest.json first)
// Needs tools/amo-keys.txt with your addons.mozilla.org API key ("JWT issuer") and secret, on two lines
// or as "key=..." / "secret=...". That file is never committed.
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
// Only npx needs a shell on Windows; git and gh get their arguments untouched (spaces and all).
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', shell: cmd === 'npx' && process.platform === 'win32', ...opts });
const out = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim();
// GitHub's connection here sometimes drops; try a few times.
const retry = (fn, n = 4) => { for (let i = 1; ; i++) { try { return fn(); } catch (e) { if (i >= n) throw e; console.log(`Retrying (${i})…`); execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},15000)']); } } };

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8'));
const version = manifest.version, id = manifest.browser_specific_settings.gecko.id;
const repo = 'HTSpider/SeatFinder';
const tag = 'v' + version;

// Keys
const keyFile = path.join(__dirname, 'amo-keys.txt');
if (!fs.existsSync(keyFile)) { console.error('Missing tools/amo-keys.txt (see the top of this file).'); process.exit(1); }
const raw = fs.readFileSync(keyFile, 'utf8');
const pick = re => (raw.match(re) || [])[1];
let key = pick(/(?:key|issuer)\s*[:=]\s*(\S+)/i), secret = pick(/secret\s*[:=]\s*(\S+)/i);
if (!key || !secret) {
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => l.split(/\s+/).pop());
  key = key || lines.find(l => /^user:/.test(l)) || lines[0];
  secret = secret || lines.find(l => l !== key);
}
if (!key || !secret) { console.error('Could not read a key and a secret from tools/amo-keys.txt.'); process.exit(1); }

// Already released?
const updatesPath = path.join(root, 'updates.json');
const updates = JSON.parse(fs.readFileSync(updatesPath, 'utf8'));
const list = updates.addons[id].updates;
if (list.some(u => u.version === version)) { console.error(`Version ${version} is already released. Bump the version in extension/manifest.json.`); process.exit(1); }

// Sign (Mozilla checks it automatically; unlisted means it isn't shown on the add-on store)
const dist = path.join(root, 'dist');
const asset = `seatfinder-${version}.xpi`;
if (fs.existsSync(path.join(dist, asset))) console.log(`Already signed: dist/${asset}`);
else {
fs.rmSync(dist, { recursive: true, force: true });
console.log(`Signing ${version} with Mozilla…`);
run('npx', ['--prefix', 'tools', 'web-ext', 'sign', '--channel=unlisted', '--source-dir', 'extension', '--artifacts-dir', 'dist', '--approval-timeout', '900000'],
  { env: { ...process.env, WEB_EXT_API_KEY: key, WEB_EXT_API_SECRET: secret } });
const xpi = fs.readdirSync(dist).find(f => f.endsWith('.xpi'));
if (!xpi) { console.error('Signing finished but no .xpi came back.'); process.exit(1); }
fs.renameSync(path.join(dist, xpi), path.join(dist, asset));
}

// Release + update list
const exists = (() => { try { out('gh', ['release', 'view', tag, '--repo', repo]); return true; } catch { return false; } })();
if (!exists) retry(() => run('gh', ['release', 'create', tag, path.join('dist', asset), '--repo', repo, '--title', `SeatFinder ${version}`, '--notes', `Signed add-on, version ${version}. Zen/Firefox pick this up by themselves.`]));
list.push({ version, update_link: `https://github.com/${repo}/releases/download/${tag}/${asset}` });
fs.writeFileSync(updatesPath, JSON.stringify(updates, null, 2) + '\n');
run('git', ['add', '-A']);
if (out('git', ['status', '--porcelain'])) run('git', ['commit', '-m', `Release ${version}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`]);
retry(() => run('git', ['push']));
console.log(`\nDone. Install link (first time only): https://github.com/${repo}/releases/download/${tag}/${asset}`);
