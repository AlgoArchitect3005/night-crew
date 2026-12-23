/**
 * Unit tests for logger
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from './logger.js';
import { getConfig, resetConfig } from '../config/index.js';

const originalEnv = { ...process.env };
const RUNS_DIR = join(process.cwd(), 'runs');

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
  // Clean up runs dir
  if (existsSync(RUNS_DIR)) {
    rmSync(RUNS_DIR, { recursive: true });
  }
});

afterEach(() => {
  process.env = originalEnv;
  resetConfig();
  logger.newRun();
  if (existsSync(RUNS_DIR)) {
    rmSync(RUNS_DIR, { recursive: true });
  }
});

describe('Logger', () => {
  it('creates run log file', () => {
    logger.info('test-agent', 'Test message');
    const runFiles = require('node:fs').readdirSync(RUNS_DIR).filter((f: string) => f.startsWith('run-'));
    expect(runFiles.length).toBeGreaterThan(0);
  });

  it('creates agent-specific log file', () => {
    logger.info('scout', 'Scout message');
    const agentFiles = require('node:fs').readdirSync(RUNS_DIR).filter((f: string) => f.startsWith('agent-scout-'));
    expect(agentFiles.length).toBeGreaterThan(0);
  });

  it('writes JSON lines with timestamp, level, agent, message', () => {
    logger.info('test', 'Hello world', { foo: 'bar' });
    const files = require('node:fs').readdirSync(RUNS_DIR);
    const runFile = files.find((f: string) => f.startsWith('run-'));
    const content = readFileSync(join(RUNS_DIR, runFile!), 'utf8');
    const lines = content.trim().split('\n');
    expect(lines.length).toBe(1);
    const entry = JSON.parse(lines[0] ?? '{}');
    expect(entry.level).toBe('info');
    expect(entry.agent).toBe('test');
    expect(entry.message).toBe('Hello world');
    expect(entry.meta).toEqual({ foo: 'bar' });
    expect(entry.timestamp).toBeDefined();
  });

  it('respects log level - debug not logged at info level', () => {
    process.env['LOG_LEVEL'] = 'info';
    resetConfig();
    logger.debug('test', 'Debug message');
    // At info level nothing is written, so runs/ may not exist yet
    if (!existsSync(RUNS_DIR)) return;
    const files = require('node:fs').readdirSync(RUNS_DIR);
    const runFile = files.find((f: string) => f.startsWith('run-'));
    if (!runFile) return;
    const content = readFileSync(join(RUNS_DIR, runFile), 'utf8');
    expect(content).not.toContain('Debug message');
  });

  it('logs debug at debug level', () => {
    process.env['LOG_LEVEL'] = 'debug';
    resetConfig();
    logger.debug('test', 'Debug message');
    const files = require('node:fs').readdirSync(RUNS_DIR);
    const runFile = files.find((f: string) => f.startsWith('run-'));
    const content = readFileSync(join(RUNS_DIR, runFile!), 'utf8');
    expect(content.trim()).not.toBe('');
  });

  it('newRun resets file handles', () => {
    logger.info('test', 'First run');
    const files1 = require('node:fs').readdirSync(RUNS_DIR);
    logger.newRun();
    logger.info('test', 'Second run');
    const files2 = require('node:fs').readdirSync(RUNS_DIR);
    // Should have at least 2 run files
    const runFiles = files2.filter((f: string) => f.startsWith('run-'));
    expect(runFiles.length).toBeGreaterThanOrEqual(2);
  });

  it('agent convenience methods all write at info level', () => {
    logger.reporter('r');
    logger.scout('s');
    logger.sonarqube('q');
    logger.tirion('t');
    logger.state('st');
    logger.fixer('f');
    logger.gatekeeper('g');
    logger.github('gh');
    const files = require('node:fs').readdirSync(RUNS_DIR);
    const runFile = files.find((f: string) => f.startsWith('run-'));
    const content = readFileSync(join(RUNS_DIR, runFile!), 'utf8');
    expect(content).toContain('reporter');
    expect(content).toContain('gatekeeper');
  });

  it('exposes run and agent log paths', () => {
    logger.info('test', 'path check');
    expect(logger.getRunLogPath()).toContain('run-');
    expect(logger.getAgentLogPath('test')).toContain('agent-test-');
    // Same agent reuses the file handle path
    expect(logger.getAgentLogPath('test')).toBe(logger.getAgentLogPath('test'));
  });

  it('writes error level', () => {
    logger.error('test', 'Error message', { code: 500 });
    const files = require('node:fs').readdirSync(RUNS_DIR);
    const runFile = files.find((f: string) => f.startsWith('run-'));
    const content = readFileSync(join(RUNS_DIR, runFile!), 'utf8');
    const entry = JSON.parse(content.trim());
    expect(entry.level).toBe('error');
    expect(entry.meta).toEqual({ code: 500 });
  });
});