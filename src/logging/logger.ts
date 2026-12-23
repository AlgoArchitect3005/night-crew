/**
 * Timestamped logging to runs/ folder (committed)
 */

import { mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { LogLevel, LogEntry } from '../types/index.js';
import { getConfig } from '../config/index.js';

const LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

let currentRunFile: string | null = null;
let currentAgentFile: string | null = null;
let currentAgentName: string | null = null;

function ensureRunsDir(): string {
  const runsDir = join(process.cwd(), 'runs');
  if (!existsSync(runsDir)) {
    mkdirSync(runsDir, { recursive: true });
  }
  return runsDir;
}

function getRunFile(): string {
  if (!currentRunFile) {
    const runsDir = ensureRunsDir();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    currentRunFile = join(runsDir, `run-${timestamp}.log`);
  }
  return currentRunFile;
}

function getAgentFile(agent: string): string {
  if (currentAgentFile && currentAgentName === agent) {
    return currentAgentFile;
  }
  const runsDir = ensureRunsDir();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  currentAgentName = agent;
  currentAgentFile = join(runsDir, `agent-${agent}-${timestamp}.log`);
  return currentAgentFile;
}

function shouldLog(level: LogLevel): boolean {
  const config = getConfig();
  return LEVELS[level] >= LEVELS[config.logging.level];
}

function writeLog(entry: LogEntry): void {
  const line = JSON.stringify(entry) + '\n';
  appendFileSync(getRunFile(), line, 'utf8');
  appendFileSync(getAgentFile(entry.agent), line, 'utf8');
}

export const logger = {
  debug(agent: string, message: string, meta?: Record<string, unknown>): void {
    if (!shouldLog('debug')) return;
    writeLog({ timestamp: new Date().toISOString(), level: 'debug', agent, message, meta });
  },

  info(agent: string, message: string, meta?: Record<string, unknown>): void {
    if (!shouldLog('info')) return;
    writeLog({ timestamp: new Date().toISOString(), level: 'info', agent, message, meta });
  },

  warn(agent: string, message: string, meta?: Record<string, unknown>): void {
    if (!shouldLog('warn')) return;
    writeLog({ timestamp: new Date().toISOString(), level: 'warn', agent, message, meta });
  },

  error(agent: string, message: string, meta?: Record<string, unknown>): void {
    if (!shouldLog('error')) return;
    writeLog({ timestamp: new Date().toISOString(), level: 'error', agent, message, meta });
  },

  // Agent-scoped convenience methods (delegate to info)
  reporter(message: string, meta?: Record<string, unknown>): void {
    logger.info('reporter', message, meta);
  },
  scout(message: string, meta?: Record<string, unknown>): void {
    logger.info('scout', message, meta);
  },
  sonarqube(message: string, meta?: Record<string, unknown>): void {
    logger.info('sonarqube', message, meta);
  },
  tirion(message: string, meta?: Record<string, unknown>): void {
    logger.info('tirion', message, meta);
  },
  state(message: string, meta?: Record<string, unknown>): void {
    logger.info('state', message, meta);
  },
  fixer(message: string, meta?: Record<string, unknown>): void {
    logger.info('fixer', message, meta);
  },
  gatekeeper(message: string, meta?: Record<string, unknown>): void {
    logger.info('gatekeeper', message, meta);
  },
  github(message: string, meta?: Record<string, unknown>): void {
    logger.info('github', message, meta);
  },

  // Get the current run log file path (for reporter)
  getRunLogPath(): string {
    return getRunFile();
  },

  // Get the current agent log file path
  getAgentLogPath(agent: string): string {
    return getAgentFile(agent);
  },

  // Reset for new run cycle
  newRun(): void {
    currentRunFile = null;
    currentAgentFile = null;
    currentAgentName = null;
  },
};