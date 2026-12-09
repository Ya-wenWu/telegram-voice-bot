/**
 * Client IP resolution.
 *
 * `X-Forwarded-For` is a plain request header: anyone connecting directly can set it to
 * anything, which would let them dodge per-IP rate limits (or frame another address).
 * So it is only honoured when the operator states a reverse proxy sits in front
 * (`TRUST_PROXY=1`). In that case the RIGHTMOST entry is used: it is the address the trusted
 * proxy itself observed, whereas everything to its left was supplied by the client.
 *
 * Without TRUST_PROXY the socket peer address is used. Behind a proxy that is not declared,
 * every client then shares the proxy's address, which makes rate limiting stricter, not weaker.
 */
export interface IpRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket: { remoteAddress?: string };
}

export function isTrustedProxyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.TRUST_PROXY || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

export function resolveClientIp(req: IpRequest, env: NodeJS.ProcessEnv = process.env): string {
  const peer = req.socket.remoteAddress || req.ip || 'unknown';
  if (!isTrustedProxyConfigured(env)) return peer;
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd.join(',') : fwd;
  if (typeof raw !== 'string') return peer;
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : peer;
}
