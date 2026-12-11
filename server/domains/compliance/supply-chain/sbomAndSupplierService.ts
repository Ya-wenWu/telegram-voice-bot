import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PROJECT_ROOT } from './projectRoot.js';
import {
  VALID_CHECKLIST_IDS,
  DEFAULT_CHECKLIST_TEMPLATES,
  type AuditChecklistItem,
  type AutomatedControlCheck,
  type CycloneDxSbom,
  type PersistedChecklistState,
  type SbomComponent,
  type SupplierInventoryItem,
  type SupplierRiskTier,
} from './supplyChainTypes.js';

export const PACKAGE_JSON_PATH = path.resolve(PROJECT_ROOT, 'package.json');
const PY_REQ_PATH = path.resolve(PROJECT_ROOT, 'telegram-voice-bot', 'requirements.txt');
const PY_REQ_DEV_PATH = path.resolve(PROJECT_ROOT, 'telegram-voice-bot', 'requirements-dev.txt');

function resolveAuditStorePath(): string {
  const baseDir =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || os.tmpdir()
      : process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  const dir = path.join(baseDir, 'web-voice-bot');
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- AUDIT_STORE_PATH comes from OS state dir, never from request data
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'iso27036-checklist.json');
  } catch {
    return path.join(os.tmpdir(), 'web-voice-bot-iso27036-checklist.json');
  }
}

const AUDIT_STORE_PATH = resolveAuditStorePath();

export function loadPersistedChecklist(): PersistedChecklistState {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- AUDIT_STORE_PATH comes from OS state dir, never from request data
    if (!fs.existsSync(AUDIT_STORE_PATH)) return { items: {} };
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- AUDIT_STORE_PATH comes from OS state dir, never from request data
    const raw = fs.readFileSync(AUDIT_STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedChecklistState>;
    if (parsed && typeof parsed.items === 'object' && parsed.items !== null) {
      return { items: parsed.items as PersistedChecklistState['items'] };
    }
    return { items: {} };
  } catch {
    return { items: {} };
  }
}

function savePersistedChecklist(state: PersistedChecklistState): void {
  try {
    const tmpPath = `${AUDIT_STORE_PATH}.${process.pid}.tmp`;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- AUDIT_STORE_PATH comes from OS state dir, never from request data
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- AUDIT_STORE_PATH comes from OS state dir, never from request data
    fs.renameSync(tmpPath, AUDIT_STORE_PATH);
  } catch {
    // Best-effort persistence
  }
}

function sanitizeUrlHostOnly(rawUrl: string | undefined, fallback: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return fallback;
  try {
    const u = new URL(trimmed);
    const portPart = u.port ? `:${u.port}` : '';
    return `${u.protocol}//${u.hostname}${portPart}`;
  } catch {
    return fallback;
  }
}

export function isRealEnvValue(key: string): boolean {
  const val = (process.env[key] || '').trim();
  if (!val) return false;
  if (/^(?:your_|placeholder|changeme|example|xxx|test_key)/i.test(val)) return false;
  return true;
}

