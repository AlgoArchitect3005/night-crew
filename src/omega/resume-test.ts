/**
 * Crash-resume test for the Night Crew Omega workflow (Cookbook 39 pattern).
 *
 * Demonstrates that a killed run resumes from its last checkpoint without
 * repeating finished steps:
 *
 *   1. `--worker <dir>`: child mode. Runs a two-step tool workflow where the
 *      second tool hangs forever, so the parent can SIGKILL it mid-job.
 *   2. Parent mode: spawns the child, waits until the second tool has started
 *      (recorded in effects.jsonl), kills it, then resumes from the checkpoint
 *      saved on disk. Completed steps are not re-run; only the unfinished one
 *      runs again.
 *
 * Run with:  npx tsx src/omega/resume-test.ts
 * No secrets or network needed - the tools are local mocks that append to
 * effects.jsonl so every call is countable.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflowCheckpoint,
} from '@future-agi/omega-core';

const EFFECTS = 'effects.jsonl';
const CHECKPOINT = 'checkpoint.json';

function effectsFile(dir: string): string {
  return join(dir, EFFECTS);
}

function appendEffect(dir: string, effect: Record<string, unknown>): void {
  appendFileSync(effectsFile(dir), JSON.stringify({ at: new Date().toISOString(), ...effect }) + '\n', 'utf8');
}

export function readEffects(dir: string): Array<Record<string, unknown>> {
  const file = effectsFile(dir);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

// Mock tools: each call appends an effect line so the test can count how
// often each step actually ran across the crash and the resume.
function createTools(dir: string, { hang = false }: { hang?: boolean } = {}) {
  const firstTask = tool({
    name: 'first_task',
    description: 'Fast first step of the demo job.',
    inputSchema: { jobId: 'string' },
    execute: ({ jobId }: { jobId: string }) => {
      appendEffect(dir, { step: 'first', jobId });
      return { jobId, firstDone: true };
    },
  });

  const secondTask = tool({
    name: 'second_task',
    description: 'Second step; hangs forever when the worker is told to hang.',
    inputSchema: { jobId: 'string' },
    execute: async ({ jobId }: { jobId: string }) => {
      appendEffect(dir, { step: 'second-started', jobId });
      if (hang) await new Promise(() => setInterval(() => {}, 1_000));
      appendEffect(dir, { step: 'second-finished', jobId });
      return { jobId, secondDone: true };
    },
  });

  return [firstTask, secondTask];
}

export function demoWorkflow() {
  return defineWorkflow({
    id: 'night-crew-resume-demo',
    name: 'Night Crew Resume Demo',
    steps: [
      inputStep(),
      toolStep('first', 'first_task', {
        arguments: { jobId: '{{input.jobId}}' },
        retry: { maxAttempts: 2, backoffMs: 10 },
      }),
      toolStep('second', 'second_task', {
        // Depend on first's output so the steps land in separate supersteps
        // and the checkpoint between them is what the resume relies on.
        arguments: { jobId: '{{nodes.first.content.jobId}}' },
      }),
      outputStep('result', { inputFrom: 'nodes.second.content' }),
    ],
  }).workflow;
}

// Checkpoint saver: write checkpoint.json atomically on every checkpointed
// event, before the next superstep starts (Cookbook 39).
function checkpointSaver(dir: string) {
  const file = join(dir, CHECKPOINT);
  return (event: { kind?: string; workflowRunId?: string; checkpoint?: AgentWorkflowCheckpoint }) => {
    if (event.kind !== 'workflow.checkpointed' || !event.checkpoint) return;
    writeFileSync(`${file}.tmp`, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
    renameSync(`${file}.tmp`, file);
  };
}

function readSavedCheckpoint(dir: string): { workflowRunId?: string; checkpoint: AgentWorkflowCheckpoint } {
  return JSON.parse(readFileSync(join(dir, CHECKPOINT), 'utf8')) as { workflowRunId?: string; checkpoint: AgentWorkflowCheckpoint };
}

function createRunner(dir: string, { hang = false, onEvent }: { hang?: boolean; onEvent?: (event: { kind?: string; workflowRunId?: string; checkpoint?: AgentWorkflowCheckpoint }) => void } = {}) {
  const tools = new ToolRegistry();
  for (const definition of createTools(dir, { hang })) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
  return new AgentWorkflowRunner({
    runtime,
    agents: [],
    onEvent: onEvent ?? checkpointSaver(dir),
  });
}

const INPUT = { input: { jobId: 'job-resume-1' } };

async function workerMain(dir: string): Promise<void> {
  await createRunner(dir, { hang: true }).run(demoWorkflow(), INPUT);
}

export async function runCrashAndResume(dir: string): Promise<{ crash: { code: number | null; signal: NodeJS.Signals | null }; resumed: Awaited<ReturnType<AgentWorkflowRunner['run']>>; effects: Array<Record<string, unknown>> }> {
  mkdirSync(dir, { recursive: true });

  // Spawn the child worker that will hang inside the second step.
  const self = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, ['--import', 'tsx', self, '--worker', dir], { stdio: 'ignore' });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });

  // Wait until the second step has started, then SIGKILL the child.
  const started = Date.now();
  for (;;) {
    if (readEffects(dir).some((e) => e['step'] === 'second-started')) break;
    if (child.exitCode !== null || Date.now() - started > 60_000) {
      throw new Error('worker never reached the second step');
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  child.kill('SIGKILL');
  const crash = await exited;

  // Resume in this process from the checkpoint saved before the hang.
  const { checkpoint } = readSavedCheckpoint(dir);
  const resumed = await createRunner(dir).resume(demoWorkflow(), { input: checkpoint.state['input'] ?? {} }, { checkpoint });

  return { crash, resumed, effects: readEffects(dir) };
}

const isWorker = process.argv[2] === '--worker';

if (isWorker) {
  const dir = process.argv[3];
  if (!dir) throw new Error('usage: resume-test.ts --worker <dir>');
  await workerMain(dir);
} else {
  const dir = join(process.cwd(), '.omega', 'resume-test');
  const { crash, resumed, effects } = await runCrashAndResume(dir);
  const count = (step: string) => effects.filter((e) => e['step'] === step).length;

  console.log(`crash: worker killed by ${crash.signal ?? crash.code} during second_task`);
  console.log(`effects: first=${count('first')}, second-started=${count('second-started')}, second-finished=${count('second-finished')}`);
  console.log(`resumed status: ${resumed.status}`);

  // On Windows child.kill() surfaces as a non-zero exit code rather than a
  // POSIX signal, so accept either form of termination.
  const wasKilled = crash.signal !== null || (crash.code !== null && crash.code !== 0);
  const ok =
    wasKilled &&
    count('first') === 1 &&
    count('second-started') === 2 && // once in the killed run, once after resume
    count('second-finished') === 1 &&
    resumed.status === 'succeeded';

  if (ok) {
    console.log('PASS: resume did not repeat the finished first step');
    process.exit(0);
  } else {
    console.log('FAIL: unexpected resume behavior');
    process.exit(1);
  }
}
