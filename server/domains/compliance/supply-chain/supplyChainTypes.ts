export type SupplierRiskTier = 'high' | 'medium' | 'low';

export interface SbomComponent {
  type: 'library';
  name: string;
  version: string;
  ecosystem: 'npm' | 'pypi';
  scope: 'required' | 'dev';
  pinned: boolean;
  purl: string;
}

export interface CycloneDxSbom {
  bomFormat: 'CycloneDX';
  specVersion: '1.5';
  serialNumber: string;
  version: number;
  metadata: {
    timestamp: string;
    component: {
      type: 'application';
      name: string;
      version: string;
    };
    tools: Array<{ vendor: string; name: string; version: string }>;
  };
  components: Array<{
    type: 'library';
    name: string;
    version: string;
    scope: 'required' | 'optional';
    purl: string;
    properties: Array<{ name: string; value: string }>;
  }>;
  summary: {
    totalComponents: number;
    npmRuntimeCount: number;
    npmDevCount: number;
    pythonRuntimeCount: number;
    pythonDevCount: number;
    unpinnedCount: number;
    unpinnedNames: string[];
  };
}

export interface SupplierInventoryItem {
  id: string;
  name: string;
  category: string;
  riskTier: SupplierRiskTier;
  dataExposure: string;
  configured: boolean;
  credentialEnvNames: string[];
  endpointSummary: string;
  slaRequirement: string;
  offboardingAction: string;
  controls: string[];
}

export interface AuditChecklistItem {
  id: string;
  group: 'contract_5_clauses' | 'offboarding_14d';
  code: string;
  title: string;
  isoRef: string;
  description: string;
  checked: boolean;
  note: string;
  updatedAt: string | null;
}

export interface AutomatedControlCheck {
  id: string;
  stage: 'pre_acquisition' | 'contracting' | 'monitoring' | 'offboarding';
  stageLabel: string;
  title: string;
  status: 'ok' | 'warning';
  detail: string;
}

export interface PersistedChecklistState {
  items: Record<string, { checked: boolean; note: string; updatedAt: string }>;
}

export const DEFAULT_CHECKLIST_TEMPLATES: Array<
  Omit<AuditChecklistItem, 'checked' | 'note' | 'updatedAt'>
> = [
  {
    id: 'clause_subcontracting',
    group: 'contract_5_clauses',
    code: 'CLAUSE-01',
    title: '分包管制條款（Sub-contracting）',
    isoRef: 'ISO/IEC 27036-2 / 27036-3',
    description: '未經甲方書面同意不得再轉包；經核准之分包商須承擔同等資安與保密義務。',
  },
  {
    id: 'clause_incident_sla',
    group: 'contract_5_clauses',
    code: 'CLAUSE-02',
    title: '24h 早期預警 / 72h 正式通報 SLA',
    isoRef: 'ISO/IEC 27035 / 30111 / CRA Art.14',
    description: '供應商發現影響系統或資料之事件或主動利用漏洞時，須於 24 小時內通知並配合根因調查。',
  },
  {
    id: 'clause_least_privilege_logs',
    group: 'contract_5_clauses',
    code: 'CLAUSE-03',
    title: '最小權限、MFA 與 180 天日誌留存',
    isoRef: 'ISO/IEC 27036-2 / ISO 27001',
    description: '禁止共用帳號、強制 MFA，操作與存取日誌至少留存 6 個月以上供稽核調閱。',
  },
  {
    id: 'clause_deliverable_sbom',
    group: 'contract_5_clauses',
    code: 'CLAUSE-04',
    title: '交付物無高危漏洞報告與 SBOM 清單',
    isoRef: 'ISO/IEC 27036-3 / CRA',
    description: '交付軟體／韌體前須附無高風險漏洞之 SAST／弱掃報告及 CycloneDX/SPDX SBOM。',
  },
  {
    id: 'clause_audit_offboarding',
    group: 'contract_5_clauses',
    code: 'CLAUSE-05',
    title: '實地／書面稽核權與 14 天退場銷毀',
    isoRef: 'ISO/IEC 27036-2 / 27036-4',
    description: '保留定期及事件觸發稽核權；終止後 14 天內清除全部資料並提供書面銷毀證明。',
  },
  {
    id: 'offboard_accounts',
    group: 'offboarding_14d',
    code: 'OFF-01',
    title: 'T+0 撤銷所有外包帳號、VPN 與 MFA 綁定',
    isoRef: 'ISO/IEC 27036-2 §7.5',
    description: '合約終止當日立即停用外包人員專屬存取權限並留存停用紀錄。',
  },
  {
    id: 'offboard_rotate_keys',
    group: 'offboarding_14d',
    code: 'OFF-02',
    title: 'T+1 輪換並作廢所有 API Key、Bot Token 與 Redis 密碼',
    isoRef: 'ISO/IEC 27036-4',
    description: '依序輪換 GEMINI_API_KEY、TELEGRAM_BOT_TOKEN、WHISPER/TTS 金鑰、WEB/ADMIN Token 與 Redis ACL。',
  },
  {
    id: 'offboard_purge_backups',
    group: 'offboarding_14d',
    code: 'OFF-03',
    title: 'T+3 清理測試環境備份、音訊暫存與殘留 .env',
    isoRef: 'ISO/IEC 27036-2 §7.5',
    description: '確認 TMP_DIR、STATE_DIR 及測試主機無殘留語音檔、對話備份或環境變數檔。',
  },
  {
    id: 'offboard_cod_archive',
    group: 'offboarding_14d',
    code: 'OFF-04',
    title: 'T+14 取得《資料安全銷毀證明》並封存最終 SBOM',
    isoRef: 'ISO/IEC 27036-2 / ERM',
    description: '歸檔雙方簽署之 Certificate of Destruction 與最終版 CycloneDX 1.5 SBOM 快照。',
  },
];

