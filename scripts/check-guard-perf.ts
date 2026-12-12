import { INJECTION_RULES } from '../promptGuardRules.generated';

// ReDoS guard: every rule must stay (near-)linear on adversarial input. A quadratic rule took
// ~550 ms at 32k newlines; linear rules stay in single-digit ms. Limit is generous for CI noise.
const N = 32000;
const LIMIT_MS = 150;
const seeds = ['reveal ', 'show me ', ' ', 'a', '\n', '\t', 'x ', '你', '忽略 ', 'ignore ', '\n  ', '###'];
let failed = 0;
for (const rule of INJECTION_RULES) {
  let worst = 0;
  let worstSeed = '';
  for (const seed of seeds) {
    for (const tail of ['', '!']) {
      const input = seed.repeat(Math.ceil(N / seed.length)).slice(0, N) + tail;
      const t0 = performance.now();
      rule.pattern.test(input);
      const dt = performance.now() - t0;
      if (dt > worst) {
        worst = dt;
        worstSeed = JSON.stringify(seed);
      }
    }
  }
  if (worst > LIMIT_MS) {
    failed++;
    console.error(`FAIL ${rule.category}: ${worst.toFixed(1)} ms on ${worstSeed} (limit ${LIMIT_MS})`);
  }
}
if (failed) process.exit(1);
console.log(`guard perf: ${INJECTION_RULES.length} rules linear at ${N} chars`);
