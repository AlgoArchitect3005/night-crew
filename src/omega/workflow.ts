/**
 * Night Crew Omega workflow - crash-safe per-issue pipeline.
 *
 * Follows Cookbook 39 (crash-safe workflow) and Cookbook 52 (CLI worker)
 * against the real @future-agi/omega-core 1.5.0 API:
 *
 *   defineWorkflow({ steps: [inputStep, toolStep, toolStep, outputStep] }).workflow
 *   new OmegaRuntime({ tools: ToolRegistry, providers: ProviderRegistry })
 *   new AgentWorkflowRunner({ runtime, agents: [], onEvent })
 *   runner.run(workflow, { input })
 *   runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint })
 *
 * Each issue gets its own workflow run. A checkpoint is written to disk after
 * every superstep (tmp + rename), so killing the process mid-issue resumes at
 * the next unfinished step without repeating completed ones. Tool steps call
 * the real Scout/Fixer/Gatekeeper/Reporter agents, which are themselves
 * idempotent via the memory-backed state manager.
 */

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
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
  type JsonObject,
  type JsonValue,
  type ToolDefinition,
} from '@future-agi/omega-core';
import { writeFileSync, renameSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../logging/logger.js';
import type { Config, IssueState } from '../types/index.js';
import { ScoutAgent } from '../agents/scout.js';
import { FixerAgent } from '../agents/fixer.js';
import { GatekeeperAgent } from '../agents/gatekeeper.js';
import { ReporterAgent } from '../agents/reporter.js';

const CHECKPOINT_DIR = join(process.cwd(), '.omega', 'checkpoints');

function ensureCheckpointDir(): void {
  if (!existsSync(CHECKPOINT_DIR)) {
    mkdirSync(CHECKPOINT_DIR, { recursive: true });
  }
}

export function checkpointFile(name: string): string {
  return join(CHECKPOINT_DIR, `${name}.json`);
}

// --- Checkpoint saver (Cookbook 39 pattern) ---
// The runner awaits onEvent, so each checkpoint is on disk before the next
// superstep starts. tmp + rename means a kill mid-write keeps the previous
// checkpoint intact.

export function checkpointSaver(name: string) {
  const file = checkpointFile(name);
  return (event: { kind?: string; workflowRunId?: string; checkpoint?: AgentWorkflowCheckpoint }) => {
    if (event.kind !== 'workflow.checkpointed' || !event.checkpoint) return;
    ensureCheckpointDir();
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      workflowRunId: event.workflowRunId,
      checkpoint: event.checkpoint,
    }));
    renameSync(tmp, file);
    logger.info('workflow', `Checkpoint saved for ${name}: superstep ${event.checkpoint.superstep}, next [${event.checkpoint.nextNodeIds.join(', ')}]`);
  };
}

export function readSavedCheckpoint(name: string): { workflowRunId?: string; checkpoint: AgentWorkflowCheckpoint } | null {
  const file = checkpointFile(name);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as { workflowRunId?: string; checkpoint: AgentWorkflowCheckpoint };
}

// --- Tools wrapping the real agents ---

const issueSchema: JsonObject = {
  type: 'object',
  properties: {
    issue: { type: 'object' },
  },
  required: ['issue'],
};

export function createNightCrewTools(config: Config): ToolDefinition[] {
  const scout = new ScoutAgent(config);
  const fixer = new FixerAgent(config);
  const gatekeeper = new GatekeeperAgent(config);
  const reporter = new ReporterAgent();

  const scoutFetch = tool({
    name: 'night_crew_scout_fetch',
    description: 'Fetch open SonarQube issues and queue safe ones to the state store.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const result = await scout.fetchAndQueueIssues();
      return {
        queued: result.queued,
        humanReviewCount: result.humanReview.length,
      };
    },
  });

  const fixerFix = tool({
    name: 'night_crew_fix_issue',
    description: 'Create a fix branch and run tirion to fix one queued SonarQube issue.',
    inputSchema: issueSchema,
    execute: async (input: JsonObject) => {
      const updated = await fixer.fixIssue(input['issue'] as unknown as IssueState);
      return JSON.parse(JSON.stringify(updated)) as JsonValue;
    },
  });

  const gatekeeperProcess = tool({
    name: 'night_crew_gate_issue',
    description: 'Open a PR for a fixed issue, wait for the SonarQube PR analysis, check the quality gate, merge on pass or retry (max 2) on fail.',
    inputSchema: issueSchema,
    execute: async (input: JsonObject) => {
      const updated = await gatekeeper.processCheckingIssue(input['issue'] as unknown as IssueState);
      return JSON.parse(JSON.stringify(updated)) as JsonValue;
    },
  });

  const reporterWrite = tool({
    name: 'night_crew_write_report',
    description: 'Generate and write the morning report markdown file.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const reportPath = await reporter.runCycle();
      return { reportPath };
    },
  });

  return [scoutFetch, fixerFix, gatekeeperProcess, reporterWrite];
}