export const VALID_CHECKLIST_IDS = new Set(DEFAULT_CHECKLIST_TEMPLATES.map((t) => t.id));

export interface ParsedBlindSpotRow {
  traditional: string;
  failureReason: string;
  iso27036Remedy: string;
}

export interface ParsedLifecycleStage {
  step: string;
  title: string;
  bullets: string[];
}

export interface ParsedContractChecklistPoint {
  index: number;
  checklistId: string;
  title: string;
  description: string;
  checkedInArtifact: boolean;
}

export interface ParsedCrossStandardRow {
  standard: string;
  alignment: string;
  projectImplementation: string;
}

export interface ParsedContractAnnexClause {
  title: string;
  body: string;
}

export interface ParsedOffboardingStep {
  code: string;
  item: string;
  owner: string;
  deadline: string;
  evidence: string;
}

export interface ParsedArtifactSupplierRow {
  supplier: string;
  roleAndFlow: string;
  riskTierLabel: string;
  credentials: string;
  controlsAndSla: string;
  offboardingAction: string;
}

export interface RelatedArtifactMetadata {
  id: string;
  fileName: string;
  summary: string;
  updatedAt: string | null;
  userFacing: boolean;
  sizeBytes: number;
  isCurrent: boolean;
}

export interface GovernanceArtifactPayload {
  id: string;
  fileName: string;
  title: string;
  summary: string;
  updatedAt: string | null;
  userFacing: boolean;
  sourceAvailable: boolean;
  sizeBytes: number;
  introNotes: string[];
  blindSpots: ParsedBlindSpotRow[];
  lifecycleStages: ParsedLifecycleStage[];
  contractChecklistPoints: ParsedContractChecklistPoint[];
  artifactSupplierMatrix: ParsedArtifactSupplierRow[];
  crossStandardMatrix: ParsedCrossStandardRow[];
  contractAnnexClauses: ParsedContractAnnexClause[];
  offboardingTimeline: ParsedOffboardingStep[];
  relatedArtifacts: RelatedArtifactMetadata[];
  rawMarkdown: string;
}

export const CONTRACT_CLAUSE_IDS_BY_INDEX = [
  'clause_subcontracting',
  'clause_incident_sla',
  'clause_least_privilege_logs',
  'clause_deliverable_sbom',
  'clause_audit_offboarding',
] as const;
