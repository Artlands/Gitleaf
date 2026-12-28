import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import type { PopupMessage, ServiceWorkerResponse, SyncManifest, SyncPreview } from '@shared/types';
import { extractProjectId } from '@shared/project';
import * as GitHub from '../github-client';
import * as Overleaf from '../overleaf-client';

const github = { owner: 'alice', repo: 'paper', branch: 'main', subPath: 'tex/' };
const link = { overleafProjectId: 'abc', github };
const entry = { ovHash: 'old', ghHash: 'old', ghSha: 'old-blob' };
const file = { content: new Uint8Array([1]), hash: 'new', ghSha: 'new-blob' };
let manifest: SyncManifest;
let receive: Parameters<typeof chrome.runtime.onMessage.addListener>[0];

function send(type: PopupMessage['type'], revision?: string): Promise<ServiceWorkerResponse> {
  return new Promise((resolve) => {
    receive({ type, payload: { projectId: 'abc', tabId: 1, revision } }, {}, resolve);
  });
}

async function preview(type: 'PREVIEW_PUSH' | 'PREVIEW_PULL') {
  const result = await send(type);
  expect(result.success, result.error).toBe(true);
  return (result.data as { preview: SyncPreview }).preview;
}

describe('sync confirmation', () => {
  beforeEach(async () => {
    manifest = {
      ...link,
      lastSync: '2026-06-01',
      files: { 'main.tex': entry, 'notes.log': entry, 'big.pdf': entry, 'gone.tex': entry },
    };
    const data = {
      github_token: { accessToken: 'token' },
      link_configs: { abc: link },
      sync_manifests: { abc: manifest },
    };
    vi.stubGlobal('chrome', {
      runtime: {
        onMessage: {
          addListener: (listener: typeof receive) => {
            receive = listener;
          },
        },
      },
      tabs: { onRemoved: { addListener: vi.fn() } },
      storage: {
        local: {
          get: async () => data,
          set: async (update: Partial<typeof data>) => Object.assign(data, update),
          setAccessLevel: vi.fn(),
        },
        sync: { get: async () => ({}) },
      },
    });
    await import('../service-worker');
    vi.spyOn(GitHub, 'getBranchRef').mockResolvedValue({
      object: { type: 'commit', sha: 'parent' },
    });
    vi.spyOn(GitHub, 'getCommit').mockResolvedValue({ sha: 'parent', tree: { sha: 'tree' } });
    vi.spyOn(GitHub, 'pushFiles').mockResolvedValue({
      commitSha: 'commit',
      treeSha: 'new-tree',
      blobShas: { 'tex/main.tex': 'new-blob' },
    });
    vi.spyOn(Overleaf, 'applyProjectFiles').mockResolvedValue({
      added: [],
      modified: ['main.tex'],
      deleted: ['gone.tex'],
    });
    vi.spyOn(Overleaf, 'getProjectFiles').mockImplementation(async (_id, include) => {
      include?.('big.pdf', 101 * 1024 * 1024);
      return { 'main.tex': file };
    });
    vi.spyOn(GitHub, 'getRepositoryFiles').mockImplementation(
      async (_token, _owner, _repo, _branch, _path, include) => {
        include?.('big.pdf', 101 * 1024 * 1024);
        return { 'main.tex': file };
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['PUSH', 'PULL'] as const)(
    'keeps ignored and oversized files out of %s deletions',
    async (type) => {
      const plan = await preview(type === 'PUSH' ? 'PREVIEW_PUSH' : 'PREVIEW_PULL');
      expect(plan).toMatchObject({ added: [], modified: ['main.tex'], deleted: ['gone.tex'] });
      expect(GitHub.pushFiles).not.toHaveBeenCalled();
      expect(Overleaf.applyProjectFiles).not.toHaveBeenCalled();
      expect(await send(type, plan.revision)).toMatchObject({ success: true });
      if (type === 'PUSH') {
        expect(GitHub.pushFiles).toHaveBeenCalledWith(
          'token',
          'alice',
          'paper',
          'main',
          [{ path: 'tex/main.tex', content: file.content }],
          ['tex/gone.tex'],
          'tree',
          'parent',
          expect.any(String)
        );
      } else {
        expect(Overleaf.applyProjectFiles).toHaveBeenCalledWith(
          'abc',
          '',
          undefined,
          undefined,
          { 'main.tex': { content: file.content } },
          ['gone.tex'],
          { 'main.tex': file }
        );
      }
      const saved = await chrome.storage.local.get('sync_manifests');
      expect(saved.sync_manifests.abc.files).toEqual({
        'main.tex': { ovHash: file.hash, ghHash: file.hash, ghSha: file.ghSha },
        'notes.log': entry,
        'big.pdf': entry,
      });
    }
  );

  it('rejects a push if content changed at the same path after preview', async () => {
    const plan = await preview('PREVIEW_PUSH');
    vi.mocked(Overleaf.getProjectFiles).mockImplementation(async (_id, include) => {
      include?.('big.pdf', 101 * 1024 * 1024);
      return { 'main.tex': { ...file, hash: 'edited' } };
    });
    expect(await send('PUSH', plan.revision)).toMatchObject({ success: false });
    expect(GitHub.pushFiles).not.toHaveBeenCalled();
  });

  it('rejects a push if the branch advanced', async () => {
    const plan = await preview('PREVIEW_PUSH');
    vi.mocked(GitHub.getBranchRef).mockResolvedValue({ object: { type: 'commit', sha: 'other' } });
    expect(await send('PUSH', plan.revision)).toMatchObject({ success: false });
    expect(GitHub.pushFiles).not.toHaveBeenCalled();
  });

  it('preserves local edits made while reviewing a pull', async () => {
    const plan = await preview('PREVIEW_PULL');
    vi.mocked(Overleaf.getProjectFiles).mockImplementation(async (_id, include) => {
      include?.('big.pdf', 101 * 1024 * 1024);
      return { 'main.tex': { ...file, hash: 'edited' } };
    });
    expect(await send('PULL', plan.revision)).toMatchObject({ success: false });
    expect(Overleaf.applyProjectFiles).not.toHaveBeenCalled();
  });

  it.each([{ repo: 'old' }, { branch: 'old' }, { subPath: 'old/' }])(
    'ignores sync history from another destination %o',
    async (old) => {
      manifest.github = { ...github, ...old };
      expect(await preview('PREVIEW_PULL')).toMatchObject({
        added: ['main.tex'],
        modified: [],
        deleted: [],
      });
      expect(await send('GET_LINK_STATUS')).toMatchObject({ data: { lastSync: null } });
    }
  );
});

describe('project sources', () => {
  it('only recognizes hosted Overleaf editor URLs', () => {
    expect(extractProjectId('https://www.overleaf.com/project/abc123#editor')).toBe('abc123');
    expect(extractProjectId('https://example.org/project/abc123')).toBeNull();
    expect(extractProjectId('https://www.overleaf.com/project/archive')).toBeNull();
  });

  it('extracts large compressed entries and skips ignored ZIP contents', async () => {
    const zip = zipSync({ 'main.tex': new Uint8Array(600000), 'debug.log': new Uint8Array(12) });
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(zip)));
    try {
      const files = await Overleaf.getProjectFiles('abc', (path) => !path.endsWith('.log'));
      expect(Object.keys(files)).toEqual(['main.tex']);
      expect(files['main.tex'].content.length).toBe(600000);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
