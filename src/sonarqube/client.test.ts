/**
 * Unit tests for the SonarQube Cloud API client (fetch is mocked).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  searchSonarIssues,
  getPullRequestQualityGate,
  getProjectQualityGate,
  listProjectBranches,
  listPullRequests,
} from './client.js';

function mockFetchJson(body: unknown, status = 200): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('searchSonarIssues', () => {
  it('returns issues from the API', async () => {
    mockFetchJson({ issues: [{ key: 'A-1', rule: 'r', severity: 'MINOR', type: 'CODE_SMELL', component: 'f.ts', status: 'OPEN', message: 'm' }] });
    const issues = await searchSonarIssues('tok', 'org', 'proj');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.key).toBe('A-1');
  });

  it('returns empty array when no issues key', async () => {
    mockFetchJson({});
    expect(await searchSonarIssues('tok', 'org', 'proj')).toEqual([]);
  });

  it('throws RateLimitError on 429', async () => {
    mockFetchJson({}, 429);
    await expect(searchSonarIssues('tok', 'org', 'proj')).rejects.toMatchObject({ name: 'RateLimitError' });
  });

  it('throws on other HTTP errors', async () => {
    mockFetchJson({ message: 'bad' }, 500);
    await expect(searchSonarIssues('tok', 'org', 'proj')).rejects.toThrow('SonarQube API error 500');
  });
});

describe('getPullRequestQualityGate', () => {
  it('returns the gate status', async () => {
    mockFetchJson({ status: 'OK', conditions: [] });
    const gate = await getPullRequestQualityGate('tok', '123');
    expect(gate.status).toBe('OK');
  });

  it('throws RateLimitError on 429', async () => {
    mockFetchJson({}, 429);
    await expect(getPullRequestQualityGate('tok', '1')).rejects.toMatchObject({ name: 'RateLimitError' });
  });
});

describe('getProjectQualityGate', () => {
  it('returns project status', async () => {
    mockFetchJson({ status: 'WARN' });
    expect((await getProjectQualityGate('tok', 'proj')).status).toBe('WARN');
  });

  it('throws on HTTP error', async () => {
    mockFetchJson({}, 404);
    await expect(getProjectQualityGate('tok', 'proj')).rejects.toThrow('quality gate error 404');
  });
});

describe('listProjectBranches', () => {
  it('returns branches', async () => {
    mockFetchJson([{ name: 'main' }]);
    const branches = await listProjectBranches('tok', 'org', 'proj');
    expect(branches[0]?.name).toBe('main');
  });
});

describe('listPullRequests', () => {
  it('returns pull requests', async () => {
    mockFetchJson([{ key: 7, status: 'OPEN', branch: 'fix/A-1' }]);
    const prs = await listPullRequests('tok', 'org', 'proj');
    expect(prs[0]?.key).toBe(7);
  });
});
