#!/usr/bin/env node
/**
 * Fail when any lockfile pins a package version that is known to be malicious.
 * Dependency-free on purpose: it runs in the `security` job before any `npm ci`.
 *
 * Add new entries to scripts/malicious-packages.json (name + versions, or "*" for every version).
 * Source for the first entries: axios npm compromise, March 2026
 * https://www.csa.gov.sg/alerts-and-advisories/advisories/ad-2026-002/
 */
import { readFileSync } from 'node:fs';

const denylist = JSON.parse(readFileSync('scripts/malicious-packages.json', 'utf8')).packages;

/**
 * Each parser takes the file TEXT and returns {name, version}[]. Files are read below with
 * literal paths, and a missing lockfile is an error (never silently skipped).
 */
function fromPackageLock(text) {
  const lock = JSON.parse(text);
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => path.includes('node_modules/'))
    .map(([path, meta]) => ({ name: path.split('node_modules/').pop(), version: String(meta.version ?? '') }));
}

/** bun.lock lines look like:   "name": ["name@1.2.3", "", {...}, "sha512-..."], */
function fromBunLock(text) {
  const found = [];
  for (const line of text.split('\n')) {
    const marker = line.indexOf('": ["');
    if (marker < 0 || !line.trimStart().startsWith('"')) continue;
    const rest = line.slice(marker + 5);
    const spec = rest.slice(0, rest.indexOf('"'));
    const at = spec.lastIndexOf('@');
    if (at > 0) found.push({ name: spec.slice(0, at), version: spec.slice(at + 1) });
  }
  return found;
}

/** pip lock lines look like:   name==1.2.3 \   (hash and comment lines are indented or start with #) */
function fromPipLock(text) {
  const found = [];
  for (const line of text.split('\n')) {
    if (line.length === 0 || line[0] === ' ' || line[0] === '#') continue;
    const eq = line.indexOf('==');
    if (eq <= 0) continue;
    const version = line.slice(eq + 2).split(' ')[0].split(';')[0];
    found.push({ name: line.slice(0, eq).toLowerCase().split('_').join('-').split('.').join('-'), version });
  }
  return found;
}

function readLockfile(label, read) {
  try {
    return read();
  } catch (err) {
    console.error(`check-malicious-packages: cannot read ${label}: ${err.message}`);
    process.exit(2);
  }
}

const sources = {
  'package-lock.json': fromPackageLock(readLockfile('package-lock.json', () => readFileSync('package-lock.json', 'utf8'))),
  'bun.lock': fromBunLock(readLockfile('bun.lock', () => readFileSync('bun.lock', 'utf8'))),
  'telegram-voice-bot/requirements.lock': fromPipLock(
    readLockfile('requirements.lock', () => readFileSync('telegram-voice-bot/requirements.lock', 'utf8'))
  ),
  'telegram-voice-bot/requirements-dev.lock': fromPipLock(
    readLockfile('requirements-dev.lock', () => readFileSync('telegram-voice-bot/requirements-dev.lock', 'utf8'))
  ),
};

const hits = [];
let scanned = 0;
for (const [file, entries] of Object.entries(sources)) {
  scanned += entries.length;
  for (const { name, version } of entries) {
    const bad = denylist.find((d) => d.name === name && (d.versions.includes('*') || d.versions.includes(version)));
    if (bad) hits.push(`${file}: ${name}@${version} (${bad.note})`);
  }
}

if (scanned === 0) {
  console.error('check-malicious-packages: no lockfile entries were read; the parser or file paths are broken.');
  process.exit(2);
}
if (hits.length > 0) {
  console.error('Known-malicious package versions found:\n  ' + hits.join('\n  '));
  process.exit(1);
}
console.log(`check-malicious-packages: ${scanned} lockfile entries, ${denylist.length} denylist rules, no match.`);
