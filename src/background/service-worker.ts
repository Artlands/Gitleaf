/**
 * Service Worker (background script)
 * Orchestrates sync operations and handles messaging
 */

import {
  ContentScriptMessage,
  PopupMessage,
  ServiceWorkerResponse,
  LinkConfig,
  SyncPreview,
} from '@shared/types';
import { extractProjectId } from '@shared/project';
import * as Storage from './storage';
import * as OverleafClient from './overleaf-client';
import * as GitHubClient from './github-client';
import * as SyncEngine from './sync-engine';

interface ProjectMeta {
  projectId: string;
  projectName: string;
  csrfToken: string;
  userId?: string;
  rootFolder?: unknown;
}

// In-memory store for the current tab's project metadata
const currentProjectMeta: Map<number, ProjectMeta> = new Map();

function getMessageTabId(
  sender: chrome.runtime.MessageSender,
  payload?: Record<string, unknown>
): number {
  const payloadTabId = payload?.tabId;
  if (typeof payloadTabId === 'number') {
    return payloadTabId;
  }
  return sender.tab?.id || 0;
}

function getProjectMeta(tabId: number, payload?: Record<string, unknown>): ProjectMeta | null {
  const cached = currentProjectMeta.get(tabId);

  // Never reuse credentials or metadata across projects in the same tab.
  const payloadProjectId =
    typeof payload?.projectId === 'string'
      ? payload.projectId
      : extractProjectId(typeof payload?.tabUrl === 'string' ? payload.tabUrl : undefined);

  const projectId = payloadProjectId || cached?.projectId;
  const stored = cached?.projectId === projectId ? cached : undefined;
  if (!projectId) {
    return null;
  }

  const payloadProjectName =
    typeof payload?.projectName === 'string' ? payload.projectName : undefined;
  const payloadCsrfToken =
    typeof payload?.csrfToken === 'string' && payload.csrfToken ? payload.csrfToken : undefined;
  const payloadUserId = typeof payload?.userId === 'string' ? payload.userId : undefined;

  const merged: ProjectMeta = {
    projectId,
    projectName: payloadProjectName || stored?.projectName || 'Untitled Project',
    csrfToken: payloadCsrfToken || stored?.csrfToken || '',
    userId: payloadUserId || stored?.userId,
    rootFolder: payload?.rootFolder,
  };

  // Folder IDs are short-lived. Use them only for the operation that requested them.
  currentProjectMeta.set(tabId, { ...merged, rootFolder: undefined });

  return merged;
}

function normalizeSubPath(subPath?: string): string | undefined {
  if (!subPath) {
    return undefined;
  }
  const trimmed = subPath.trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `${trimmed}/` : undefined;
}

function mapToGitHubPath(path: string, subPath?: string): string {
  return `${normalizeSubPath(subPath) || ''}${path}`.replace(/^\/+/, '');
}

function mapBlobShasToOverleafPaths(
  blobShas: Record<string, string>,
  subPath?: string
): Record<string, string> {
  const prefix = normalizeSubPath(subPath) || '';
  const mapped: Record<string, string> = {};

  for (const [path, sha] of Object.entries(blobShas)) {
    mapped[prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path] = sha;
  }

  return mapped;
}

// Content scripts only relay project metadata. Keep credentials in extension pages and the worker.
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
chrome.tabs.onRemoved.addListener((tabId) => currentProjectMeta.delete(tabId));

/**
 * Handle messages from content scripts and popup
 */
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const typedMessage = message as ContentScriptMessage | PopupMessage;

  if (typedMessage.type === 'PROJECT_META') {
    const projectMeta = typedMessage as ContentScriptMessage;
    if (sender.tab?.id) {
      getProjectMeta(sender.tab.id, { ...projectMeta });
    }
    sendResponse({ success: true });
    return;
  }

  if (typedMessage.type === 'GET_LINK_STATUS') {
    handleGetLinkStatus(getMessageTabId(sender, typedMessage.payload), typedMessage.payload).then(
      (response) => {
        sendResponse(response);
      }
    );
    return true; // Async
  }

  const { type } = typedMessage;
  if (type === 'PUSH' || type === 'PULL' || type === 'PREVIEW_PUSH' || type === 'PREVIEW_PULL') {
    handleSync(type, getMessageTabId(sender, typedMessage.payload), typedMessage.payload).then(
      sendResponse
    );
    return true;
  }

  if (typedMessage.type === 'SYNC') {
    sendResponse({
      success: false,
      error: 'Bidirectional sync is not available yet. Use Push or Pull.',
    });
    return;
  }

  if (typedMessage.type === 'LINK_GITHUB') {
    handleLinkGitHub(getMessageTabId(sender, typedMessage.payload), typedMessage.payload).then(
      (response) => {
        sendResponse(response);
      }
    );
    return true; // Async
  }

  if (typedMessage.type === 'GET_GITHUB_REPOS') {
    handleGetGitHubRepos().then((response) => {
      sendResponse(response);
    });
    return true; // Async
  }

  if (typedMessage.type === 'SET_GITHUB_TOKEN') {
    handleSetGitHubToken(typedMessage.payload).then((response) => {
      sendResponse(response);
    });
    return true;
  }

  if (typedMessage.type === 'GET_AUTH_STATUS') {
    handleGetAuthStatus().then((response) => {
      sendResponse(response);
    });
    return true;
  }

  sendResponse({ success: false, error: 'Unknown message type' });
});

