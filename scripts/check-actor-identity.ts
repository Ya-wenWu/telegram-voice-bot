import { resolveChatId, resolveUserId } from '../actorIdentity';

let failed = 0;
const eq = (n: string, got: unknown, want: unknown) => {
  if (got !== want) { failed++; console.error(`FAIL ${n}: got ${String(got)}, want ${String(want)}`); }
};
// Authenticated: client claims are ignored.
eq('auth ignores userId', resolveUserId(true, 999, {}), 123456);
eq('auth ignores chatId', resolveChatId(true, '999', 999, {}), 123456);
eq('auth uses configured actor', resolveUserId(true, 999, { WEB_ACTOR_USER_ID: '42' }), 42);
eq('auth chat follows actor', resolveChatId(true, '999', 999, { WEB_ACTOR_USER_ID: '42' }), 42);
eq('auth bad env falls back', resolveUserId(true, 1, { WEB_ACTOR_USER_ID: 'abc' }), 123456);
eq('auth negative env falls back', resolveUserId(true, 1, { WEB_ACTOR_USER_ID: '-5' }), 123456);
// Unauthenticated (local single-operator): behaviour unchanged.
eq('local keeps userId', resolveUserId(false, 777, {}), 777);
eq('local default', resolveUserId(false, undefined, {}), 123456);
eq('local NaN -> default', resolveUserId(false, 'x', {}), 123456);
eq('local chat defaults to user', resolveChatId(false, undefined, 777, {}), 777);
eq('local keeps chatId', resolveChatId(false, 'c1', 777, {}), 'c1');
if (failed) process.exit(1);
console.log('actor identity: 11 checks passed');
