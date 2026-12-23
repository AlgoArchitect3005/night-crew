/**
 * Omega Memory store wrapper.
 *
 * Uses InMemoryMemoryStore (the real @future-agi/omega-memory API) with
 * durability provided by encrypted JSON snapshots: after every mutation the
 * store's exportSnapshot() bundle is AES-256-GCM encrypted with
 * MEMORY_ENCRYPTION_KEY and written atomically (tmp + rename) under .memory/.
 *
 * FileMemoryStore is intentionally not used: its dispatch lease is implemented
 * with fs.symlink, which Windows denies without Developer Mode (EPERM), so every
 * put() would fail there.
 */

import {
  InMemoryMemoryStore,
  type MemoryRecord,
  type MemoryScope,
  type MemoryStore,
  type MemorySnapshotBundle,
} from '@future-agi/omega-memory';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { IssueState, HumanReviewItem, WorkflowState } from '../types/index.js';
import { getConfig } from '../config/index.js';
import { logger } from '../logging/logger.js';

const STORE_DIR = join(process.cwd(), '.memory');
const SCOPE: MemoryScope = 'global';

interface StoreEntry {
  store: InMemoryMemoryStore;
  file: string;
  loaded: boolean;
}

const entries: Record<'issues' | 'humanReview' | 'workflow', StoreEntry> = {
  issues: { store: new InMemoryMemoryStore(), file: join(STORE_DIR, 'issues.json.enc'), loaded: false },
  humanReview: { store: new InMemoryMemoryStore(), file: join(STORE_DIR, 'human-review.json.enc'), loaded: false },
  workflow: { store: new InMemoryMemoryStore(), file: join(STORE_DIR, 'workflow.json.enc'), loaded: false },
};

function ensureStoreDir(): void {
  if (!existsSync(STORE_DIR)) {
    mkdirSync(STORE_DIR, { recursive: true });
  }
}

