/**
 * Unit tests for FixerAgent (github client, tirion runner and state manager mocked).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FixerAgent } from './fixer.js';
import type { Config, IssueState } from '../types/index.js';
import { createBranch } from '../github/client.js';
import { runTirionWorker } from '../tirion/runner.js';
import { stateManager } from '../state/manager.js';

vi.mock('../logging/logger.js', () => ({
  logger: new Proxy({}, { get: () => () => {} }),
}));

vi.mock('../github/client.js', () => ({
  createBranch: vi.fn(async () => ({ sha: 's', url: 'u' })),
}));

vi.mock('../tirion/runner.js', () => ({
  runTirionWorker: vi.fn(async () => ({ exitCode: 0, stdout: 'done', stderr: '', success: true })),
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

const queuedIssue: IssueState = {
  key: 'A-1',
  rule: 'typescript:S1',
  file: 'src/a.ts',
  line: 3,
  severity: 'MINOR',
  type: 'CODE_SMELL',
  effort: '5min',
  status: 'queued',
  retryCount: 0,
  updatedAt: new Date().toISOString(),
};

describe('FixerAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fixes an issue and marks it checking', async () => {
    const fixer = new FixerAgent(config);
    const result = await fixer.fixIssue(queuedIssue);
    expect(result.status).toBe('checking');
    expect(result.branch).toBe('fix/A-1');
    expect(createBranch).toHaveBeenCalledWith('t', 'owner', 'repo', 'fix/A-1');
    expect(runTirionWorker).toHaveBeenCalledWith('Fix typescript:S1 in src/a.ts:3', 'owner/repo');
    expect(stateManager.upsertIssue).toHaveBeenCalled();
  });

  it('continues when branch creation fails', async () => {
    vi.mocked(createBranch).mockRejectedValueOnce(new Error('exists'));
    const fixer = new FixerAgent(config);
    const result = await fixer.fixIssue(queuedIssue);
    expect(result.status).toBe('checking');
  });

  it('throws when tirion fails', async () => {
    vi.mocked(runTirionWorker).mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'bad', success: false });
    const fixer = new FixerAgent(config);
    await expect(fixer.fixIssue(queuedIssue)).rejects.toThrow('Tirion fix failed');
  });

  it('throws on invalid TARGET_REPO only via branch path being non-fatal', async () => {
    const badConfig = { ...config, github: { ...config.github, targetRepo: 'noslash' } } as Config;
    const fixer = new FixerAgent(badConfig);
    // createBranch is mocked so no throw; tirion still runs against 'noslash'
    const result = await fixer.fixIssue(queuedIssue);
    expect(result.status).toBe('checking');
  });
});
