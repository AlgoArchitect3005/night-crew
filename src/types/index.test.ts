/**
 * Type-only tests - verify TypeScript compiles correctly
 */

import { describe, it } from 'vitest';
import type { Config, IssueState, WorkflowState, SonarIssue, LogLevel } from './index.js';

// This file ensures types compile and are exportable
// If there are type errors, tsc will catch them

const _config: Config = {
  sonar: {
    token: 'test',
    org: 'test',
    projectKey: 'test',
    baseUrl: 'https://api.sonarcloud.io',
  },
  github: {
    token: 'test',
    targetRepo: 'owner/repo',
    apiBaseUrl: 'https://api.github.com',
  },
  orchestrator: {
    timeLimitHours: 8,
    pollIntervalMs: 900000,
  },
  logging: {
    level: 'info',
  },
  memory: {
    encryptionKey: 'a'.repeat(64),
  },
};

const _issue: IssueState = {
  key: 'TEST-001',
  rule: 'typescript:S1234',
  file: 'src/test.ts',
  line: 10,
  severity: 'MINOR',
  type: 'CODE_SMELL',
  effort: '5min',
  status: 'queued',
  retryCount: 0,
  updatedAt: new Date().toISOString(),
};

const _workflowState: WorkflowState = {
  version: 1,
  lastRun: new Date().toISOString(),
  issues: [_issue],
  humanReview: [],
};

const _sonarIssue: SonarIssue = {
  key: 'AYz123',
  rule: 'typescript:S1234',
  severity: 'MINOR',
  type: 'CODE_SMELL',
  component: 'src/test.ts',
  line: 10,
  effort: '5min',
  status: 'OPEN',
  message: 'Test message',
};

const _levels: LogLevel[] = ['debug', 'info', 'warn', 'error'];

console.log('Types compile correctly');

describe('types', () => {
  it('compiles', () => {});
});