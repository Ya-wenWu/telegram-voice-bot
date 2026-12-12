import JSZip from 'jszip';
import type {
  FileInspection,
  GitHubBranch,
  GitHubRepoMeta,
  GitHubTreeItem,
  ParsedGitHubUrl,
  RepositoryBundle,
} from '../types/github';
import { buildFileTree, isBinaryFile, isImageFile } from './github/githubUrlAndTreeUtils';

export {
  buildFileTree,
  formatBytes,
  formatCompactNumber,
  formatRelativeDate,
  getFileExtension,
  isBinaryFile,
  isImageFile,
  parseGitHubUrl,
} from './github/githubUrlAndTreeUtils';

function buildApiErrorMessage(response: Response, context: string): string {
  if (response.status === 404) {
    return `${context} not found. Verify the URL and make sure the repository is public.`;
  }
  if (response.status === 403) {
    const remaining = response.headers.get('X-RateLimit-Remaining');
    const resetHeader = response.headers.get('X-RateLimit-Reset');
    if (remaining === '0' && resetHeader) {
      const resetDate = new Date(Number(resetHeader) * 1000);
      const timeStr = resetDate.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      return `GitHub API public rate limit reached. Rate limit resets at ${timeStr}.`;
    }
    return 'Access denied by GitHub API. Private repositories require authentication.';
  }
  if (response.status === 409) {
    return 'This repository is empty and has no committed files yet.';
  }
  return `GitHub API returned status ${response.status} while loading ${context.toLowerCase()}.`;
}

const GITHUB_IDENT_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;

function assertSafeGitHubIdentifier(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || !GITHUB_IDENT_RE.test(trimmed)) {
    throw new Error(`Invalid GitHub ${label}.`);
  }
  return encodeURIComponent(trimmed);
}

