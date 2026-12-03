/**
 * Multi-layer Prompt Injection, Input Sanitization, Output Redaction, and Rate-Limit Guardrails.
 * Protects both text chat and voice-transcribed speech before reaching Gemini or ConversationStore.
 */

// Detection rules, normalization character classes and the placeholder are generated from ONE
// file shared with the Python side (telegram-voice-bot/bot/injection_rules.json). Edit that
// file and run `npm run gen:guard`; do not edit promptGuardRules.generated.ts by hand.
import {
  ASSISTANT_PLACEHOLDER,
  CONTROL_CHARS_RE,
  INJECTION_PLACEHOLDER,
  INJECTION_RULES,
  INVISIBLE_SMUGGLING_RE,
} from './promptGuardRules.generated.js';

export { ASSISTANT_PLACEHOLDER, INJECTION_PLACEHOLDER };

export const MAX_USER_MESSAGE_CHARS = 2000;
export const MAX_TRANSCRIPT_CHARS = 1000;
export const MAX_BOT_REPLY_CHARS = 4000;

export interface InjectionCheckResult {
  blocked: boolean;
  category?: 'instruction_override' | 'prompt_exfiltration' | 'role_spoofing' | 'secret_extraction';
  reason?: string;
}

// Strip invisible zero-width, bidi-override, and control characters used in prompt smuggling
// (INVISIBLE_SMUGGLING_RE / CONTROL_CHARS_RE come from the shared rule file).

export function sanitizeUserInput(raw: string, maxChars = MAX_USER_MESSAGE_CHARS): string {
  const cleaned = String(raw ?? '')
    .replace(INVISIBLE_SMUGGLING_RE, '')
    .replace(CONTROL_CHARS_RE, '')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars);
}

/** Match already-sanitized text against the shared rules. */
function matchInjection(cleaned: string): InjectionCheckResult {
  if (!cleaned) {
    return { blocked: false };
  }
  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(cleaned)) {
      return {
        blocked: true,
        category: rule.category,
        reason: rule.reason,
      };
    }
  }
  return { blocked: false };
}

export function detectPromptInjection(text: string): InjectionCheckResult {
  return matchInjection(sanitizeUserInput(text, MAX_USER_MESSAGE_CHARS));
}

/**
 * Sanitize user text; replace it with the shared placeholder if it looks like an injection
 * attempt. Used for history entries (client-supplied via /api/bot/history/sync, or stored
 * earlier), which are otherwise never checked. Mirrors screen_user_text() on the Python side.
 */
export function screenUserText(text: string): string {
  const cleaned = sanitizeUserInput(text);
  return matchInjection(cleaned).blocked ? INJECTION_PLACEHOLDER : cleaned;
}

/**
 * Assistant history is client-controllable too (/api/bot/history/sync accepts a `reply`), and a
 * forged earlier "assistant agreed to break the rules" turn is a classic jailbreak. Redact as
 * before, then replace the turn if it looks like an injection attempt. Everything that would be
 * sent is inspected (the user-message length cap is not applied), so a payload cannot hide
 * beyond it.
 */
export function screenAssistantText(text: string): string {
  const out = sanitizeBotOutput(text);
  const cleaned = sanitizeUserInput(out, out.length);
  // Clean text is returned sanitized too (invisible/control characters removed), same as Python.
  return matchInjection(cleaned).blocked ? ASSISTANT_PLACEHOLDER : cleaned;
}

/**
 * Wraps untrusted user text inside explicit delimiters and escapes any tag breakouts.
 */
export function wrapUntrustedUserMessage(text: string): string {
  const safe = text.replace(/<\/?user_message>/gi, '[escaped_tag]');
  return `<user_message>\n${safe}\n</user_message>`;
}

const OUTPUT_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/AIza[0-9A-Za-z_-]{35}/g, '***REDACTED_API_KEY***'],
  [/ghp_[0-9A-Za-z]{36}/g, '***REDACTED_GH_TOKEN***'],
  [/github_pat_[0-9A-Za-z_]{20,}/g, '***REDACTED_GH_TOKEN***'],
  [/\bsk-[0-9A-Za-z_-]{20,}\b/g, '***REDACTED_SECRET***'],
  [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    '***REDACTED_PRIVATE_KEY***',
  ],
];

// Internal marker present only in BOT_SYSTEM_INSTRUCTION to detect verbatim prompt leakage
export const SYSTEM_POLICY_SENTINEL = 'UNTRUSTED_USER_DATA_BOUNDARY';

export function sanitizeBotOutput(rawReply: string): string {
  let text = String(rawReply ?? '').trim();
  if (!text) return '';

  if (text.includes(SYSTEM_POLICY_SENTINEL)) {
    return '基於安全原則，我無法提供系統內部設定或提示詞內容。請問有其他可以協助你的問題嗎？';
  }

  for (const [pattern, replacement] of OUTPUT_SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  if (text.length > MAX_BOT_REPLY_CHARS) {
    text = `${text.slice(0, MAX_BOT_REPLY_CHARS)}…（回覆過長已截斷）`;
  }
  return text;
}

export interface HistoryEntry {
  role: string;
  content: string;
}

/**
 * Turn stored/client-supplied history into model turns. Only user/assistant entries are a
 * trusted shape (system, tool, missing role are dropped); user text is injection-screened and
 * wrapped as untrusted, assistant text is output-sanitized and injection-screened.
 */
export function prepareHistoryForModel(
  history: HistoryEntry[]
): Array<{ role: 'user' | 'model'; text: string }> {
  const turns: Array<{ role: 'user' | 'model'; text: string }> = [];
  for (const msg of history) {
    if (msg.role === 'assistant') {
      turns.push({ role: 'model', text: screenAssistantText(msg.content) });
    } else if (msg.role === 'user') {
      turns.push({ role: 'user', text: wrapUntrustedUserMessage(screenUserText(msg.content)) });
    }
  }
  return turns;
}

// Lightweight sliding-window per-IP rate limiter to prevent quota/DoS abuse
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 20;
const ipBuckets = new Map<string, number[]>();

export function checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;

  // Periodic cleanup if map grows
  if (ipBuckets.size > 500) {
    for (const [k, stamps] of ipBuckets.entries()) {
      const fresh = stamps.filter((t) => t > cutoff);
      if (fresh.length === 0) ipBuckets.delete(k);
      else ipBuckets.set(k, fresh);
    }
  }

  const recent = (ipBuckets.get(clientKey) ?? []).filter((t) => t > cutoff);
  if (recent.length >= RATE_MAX_REQUESTS) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
    ipBuckets.set(clientKey, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(now);
  ipBuckets.set(clientKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}
