/**
 * Configuration loader with Zod validation
 */

import { z } from 'zod';
import type { Config } from '../types/index.js';

const EnvSchema = z.object({
  // SonarQube Cloud (EU region)
  SONAR_TOKEN: z.string().min(1, 'SONAR_TOKEN is required'),
  SONAR_ORG: z.string().min(1, 'SONAR_ORG is required'),
  SONAR_PROJECT_KEY: z.string().min(1, 'SONAR_PROJECT_KEY is required'),

  // GitHub (for target repo)
  GITHUB_TOKEN: z.string().min(1, 'GITHUB_TOKEN is required'),
  TARGET_REPO: z.string().regex(/^[^/]+\/[^/]+$/, 'TARGET_REPO must be in format owner/repo'),

  // Orchestrator settings
  TIME_LIMIT_HOURS: z.coerce.number().int().positive().default(8),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(900000),

  // Logging
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // Encryption key for omega-memory FileMemoryStore (32-byte hex = 64 chars)
  MEMORY_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'MEMORY_ENCRYPTION_KEY must be 64 hex chars (32 bytes)'),
});

function loadConfig(): Config {
  const parsed = EnvSchema.safeParse(process.env);

  if (!parsed.success) {
    const errors = parsed.error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join('\n');
    throw new Error(`Configuration validation failed:\n${errors}`);
  }

  const env = parsed.data;

  // EU region SonarQube Cloud V2 API base URL
  const SONAR_BASE_URL = 'https://api.sonarcloud.io';

  // GitHub API base URL
  const GITHUB_API_BASE_URL = 'https://api.github.com';

  return {
    sonar: {
      token: env.SONAR_TOKEN,
      org: env.SONAR_ORG,
      projectKey: env.SONAR_PROJECT_KEY,
      baseUrl: SONAR_BASE_URL,
    },
    github: {
      token: env.GITHUB_TOKEN,
      targetRepo: env.TARGET_REPO,
      apiBaseUrl: GITHUB_API_BASE_URL,
    },
    orchestrator: {
      timeLimitHours: env.TIME_LIMIT_HOURS,
      pollIntervalMs: env.POLL_INTERVAL_MS,
    },
    logging: {
      level: env.LOG_LEVEL,
    },
    memory: {
      encryptionKey: env.MEMORY_ENCRYPTION_KEY,
    },
  };
}

let cachedConfig: Config | null = null;

export function getConfig(): Config {
  if (!cachedConfig) {
    cachedConfig = loadConfig();
  }
  return cachedConfig;
}

export function resetConfig(): void {
  cachedConfig = null;
}