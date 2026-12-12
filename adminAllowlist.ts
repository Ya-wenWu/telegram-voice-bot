/**
 * Whether a /api/bot/config body asks to change the allowlist.
 *
 * The browser only ever sees the allowlist masked ("****（共 N 個）"), so a body that merely
 * echoes the mask back is not a change. Anything else that names ALLOWED_USER_IDS is, and
 * changing who may use the bot must be authenticated (BotGuard is a speed bump, not auth).
 */
export function isAllowlistChange(body: Record<string, unknown>): boolean {
  if (!('ALLOWED_USER_IDS' in body)) return false;
  const v = body.ALLOWED_USER_IDS;
  return !(typeof v === 'string' && v.trim().startsWith('****'));
}
