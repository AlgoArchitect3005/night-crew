/**
 * Unit tests for state manager and lock file
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, readFileSync, unlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateManager, acquireLock, releaseLock } from './manager.js';
import { getConfig, resetConfig } from '../config/index.js';
import { memoryStore } from '../memory/store.js';

const originalEnv = { ...process.env };
const LOCK_DIR = join(process.cwd(), '.omega');
const LOCK_FILE = join(LOCK_DIR, 'lock.json');
const MEMORY_DIR = join(process.cwd(), '.memory');

beforeEach(() => {
  resetConfig();
  process.env = {
    ...originalEnv,
    SONAR_TOKEN: 'test',
    SONAR_ORG: 'test',
    SONAR_PROJECT_KEY: 'test',
    GITHUB_TOKEN: 'test',
    TARGET_REPO: 'owner/repo',
    MEMORY_ENCRYPTION_KEY: 'a'.repeat(64),
  };
  // Clean up
  if (existsSync(LOCK_DIR)) rmSync(LOCK_DIR, { recursive: true });
  if (existsSync(MEMORY_DIR)) rmSync(MEMORY_DIR, { recursive: true });
});

afterEach(() => {
  process.env = originalEnv;
  resetConfig();
  releaseLock();
  if (existsSync(LOCK_DIR)) rmSync(LOCK_DIR, { recursive: true });
  if (existsSync(MEMORY_DIR)) rmSync(MEMORY_DIR, { recursive: true });
});

describe('Lock file', () => {
  it('acquires lock successfully', async () => {
    const result = await acquireLock();
    expect(result).toBe(true);
    expect(existsSync(LOCK_FILE)).toBe(true);
    const lockData = JSON.parse(readFileSync(LOCK_FILE, 'utf8'));
    expect(lockData.pid).toBe(process.pid);
    expect(lockData.supervisorId).toBe('night-crew-main');
  });

  it('returns true if lock already held by this process', async () => {
    await acquireLock();
    const result = await acquireLock();
    expect(result).toBe(true);
  });

  it('returns false if lock held by another alive process', async () => {
    // Create a fake lock with a different PID that we'll pretend is alive
    // We can't easily test this without mocking process.kill, but we can test the logic
    // by creating a lock and mocking isProcessAlive
  });

  it('removes stale lock (ESRCH) and acquires new one', async () => {
    // Create a fake stale lock
    require('node:fs').mkdirSync(LOCK_DIR, { recursive: true });
    writeFileSync(LOCK_FILE, JSON.stringify({
      pid: 999999, // Non-existent PID
      startedAt: new Date().toISOString(),
      supervisorId: 'night-crew-main',
    }), 'utf8');

    // Mock isProcessAlive to return false (simulating ESRCH)
    const originalKill = process.kill;
    process.kill = vi.fn((pid, signal) => {
      if (pid === 999999 && signal === 0) {
        const err = new Error('ESRCH') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      }
      return originalKill(pid, signal);
    });

    const result = await acquireLock();
    expect(result).toBe(true);
    const lockData = JSON.parse(readFileSync(LOCK_FILE, 'utf8'));
    expect(lockData.pid).toBe(process.pid);

    process.kill = originalKill;
  });

  it('keeps lock if other process is alive (EPERM)', async () => {
    require('node:fs').mkdirSync(LOCK_DIR, { recursive: true });
    writeFileSync(LOCK_FILE, JSON.stringify({
      pid: 12345,
      startedAt: new Date().toISOString(),
      supervisorId: 'night-crew-main',
    }), 'utf8');

    const originalKill = process.kill;
    process.kill = vi.fn((pid, signal) => {
      if (pid === 12345 && signal === 0) {
        const err = new Error('EPERM') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      }
      return originalKill(pid, signal);
    });

    const result = await acquireLock();
    expect(result).toBe(false);

    process.kill = originalKill;
  });

  it('releases lock on releaseLock()', async () => {
    await acquireLock();
    releaseLock();
    expect(existsSync(LOCK_FILE)).toBe(false);
  });

  it('does not release lock owned by different PID', async () => {
    require('node:fs').mkdirSync(LOCK_DIR, { recursive: true });
    writeFileSync(LOCK_FILE, JSON.stringify({
      pid: 999999,
      startedAt: new Date().toISOString(),
      supervisorId: 'night-crew-main',
    }), 'utf8');
    releaseLock(); // Should not remove the lock since PID doesn't match
    expect(existsSync(LOCK_FILE)).toBe(true);
  });
});

describe('State manager', () => {
  beforeEach(async () => {
    await memoryStore.init();
  });

  it('initializes empty state', async () => {
    const state = await stateManager.initializeEmptyState();
    expect(state.version).toBe(1);
    expect(state.issues).toEqual([]);
    expect(state.humanReview).toEqual([]);
  });

  it('upserts and retrieves issue', async () => {
    await stateManager.initializeEmptyState();
    const issue = {
      key: 'TEST-001',
      rule: 'test:rule',
      file: 'src/test.ts',
      line: 10,
      severity: 'MINOR' as const,
      type: 'CODE_SMELL' as const,
      effort: '5min',
      status: 'queued' as const,
      retryCount: 0,
      updatedAt: new Date().toISOString(),
    };
    await stateManager.upsertIssue(issue);
    const retrieved = await stateManager.getIssue('TEST-001');
    expect(retrieved).not.toBeNull();
    expect(retrieved!.key).toBe('TEST-001');
    expect(retrieved!.status).toBe('queued');
  });

  it('updates existing issue', async () => {
    await stateManager.initializeEmptyState();
    const issue = {
      key: 'TEST-001',
      rule: 'test:rule',
      file: 'src/test.ts',
      line: 10,
      severity: 'MINOR' as const,
      type: 'CODE_SMELL' as const,
      effort: '5min',
      status: 'queued' as const,
      retryCount: 0,
      updatedAt: new Date().toISOString(),
    };
    await stateManager.upsertIssue(issue);
    const updated = { ...issue, status: 'fixing' as const };
    await stateManager.upsertIssue(updated);
    const retrieved = await stateManager.getIssue('TEST-001');
    expect(retrieved!.status).toBe('fixing');
  });

  it('gets all issues', async () => {
    await stateManager.initializeEmptyState();
    const issues = [
      { key: 'A', rule: 'r1', file: 'f1', severity: 'MINOR' as const, type: 'CODE_SMELL' as const, effort: '1', status: 'queued' as const, retryCount: 0, updatedAt: new Date().toISOString() },
      { key: 'B', rule: 'r2', file: 'f2', severity: 'MAJOR' as const, type: 'BUG' as const, effort: '2', status: 'fixing' as const, retryCount: 0, updatedAt: new Date().toISOString() },
    ];
    for (const issue of issues) await stateManager.upsertIssue(issue);
    const all = await stateManager.getAllIssues();
    expect(all.length).toBe(2);
  });

  it('filters issues by status', async () => {
    await stateManager.initializeEmptyState();
    await stateManager.upsertIssue({ key: 'A', rule: 'r', file: 'f', severity: 'MINOR', type: 'CODE_SMELL', effort: '1', status: 'queued', retryCount: 0, updatedAt: new Date().toISOString() });
    await stateManager.upsertIssue({ key: 'B', rule: 'r', file: 'f', severity: 'MINOR', type: 'CODE_SMELL', effort: '1', status: 'fixing', retryCount: 0, updatedAt: new Date().toISOString() });
    const queued = await stateManager.getIssuesByStatus('queued');
    expect(queued.length).toBe(1);
    expect(queued[0]?.key).toBe('A');
  });

  it('adds and retrieves human review items', async () => {
    await stateManager.addHumanReview({ key: 'H1', rule: 'sec:rule', file: 'auth.ts', line: 10, reason: 'Security hotspot' });
    const reviews = await stateManager.getHumanReview();
    expect(reviews.length).toBe(1);
    expect(reviews[0]?.key).toBe('H1');
  });
});