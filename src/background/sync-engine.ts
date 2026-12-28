import { SyncManifest, SyncPreview, LinkConfig, ProjectFileTree } from '@shared/types';
import { OverleafFileTreeWithHashes } from './overleaf-client';
import { computeSHA1, hashesEqual } from '@shared/hash';

const MAX_FILE_BYTES = 100 * 1024 * 1024;

export interface PushChanges {
  added: Array<{ path: string; content: Uint8Array }>;
  modified: Array<{ path: string; content: Uint8Array }>;
  deleted: string[];
}

export interface PullChanges {
  added: Array<{ path: string; content: Uint8Array; ghSha: string; hash: string }>;
  modified: Array<{ path: string; content: Uint8Array; ghSha: string; hash: string }>;
  deleted: string[];
}

export interface RemoteFileTreeWithHashes {
  [path: string]: {
    content: Uint8Array;
    hash: string;
    ghSha: string;
  };
}

export function matchesIgnorePattern(path: string, pattern: string): boolean {
  const normalizedPath = path.replace(/^\/+/, '');
  const normalizedPattern = pattern.trim().replace(/^\/+/, '');

  if (!normalizedPattern || normalizedPattern.startsWith('#')) {
    return false;
  }

  const escapePattern = (pattern: string): string =>
    pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]');

  if (normalizedPattern.endsWith('/')) {
    // Directory pattern: match the directory at any depth, like gitignore
    const escapedDir = escapePattern(normalizedPattern.slice(0, -1));
    return new RegExp(`(^|/)${escapedDir}/`).test(normalizedPath);
  }

  const regex = new RegExp(`(^|/)${escapePattern(normalizedPattern)}$`);
  return regex.test(normalizedPath);
}

export function filterIgnoredFiles(
  files: OverleafFileTreeWithHashes,
  patterns: string[]
): OverleafFileTreeWithHashes {
  const filtered: OverleafFileTreeWithHashes = {};

  for (const [path, file] of Object.entries(files)) {
    if (!patterns.some((pattern) => matchesIgnorePattern(path, pattern))) {
      filtered[path] = file;
    }
  }

  return filtered;
}

// Keep excluded paths out of both sides of the comparison. Retain their
// last synced hashes so removing an ignore rule does not reset their history.
export function syncScope(patterns: string[], previous: SyncManifest | null) {
  const excluded = new Set<string>();
  const ignored = (path: string) => patterns.some((pattern) => matchesIgnorePattern(path, pattern));
  const includeFile = (path: string, size: number) => {
    if (size > MAX_FILE_BYTES || ignored(path)) {
      excluded.add(path);
      return false;
    }
    return true;
  };
  const retained: SyncManifest['files'] = {};
  function comparisonManifest() {
    if (!previous) return null;
    const files: SyncManifest['files'] = {};
    for (const [path, entry] of Object.entries(previous.files)) {
      if (excluded.has(path) || ignored(path)) retained[path] = entry;
      else files[path] = entry;
    }
    return { ...previous, files };
  }
  return { includeFile, comparisonManifest, retained };
}

// Bind confirmation to the source bytes, target, and baseline. Sorting makes
// the revision independent of ZIP and GitHub tree enumeration order.
export async function buildPreview(
  direction: 'push' | 'pull',
  link: LinkConfig,
  manifest: SyncManifest | null,
  changes: PushChanges,
  source: ProjectFileTree,
  destination: string | ProjectFileTree
): Promise<SyncPreview> {
  const validation = validateChangesForPush(changes);
  if (!validation.valid) throw new Error(validation.errors.join(', '));
  const added = changes.added.map((file) => file.path).sort();
  const modified = changes.modified.map((file) => file.path).sort();
  const deleted = [...changes.deleted].sort();
  const paths = [...added, ...modified, ...deleted];
  const revision = await computeSHA1(
    JSON.stringify([
      direction,
      link.overleafProjectId,
      link.github,
      manifest?.lastSync,
      added,
      modified,
      deleted,
      paths.map((path) => source[path]?.hash),
      typeof destination === 'string' ? destination : paths.map((path) => destination[path]?.hash),
    ])
  );
  return { added, modified, deleted, revision };
}

/**
 * Detect what files have changed in Overleaf since last sync
 * Returns files to push to GitHub
 */
export function detectPushChanges(
  currentFiles: OverleafFileTreeWithHashes,
  manifest: SyncManifest | null
): PushChanges {
  const changes: PushChanges = {
    added: [],
    modified: [],
    deleted: [],
  };

  if (!manifest) {
    // First sync: everything is new
    for (const [path, file] of Object.entries(currentFiles)) {
      changes.added.push({ path, content: file.content });
    }
    return changes;
  }

  const manifestPaths = new Set(Object.keys(manifest.files));
  const currentPaths = new Set(Object.keys(currentFiles));

  // Find modified and added files
  for (const [path, file] of Object.entries(currentFiles)) {
    const manifestEntry = manifest.files[path];

    if (!manifestEntry) {
      // File is new
      changes.added.push({ path, content: file.content });
    } else if (!hashesEqual(file.hash, manifestEntry.ovHash)) {
      // File was modified
      changes.modified.push({ path, content: file.content });
    }
    // else: file unchanged, skip
  }

  // Find deleted files
  for (const path of manifestPaths) {
    if (!currentPaths.has(path)) {
      changes.deleted.push(path);
    }
  }

  return changes;
}