function encryptionKey(): Buffer {
  return Buffer.from(getConfig().memory.encryptionKey, 'hex');
}

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([Buffer.from(cipher.update(plain, 'utf8')), Buffer.from(cipher.final())]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function decrypt(encoded: string): string {
  const raw = Buffer.from(encoded, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([Buffer.from(decipher.update(ciphertext)), Buffer.from(decipher.final())]).toString('utf8');
}

async function loadEntry(entry: StoreEntry): Promise<void> {
  if (entry.loaded) return;
  entry.loaded = true;
  ensureStoreDir();
  if (!existsSync(entry.file)) return;
  try {
    const bundle = JSON.parse(decrypt(readFileSync(entry.file, 'utf8'))) as MemorySnapshotBundle;
    await entry.store.restoreSnapshot(bundle);
  } catch (error) {
    logger.warn('memory', `Could not restore ${entry.file}, starting empty: ${error}`);
  }
}

async function persistEntry(entry: StoreEntry): Promise<void> {
  ensureStoreDir();
  const bundle = await entry.store.exportSnapshot();
  const tmp = `${entry.file}.tmp`;
  writeFileSync(tmp, encrypt(JSON.stringify(bundle)), 'utf8');
  renameSync(tmp, entry.file);
}

function baseRecord(payload: unknown, importance: number, tags: string[]) {
  return {
    content: JSON.stringify(payload),
    scope: SCOPE,
    importance,
    tags,
  };
}

function severityImportance(severity: IssueState['severity']): number {
  switch (severity) {
    case 'BLOCKER': return 1;
    case 'CRITICAL': return 0.9;
    case 'MAJOR': return 0.7;
    case 'MINOR': return 0.5;
    default: return 0.3;
  }
}

async function findByKey(entry: StoreEntry, tag: string, keyField: string, key: string): Promise<MemoryRecord[]> {
  const records = await entry.store.list(SCOPE);
  const matches: MemoryRecord[] = [];
  for (const record of records) {
    if (!record.tags.includes(tag)) continue;
    try {
      const parsed = JSON.parse(record.content) as Record<string, unknown>;
      if (parsed[keyField] === key) matches.push(record);
    } catch {
      // skip malformed records
    }
  }
  return matches;
}

async function deleteRecords(entry: StoreEntry, records: MemoryRecord[]): Promise<void> {
  for (const record of records) {
    await entry.store.delete(record.id);
  }
}

export const memoryStore = {
  async init(): Promise<void> {
    // Always rebuild from disk so init() is idempotent and picks up external changes.
    for (const entry of Object.values(entries)) {
      entry.store = new InMemoryMemoryStore();
      entry.loaded = false;
    }
    await Promise.all([loadEntry(entries.issues), loadEntry(entries.humanReview), loadEntry(entries.workflow)]);
    logger.info('memory', 'Memory stores initialized');
  },

  // Issue state management
  async putIssue(issue: IssueState): Promise<void> {
    const entry = entries.issues;
    await loadEntry(entry);
    const existing = await findByKey(entry, 'issue', 'issueKey', issue.key);
    await deleteRecords(entry, existing);
    await entry.store.put(baseRecord({ issueKey: issue.key, state: issue }, severityImportance(issue.severity), ['issue', issue.status, issue.type, issue.severity.toLowerCase()]));
    await persistEntry(entry);
    logger.debug('memory', `Saved issue ${issue.key} with status ${issue.status}`);
  },

  async getIssue(key: string): Promise<IssueState | null> {
    const entry = entries.issues;
    await loadEntry(entry);
    const matches = await findByKey(entry, 'issue', 'issueKey', key);
    const record = matches[0];
    if (!record) return null;
    const parsed = JSON.parse(record.content) as { state: IssueState };
    return parsed.state;
  },

  async getAllIssues(): Promise<IssueState[]> {
    const entry = entries.issues;
    await loadEntry(entry);
    const records = await entry.store.list(SCOPE);
    const issues: IssueState[] = [];
    for (const record of records) {
      if (!record.tags.includes('issue')) continue;
      try {
        const parsed = JSON.parse(record.content) as { state: IssueState };
        if (parsed.state) issues.push(parsed.state);
      } catch {
        // skip malformed records
      }
    }
    return issues;
  },

  async getIssuesByStatus(status: IssueState['status']): Promise<IssueState[]> {
    const all = await this.getAllIssues();
    return all.filter(i => i.status === status);
  },

  async deleteIssue(key: string): Promise<void> {
    const issue = await this.getIssue(key);
    if (issue) await this.putIssue({ ...issue, status: 'skipped' });
  },

  // Human review list
  async putHumanReview(item: HumanReviewItem): Promise<void> {
    const entry = entries.humanReview;
    await loadEntry(entry);
    const existing = await findByKey(entry, 'human-review', 'reviewKey', item.key);
    await deleteRecords(entry, existing);
    await entry.store.put(baseRecord({ reviewKey: item.key, item }, 0.8, ['human-review', 'security-hotspot']));
    await persistEntry(entry);
  },

  async getAllHumanReview(): Promise<HumanReviewItem[]> {
    const entry = entries.humanReview;
    await loadEntry(entry);
    const records = await entry.store.list(SCOPE);
    const items: HumanReviewItem[] = [];
    for (const record of records) {
      if (!record.tags.includes('human-review')) continue;
      try {
        const parsed = JSON.parse(record.content) as { item: HumanReviewItem };
        if (parsed.item) items.push(parsed.item);
      } catch {
        // skip malformed records
      }
    }
    return items;
  },

  // Workflow state (for checkpointing)
  async putWorkflowState(state: WorkflowState): Promise<void> {
    const entry = entries.workflow;
    await loadEntry(entry);
    const existing = await findByKey(entry, 'checkpoint', 'kind', 'workflow-state');
    await deleteRecords(entry, existing);
    await entry.store.put(baseRecord({ kind: 'workflow-state', state }, 1, ['checkpoint', 'workflow']));
    await persistEntry(entry);
    logger.debug('memory', 'Workflow checkpoint saved');
  },

  async getWorkflowState(): Promise<WorkflowState | null> {
    const entry = entries.workflow;
    await loadEntry(entry);
    const matches = await findByKey(entry, 'checkpoint', 'kind', 'workflow-state');
    const record = matches[0];
    if (!record) return null;
    const parsed = JSON.parse(record.content) as { state: WorkflowState };
    return parsed.state;
  },

  async clear(): Promise<void> {
    for (const entry of Object.values(entries)) {
      entry.store = new InMemoryMemoryStore();
      entry.loaded = true;
      if (existsSync(entry.file)) {
        try { rmSync(entry.file); } catch { /* ignore */ }
      }
    }
    logger.info('memory', 'Memory stores cleared');
  },
};
