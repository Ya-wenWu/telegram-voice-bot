import { isBotApiPath } from '../src/services/botGuardClient';

const ok = ['/api/bot/chat', '/api/bot/history?botId=a&chatId=1', '/api/bot/history/sync'];
const bad = [
  'https://evil.example/api/bot/chat',
  '//evil.example/api/bot/chat',
  '/api/other',
  '/api/bot/../admin',
  '/api/bot/..%2f',
  '/api/bot/%2e%2e/admin',
  'api/bot/chat',
  '/api/bot\\..\\x',
  '',
];
let failed = 0;
for (const u of ok) if (!isBotApiPath(u)) { failed++; console.error('FAIL should allow', u); }
for (const u of bad) if (isBotApiPath(u)) { failed++; console.error('FAIL should reject', u); }
if (failed) process.exit(1);
console.log('bot guard fetch: path checks passed');
