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
import { fileURLToPath } from 'node:url';

/**
 * Each parser takes the file TEXT and returns {name, version}[]. Files are read below with
 * literal paths, and a missing lockfile is an error (never silently skipped).
 */
export function fromPackageLock(text) {
  const lock = JSON.parse(text);
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => path.includes('node_modules/'))
    .map(([path, meta]) => ({ name: path.split('node_modules/').pop(), version: String(meta.version ?? '') }));
}

/** bun.lock lines look like:   "name": ["name@1.2.3", "", {...}, "sha512-..."], */
export function fromBunLock(text) {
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
export function fromPipLock(text) {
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

/**
 * Match every lockfile's entries against the denylist.
 * `empty` lists files that parsed to zero entries: a parser that silently breaks on one file must
 * not be masked by the other files still yielding entries.
 */
export function scanSources(sources, denylist) {
  const hits = [];
  const empty = [];
  let scanned = 0;
  for (const [file, entries] of Object.entries(sources)) {
    if (entries.length === 0) empty.push(file);
    scanned += entries.length;
    for (const { name, version } of entries) {
      const bad = denylist.find((d) => d.name === name && (d.versions.includes('*') || d.versions.includes(version)));
      if (bad) hits.push(`${file}: ${name}@${version} (${bad.note})`);
    }
  }
  return { hits, empty, scanned };
}

function readLockfile(label, read) {
  try {
    return read();
  } catch (err) {
    console.error(`check-malicious-packages: cannot read ${label}: ${err.message}`);
    process.exit(2);
  }
}

function main() {
  const denylist = JSON.parse(readFileSync('scripts/malicious-packages.json', 'utf8')).packages;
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

  const { hits, empty, scanned } = scanSources(sources, denylist);
  if (empty.length > 0) {
    console.error(`check-malicious-packages: parsed to zero entries (parser or file is broken): ${empty.join(', ')}`);
    process.exit(2);
  }
  if (hits.length > 0) {
    console.error('Known-malicious package versions found:\n  ' + hits.join('\n  '));
    process.exit(1);
  }
  console.log(`check-malicious-packages: ${scanned} lockfile entries in ${Object.keys(sources).length} files, ${denylist.length} denylist rules, no match.`);
}

// Run only when executed directly, so the tests can import the parsers and scanSources.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
