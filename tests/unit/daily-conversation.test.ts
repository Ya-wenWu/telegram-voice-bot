import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_DAILY_ROUND_TRIPS,
  applyDailyRetentionPolicy,
  getLocalDayKey,
} from '../../src/services/conversationStorage';
import { checkRateLimit } from '../../promptGuard';

type Turn = { id: number; text: string; dayKey?: string };

describe('daily conversation retention (what the user sees after a day of chatting)', () => {
  const today = '2026-12-10';
  const yesterday = '2026-12-09';

  it('keeps the whole conversation while it is short', () => {
    const turns: Turn[] = [
      { id: 1, text: '早安', dayKey: today },
      { id: 2, text: '今天要帶傘嗎', dayKey: today },
    ];
    const r = applyDailyRetentionPolicy(turns, today);
    assert.equal(r.retained.length, 2);
    assert.equal(r.evictedCount, 0);
  });

  it('keeps only the latest five exchanges and drops the oldest first', () => {
    const turns: Turn[] = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, text: `第 ${i + 1} 句`, dayKey: today }));
    const r = applyDailyRetentionPolicy(turns, today);
    assert.equal(MAX_DAILY_ROUND_TRIPS, 5);
    assert.deepEqual(r.retained.map((t) => t.id), [5, 6, 7, 8, 9]);
    assert.equal(r.evictedCount, 4);
  });

  it('starts fresh the next day', () => {
    const turns: Turn[] = [
      { id: 1, text: '昨天聊的', dayKey: yesterday },
      { id: 2, text: '昨天晚上聊的', dayKey: yesterday },
      { id: 3, text: '今天早上', dayKey: today },
    ];
    const r = applyDailyRetentionPolicy(turns, today);
    assert.deepEqual(r.retained.map((t) => t.id), [3]);
    assert.equal(r.dayRolloverCleared, true);
  });

  it('formats the day by the user local calendar date', () => {
    assert.equal(getLocalDayKey(new Date(2026, 11, 10, 23, 59)), '2026-12-10');
    assert.equal(getLocalDayKey(new Date(2026, 0, 5, 0, 1)), '2026-01-05');
  });
});

describe('per-address rate limit on the web API (a person clicking vs a script)', () => {
  it('lets a person send at a normal pace', () => {
    const key = `person-${Math.random()}`;
    for (let i = 0; i < 10; i += 1) assert.equal(checkRateLimit(key).allowed, true);
  });

  it('stops a script after 20 requests in a minute and says when to retry', () => {
    const key = `script-${Math.random()}`;
    let allowed = 0;
    let last = { allowed: true, retryAfterSec: 0 };
    for (let i = 0; i < 40; i += 1) {
      last = checkRateLimit(key);
      if (last.allowed) allowed += 1;
    }
    assert.equal(allowed, 20);
    assert.equal(last.allowed, false);
    assert.ok(last.retryAfterSec >= 1 && last.retryAfterSec <= 60);
  });

  it('does not let one noisy address block another', () => {
    const noisy = `noisy-${Math.random()}`;
    for (let i = 0; i < 30; i += 1) checkRateLimit(noisy);
    assert.equal(checkRateLimit(`quiet-${Math.random()}`).allowed, true);
  });
});
