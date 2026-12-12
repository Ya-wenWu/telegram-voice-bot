import fs from 'fs';
import path from 'path';
import { PROJECT_ROOT } from './projectRoot.js';
import { loadIso27036GovernanceArtifact } from './governanceArtifactParser.js';
import {
  buildSupplierRiskInventory,
  generateProjectSbom,
  isRealEnvValue,
  loadPersistedChecklist,
} from './sbomAndSupplierService.js';
import {
  DEFAULT_CHECKLIST_TEMPLATES,
  type AuditChecklistItem,
  type AutomatedControlCheck,
} from './supplyChainTypes.js';

export function buildIso27036AuditSnapshot() {
  const sbom = generateProjectSbom();
  const suppliers = buildSupplierRiskInventory();
  const persisted = loadPersistedChecklist();

  const checklist: AuditChecklistItem[] = DEFAULT_CHECKLIST_TEMPLATES.map((tpl) => {
    const saved = persisted.items[tpl.id];
    return {
      ...tpl,
      checked: saved ? Boolean(saved.checked) : false,
      note: saved?.note ?? '',
      updatedAt: saved?.updatedAt ?? null,
    };
  });

  const gitHookPresent = fs.existsSync(path.resolve(PROJECT_ROOT, '.githooks', 'pre-commit'));
  const gitignorePresent = fs.existsSync(path.resolve(PROJECT_ROOT, '.gitignore'));
  const botGuardOn = (process.env.BOT_GUARD_ENABLED || 'true').trim().toLowerCase() !== 'false';
  const webTokenSet = isRealEnvValue('WEB_API_TOKEN');
  const adminTokenSet = isRealEnvValue('ADMIN_API_TOKEN');

  const automatedControls: AutomatedControlCheck[] = [
    {
      id: 'ctrl_supplier_tiering',
      stage: 'pre_acquisition',
      stageLabel: '1. 採購前評估與分級',
      title: '外部供應商風險分級盤點',
      status: 'ok',
      detail: `已納管 ${suppliers.length} 項外部服務供應商（高風險 ${
        suppliers.filter((s) => s.riskTier === 'high').length
      }、中風險 ${suppliers.filter((s) => s.riskTier === 'medium').length}），並記錄各服務憑證變數與退場動作。`,
    },
    {
      id: 'ctrl_sbom_pinning',
      stage: 'monitoring',
      stageLabel: '3. 履約監控與 SBOM',
      title: 'CycloneDX 1.5 SBOM 與套件版本鎖定',
      status: sbom.summary.unpinnedCount === 0 ? 'ok' : 'warning',
      detail:
        sbom.summary.unpinnedCount === 0
          ? `已盤點 ${sbom.summary.totalComponents} 項 npm/PyPI 元件，全部具備版本範圍宣告並支援一鍵匯出 CycloneDX 1.5 SBOM。`
          : `已盤點 ${sbom.summary.totalComponents} 項元件（npm ${
              sbom.summary.npmRuntimeCount + sbom.summary.npmDevCount
            } / PyPI ${
              sbom.summary.pythonRuntimeCount + sbom.summary.pythonDevCount
            }），其中 ${sbom.summary.unpinnedCount} 項開發相依套件尚未鎖定版本（${sbom.summary.unpinnedNames.join(
              '、'
            )}）。`,
    },
    {
      id: 'ctrl_access_botguard',
      stage: 'monitoring',
      stageLabel: '3. 履約監控與最小權限',
      title: '存取保護、反惡意機器人與機敏防外洩',
      status: gitHookPresent && gitignorePresent && botGuardOn ? 'ok' : 'warning',
      detail: `防惡意機器人：${botGuardOn ? '啟用' : '停用'} · Git 防外洩 Hook：${
        gitHookPresent && gitignorePresent ? '就緒' : '未完整啟用'
      } · 遠端 API Token：${webTokenSet ? '已設定' : '僅限本機/雲端沙盒'} · 管理端點 Token：${
        adminTokenSet ? '已啟用' : '選填未啟用'
      }。`,
    },
    {
      id: 'ctrl_contract_sla_attestation',
      stage: 'contracting',
      stageLabel: '2. 合約與通報 SLA 綁定',
      title: '委外合約 5 大保命條款檢核完成度',
      status:
        checklist.filter((c) => c.group === 'contract_5_clauses' && c.checked).length === 5
          ? 'ok'
          : 'warning',
      detail: `已完成 ${
        checklist.filter((c) => c.group === 'contract_5_clauses' && c.checked).length
      }/5 項合約條款確認（含 24h 早期預警／72h 正式通報 SLA 與分包限制）。`,
    },
    {
      id: 'ctrl_offboarding_readiness',
      stage: 'offboarding',
      stageLabel: '4. 委外終止與 14 天退場',
      title: '退場憑證輪換與資料銷毀程序就緒度',
      status:
        checklist.filter((c) => c.group === 'offboarding_14d' && c.checked).length === 4
          ? 'ok'
          : 'warning',
      detail: `已完成 ${
        checklist.filter((c) => c.group === 'offboarding_14d' && c.checked).length
      }/4 項退場銷毀檢核（含 T+0 帳號撤銷、T+1 金鑰輪換與 T+14 銷毀證明歸檔）。`,
    },
  ];

  const contractChecked = checklist.filter(
    (c) => c.group === 'contract_5_clauses' && c.checked
  ).length;
  const offboardChecked = checklist.filter(
    (c) => c.group === 'offboarding_14d' && c.checked
  ).length;
  const governanceArtifact = loadIso27036GovernanceArtifact();

  return {
    generatedAt: new Date().toISOString(),
    standard: 'ISO/IEC 27036 (Parts 1-4)',
    crossStandards: ['ISO/IEC 27035', 'ISO/IEC 30111', 'EU CRA / NIS2 / DORA', 'ISO/IEC 27001 / ERM'],
    sbomSummary: sbom.summary,
    suppliers,
    automatedControls,
    checklist,
    governanceArtifact,
    summary: {
      totalSuppliers: suppliers.length,
      highRiskSuppliers: suppliers.filter((s) => s.riskTier === 'high').length,
      totalSbomComponents: sbom.summary.totalComponents,
      unpinnedSbomComponents: sbom.summary.unpinnedCount,
      contractClausesCompleted: contractChecked,
      contractClausesTotal: 5,
      offboardingCompleted: offboardChecked,
      offboardingTotal: 4,
    },
  };
}
