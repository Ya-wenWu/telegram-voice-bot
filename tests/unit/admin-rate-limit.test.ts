import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import { createAdminRateLimiter } from '../../adminRateLimit';

async function withServer(
  limit: number,
  ipOf: (req: express.Request) => string,
  run: (url: string) => Promise<void>
) {
  const app = express();
  app.post('/admin', createAdminRateLimiter(ipOf, { limit, windowMs: 60_000 }), (_req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin`);
  } finally {
    server.close();
  }
}

describe('admin route rate limit', () => {
  it('allows up to the limit, then answers 429 with a Retry-After hint', async () => {
    await withServer(3, () => '10.0.0.1', async (url) => {
      const codes: number[] = [];
      let last!: Response;
      for (let i = 0; i < 5; i++) {
        last = await fetch(url, { method: 'POST' });
        codes.push(last.status);
      }
      assert.deepEqual(codes, [200, 200, 200, 429, 429]);
      assert.ok(last.headers.get('retry-after'));
    });
  });

  it('counts each client address separately (taken from the injected resolver)', async () => {
    let who = 'a';
    await withServer(1, () => who, async (url) => {
      assert.equal((await fetch(url, { method: 'POST' })).status, 200);
      assert.equal((await fetch(url, { method: 'POST' })).status, 429);
      who = 'b';
      assert.equal((await fetch(url, { method: 'POST' })).status, 200);
    });
  });
});
