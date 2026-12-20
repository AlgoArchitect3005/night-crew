/**
 * Shared type definitions for Tech Debt Night Crew
 */

export interface SonarIssue {
  key: string;
  rule: string;
  severity: 'BLOCKER' | 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO';
  type: 'CODE_SMELL' | 'BUG' | 'VULNERABILITY' | 'SECURITY_HOTSPOT';
  component: string; // file path
  line?: number;
  effort: string; // e.g., "10min"
  status: 'OPEN' | 'CONFIRMED' | 'REOPENED' | 'RESOLVED' | 'CLOSED';
  message: string;
}

export interface IssueState {
  key: string;
  rule: string;
  file: string;
  line?: number;
  severity: 'MINOR' | 'MAJOR' | 'CRITICAL' | 'BLOCKER' | 'INFO';
  type: 'CODE_SMELL' | 'BUG' | 'SECURITY_HOTSPOT';
  effort: string;
  status: 'queued' | 'fixing' | 'checking' | 'pr_opened' | 'merged' | 'failed' | 'skipped';
  branch?: string;
  prNumber?: number;
  retryCount: number;
  lastError?: string;
  updatedAt: string; // ISO timestamp
}

export interface HumanReviewItem {
  key: string;
  rule: string;
  file: string;
  line?: number;
  reason: string;
}

export interface WorkflowState {
  version: number;
  lastRun: string;
  issues: IssueState[];
  humanReview: HumanReviewItem[];
}

export interface Config {
  sonar: {
    token: string;
    org: string;
    projectKey: string;
    baseUrl: string; // EU V2: https://api.sonarcloud.io
  };
  github: {
    token: string;
    targetRepo: string; // owner/repo
    apiBaseUrl: string; // https://api.github.com
  };
  orchestrator: {
    timeLimitHours: number;
    pollIntervalMs: number;
  };
  logging: {
    level: 'debug' | 'info' | 'warn' | 'error';
  };
  memory: {
    encryptionKey: string; // 32-byte hex for AES-256-GCM
  };
}

export interface TirionPrompt {
  rule: string;
  file: string;
  line?: number;
}

export interface GitHubBranch {
  ref: string;
  sha: string;
}

export interface GitHubPullRequest {
  number: number;
  head: { ref: string; sha: string };
  base: { ref: string };
  htmlUrl: string;
  state: 'open' | 'closed' | 'merged';
  merged: boolean;
  mergeable: boolean | null;
}

export interface SonarQualityGate {
  status: 'OK' | 'WARN' | 'ERROR' | 'PENDING';
  conditions: Array<{
    metric: string;
    operator: string;
    value: string;
    status: 'OK' | 'WARN' | 'ERROR';
  }>;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  agent: string;
  message: string;
  meta?: Record<string, unknown>;
}