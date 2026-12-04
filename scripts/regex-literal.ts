/** Helpers for emitting regex literals from the shared rule file (see gen-prompt-guard-rules.ts). */

// Rule patterns are used with .test(): a `g` or `y` flag would make that stateful and skip
// matches on alternating calls, so only these flags are allowed for detection rules.
const RULE_FLAGS = new Set(['i', 'm']);

export function assertRuleFlags(flags: string): void {
  for (const f of flags) {
    if (!RULE_FLAGS.has(f)) {
      throw new Error(`Rule flag "${f}" is not allowed (only i, m); stateful flags break .test()`);
    }
  }
}

/** Render `pattern`/`flags` as a regex literal, escaping every `/` that is not already escaped. */
export function regexLiteral(pattern: string, flags: string): string {
  // A raw line terminator inside a regex literal is a syntax error; rules must use \n etc.
  if (/[\n\r\u2028\u2029]/.test(pattern)) {
    throw new Error('Pattern contains a raw line terminator; write it as an escape (\\n)');
  }
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      // keep an escape pair (e.g. \/ or \\) together so the next char is never re-interpreted
      out += ch + (pattern[i + 1] ?? '');
      i += 1;
    } else if (ch === '/') {
      out += '\\/';
    } else {
      out += ch;
    }
  }
  return `/${out}/${flags}`;
}
