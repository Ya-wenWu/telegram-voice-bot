import { resolveClientIp, type IpRequest } from '../clientIp';

const req = (xff: string | undefined, peer = '10.0.0.5'): IpRequest => ({
  headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  socket: { remoteAddress: peer },
});
let failed = 0;
function eq(name: string, got: string, want: string): void {
  if (got !== want) {
    failed++;
    console.error(`FAIL ${name}: got ${got}, want ${want}`);
  }
}
// Not trusted: a spoofed header must be ignored.
eq('untrusted ignores XFF', resolveClientIp(req('1.2.3.4'), {}), '10.0.0.5');
eq('TRUST_PROXY=0 ignores XFF', resolveClientIp(req('1.2.3.4'), { TRUST_PROXY: '0' }), '10.0.0.5');
// Trusted: rightmost entry (appended by our proxy), not the client-controlled leftmost.
eq('trusted uses rightmost', resolveClientIp(req('6.6.6.6, 203.0.113.9'), { TRUST_PROXY: '1' }), '203.0.113.9');
eq('trusted single entry', resolveClientIp(req('203.0.113.9'), { TRUST_PROXY: 'true' }), '203.0.113.9');
eq('trusted no header -> peer', resolveClientIp(req(undefined), { TRUST_PROXY: '1' }), '10.0.0.5');
eq('trusted empty header -> peer', resolveClientIp(req(' , '), { TRUST_PROXY: '1' }), '10.0.0.5');
eq('no peer info', resolveClientIp({ headers: {}, socket: {} }, {}), 'unknown');
if (failed) process.exit(1);
console.log('client ip: 7 checks passed');