function assertSafeGitHubBranch(branch: string): string {
  const trimmed = branch.trim();
  if (!trimmed || trimmed.includes('..') || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    throw new Error('Invalid GitHub branch name.');
  }
  return trimmed
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function assertSafeRepoFilePath(filePath: string): string {
  const segments = filePath.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..' || /[\x00-\x1f\x7f\\]/.test(s))) {
    throw new Error('Invalid repository file path.');
  }
  return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

async function fetchGitHubApi(pathname: string, init: RequestInit): Promise<Response> {
  const url = new URL(pathname, 'https://api.github.com');
  if (url.origin !== 'https://api.github.com') {
    throw new Error('Blocked request to non-GitHub API origin.');
  }
  return fetch(url, init);
}

async function fetchRawGitHubFile(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  init?: RequestInit
): Promise<Response> {
  const url = new URL(buildRawFileUrl(owner, repo, branch, filePath));
  if (url.origin !== 'https://raw.githubusercontent.com') {
    throw new Error('Blocked request to non-GitHub raw content origin.');
  }
  return fetch(url, init);
}

export async function fetchRepositoryBundle(
  parsed: ParsedGitHubUrl,
  overrideBranch?: string,
  onStage?: (stage: string) => void,
  signal?: AbortSignal
): Promise<RepositoryBundle> {
  const safeOwner = assertSafeGitHubIdentifier(parsed.owner, 'owner');
  const safeRepo = assertSafeGitHubIdentifier(parsed.repo, 'repository');
  const headers: HeadersInit = {
    Accept: 'application/vnd.github+json',
  };

  onStage?.(`Fetching repository metadata for ${parsed.owner}/${parsed.repo}`);
  const repoRes = await fetchGitHubApi(`/repos/${safeOwner}/${safeRepo}`, { headers, signal });

  if (!repoRes.ok) {
    throw new Error(buildApiErrorMessage(repoRes, `Repository "${parsed.owner}/${parsed.repo}"`));
  }

  const meta = (await repoRes.json()) as GitHubRepoMeta;
  const targetBranch = overrideBranch || parsed.branch || meta.default_branch;
  const safeBranch = assertSafeGitHubBranch(targetBranch);

  onStage?.(`Loading branches and directory tree (${targetBranch})`);

  const [branchesRes, treeRes] = await Promise.all([
    fetchGitHubApi(`/repos/${safeOwner}/${safeRepo}/branches?per_page=100`, {
      headers,
      signal,
    }).catch(() => null),
    fetchGitHubApi(`/repos/${safeOwner}/${safeRepo}/git/trees/${safeBranch}?recursive=1`, {
      headers,
      signal,
    }),
  ]);

  if (!treeRes.ok) {
    throw new Error(buildApiErrorMessage(treeRes, `Branch "${targetBranch}"`));
  }

  let branches: GitHubBranch[] = [{ name: targetBranch, protected: false }];
  if (branchesRes && branchesRes.ok) {
    const rawBranches = (await branchesRes.json()) as GitHubBranch[];
    if (Array.isArray(rawBranches) && rawBranches.length > 0) {
      branches = rawBranches;
      if (!branches.some((b) => b.name === targetBranch)) {
        branches = [{ name: targetBranch, protected: false }, ...branches];
      }
    }
  }

  const treeJson = (await treeRes.json()) as {
    sha: string;
    tree: GitHubTreeItem[];
    truncated: boolean;
  };

  const flatItems = Array.isArray(treeJson.tree) ? treeJson.tree : [];
  const { tree, totalFiles, totalFolders, totalBytes, extensionStats, readmePath } =
    buildFileTree(flatItems);

  const initialSelectedFile =
    parsed.isBlob && parsed.subPath && flatItems.some((i) => i.path === parsed.subPath && i.type === 'blob')
      ? parsed.subPath
      : undefined;

  return {
    meta,
    branch: targetBranch,
    branches,
    flatItems,
    tree,
    truncated: Boolean(treeJson.truncated),
    totalFiles,
    totalFolders,
    totalBytes,
    extensionStats,
    readmePath,
    initialSubPath: !parsed.isBlob ? parsed.subPath : undefined,
    initialSelectedFile,
  };
}

export function buildRawFileUrl(
  owner: string,
  repo: string,
  branch: string,
  filePath: string
): string {
  const safeOwner = assertSafeGitHubIdentifier(owner, 'owner');
  const safeRepo = assertSafeGitHubIdentifier(repo, 'repository');
  const safeBranch = assertSafeGitHubBranch(branch);
  const encodedPath = assertSafeRepoFilePath(filePath);
  const url = new URL(`/${safeOwner}/${safeRepo}/${safeBranch}/${encodedPath}`, 'https://raw.githubusercontent.com');
  return url.toString();
}

export function getFullArchiveUrl(owner: string, repo: string, branch: string): string {
  const safeOwner = assertSafeGitHubIdentifier(owner, 'owner');
  const safeRepo = assertSafeGitHubIdentifier(repo, 'repository');
  const safeBranch = assertSafeGitHubBranch(branch);
  return new URL(`/${safeOwner}/${safeRepo}/archive/refs/heads/${safeBranch}.zip`, 'https://github.com').toString();
}

export async function fetchFileInspection(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  fileSize: number,
  signal?: AbortSignal
): Promise<FileInspection> {
  const name = filePath.split('/').pop() ?? filePath;
  const rawUrl = buildRawFileUrl(owner, repo, branch, filePath);

  if (isImageFile(filePath)) {
    return {
      path: filePath,
      name,
      size: fileSize,
      kind: 'image',
      imageUrl: rawUrl,
    };
  }

  if (isBinaryFile(filePath)) {
    return {
      path: filePath,
      name,
      size: fileSize,
      kind: 'binary',
    };
  }

  const res = await fetchRawGitHubFile(owner, repo, branch, filePath, { signal });
  if (!res.ok) {
    throw new Error(`Could not fetch file content (HTTP ${res.status}).`);
  }

  const MAX_PREVIEW_CHARS = 500_000;
  const text = await res.text();

  // Heuristic check for binary null bytes in unknown extensions
  if (text.slice(0, 4096).includes('\u0000')) {
    return {
      path: filePath,
      name,
      size: fileSize,
      kind: 'binary',
    };
  }

  const truncatedPreview = text.length > MAX_PREVIEW_CHARS;
  const displayContent = truncatedPreview ? text.slice(0, MAX_PREVIEW_CHARS) : text;
  const lineCount = displayContent.split('\n').length;

  return {
    path: filePath,
    name,
    size: fileSize,
    kind: 'text',
    content: displayContent,
    truncatedPreview,
    lineCount,
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export async function downloadSingleFile(
  owner: string,
  repo: string,
  branch: string,
  filePath: string
): Promise<void> {
  const res = await fetchRawGitHubFile(owner, repo, branch, filePath);
  if (!res.ok) {
    throw new Error(`Failed to download ${filePath} (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const filename = filePath.split('/').pop() ?? 'file';
  triggerBlobDownload(blob, filename);
}

export async function downloadFilesAsZip(
  owner: string,
  repo: string,
  branch: string,
  filePaths: string[],
  onProgress?: (progress: {
    completed: number;
    total: number;
    failed: number;
    currentFile: string;
  }) => void
): Promise<{ failedCount: number }> {
  const zip = new JSZip();
  const rootFolder = zip.folder(`${repo}-${branch}`);
  const total = filePaths.length;
  let completed = 0;
  let failed = 0;

  const CONCURRENCY = 6;
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < total) {
      const idx = nextIndex;
      nextIndex += 1;
      const path = filePaths[idx];

      onProgress?.({ completed, total, failed, currentFile: path });

      try {
        const res = await fetchRawGitHubFile(owner, repo, branch, path);
        if (!res.ok) {
          failed += 1;
        } else {
          const buffer = await res.arrayBuffer();
          if (rootFolder) {
            rootFolder.file(path, buffer);
          } else {
            zip.file(path, buffer);
          }
        }
      } catch {
        failed += 1;
      } finally {
        completed += 1;
        onProgress?.({ completed, total, failed, currentFile: path });
      }
    }
  };

  const workers = Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker());
  await Promise.all(workers);

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const safeBranch = branch.replace(/[^a-zA-Z0-9._-]/g, '-');
  triggerBlobDownload(zipBlob, `${repo}-${safeBranch}.zip`);

  return { failedCount: failed };
}
