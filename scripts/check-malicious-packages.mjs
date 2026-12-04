#!/usr/bin/env node
/**
 * Fail when any lockfile pins a package version that is known to be malicious.
 * Dependency-free on purpose: it runs in the `security` job before any `npm ci`.
 *
 * Add new entries to scripts/malicious-packages.json (name + versions, or "*" for every version).
 * Source for the first entries: axios npm compromise, March 2026
 * https://www.csa.gov.sg/alerts-and-advisories/advisories/ad-2026-002/
 */
import { readFileSync, existsSync } from 'node:fs';

const denylist = JSON.parse(readFileSync('scripts/malicious-packages.json', 'utf8')).packages;

/** @returns {{name: string, version: string}[]} */
function fromPackageLock() {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => path.includes('node_modules/'))
    .map(([path, meta]) => ({ name: path.split('node_modules/').pop(), version: String(meta.version ?? '') }));
}

/** bun.lock entries look like: "name": ["name@1.2.3", ...] */
function fromBunLock() {
  if (!existsSync('bun.lock')) return [];
  const found = [];
  for (const m of readFileSync('bun.lock', 'utf8').matchAll(/\["((?:@[^/"]+\/)?[^@"]+)@([^"]+)"/g)) {
    found.push({ name: m[1], version: m[2] });
  }
  return found;
}

/** pip lock lines: `name==1.2.3 \` */
function fromPipLock(path) {
  if (!existsSync(path)) return [];
  const found = [];
  for (const m of readFileSync(path, 'utf8').matchAll(/^([A-Za-z0-9_.-]+)==([^\s\;]+)/gm)) {
    found.push({ name: m[1].toLowerCase().replace(/[_.]/g, '-'), version: m[2] });
  }
  return found;
}

const sources = {
  'package-lock.json': fromPackageLock(),
  'bun.lock': fromBunLock(),
  'telegram-voice-bot/requirements.lock': fromPipLock('telegram-voice-bot/requirements.lock'),
  'telegram-voice-bot/requirements-dev.lock': fromPipLock('telegram-voice-bot/requirements-dev.lock'),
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
