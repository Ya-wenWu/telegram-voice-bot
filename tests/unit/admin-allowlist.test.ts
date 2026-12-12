import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAllowlistChange } from '../../adminAllowlist';

describe('which /api/bot/config bodies change the allowlist', () => {
  it('ignores bodies that do not mention it', () => {
    assert.equal(isAllowlistChange({ TTS_VOICE: 'x' }), false);
  });
  it('treats echoing the masked value back as no change', () => {
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '****（共 2 個）' }), false);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '  ****' }), false);
  });
  it('treats any real value as a change, including odd types', () => {
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '123,456' }), true);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '' }), true);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: 123 }), true);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: null }), true);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: ['1'] }), true);
  });
});