function encodeNpmPurl(name: string, version: string): string {
  const cleanedVersion = version.replace(/^[\^~>=<\s]+/, '') || 'unpinned';
  if (name.startsWith('@')) {
    const [scope, pkg] = name.split('/');
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg || '')}@${encodeURIComponent(cleanedVersion)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(cleanedVersion)}`;
}

function parsePythonRequirements(filePath: string, scope: 'required' | 'dev'): SbomComponent[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- callers pass fixed repo requirement files
  if (!fs.existsSync(filePath)) return [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- callers pass fixed repo requirement files
  const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
  const result: SbomComponent[] = [];
  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line || line.startsWith('-r ') || line.startsWith('--')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*(?:([=<>!~]+)\s*([^\s;]+))?/);
    if (!match) continue;
    const name = match[1];
    const op = match[2] || '';
    const ver = match[3] || '';
    const hasVersion = Boolean(ver);
    const versionDisplay = hasVersion ? `${op}${ver}` : 'unpinned';
    const purlVer = hasVersion ? ver : 'unpinned';
    result.push({
      type: 'library',
      name,
      version: versionDisplay,
      ecosystem: 'pypi',
      scope,
      pinned: hasVersion,
      purl: `pkg:pypi/${encodeURIComponent(name.toLowerCase())}@${encodeURIComponent(purlVer)}`,
    });
  }
  return result;
}

export function generateProjectSbom(): CycloneDxSbom {
  const components: SbomComponent[] = [];
  let appName = 'web-voice-bot';
  let appVersion = '1.0.0';

  if (fs.existsSync(PACKAGE_JSON_PATH)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8')) as {
        name?: string;
        version?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name) appName = pkg.name;
      if (pkg.version) appVersion = pkg.version;
      for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
        const pinned = Boolean(version && !/^(?:\*|latest)$/i.test(version.trim()));
        components.push({
          type: 'library',
          name,
          version: String(version),
          ecosystem: 'npm',
          scope: 'required',
          pinned,
          purl: encodeNpmPurl(name, String(version)),
        });
      }
      for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
        const pinned = Boolean(version && !/^(?:\*|latest)$/i.test(version.trim()));
        components.push({
          type: 'library',
          name,
          version: String(version),
          ecosystem: 'npm',
          scope: 'dev',
          pinned,
          purl: encodeNpmPurl(name, String(version)),
        });
      }
    } catch {
      // ignore malformed package.json
    }
  }

  components.push(...parsePythonRequirements(PY_REQ_PATH, 'required'));
  components.push(...parsePythonRequirements(PY_REQ_DEV_PATH, 'dev'));

  const npmRuntimeCount = components.filter((c) => c.ecosystem === 'npm' && c.scope === 'required').length;
  const npmDevCount = components.filter((c) => c.ecosystem === 'npm' && c.scope === 'dev').length;
  const pythonRuntimeCount = components.filter((c) => c.ecosystem === 'pypi' && c.scope === 'required').length;
  const pythonDevCount = components.filter((c) => c.ecosystem === 'pypi' && c.scope === 'dev').length;
  const unpinned = components.filter((c) => !c.pinned);

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      component: {
        type: 'application',
        name: appName,
        version: appVersion,
      },
      tools: [
        {
          vendor: 'Web Voice Bot',
          name: 'ISO27036-SBOM-Generator',
          version: '1.0.0',
        },
      ],
    },
    components: components.map((c) => ({
      type: 'library',
      name: c.name,
      version: c.version,
      scope: c.scope === 'required' ? 'required' : 'optional',
      purl: c.purl,
      properties: [
        { name: 'ecosystem', value: c.ecosystem },
        { name: 'dependency_scope', value: c.scope },
        { name: 'version_pinned', value: String(c.pinned) },
      ],
    })),
    summary: {
      totalComponents: components.length,
      npmRuntimeCount,
      npmDevCount,
      pythonRuntimeCount,
      pythonDevCount,
      unpinnedCount: unpinned.length,
      unpinnedNames: unpinned.map((u) => `${u.ecosystem}:${u.name}`),
    },
  };
}

export function buildSupplierRiskInventory(): SupplierInventoryItem[] {
  const ttsProvider = (process.env.TTS_PROVIDER || 'edge').trim().toLowerCase() || 'edge';
  const whisperCustomUrl = (process.env.WHISPER_URL || '').trim();

  return [
    {
      id: 'google-gemini',
      name: 'Google Gemini API',
      category: 'AI 對話與語音辨識（LLM / STT）',
      riskTier: 'high',
      dataExposure: '使用者文字提問、正規化語音內容、當日多輪上下文',
      configured: isRealEnvValue('GEMINI_API_KEY'),
      credentialEnvNames: ['GEMINI_API_KEY'],
      endpointSummary: 'https://generativelanguage.googleapis.com',
      slaRequirement: '24h 重大異常早期預警 / 72h 正式影響報告',
      offboardingAction: '撤銷 API Key、停用專案金鑰權限並驗證呼叫失效',
      controls: ['Prompt Injection 防護', '輸出金鑰遮罩', '僅後端代理呼叫'],
    },
    {
      id: 'telegram-bot-api',
      name: 'Telegram Bot API',
      category: '即時通訊入口（Messaging Ingress）',
      riskTier: 'high',
      dataExposure: 'Telegram User ID、文字與 OGG 語音訊息',
      configured:
        isRealEnvValue('TELEGRAM_BOT_TOKEN') ||
        isRealEnvValue('TELEGRAM_BOT_TOKENS') ||
        isRealEnvValue('BOTS_REGISTRY_JSON'),
      credentialEnvNames: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKENS'],
      endpointSummary: 'https://api.telegram.org',
      slaRequirement: '24h 憑證外洩緊急撤銷與通知',
      offboardingAction: '透過 @BotFather 執行 /revoke 並移除 Webhook 設定',
      controls: ['預設拒絕白名單 (ALLOWED_USER_IDS)', 'BotGuard 攔截 is_bot 帳號', '日誌 Token 遮罩'],
    },
    {
      id: 'whisper-stt',
      name: whisperCustomUrl ? '自建 Whisper STT 服務' : 'Groq / OpenAI 相容 Whisper STT',
      category: '語音轉文字引擎（STT）',
      riskTier: 'high',
      dataExposure: '16kHz 壓縮音訊串流與轉錄文字',
      configured: Boolean(whisperCustomUrl) || isRealEnvValue('WHISPER_API_KEY'),
      credentialEnvNames: whisperCustomUrl ? ['WHISPER_URL'] : ['WHISPER_API_KEY'],
      endpointSummary: whisperCustomUrl
        ? sanitizeUrlHostOnly(whisperCustomUrl, 'self-hosted')
        : sanitizeUrlHostOnly(process.env.WHISPER_API_BASE, 'https://api.groq.com'),
      slaRequirement: '24h 服務異常與漏洞通報',
      offboardingAction: '撤銷 STT API Key 並清除本機 TMP_DIR 暫存音訊',
      controls: ['音訊體積上限控管', 'FFmpeg 單執行緒隔離轉碼', '處理完畢自動清除暫存'],
    },
    {
      id: 'tts-provider',
      name:
        ttsProvider === 'openai'
          ? 'OpenAI 相容 TTS 服務'
          : ttsProvider === 'piper'
            ? '本機離線 Piper TTS'
            : 'Microsoft Edge-TTS 服務',
      category: '語音合成引擎（TTS）',
      riskTier: ttsProvider === 'piper' ? 'low' : 'medium',
      dataExposure: 'AI 回覆純文字內容（經敏感資訊遮罩後）',
      configured: ttsProvider === 'openai' ? isRealEnvValue('TTS_API_KEY') : true,
      credentialEnvNames: ttsProvider === 'openai' ? ['TTS_API_KEY'] : ['TTS_PROVIDER'],
      endpointSummary:
        ttsProvider === 'openai'
          ? sanitizeUrlHostOnly(process.env.TTS_API_BASE, 'https://api.openai.com')
          : ttsProvider === 'piper'
            ? 'local://piper'
            : 'wss://speech.platform.bing.com',
      slaRequirement: '24h 異常通知；逾時自動降級純文字回覆',
      offboardingAction: '撤銷 TTS API Key 並確認降級策略可用',
      controls: ['逾時安全降級純文字', '併發信號量限流', '敏感輸出預先過濾'],
    },
    {
      id: 'redis-store',
      name: 'Redis 配額與分散式租約服務',
      category: '快取與併發限流（Quota / Semaphore）',
      riskTier: 'medium',
      dataExposure: '使用者配額計數鍵值與短效資源租約（不含對話內容）',
      configured: Boolean((process.env.REDIS_URL || 'redis://127.0.0.1:6379/0').trim()),
      credentialEnvNames: ['REDIS_URL'],
      endpointSummary: sanitizeUrlHostOnly(process.env.REDIS_URL, 'redis://127.0.0.1:6379'),
      slaRequirement: 'Fail-Open 容錯降級；憑證外洩 24h 內輪換',
      offboardingAction: '輪換 Redis ACL 密碼並清除專案 keyspace',
      controls: ['連線失敗自動 Fail-Open', 'URL 內嵌密碼日誌遮罩', '租約 TTL 自動釋放'],
    },
  ];
}

export function updateChecklistItem(
  id: string,
  checked: boolean,
  note?: string
): { ok: boolean; error?: string; item?: AuditChecklistItem } {
  if (!VALID_CHECKLIST_IDS.has(id)) {
    return { ok: false, error: '無效的 ISO/IEC 27036 檢核項目編號。' };
  }
  const safeNote = String(note ?? '')
    .replace(/[\x00-\x1F\x7F]/g, '')
    .trim()
    .slice(0, 200);
  const state = loadPersistedChecklist();
  const updatedAt = new Date().toISOString();
  state.items[id] = {
    checked: Boolean(checked),
    note: safeNote,
    updatedAt,
  };
  savePersistedChecklist(state);

  const tpl = DEFAULT_CHECKLIST_TEMPLATES.find((t) => t.id === id)!;
  return {
    ok: true,
    item: {
      ...tpl,
      checked: Boolean(checked),
      note: safeNote,
      updatedAt,
    },
  };
}
