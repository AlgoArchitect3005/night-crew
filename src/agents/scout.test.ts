/**
 * Unit tests for ScoutAgent (SonarQube client and state manager are mocked).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ScoutAgent } from './scout.js';
import type { Config } from '../types/index.js';
import { searchSonarIssues } from '../sonarqube/client.js';
import { stateManager } from '../state/manager.js';

vi.mock('../logging/logger.js', () => ({
  logger: new Proxy({}, { get: () => () => {} }),
}));

vi.mock('../sonarqube/client.js', () => ({
  searchSonarIssues: vi.fn(),
}));

vi.mock('../state/manager.js', () => ({
  stateManager: {
    upsertIssue: vi.fn(async () => {}),
    addHumanReview: vi.fn(async () => {}),
  },
}));

const config = {
  sonar: { token: 't', org: 'o', projectKey: 'p', baseUrl: 'https://api.sonarcloud.io' },
  github: { token: 't', targetRepo: 'o/r', apiBaseUrl: 'https://api.github.com' },
  orchestrator: { timeLimitHours: 1, pollIntervalMs: 1000 },
  logging: { level: 'error' },
  memory: { encryptionKey: 'a'.repeat(64) },
} as Config;

const issue = (over: Record<string, unknown> = {}) => ({
  key: 'A-1',
  rule: 'typescript:S1',
  severity: 'MINOR' as const,
  type: 'CODE_SMELL' as const,
  component: 'src/a.ts',
  line: 3,
  effort: '5min',
  status: 'OPEN' as const,
  message: 'msg',
  ...over,
});

describe('ScoutAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queues safe code smells and bugs', async () => {
    vi.mocked(searchSonarIssues).mockResolvedValue([
      issue({ key: 'A-1' }),
      issue({ key: 'A-2', type: 'BUG', severity: 'MAJOR' }),
    ] as never);
    const scout = new ScoutAgent(config);
    const { queued } = await scout.fetchAndQueueIssues();
    // Sorted by severity desc: MAJOR (A-2) before MINOR (A-1)
    expect(queued).toEqual(['A-2', 'A-1']);
    expect(stateManager.upsertIssue).toHaveBeenCalledTimes(2);
  });

  it('routes security hotspots to human review', async () => {
    vi.mocked(searchSonarIssues).mockResolvedValue([
      issue({ key: 'S-1', type: 'SECURITY_HOTSPOT', severity: 'MAJOR' }),
    ] as never);
    const scout = new ScoutAgent(config);
    const { queued, humanReview } = await scout.fetchAndQueueIssues();
    expect(humanReview).toHaveLength(1);
    expect(humanReview[0]?.key).toBe('S-1');
    expect(queued).toHaveLength(0);
    expect(stateManager.addHumanReview).toHaveBeenCalledTimes(1);
  });

  it('skips blocker/critical issues', async () => {
    vi.mocked(searchSonarIssues).mockResolvedValue([
      issue({ key: 'B-1', severity: 'BLOCKER' }),
      issue({ key: 'C-1', severity: 'CRITICAL' }),
    ] as never);
    const scout = new ScoutAgent(config);
    const { queued } = await scout.fetchAndQueueIssues();
    expect(queued).toHaveLength(0);
  });

  it('orders equal severities by effort ascending (quick wins first)', async () => {
    vi.mocked(searchSonarIssues).mockResolvedValue([
      issue({ key: 'SLOW', effort: '30min' }),
      issue({ key: 'FAST', effort: '5min' }),
    ] as never);
    const scout = new ScoutAgent(config);
    const { queued } = await scout.fetchAndQueueIssues();
    expect(queued).toEqual(['FAST', 'SLOW']);
  });

  it('propagates API errors', async () => {
    vi.mocked(searchSonarIssues).mockRejectedValue(new Error('boom'));
    const scout = new ScoutAgent(config);
    await expect(scout.fetchAndQueueIssues()).rejects.toThrow('boom');
  });
});
