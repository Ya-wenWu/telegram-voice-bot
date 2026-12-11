import fs from 'fs';
import path from 'path';
import { PROJECT_ROOT } from './projectRoot.js';
import {
  CONTRACT_CLAUSE_IDS_BY_INDEX,
  type GovernanceArtifactPayload,
  type ParsedBlindSpotRow,
  type ParsedContractAnnexClause,
  type ParsedContractChecklistPoint,
  type ParsedCrossStandardRow,
  type ParsedLifecycleStage,
  type ParsedOffboardingStep,
  type ParsedArtifactSupplierRow,
  type RelatedArtifactMetadata,
} from './supplyChainTypes.js';

const GOVERNANCE_ARTIFACT_FILENAME = 'iso27036_supply_chain_governance.md';
function stripMarkdownInline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function locateArtifactsBrainDir(): string | null {
  const brainRoot = path.resolve(PROJECT_ROOT, '.aistudio', 'artifacts', 'brain');
  try {
    if (!fs.existsSync(brainRoot) || !fs.statSync(brainRoot).isDirectory()) return null;
    const entries = fs.readdirSync(brainRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Strict containment check
      const candidateDir = path.resolve(brainRoot, entry.name);
      if (!candidateDir.startsWith(`${brainRoot}${path.sep}`)) continue;
      const targetFile = path.resolve(candidateDir, GOVERNANCE_ARTIFACT_FILENAME);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- targetFile is resolved under brainRoot and prefix-checked just above
      if (targetFile.startsWith(`${candidateDir}${path.sep}`) && fs.existsSync(targetFile)) {
        return candidateDir;
      }
    }
    // Fallback to first valid brain directory if governance md wasn't found in a specific one
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidateDir = path.resolve(brainRoot, entry.name);
      if (candidateDir.startsWith(`${brainRoot}${path.sep}`)) {
        return candidateDir;
      }
    }
  } catch {
    // Fall through to docs/ fallback
  }
  const docsFallbackDir = path.resolve(PROJECT_ROOT, 'docs');
  try {
    const fallbackFile = path.resolve(docsFallbackDir, GOVERNANCE_ARTIFACT_FILENAME);
    if (fallbackFile.startsWith(`${docsFallbackDir}${path.sep}`) && fs.existsSync(fallbackFile)) {
      return docsFallbackDir;
    }
  } catch {
    return null;
  }
  return null;
}

function extractH3Section(markdown: string, headingKeyword: string): string {
  const lines = markdown.split(/\r?\n/);
  let capturing = false;
  const collected: string[] = [];
  for (const line of lines) {
    if (/^###\s+/.test(line)) {
      if (capturing) break;
      if (line.includes(headingKeyword)) {
        capturing = true;
      }
      continue;
    }
    if (capturing && /^##\s+/.test(line)) {
      break;
    }
    if (capturing) {
      collected.push(line);
    }
  }
  return collected.join('\n').trim();
}

