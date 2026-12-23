/**
 * Unit tests for config validation
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getConfig, resetConfig } from './index.js';

const originalEnv = { ...process.env };

beforeEach(() => {
  resetConfig();
  process.env = { ...originalEnv };
});

afterEach(() => {
  process.env = originalEnv;
  resetConfig();
});

describe('Config validation', () => {
  const validEnv = {
    SONAR_TOKEN: 'test-sonar-token',
    SONAR_ORG: 'test-org',
    SONAR_PROJECT_KEY: 'test-project',
    GITHUB_TOKEN: 'test-github-token',
    TARGET_REPO: 'owner/repo',
    MEMORY_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  };

  it('loads valid config with defaults', () => {
    process.env = { ...validEnv };
    const config = getConfig();

    expect(config.sonar.token).toBe('test-sonar-token');
    expect(config.sonar.org).toBe('test-org');
    expect(config.sonar.projectKey).toBe('test-project');
    expect(config.sonar.baseUrl).toBe('https://api.sonarcloud.io');
    expect(config.github.token).toBe('test-github-token');
    expect(config.github.targetRepo).toBe('owner/repo');
    expect(config.github.apiBaseUrl).toBe('https://api.github.com');
    expect(config.orchestrator.timeLimitHours).toBe(8);
    expect(config.orchestrator.pollIntervalMs).toBe(900000);
    expect(config.logging.level).toBe('info');
    expect(config.memory.encryptionKey).toBe(validEnv.MEMORY_ENCRYPTION_KEY);
  });

  it('uses custom orchestrator values', () => {
    process.env = {
      ...validEnv,
      TIME_LIMIT_HOURS: '4',
      POLL_INTERVAL_MS: '300000',
      LOG_LEVEL: 'debug',
    };
    const config = getConfig();

    expect(config.orchestrator.timeLimitHours).toBe(4);
    expect(config.orchestrator.pollIntervalMs).toBe(300000);
    expect(config.logging.level).toBe('debug');
  });

  it('throws on missing SONAR_TOKEN', () => {
    process.env = { ...validEnv, SONAR_TOKEN: '' };
    expect(() => getConfig()).toThrow('SONAR_TOKEN is required');
  });

  it('throws on missing SONAR_ORG', () => {
    process.env = { ...validEnv, SONAR_ORG: '' };
    expect(() => getConfig()).toThrow('SONAR_ORG is required');
  });

  it('throws on missing SONAR_PROJECT_KEY', () => {
    process.env = { ...validEnv, SONAR_PROJECT_KEY: '' };
    expect(() => getConfig()).toThrow('SONAR_PROJECT_KEY is required');
  });

  it('throws on missing GITHUB_TOKEN', () => {
    process.env = { ...validEnv, GITHUB_TOKEN: '' };
    expect(() => getConfig()).toThrow('GITHUB_TOKEN is required');
  });

  it('throws on invalid TARGET_REPO format', () => {
    process.env = { ...validEnv, TARGET_REPO: 'invalid-format' };
    expect(() => getConfig()).toThrow('TARGET_REPO must be in format owner/repo');
  });

  it('throws on invalid MEMORY_ENCRYPTION_KEY format', () => {
    process.env = { ...validEnv, MEMORY_ENCRYPTION_KEY: 'not-hex-or-wrong-length' };
    expect(() => getConfig()).toThrow('MEMORY_ENCRYPTION_KEY must be 64 hex chars');
  });

  it('throws on too short MEMORY_ENCRYPTION_KEY', () => {
    process.env = { ...validEnv, MEMORY_ENCRYPTION_KEY: 'abc' };
    expect(() => getConfig()).toThrow('MEMORY_ENCRYPTION_KEY must be 64 hex chars');
  });

  it('caches config on subsequent calls', () => {
    process.env = { ...validEnv };
    const config1 = getConfig();
    const config2 = getConfig();
    expect(config1).toBe(config2);
  });

  it('resetConfig clears cache', () => {
    process.env = { ...validEnv };
    const config1 = getConfig();
    resetConfig();
    process.env = { ...validEnv, TIME_LIMIT_HOURS: '2' };
    const config2 = getConfig();
    expect(config2.orchestrator.timeLimitHours).toBe(2);
    expect(config1).not.toBe(config2);
  });
});