/**
 * Handle GET_LINK_STATUS message
 */
async function handleGetLinkStatus(
  tabId: number,
  payload?: Record<string, unknown>
): Promise<ServiceWorkerResponse> {
  try {
    const projectMeta = getProjectMeta(tabId, payload);
    if (!projectMeta) {
      return { success: false, error: 'No project found on this tab' };
    }

    const linkConfig = await Storage.getLinkConfig(projectMeta.projectId);
    if (!linkConfig) {
      return { success: true, data: { linked: false } };
    }

    const manifest = await Storage.getSyncManifest(linkConfig);

    return {
      success: true,
      data: {
        linked: true,
        linkConfig,
        lastSync: manifest?.lastSync || null,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

async function handleSync(
  type: 'PUSH' | 'PULL' | 'PREVIEW_PUSH' | 'PREVIEW_PULL',
  tabId: number,
  payload?: Record<string, unknown>
): Promise<ServiceWorkerResponse> {
  try {
    const project = getProjectMeta(tabId, payload);
    if (!project) return { success: false, error: 'No project found on this tab' };
    const { projectId } = project;
    const link = await Storage.getLinkConfig(projectId);
    if (!link) return { success: false, error: 'Project is not linked to GitHub' };
    const token = await Storage.getGitHubToken();
    if (!token) return { success: false, error: 'Not authenticated with GitHub' };

    const { owner, repo, branch, subPath } = link.github;
    const scope = SyncEngine.syncScope(
      await Storage.getIgnorePatterns(),
      await Storage.getSyncManifest(link)
    );
    const previewOnly = type === 'PREVIEW_PUSH' || type === 'PREVIEW_PULL';
    const checkPreview = (preview: SyncPreview) => {
      if (!preview.added.length && !preview.modified.length && !preview.deleted.length) {
        throw new Error('No changes remain. Preview again before syncing.');
      }
      if (payload?.revision !== preview.revision) {
        throw new Error('The files or linked destination changed. Preview again before syncing.');
      }
    };

    if (type === 'PREVIEW_PUSH' || type === 'PUSH') {
      const files = await OverleafClient.getProjectFiles(projectId, scope.includeFile);
      const manifest = scope.comparisonManifest();
      const changes = SyncEngine.detectPushChanges(files, manifest);
      const ref = await GitHubClient.getBranchRef(token.accessToken, owner, repo, branch);
      const preview = await SyncEngine.buildPreview(
        'push',
        link,
        manifest,
        changes,
        files,
        ref.object.sha
      );
      if (previewOnly) return { success: true, data: { preview } };
      checkPreview(preview);

      const parent = await GitHubClient.getCommit(token.accessToken, owner, repo, ref.object.sha);
      const result = await GitHubClient.pushFiles(
        token.accessToken,
        owner,
        repo,
        branch,
        [...changes.added, ...changes.modified].map((file) => ({
          path: mapToGitHubPath(file.path, subPath),
          content: file.content,
        })),
        changes.deleted.map((path) => mapToGitHubPath(path, subPath)),
        parent.tree.sha,
        parent.sha,
        SyncEngine.buildCommitMessage(changes).replace('{PROJECT_ID}', projectId)
      );

      const existingShas = Object.fromEntries(
        Object.entries(manifest?.files ?? {}).map(([path, entry]) => [path, entry.ghSha])
      );
      const next = SyncEngine.createManifestAfterPush(
        projectId,
        owner,
        repo,
        branch,
        files,
        { ...existingShas, ...mapBlobShasToOverleafPaths(result.blobShas, subPath) },
        subPath
      );
      await Storage.setSyncManifest({ ...next, files: { ...scope.retained, ...next.files } });
      return {
        success: true,
        data: {
          message: 'Push successful',
          changes: {
            added: changes.added.length,
            modified: changes.modified.length,
            deleted: changes.deleted.length,
          },
        },
      };
    }

    const files = await GitHubClient.getRepositoryFiles(
      token.accessToken,
      owner,
      repo,
      branch,
      subPath,
      scope.includeFile
    );
    const manifest = scope.comparisonManifest();
    const changes = SyncEngine.detectPullChanges(files, manifest);
    const affected = new Set([
      ...changes.added.map((file) => file.path),
      ...changes.modified.map((file) => file.path),
      ...changes.deleted,
    ]);
    const snapshot = affected.size
      ? await OverleafClient.getProjectFiles(projectId, (path) => affected.has(path))
      : {};
    const preview = await SyncEngine.buildPreview('pull', link, manifest, changes, files, snapshot);
    if (previewOnly) return { success: true, data: { preview } };
    checkPreview(preview);

    const result = await OverleafClient.applyProjectFiles(
      projectId,
      project.csrfToken,
      project.userId,
      project.rootFolder,
      Object.fromEntries(
        [...changes.added, ...changes.modified].map(({ path, content }) => [path, { content }])
      ),
      changes.deleted,
      snapshot
    );
    const next = SyncEngine.createManifestAfterPull(projectId, owner, repo, branch, files, subPath);
    await Storage.setSyncManifest({ ...next, files: { ...scope.retained, ...next.files } });
    return {
      success: true,
      data: {
        message: 'Pull successful',
        changes: {
          added: result.added.length,
          modified: result.modified.length,
          deleted: result.deleted.length,
        },
      },
    };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Sync failed' };
  }
}

/**
 * Handle LINK_GITHUB message
 */
async function handleLinkGitHub(
  tabId: number,
  payload?: Record<string, unknown>
): Promise<ServiceWorkerResponse> {
  try {
    const projectMeta = getProjectMeta(tabId, payload);
    if (!projectMeta) {
      return { success: false, error: 'No project found on this tab' };
    }

    if (!payload || typeof payload.owner !== 'string' || typeof payload.repo !== 'string') {
      return { success: false, error: 'Invalid payload: owner and repo required' };
    }

    const owner = payload.owner;
    const repo = payload.repo;
    const branch = typeof payload.branch === 'string' ? payload.branch.trim() : '';
    if (!branch) return { success: false, error: 'Branch is required' };
    const subPath = normalizeSubPath(
      typeof payload.subPath === 'string' ? payload.subPath : undefined
    );

    // Create link config
    const linkConfig: LinkConfig = {
      overleafProjectId: projectMeta.projectId,
      overleafProjectName: projectMeta.projectName,
      github: {
        owner,
        repo,
        branch,
        subPath,
      },
      syncDirection: 'push',
      createdAt: new Date().toISOString(),
    };

    await Storage.setLinkConfig(linkConfig);

    return {
      success: true,
      data: { message: 'Project linked successfully' },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

async function handleSetGitHubToken(
  payload?: Record<string, unknown>
): Promise<ServiceWorkerResponse> {
  try {
    const token = typeof payload?.token === 'string' ? payload.token.trim() : '';
    if (!token) {
      return { success: false, error: 'GitHub token is required' };
    }

    const storedToken = await GitHubClient.storePersonalAccessToken(token);
    return {
      success: true,
      data: {
        login: storedToken.login,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

async function handleGetAuthStatus(): Promise<ServiceWorkerResponse> {
  try {
    const token = await Storage.getGitHubToken();
    return {
      success: true,
      data: {
        authenticated: Boolean(token),
        login: token?.login,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Handle GET_GITHUB_REPOS message
 */
async function handleGetGitHubRepos(): Promise<ServiceWorkerResponse> {
  try {
    const githubToken = await Storage.getGitHubToken();
    if (!githubToken) {
      return { success: false, error: 'Not authenticated with GitHub' };
    }

    const repos = await GitHubClient.getUserRepositories(githubToken.accessToken);

    return {
      success: true,
      data: {
        repos: repos.map((r) => ({
          id: r.id,
          name: r.name,
          full_name: r.full_name,
          owner: r.owner.login,
          default_branch: r.default_branch,
          private: r.private,
        })),
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

// Log that service worker loaded
console.log('[Gitleaf] Service worker loaded');