// --- Workflow definitions ---

/** Per-issue pipeline: fix -> quality gate -> merge/retry. One run per issue key. */
export function createIssueWorkflow(): AgentWorkflow {
  return defineWorkflow({
    id: 'night-crew-issue',
    name: 'Night Crew Issue Pipeline',
    description: 'Fix one SonarQube issue with tirion, then gate and merge its PR.',
    steps: [
      inputStep(),
      toolStep('fix', 'night_crew_fix_issue', {
        arguments: { issue: '{{input.issue}}' },
        retry: { maxAttempts: 3, backoffMs: 1000, backoffFactor: 2 },
      }),
      toolStep('gate', 'night_crew_gate_issue', {
        arguments: { issue: '{{nodes.fix.content}}' },
        retry: { maxAttempts: 2, backoffMs: 2000, backoffFactor: 2 },
      }),
      outputStep('result', { inputFrom: 'nodes.gate.content' }),
    ],
  }).workflow;
}

/** Cycle-level workflow: scout fetch, then reporter summary. Per-issue work runs as separate issue workflows. */
export function createCycleWorkflow(): AgentWorkflow {
  return defineWorkflow({
    id: 'night-crew-cycle',
    name: 'Night Crew Cycle',
    description: 'Scout new SonarQube issues, then write the morning report.',
    steps: [
      inputStep(),
      toolStep('scout', 'night_crew_scout_fetch', {
        retry: { maxAttempts: 3, backoffMs: 1000, backoffFactor: 2 },
      }),
      toolStep('report', 'night_crew_write_report', {
        arguments: {},
      }),
      outputStep('result', { inputFrom: 'nodes.report.content' }),
    ],
  }).workflow;
}

// --- Runner construction (Cookbook 39 pattern) ---

export function createRunner(config: Config, checkpointName: string): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const definition of createNightCrewTools(config)) {
    tools.register(definition);
  }
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry(),
  });
  return new AgentWorkflowRunner({
    runtime,
    agents: [],
    onEvent: checkpointSaver(checkpointName),
  });
}

// --- Run / resume entry points ---

export async function runIssueWorkflow(
  issue: IssueState,
  config: Config,
): Promise<AgentWorkflowRunOutput> {
  const name = `issue-${issue.key}`;
  const runner = createRunner(config, name);
  logger.info('workflow', `Running issue workflow for ${issue.key}`);
  return runner.run(createIssueWorkflow(), { input: JSON.parse(JSON.stringify({ issue })) as JsonValue });
}

export async function runCycleWorkflow(config: Config): Promise<AgentWorkflowRunOutput> {
  const runner = createRunner(config, 'cycle');
  logger.info('workflow', 'Running night-crew cycle workflow');
  return runner.run(createCycleWorkflow(), { input: {} });
}

export async function resumeWorkflow(
  workflowName: 'issue' | 'cycle',
  checkpointName: string,
  config: Config,
): Promise<AgentWorkflowRunOutput | null> {
  const saved = readSavedCheckpoint(checkpointName);
  if (!saved) {
    logger.warn('workflow', `No checkpoint found for ${checkpointName}`);
    return null;
  }
  const workflow = workflowName === 'issue' ? createIssueWorkflow() : createCycleWorkflow();
  const runner = createRunner(config, checkpointName);
  logger.info('workflow', `Resuming ${checkpointName} from superstep ${saved.checkpoint.superstep}`);
  return runner.resume(workflow, { input: saved.checkpoint.state['input'] ?? {} }, { checkpoint: saved.checkpoint });
}
