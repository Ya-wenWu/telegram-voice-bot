import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromBunLock, fromPipLock, fromPackageLock, scanSources } from '../../scripts/check-malicious-packages.mjs';

const deny = [{ name: 'axios', versions: ['1.14.1'], note: 'compromised' }, { name: 'evil', versions: ['*'], note: 'all' }];

describe('malicious package scan', () => {
  it('finds a denylisted pinned version and an any-version rule', () => {
    const r = scanSources(
      { a: [{ name: 'axios', version: '1.14.1' }, { name: 'axios', version: '1.14.0' }], b: [{ name: 'evil', version: '9' }] },
      deny
    );
    assert.equal(r.hits.length, 2);
    assert.deepEqual(r.empty, []);
  });
  it('reports a file that parsed to zero entries even when other files have entries', () => {
    const r = scanSources({ ok: [{ name: 'x', version: '1' }], broken: [] }, deny);
    assert.deepEqual(r.empty, ['broken']);
    assert.equal(r.scanned, 1);
  });
  it('parsers return entries for real lockfile shapes and nothing for garbage', () => {
    assert.equal(fromPackageLock(JSON.stringify({ packages: { 'node_modules/a': { version: '1.0.0' } } })).length, 1);
    assert.equal(fromBunLock('    "a": ["a@1.0.0", "", {}, "sha512-x"],\n').length, 1);
    assert.equal(fromPipLock('httpx==0.29.0 \\\n    --hash=sha256:aa\n').length, 1);
    assert.equal(fromPipLock('this is not a lockfile\n').length, 0);
    assert.equal(fromBunLock('garbage').length, 0);
  });
});
