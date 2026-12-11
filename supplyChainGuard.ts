/**
 * ISO/IEC 27036 Supply Chain Security, CycloneDX 1.5 SBOM Generator,
 * Supplier Risk Inventory, 5-Clause Contract Attestation, and 14-Day Offboarding Tracker.
 *
 * Security invariants:
 * - Reads ONLY fixed project manifest files (package.json, telegram-voice-bot/requirements*.txt).
 * - NEVER outputs real API keys, tokens, or Redis passwords (strictly boolean/masked metadata).
 * - Persists audit checklist state atomically into a bounded local state file.
 */

// Backward-compatible facade: logic lives in server/domains/compliance/supply-chain/.
export type {
  AuditChecklistItem,
  AutomatedControlCheck,
  CycloneDxSbom,
  GovernanceArtifactPayload,
  ParsedArtifactSupplierRow,
  ParsedBlindSpotRow,
  ParsedContractAnnexClause,
  ParsedContractChecklistPoint,
  ParsedCrossStandardRow,
  ParsedLifecycleStage,
  ParsedOffboardingStep,
  RelatedArtifactMetadata,
  SbomComponent,
  SupplierInventoryItem,
  SupplierRiskTier,
} from './server/domains/compliance/supply-chain/supplyChainTypes.js';
export {
  buildSupplierRiskInventory,
  generateProjectSbom,
  updateChecklistItem,
} from './server/domains/compliance/supply-chain/sbomAndSupplierService.js';
export { buildIso27036AuditSnapshot } from './server/domains/compliance/supply-chain/iso27036AuditService.js';
export { loadIso27036GovernanceArtifact } from './server/domains/compliance/supply-chain/governanceArtifactParser.js';
