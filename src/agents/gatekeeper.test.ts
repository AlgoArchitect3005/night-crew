/**
 * Unit tests for GatekeeperAgent (SonarQube/GitHub clients and state manager mocked).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GatekeeperAgent } from './gatekeeper.js';
import type { Config, IssueState } from '../types/index.js';
import { getPullRequestQualityGate, listPullRequests } from '../sonarqube/client.js';
import { createPullRequest, mergePullRequest } from '../github/client.js';
import { stateManager } from '../state/manager.js';

vi.mock('../logging/logger.js', () => ({
  logger: new Proxy({}, { get: () => () => {} }),
}));

vi.mock('../sonarqube/client.js', () => ({
  getPullRequestQualityGate: vi.fn(),
  listPullRequests: vi.fn(async () => []),
}));

vi.mock('../github/client.js', () => ({
  createPullRequest: vi.fn(async () => ({ number: 42, state: 'open' })),
  mergePullRequest: vi.fn(async () => ({ merged: true, sha: 's' })),
  getPullRequest: vi.fn(),
}));

vi.mock('../state/manager.js', () => ({
  stateManager: {
    upsertIssue: vi.fn(async () => {}),
  },
}));

const config = {
  sonar: { token: 't', org: 'o', projectKey: 'p', baseUrl: 'https://api.sonarcloud.io' },
  github: { token: 't', targetRepo: 'owner/repo', apiBaseUrl: 'https://api.github.com' },
  orchestrator: { timeLimitHours: 1, pollIntervalMs: 1000 },
  logging: { level: 'error' },
  memory: { encryptionKey: 'a'.repeat(64) },
} as Config;

const checkingIssue = (over: Partial<IssueState> = {}): IssueState => ({
  key: 'A-1',
  rule: 'typescript:S1',
  file: 'src/a.ts',
  line: 3,
  severity: 'MINOR',
  type: 'CODE_SMELL',
  effort: '5min',
  status: 'checking',
  branch: 'fix/A-1',
  retryCount: 0,
  updatedAt: new Date().toISOString(),
  ...over,
});

describe('GatekeeperAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations; re-pin the defaults each test
    vi.mocked(listPullRequests).mockResolvedValue([]);
    vi.mocked(getPullRequestQualityGate).mockResolvedValue({ status: 'OK', conditions: [] });
    vi.mocked(createPullRequest).mockResolvedValue({ number: 42, state: 'open' } as never);
    vi.mocked(mergePullRequest).mockResolvedValue({ merged: true, sha: 's' });
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('merges when the quality gate passes', async () => {
    vi.mocked(getPullRequestQualityGate).mockResolvedValue({ status: 'OK', conditions: [] });
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue());
    expect(result.status).toBe('merged');
    expect(result.prNumber).toBe(42);
    expect(createPullRequest).toHaveBeenCalled();
    expect(mergePullRequest).toHaveBeenCalledWith('t', 'owner', 'repo', 42);
  });

  it('reuses an existing PR instead of creating one', async () => {
    vi.mocked(listPullRequests).mockResolvedValue([{ key: 7, status: 'OPEN', branch: 'fix/A-1' }]);
    vi.mocked(getPullRequestQualityGate).mockResolvedValue({ status: 'OK', conditions: [] });
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue());
    expect(result.prNumber).toBe(7);
    expect(createPullRequest).not.toHaveBeenCalled();
    expect(mergePullRequest).toHaveBeenCalledWith('t', 'owner', 'repo', 7);
  });

  it('merges when the gate returns WARN', async () => {
    vi.mocked(getPullRequestQualityGate).mockResolvedValue({ status: 'WARN', conditions: [] });
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue());
    expect(result.status).toBe('merged');
  });

  it('falls back to retry when the merge call fails', async () => {
    vi.mocked(mergePullRequest).mockRejectedValueOnce(new Error('conflict'));
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue());
    expect(result.status).toBe('fixing');
    expect(result.retryCount).toBe(1);
  });

  it('returns to fixing when the gate fails, up to max retries', async () => {
    vi.mocked(getPullRequestQualityGate).mockResolvedValue({ status: 'ERROR', conditions: [] });
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue({ retryCount: 0 }));
    expect(result.status).toBe('fixing');
    expect(result.retryCount).toBe(1);
  });

  it('marks failed after max retries', async () => {
    vi.mocked(getPullRequestQualityGate).mockResolvedValue({ status: 'ERROR', conditions: [] });
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue({ retryCount: 2 }));
    expect(result.status).toBe('failed');
    expect(result.retryCount).toBe(3);
  });

  it('marks failed when PR creation fails', async () => {
    vi.mocked(createPullRequest).mockRejectedValueOnce(new Error('no perms'));
    const gatekeeper = new GatekeeperAgent(config);
    const result = await gatekeeper.processCheckingIssue(checkingIssue());
    expect(result.status).toBe('failed');
    expect(result.lastError).toContain('Failed to create PR');
  });
});
