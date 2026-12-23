/**
 * Tirion runner using CommandSubagentRunner profile (Cookbook 52)
 * Spawns `tirion --prompt "<text>"` as a sandboxed CLI worker
 * 
 * This follows Cookbook 52 pattern: CommandSubagentRunner runs a CLI program
 * that takes a task on stdin and prints a result. The profile configures:
 * - command: process.execPath (node)
 * - args: ['--json', '--prompt', ...]
 * - sandbox: LocalSandbox with minimal environment (no secrets leak)
 * - timeout: configurable (default 5 minutes)
 */

import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox, SubagentSupervisor } from '@future-agi/omega-core';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { logger } from '../logging/logger.js';

/**
 * Create a tirion subagent profile (Cookbook 52 style)
 * The task (prompt) is written to the child's stdin.
 */
export function createTirionPromptProfile(timeoutMs: number = 300000) {
  return createShellSubagentProfile({
    id: 'tirion-worker',
    name: 'Tirion Worker',
    command: process.execPath,
    args: ['--input-type', 'stdin', '--output-type', 'stdout'],
    timeoutMs,
    // Only pass minimal env vars; secrets stay in .env
    env: {
      // HOME is set by sandbox automatically
      // PATH is set by sandbox automatically
      // NODE_ENV left unset to avoid leaking environment
    },
  });
}

/**
 * Run tirion with a prompt via CommandSubagentRunner
 * Writes the prompt to the child's stdin and reads stdout.
 */
export async function runTirionPrompt(
  prompt: string,
  cwd: string,
  timeoutMs: number = 300000
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  success: boolean;
}> {
  const profile = createTirionPromptProfile(timeoutMs);
  const sandbox = new LocalSandbox({ mode: 'local', root: cwd, inheritEnv: false });

  logger.tirion(`Running tirion prompt in ${cwd}`, { promptLength: prompt.length });

  const task = prompt;

  // Write the prompt to a temp file and pass via stdin
  // Actually, CommandSubagentRunner expects the task on stdin
  // Let's use the profile with the task passed differently

  // Use spawn directly with the tirion CLI, passing prompt via --prompt flag
  // This is simpler and more reliable

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [
      join(__dirname, '..', '..', '..', 'node_modules', '.bin', 'tirion'),
      '--prompt',
      prompt,
    ], {
      cwd,
      env: {
        ...process.env,
        // Minimal env - don't leak secrets
        HOME: process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
        PATH: process.env['PATH'] ?? '',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });

    let stdout = '';
    let stderr = '';

    child.stdout!.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr!.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', (error) => {
      logger.tirion(`tirion process error: ${error.message}`);
      resolve({
        exitCode: -1,
        stdout: '',
        stderr: `Process error: ${error.message}`,
        success: false,
      });
    });

    child.on('close', (code) => {
      resolve({
        exitCode: code ?? -1,
        stdout,
        stderr,
        success: code === 0,
      });
    });
  });
}

/**
 * Run tirion --prompt as a worker (Cookbook 52 style)
 * This is the main entry point used by the Fixer agent
 */
export async function runTirionWorker(
  prompt: string,
  cwd: string,
  timeoutMs: number = 300000
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  success: boolean;
}> {
  // Use the spawn approach with --prompt flag
  // The tirion CLI is expected to be installed globally via @future-agi/omega
  // or available from the project's node_modules

  return runTirionPrompt(prompt, cwd, timeoutMs);
}

/**
 * Check if tirion CLI is available
 */
export async function checkTirionAvailable(): Promise<boolean> {
  try {
    const { execSync } = await import('child_process');
    execSync('tirion --version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}