import { resolveChatId, resolveUserId } from '../actorIdentity';

let failed = 0;
const eq = (n: string, got: unknown, want: unknown) => {
  if (got !== want) { failed++; console.error(`FAIL ${n}: got ${String(got)}, want ${String(want)}`); }
};
// Authenticated: client claims are ignored; no guessable built-in identity exists.
const A = { ALLOWED_USER_IDS: '777, 888' };
eq('auth ignores userId', resolveUserId(true, 999, A), 777);
eq('auth ignores chatId', resolveChatId(true, '999', 999, A), 777);
eq('auth uses configured actor', resolveUserId(true, 999, { WEB_ACTOR_USER_ID: '42' }), 42);
eq('auth chat follows actor', resolveChatId(true, '999', 999, { WEB_ACTOR_USER_ID: '42' }), 42);
eq('auth bad env falls back to first allowed', resolveUserId(true, 1, { ...A, WEB_ACTOR_USER_ID: 'abc' }), 777);
eq('auth negative env falls back', resolveUserId(true, 1, { ...A, WEB_ACTOR_USER_ID: '-5' }), 777);
eq('auth nothing configured -> 0 (never allowlisted)', resolveUserId(true, 1, {}), 0);
eq('auth junk allowlist -> 0', resolveUserId(true, 1, { ALLOWED_USER_IDS: 'x,-3,0' }), 0);
// Unauthenticated (local single-operator): the client's own valid id is still accepted.
eq('local keeps userId', resolveUserId(false, 777, {}), 777);
eq('local missing -> first allowed', resolveUserId(false, undefined, A), 777);
eq('local zero -> first allowed', resolveUserId(false, 0, A), 777);
eq('local NaN -> first allowed', resolveUserId(false, 'x', A), 777);
eq('local negative -> first allowed', resolveUserId(false, -5, A), 777);
eq('local nothing configured -> 0', resolveUserId(false, undefined, {}), 0);
eq('local chat defaults to user', resolveChatId(false, undefined, 777, {}), 777);
eq('local chat 0 defaults to user', resolveChatId(false, 0, 777, {}), 777);
eq('local keeps chatId', resolveChatId(false, 'c1', 777, {}), 'c1');
if (failed) process.exit(1);
console.log('actor identity: 17 checks passed');
