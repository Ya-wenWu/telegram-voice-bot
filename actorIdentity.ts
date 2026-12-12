/**
 * Who is the caller? (Web / bridge layer)
 *
 * The browser used to choose its own `userId` / `chatId`, which is only identity-by-claim:
 * anyone able to call the API could read or write another user's history and quota bucket.
 * When `WEB_API_TOKEN` is configured and the request carries the matching bearer token, the
 * server now decides the identity (`WEB_ACTOR_USER_ID`, else the first id in `ALLOWED_USER_IDS`) and ignores the
 * client-supplied value. Without a token (loopback-only local use) the client value is
 * still accepted, as before, because there is only one local operator.
 *
 * This is single-operator identity binding, NOT multi-user authentication: one token maps to
 * one actor. Per-user tokens would be needed for real multi-tenancy.
 */
/** Never a guessable built-in id: 0 is not a valid Telegram user and is never on an allowlist. */
export const NO_ACTOR_USER_ID = 0;

function firstAllowedUserId(env: NodeJS.ProcessEnv): number | undefined {
  for (const part of (env.ALLOWED_USER_IDS ?? '').split(',')) {
    const t = part.trim();
    if (/^\d+$/.test(t)) {
      const n = Number.parseInt(t, 10);
      if (Number.isSafeInteger(n) && n > 0) return n;
    }
  }
  return undefined;
}

export function configuredActorId(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt((env.WEB_ACTOR_USER_ID ?? '').trim(), 10);
  if (Number.isSafeInteger(n) && n > 0) return n;
  return firstAllowedUserId(env) ?? NO_ACTOR_USER_ID;
}

export function resolveUserId(
  authenticated: boolean,
  requested: unknown,
  env: NodeJS.ProcessEnv = process.env
): number {
  if (authenticated) return configuredActorId(env);
  const n = Number(requested);
  return Number.isSafeInteger(n) && n > 0 ? n : configuredActorId(env);
}

export function resolveChatId(
  authenticated: boolean,
  requested: unknown,
  userId: number,
  env: NodeJS.ProcessEnv = process.env
): string | number {
  if (authenticated) return configuredActorId(env);
  if (requested === undefined || requested === null || requested === '' || requested === 0 || requested === '0') {
    return userId;
  }
  return requested as string | number;
}
