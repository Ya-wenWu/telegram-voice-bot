import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

/**
 * Rate limit for the admin-only routes (/api/bot/config, /bots, /run-tests).
 *
 * These routes check ADMIN_API_TOKEN, so without a cap anyone who reaches them could guess the
 * token as fast as the 800 ms per-path debounce allows. Every request counts, valid or not:
 * an operator changing settings never needs more than a handful per minute.
 *
 * The client address comes from the shared `getClientIp` (so X-Forwarded-For is honoured only
 * when TRUST_PROXY=1), not from express's own `req.ip`.
 */
export function createAdminRateLimiter(
  getClientIp: (req: Request) => string,
  options: { limit?: number; windowMs?: number } = {}
): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs ?? 60_000,
    limit: options.limit ?? 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    message: { error: '管理端點請求過於頻繁，請稍後再試。' },
  });
}
