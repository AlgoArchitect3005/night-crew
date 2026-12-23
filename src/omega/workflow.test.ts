/**
 * Unit tests for the Omega workflow definitions.
 * Verifies the workflows build against the real omega-core API without
 * executing agent steps (no network/credentials needed).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  createIssueWorkflow,
  createCycleWorkflow,
  createNightCrewTools,
  checkpointSaver,
  readSavedCheckpoint,
  checkpointFile,
  resumeWorkflow,
} from './workflow.js';
import { getConfig, resetConfig } from '../config/index.js';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = {
    ...originalEnv,
    SONAR_TOKEN: 'test',
    SONAR_ORG: 'test',
    SONAR_PROJECT_KEY: 'test',
    GITHUB_TOKEN: 'test',
    TARGET_REPO: 'owner/repo',
    MEMORY_ENCRYPTION_KEY: 'a'.repeat(64),
  };
});

afterEach(() => {
  process.env = originalEnv;
  resetConfig();
});

const CHECKPOINT_DIR = join(process.cwd(), '.omega', 'checkpoints');

describe('Night Crew workflow', () => {
  it('createIssueWorkflow returns a workflow definition', () => {
    const workflow = createIssueWorkflow();
    expect(workflow).toBeDefined();
    expect(workflow.id).toBe('night-crew-issue');
  });

  it('createCycleWorkflow returns a workflow definition', () => {
    const workflow = createCycleWorkflow();
    expect(workflow).toBeDefined();
    expect(workflow.id).toBe('night-crew-cycle');
  });

  it('createNightCrewTools returns the four agent tools', () => {
    const tools = createNightCrewTools(getConfig());
    expect(tools.map((t) => t.name).sort()).toEqual([
      'night_crew_fix_issue',
      'night_crew_gate_issue',
      'night_crew_scout_fetch',
      'night_crew_write_report',
    ]);
  });
});

describe('checkpointSaver', () => {
  beforeEach(() => {
    if (existsSync(CHECKPOINT_DIR)) rmSync(CHECKPOINT_DIR, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(CHECKPOINT_DIR)) rmSync(CHECKPOINT_DIR, { recursive: true });
  });

  const checkpoint = {
    id: 'cp-1',
    phase: 'after_superstep',
    superstep: 1,
    createdAt: new Date().toISOString(),
    completedNodeIds: ['fix'],
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds: ['gate'],
    state: { input: { issue: { key: 'A-1' } } },
  } as unknown as AgentWorkflowCheckpoint;

  it('ignores non-checkpoint events', () => {
    const saver = checkpointSaver('test-wf');
    saver({ kind: 'workflow.started' });
    expect(existsSync(checkpointFile('test-wf'))).toBe(false);
  });

  it('writes checkpoint atomically and reads it back', () => {
    const saver = checkpointSaver('test-wf');
    saver({ kind: 'workflow.checkpointed', workflowRunId: 'run-1', checkpoint });
    const saved = readSavedCheckpoint('test-wf');
    expect(saved).not.toBeNull();
    expect(saved?.checkpoint.superstep).toBe(1);
    expect(saved?.checkpoint.nextNodeIds).toEqual(['gate']);
    expect(saved?.workflowRunId).toBe('run-1');
  });

  it('readSavedCheckpoint returns null when missing', () => {
    expect(readSavedCheckpoint('nonexistent')).toBeNull();
  });

  it('resumeWorkflow returns null when no checkpoint exists', async () => {
    const result = await resumeWorkflow('issue', 'nonexistent-wf', getConfig());
    expect(result).toBeNull();
  });
});
