/**
 * Unit tests for ReporterAgent (state manager is mocked).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { ReporterAgent } from './reporter.js';
import { stateManager } from '../state/manager.js';
import type { IssueState } from '../types/index.js';

vi.mock('../logging/logger.js', () => ({
  logger: new Proxy({}, { get: () => () => {} }),
}));

vi.mock('../state/manager.js', () => ({
  stateManager: {
    getAllIssues: vi.fn(async () => []),
    getHumanReview: vi.fn(async () => []),
  },
}));

const issue = (status: IssueState['status'], key = 'A-1'): IssueState => ({
  key,
  rule: 'typescript:S1',
  file: 'src/a.ts',
  line: 3,
  severity: 'MINOR',
  type: 'CODE_SMELL',
  effort: '5min',
  status,
  retryCount: 0,
  updatedAt: new Date().toISOString(),
});

describe('ReporterAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations; re-pin empty defaults each test
    vi.mocked(stateManager.getAllIssues).mockResolvedValue([]);
    vi.mocked(stateManager.getHumanReview).mockResolvedValue([]);
  });

  // Note: runs/ is shared with logger.test.ts which runs in parallel; the
  // report filename is date-based and overwritten, so no cleanup is needed.

  it('generates a report with all sections', async () => {
    vi.mocked(stateManager.getAllIssues).mockResolvedValue([
      issue('merged', 'M-1'),
      issue('failed', 'F-1'),
      issue('queued', 'Q-1'),
      issue('skipped', 'K-1'),
    ]);
    vi.mocked(stateManager.getHumanReview).mockResolvedValue([
      { key: 'H-1', rule: 'sec:r', file: 'auth.ts', line: 1, reason: 'hotspot' },
    ]);
    const reporter = new ReporterAgent();
    const report = await reporter.generateMorningReport();
    expect(report).toContain('Fixed & Merged');
    expect(report).toContain('Failed');
    expect(report).toContain('Needs Human Review');
    expect(report).toContain('Skipped');
    expect(report).toContain('typescript:S1');
    expect(report).toContain('sec:r');
    expect(report).toContain('hotspot');
  });

  it('renders "None this cycle" for empty sections', async () => {
    const reporter = new ReporterAgent();
    const report = await reporter.generateMorningReport();
    expect(report.match(/None this cycle\./g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('writes the report file and returns its path', async () => {
    const reporter = new ReporterAgent();
    const path = reporter.writeReport('# report');
    expect(path).toContain('report-');
    expect(readFileSync(path, 'utf8')).toBe('# report');
  });

  it('runCycle generates and writes', async () => {
    const reporter = new ReporterAgent();
    const path = await reporter.runCycle();
    expect(existsSync(path)).toBe(true);
  });
});