export function detectPullChanges(
  currentFiles: RemoteFileTreeWithHashes,
  manifest: SyncManifest | null
): PullChanges {
  const changes: PullChanges = {
    added: [],
    modified: [],
    deleted: [],
  };

  if (!manifest) {
    for (const [path, file] of Object.entries(currentFiles)) {
      changes.added.push({ path, content: file.content, ghSha: file.ghSha, hash: file.hash });
    }
    return changes;
  }

  const manifestPaths = new Set(Object.keys(manifest.files));
  const currentPaths = new Set(Object.keys(currentFiles));

  for (const [path, file] of Object.entries(currentFiles)) {
    const manifestEntry = manifest.files[path];

    if (!manifestEntry) {
      changes.added.push({ path, content: file.content, ghSha: file.ghSha, hash: file.hash });
    } else if (!hashesEqual(file.hash, manifestEntry.ghHash)) {
      changes.modified.push({ path, content: file.content, ghSha: file.ghSha, hash: file.hash });
    }
  }

  for (const path of manifestPaths) {
    if (!currentPaths.has(path)) {
      changes.deleted.push(path);
    }
  }

  return changes;
}

/**
 * Validate that changes are safe to push
 */
export function validateChangesForPush(
  changes: PushChanges,
  maxFileSize = MAX_FILE_BYTES
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  // Check file size limits
  for (const file of [...changes.added, ...changes.modified]) {
    if (file.content.length > maxFileSize) {
      errors.push(
        `File too large: ${file.path} (${Math.round(file.content.length / 1024 / 1024)} MB)`
      );
    }
  }

  // Warn about large binary uploads without blocking them.
  const binaryExtensions = ['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.zip', '.tar', '.gz'];
  for (const file of [...changes.added, ...changes.modified]) {
    const hasBinaryExt = binaryExtensions.some((ext) => file.path.endsWith(ext));
    if (hasBinaryExt && file.content.length > 1024 * 1024) {
      // Large binary file, warn but don't error
      console.warn(`[Gitleaf] Large binary file: ${file.path}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export const validateChangesForPull = validateChangesForPush;

/**
 * Create a new manifest after a successful push
 * All files should now match between Overleaf and GitHub
 */
export function createManifestAfterPush(
  projectId: string,
  owner: string,
  repo: string,
  branch: string,
  currentFiles: OverleafFileTreeWithHashes,
  githubBlobShas: Record<string, string>,
  subPath?: string
): SyncManifest {
  const files: Record<string, { ovHash: string; ghHash: string; ghSha: string }> = {};

  for (const [path, file] of Object.entries(currentFiles)) {
    files[path] = {
      ovHash: file.hash,
      ghHash: file.hash,
      ghSha: githubBlobShas[path] || '', // Will be set by caller after GitHub commit
    };
  }

  return {
    overleafProjectId: projectId,
    github: {
      owner,
      repo,
      branch,
      subPath,
    },
    lastSync: new Date().toISOString(),
    files,
  };
}

export function createManifestAfterPull(
  projectId: string,
  owner: string,
  repo: string,
  branch: string,
  currentFiles: RemoteFileTreeWithHashes,
  subPath?: string
): SyncManifest {
  const files: Record<string, { ovHash: string; ghHash: string; ghSha: string }> = {};

  for (const [path, file] of Object.entries(currentFiles)) {
    files[path] = {
      ovHash: file.hash,
      ghHash: file.hash,
      ghSha: file.ghSha,
    };
  }

  return {
    overleafProjectId: projectId,
    github: {
      owner,
      repo,
      branch,
      subPath,
    },
    lastSync: new Date().toISOString(),
    files,
  };
}

/**
 * Build commit message for GitHub
 */
export function buildCommitMessage(changes: PushChanges): string {
  const timestamp = new Date().toUTCString();
  const lines: string[] = ['Sync from Overleaf — ' + timestamp];

  if (changes.added.length > 0) {
    lines.push(`Added ${changes.added.length} file(s)`);
  }
  if (changes.modified.length > 0) {
    lines.push(`Modified ${changes.modified.length} file(s)`);
  }
  if (changes.deleted.length > 0) {
    lines.push(`Deleted ${changes.deleted.length} file(s)`);
  }

  // Add trailer for traceability (will be set by service worker with project ID)
  lines.push('');
  lines.push('Gitleaf-Project-Id: {PROJECT_ID}');

  return lines.join('\n');
}

/**
 * Plan a sync operation (returns what would be done)
 * Useful for preview before execution
 */
export function planSync(
  currentFiles: OverleafFileTreeWithHashes,
  manifest: SyncManifest | null,
  operation: 'push' | 'pull' | 'sync' = 'push'
): {
  operation: string;
  changes: PushChanges;
  summary: string;
} {
  const changes = detectPushChanges(currentFiles, manifest);

  const summary = [
    `${operation.toUpperCase()} operation:`,
    `  Added: ${changes.added.length}`,
    `  Modified: ${changes.modified.length}`,
    `  Deleted: ${changes.deleted.length}`,
  ].join('\n');

  return {
    operation,
    changes,
    summary,
  };
}
