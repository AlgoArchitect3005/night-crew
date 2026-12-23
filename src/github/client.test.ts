/**
 * Unit tests for the GitHub REST API client (fetch is mocked).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  getRepo,
  createBranch,
  createPullRequest,
  mergePullRequest,
  getPullRequest,
  createCommitComment,
} from './client.js';

function mockFetchSequence(responses: Array<{ body?: unknown; status?: number }>): void {
  const queue = [...responses];
  vi.stubGlobal('fetch', vi.fn(async () => {
    const next = queue.shift() ?? { body: {}, status: 200 };
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getRepo', () => {
  it('returns repo info', async () => {
    mockFetchSequence([{ body: { id: 1, name: 'repo', full_name: 'o/r', private: false, html_url: 'u', ssh_url: 's', clone_url: 'c', default_branch: 'main' } }]);
    const repo = await getRepo('tok', 'o', 'r');
    expect(repo.full_name).toBe('o/r');
    expect(repo.default_branch_sha).toBe('');
  });

  it('throws on HTTP error', async () => {
    mockFetchSequence([{ body: { message: 'nope' }, status: 404 }]);
    await expect(getRepo('tok', 'o', 'r')).rejects.toThrow('GitHub API error 404');
  });
});

describe('createBranch', () => {
  it('creates a branch when it does not exist', async () => {
    mockFetchSequence([
      { body: { object: { sha: 'base-sha' } } },          // GET base ref
      { status: 404 },                                    // GET branch -> missing
      { body: { object: { sha: 'new-sha' }, url: 'u' } }, // POST create ref
    ]);
    const branch = await createBranch('tok', 'o', 'r', 'fix/A-1');
    expect(branch.sha).toBe('new-sha');
  });

  it('returns existing branch when present', async () => {
    mockFetchSequence([
      { body: { object: { sha: 'base-sha' } } },
      { body: { object: { sha: 'existing-sha' }, url: 'u' } },
    ]);
    const branch = await createBranch('tok', 'o', 'r', 'fix/A-1');
    expect(branch.sha).toBe('existing-sha');
  });
});

describe('createPullRequest', () => {
  it('returns the created PR', async () => {
    mockFetchSequence([{ body: { number: 42, state: 'open' } }]);
    const pr = await createPullRequest('tok', 'o', 'r', 'fix/A-1', 'main', 't', 'b');
    expect(pr.number).toBe(42);
  });
});

describe('mergePullRequest', () => {
  it('returns merge result', async () => {
    mockFetchSequence([{ body: { merged: true, sha: 'msha' } }]);
    const result = await mergePullRequest('tok', 'o', 'r', 42);
    expect(result.merged).toBe(true);
  });
});

describe('getPullRequest', () => {
  it('returns PR details', async () => {
    mockFetchSequence([{ body: { number: 42, state: 'open', merged: false } }]);
    const pr = await getPullRequest('tok', 'o', 'r', 42);
    expect(pr.number).toBe(42);
  });

  it('throws on HTTP error', async () => {
    mockFetchSequence([{ body: { message: 'gone' }, status: 404 }]);
    await expect(getPullRequest('tok', 'o', 'r', 42)).rejects.toThrow('Failed to get PR');
  });
});

describe('createCommitComment', () => {
  it('posts a comment without throwing', async () => {
    mockFetchSequence([{ status: 201 }]);
    await expect(createCommitComment('tok', 'o', 'r', 1, 'hi')).resolves.toBeUndefined();
  });
});