function parseMarkdownTableRows(sectionText: string): string[][] {
  const lines = sectionText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|') && l.endsWith('|'));

  if (lines.length < 3) return [];
  const rows: string[][] = [];
  // Skip header row (0) and separator row (1)
  for (let i = 2; i < lines.length; i += 1) {
    const cells = lines[i]
      .slice(1, -1)
      .split('|')
      .map((cell) => stripMarkdownInline(cell));
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  return rows;
}

function parseLifecycleStages(sectionText: string): ParsedLifecycleStage[] {
  const stages: ParsedLifecycleStage[] = [];
  let current: ParsedLifecycleStage | null = null;
  for (const rawLine of sectionText.split(/\r?\n/)) {
    const stageMatch = rawLine.match(/^\s*(\d+)\.\s+\*\*(.+?)\*\*\s*$/);
    if (stageMatch) {
      current = {
        step: stageMatch[1].padStart(2, '0'),
        title: stripMarkdownInline(stageMatch[2]),
        bullets: [],
      };
      stages.push(current);
      continue;
    }
    const bulletMatch = rawLine.match(/^\s*-\s+(.+)$/);
    if (bulletMatch && current) {
      current.bullets.push(stripMarkdownInline(bulletMatch[1]));
    }
  }
  return stages;
}

function parseContractChecklistPoints(sectionText: string): ParsedContractChecklistPoint[] {
  const points: ParsedContractChecklistPoint[] = [];
  for (const rawLine of sectionText.split(/\r?\n/)) {
    const match = rawLine.match(/^\s*-\s+\[([ xX])\]\s+\*\*(.+?)\*\*[：:]\s*(.+)$/);
    if (!match) continue;
    const checkedInArtifact = match[1].toLowerCase() === 'x';
    const rawHeading = stripMarkdownInline(match[2]).replace(/^\d+\.\s*/, '');
    const description = stripMarkdownInline(match[3]);
    const idx = points.length;
    const checklistId =
      CONTRACT_CLAUSE_IDS_BY_INDEX[idx] ?? `clause_artifact_${idx + 1}`;
    points.push({
      index: idx + 1,
      checklistId,
      title: rawHeading,
      description,
      checkedInArtifact,
    });
  }
  return points;
}

function parseContractAnnexClauses(sectionText: string): ParsedContractAnnexClause[] {
  const clauses: ParsedContractAnnexClause[] = [];
  let currentTitle = '';
  let currentBody: string[] = [];

  const flush = () => {
    if (currentTitle && currentBody.length > 0) {
      clauses.push({
        title: stripMarkdownInline(currentTitle),
        body: stripMarkdownInline(currentBody.join(' ')),
      });
    }
    currentTitle = '';
    currentBody = [];
  };

  for (const rawLine of sectionText.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/^\s*>\s?/, '').trim();
    if (!cleaned) {
      flush();
      continue;
    }
    const titleMatch = cleaned.match(/^\*\*(第\s*\d+\s*條[^*]*)\*\*$/);
    if (titleMatch) {
      flush();
      currentTitle = titleMatch[1];
      continue;
    }
    if (currentTitle) {
      currentBody.push(cleaned);
    }
  }
  flush();
  return clauses;
}

function listRelatedArtifacts(brainDir: string): RelatedArtifactMetadata[] {
  const related: RelatedArtifactMetadata[] = [];
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
    const entries = fs.readdirSync(brainDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const mdPath = path.resolve(brainDir, entry.name);
      if (!mdPath.startsWith(`${brainDir}${path.sep}`)) continue;
      const metaPath = `${mdPath}.metadata.json`;
      let summary = '';
      let updatedAt: string | null = null;
      let userFacing = true;

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
      if (fs.existsSync(metaPath)) {
        try {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
          const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
            summary?: string;
            updatedAt?: string;
            userFacing?: boolean;
          };
          summary = String(parsed.summary ?? '').trim();
          updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;
          userFacing = parsed.userFacing !== false;
        } catch {
          // ignore malformed metadata json
        }
      }

      if (!userFacing) continue;
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
      const stat = fs.statSync(mdPath);
      related.push({
        id: entry.name.replace(/\.md$/i, ''),
        fileName: entry.name,
        summary: summary || entry.name,
        updatedAt: updatedAt || stat.mtime.toISOString(),
        userFacing,
        sizeBytes: stat.size,
        isCurrent: entry.name === GOVERNANCE_ARTIFACT_FILENAME,
      });
    }
  } catch {
    return [];
  }
  return related.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  });
}

