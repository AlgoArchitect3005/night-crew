/**
 * Unit tests for the tirion runner helpers.
 */

import { describe, it, expect } from 'vitest';
import { createTirionPromptProfile, checkTirionAvailable } from './runner.js';

describe('createTirionPromptProfile', () => {
  it('returns a subagent profile with the configured command', () => {
    const profile = createTirionPromptProfile(1234);
    expect(profile).toBeDefined();
    expect(profile.id).toBe('tirion-worker');
  });
});

describe('checkTirionAvailable', () => {
  it('returns a boolean without throwing', async () => {
    const available = await checkTirionAvailable();
    expect(typeof available).toBe('boolean');
  });
});
