/**
 * State manager with PID lock file and stale detection
 * Handles ESRCH (stale) and EPERM (alive) properly
 */

import { mkdirSync, writeFileSync, readFileSync, unlinkSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkflowState, IssueState } from '../types/index.js';
import { memoryStore } from '../memory/store.js';
import { logger } from '../logging/logger.js';

const LOCK_DIR = join(process.cwd(), '.omega');
const LOCK_FILE = join(LOCK_DIR, 'lock.json');
const SUPERVISOR_ID = 'night-crew-main';

interface LockData {
  pid: number;
  startedAt: string;
  supervisorId: string;
}

function ensureLockDir(): void {
  if (!existsSync(LOCK_DIR)) {
    mkdirSync(LOCK_DIR, { recursive: true });
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    // Signal 0 doesn't actually send a signal, just checks if process exists
    process.kill(pid, 0);
    return true; // Process exists (we have permission to signal it)
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ESRCH') {
      return false; // No such process - stale
    }
    if (err.code === 'EPERM') {
      return true; // Process exists but we can't signal it - alive
    }
    // Any other error - assume alive to be safe
    return true;
  }
}

export async function acquireLock(): Promise<boolean> {
  ensureLockDir();

  if (existsSync(LOCK_FILE)) {
    try {
      const lockData: LockData = JSON.parse(readFileSync(LOCK_FILE, 'utf8'));

      // Check if it's our own lock (same PID)
      if (lockData.pid === process.pid && lockData.supervisorId === SUPERVISOR_ID) {
        logger.info('state', 'Lock already held by this process');
        return true;
      }

      // Check if the process is still alive
      if (isProcessAlive(lockData.pid)) {
        logger.error('state', `Lock held by alive process ${lockData.pid}, cannot acquire`);
        return false;
      }

      // Process is dead (ESRCH) - stale lock, remove it
      logger.warn('state', `Removing stale lock from dead process ${lockData.pid}`);
      unlinkSync(LOCK_FILE);
    } catch (error) {
      // Corrupted lock file - remove it
      logger.warn('state', 'Corrupted lock file, removing');
      try {
        unlinkSync(LOCK_FILE);
      } catch {
        // Ignore
      }
    }
  }

  // Write our lock
  const lockData: LockData = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    supervisorId: SUPERVISOR_ID,
  };
  writeFileSync(LOCK_FILE, JSON.stringify(lockData, null, 2), 'utf8');
  logger.info('state', `Lock acquired by PID ${process.pid}`);
  return true;
}

export function releaseLock(): void {
  if (existsSync(LOCK_FILE)) {
    try {
      const lockData: LockData = JSON.parse(readFileSync(LOCK_FILE, 'utf8'));
      if (lockData.pid === process.pid && lockData.supervisorId === SUPERVISOR_ID) {
        unlinkSync(LOCK_FILE);
        logger.info('state', 'Lock released');
      }
    } catch {
      // Ignore errors on release
    }
  }
}

// Cleanup on exit
process.on('exit', releaseLock);
process.on('SIGTERM', () => {
  releaseLock();
  process.exit(0);
});
process.on('SIGINT', () => {
  releaseLock();
  process.exit(0);
});

export const stateManager = {
  async load(): Promise<WorkflowState | null> {
    logger.info('state', 'Loading workflow state from memory');
    const state = await memoryStore.getWorkflowState();
    if (state) {
      logger.info('state', `Loaded state with ${state.issues.length} issues`);
    }
    return state;
  },

  async save(state: WorkflowState): Promise<void> {
    state.lastRun = new Date().toISOString();
    await memoryStore.putWorkflowState(state);
    logger.debug('state', `Saved state with ${state.issues.length} issues`);
  },

  async upsertIssue(issue: IssueState): Promise<void> {
    issue.updatedAt = new Date().toISOString();
    await memoryStore.putIssue(issue);
    // Also update in workflow state for checkpointing
    const workflowState = await this.load();
    if (workflowState) {
      const idx = workflowState.issues.findIndex(i => i.key === issue.key);
      if (idx >= 0) {
        workflowState.issues[idx] = issue;
      } else {
        workflowState.issues.push(issue);
      }
      await this.save(workflowState);
    }
  },

  async getIssue(key: string): Promise<IssueState | null> {
    return memoryStore.getIssue(key);
  },

  async getAllIssues(): Promise<IssueState[]> {
    return memoryStore.getAllIssues();
  },

  async getIssuesByStatus(status: IssueState['status']): Promise<IssueState[]> {
    return memoryStore.getIssuesByStatus(status);
  },

  async addHumanReview(item: { key: string; rule: string; file: string; line?: number; reason: string }): Promise<void> {
    await memoryStore.putHumanReview(item);
  },

  async getHumanReview(): Promise<Array<{ key: string; rule: string; file: string; line?: number; reason: string }>> {
    return memoryStore.getAllHumanReview();
  },

  async initializeEmptyState(): Promise<WorkflowState> {
    const state: WorkflowState = {
      version: 1,
      lastRun: new Date().toISOString(),
      issues: [],
      humanReview: [],
    };
    await this.save(state);
    return state;
  },
};