export function loadIso27036GovernanceArtifact(): GovernanceArtifactPayload {
  const brainDir = locateArtifactsBrainDir();
  const mdPath = brainDir ? path.resolve(brainDir, GOVERNANCE_ARTIFACT_FILENAME) : null;
  const metaPath = mdPath ? `${mdPath}.metadata.json` : null;

  let rawMarkdown = '';
  let sizeBytes = 0;
  let sourceAvailable = false;
  let fileMtime: string | null = null;

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
  if (mdPath && fs.existsSync(mdPath)) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
      rawMarkdown = fs.readFileSync(mdPath, 'utf-8');
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
      const stat = fs.statSync(mdPath);
      sizeBytes = stat.size;
      fileMtime = stat.mtime.toISOString();
      sourceAvailable = true;
    } catch {
      sourceAvailable = false;
    }
  }

  let summary =
    'ISO/IEC 27036 供應商關係資訊安全治理規範、委外合約 5 大保命條款檢核表、24h/72h 通報 SLA 與 14 天退場憑證銷毀程序。';
  let updatedAt: string | null = fileMtime;
  let userFacing = true;

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
  if (metaPath && fs.existsSync(metaPath)) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- brainDir/mdPath are resolved under the fixed .aistudio/artifacts/brain or docs dirs
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
        summary?: string;
        updatedAt?: string;
        userFacing?: boolean;
      };
      if (parsed.summary) summary = String(parsed.summary).trim();
      if (parsed.updatedAt) updatedAt = String(parsed.updatedAt).trim();
      if (typeof parsed.userFacing === 'boolean') userFacing = parsed.userFacing;
    } catch {
      // Keep defaults
    }
  }

  const titleMatch = rawMarkdown.match(/^#\s+(.+)$/m);
  const title = titleMatch
    ? stripMarkdownInline(titleMatch[1])
    : 'ISO/IEC 27036 供應商關係資訊安全治理規範與採購稽核實務手冊';

  const introNotes: string[] = [];
  for (const line of rawMarkdown.split(/\r?\n/).slice(0, 12)) {
    const m = line.match(/^>\s*-\s+(.+)$/);
    if (m) introNotes.push(stripMarkdownInline(m[1]));
  }

  const blindSpots: ParsedBlindSpotRow[] = parseMarkdownTableRows(
    extractH3Section(rawMarkdown, '破除傳統委外三大盲區')
  )
    .filter((cells) => cells.length >= 3)
    .map((cells) => ({
      traditional: cells[0],
      failureReason: cells[1],
      iso27036Remedy: cells[2],
    }));

  const lifecycleStages = parseLifecycleStages(
    extractH3Section(rawMarkdown, '四階段委外生命週期作業表')
  );

  const contractChecklistPoints = parseContractChecklistPoints(
    extractH3Section(rawMarkdown, '委外合約 5 個保命條款檢核表')
  );

  const artifactSupplierMatrix: ParsedArtifactSupplierRow[] = parseMarkdownTableRows(
    extractH3Section(rawMarkdown, '本專案供應商與外部相依元件風險分級矩陣')
  )
    .filter((cells) => cells.length >= 6)
    .map((cells) => ({
      supplier: cells[0],
      roleAndFlow: cells[1],
      riskTierLabel: cells[2],
      credentials: cells[3],
      controlsAndSla: cells[4],
      offboardingAction: cells[5],
    }));

  const crossStandardMatrix: ParsedCrossStandardRow[] = parseMarkdownTableRows(
    extractH3Section(rawMarkdown, '跨標準與法規整合對照表')
  )
    .filter((cells) => cells.length >= 3)
    .map((cells) => ({
      standard: cells[0],
      alignment: cells[1],
      projectImplementation: cells[2],
    }));

  const contractAnnexClauses = parseContractAnnexClauses(
    extractH3Section(rawMarkdown, '資安與通報 SLA 條文範本')
  );

  const offboardingTimeline: ParsedOffboardingStep[] = parseMarkdownTableRows(
    extractH3Section(rawMarkdown, '委外終止 14 天退場與憑證銷毀檢核表')
  )
    .filter((cells) => cells.length >= 5)
    .map((cells) => ({
      code: cells[0],
      item: cells[1],
      owner: cells[2],
      deadline: cells[3],
      evidence: cells[4],
    }));

  const relatedArtifacts = brainDir ? listRelatedArtifacts(brainDir) : [];

  return {
    id: 'iso27036_supply_chain_governance',
    fileName: GOVERNANCE_ARTIFACT_FILENAME,
    title,
    summary,
    updatedAt,
    userFacing,
    sourceAvailable,
    sizeBytes,
    introNotes,
    blindSpots,
    lifecycleStages,
    contractChecklistPoints,
    artifactSupplierMatrix,
    crossStandardMatrix,
    contractAnnexClauses,
    offboardingTimeline,
    relatedArtifacts,
    rawMarkdown,
  };
}
