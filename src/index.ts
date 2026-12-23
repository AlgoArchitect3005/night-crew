/**
 * Tech Debt Night Crew - Main Orchestrator
 * 
 * Long-running loop that works through the issue queue for hours,
 * with a configurable time limit, and writes the morning report at the end.
 * 
 * Phase 5: orchestrator loop, time limit, morning report
 */

import { getConfig } from './config/index.js';
import { logger } from './logging/logger.js';
import { memoryStore } from './memory/store.js';
import { stateManager, acquireLock, releaseLock } from './state/manager.js';
import { ScoutAgent } from './agents/scout.js';
import { ReporterAgent } from './agents/reporter.js';
import { runIssueWorkflow, resumeWorkflow, readSavedCheckpoint } from './omega/workflow.js';
import type { Config } from './types/index.js';

async function main(): Promise<void> {
  logger.newRun();
  logger.info('main', 'Starting Tech Debt Night Crew orchestrator');

  // 1. Load configuration
  const config = getConfig();
  logger.info('main', 'Configuration loaded', {
    sonarOrg: config.sonar.org,
    sonarProject: config.sonar.projectKey,
    targetRepo: config.github.targetRepo,
    timeLimitHours: config.orchestrator.timeLimitHours,
    pollIntervalMs: config.orchestrator.pollIntervalMs,
  });

  // 2. Initialize agents with config
  const scout = new ScoutAgent(config);
  const reporter = new ReporterAgent();

  // 3. Acquire lock (crash-safe PID-based)
  const locked = await acquireLock();
  if (!locked) {
    logger.error('main', 'Could not acquire lock - another instance may be running');
    process.exit(1);
  }

  try {
    // 4. Initialize memory stores
    await memoryStore.init();
    logger.info('main', 'Memory stores initialized');

    // 5. Initialize empty state if needed
    await stateManager.initializeEmptyState();
    logger.info('main', 'Empty state initialized');

    const startTime = Date.now();
    const timeLimitMs = config.orchestrator.timeLimitHours * 3600 * 1000;
    let cycleCount = 0;

    // 6. Long-running loop: work through the queue until time limit
    while (Date.now() - startTime < timeLimitMs) {
      cycleCount++;
      const pollInterval = config.orchestrator.pollIntervalMs;

      logger.info('main', `Cycle ${cycleCount} starting`, {
        elapsedMs: Date.now() - startTime,
        remainingMs: timeLimitMs - (Date.now() - startTime),
      });

      try {
        // --- Scout Phase: fetch and queue new issues ---
        const { queued, humanReview } = await scout.fetchAndQueueIssues();
        if (queued.length > 0) {
          logger.info('main', `Cycle ${cycleCount}: ${queued.length} issues queued`);
        }

        // --- Resume in-flight issues left mid-pipeline by a crash ---
        const inFlightIssues = await stateManager.getIssuesByStatus('checking');
        for (const issue of inFlightIssues) {
          const checkpointName = `issue-${issue.key}`;
          try {
            if (readSavedCheckpoint(checkpointName)) {
              logger.info('main', `Resuming crashed workflow for ${issue.key}`);
              const resumed = await resumeWorkflow('issue', checkpointName, config);
              if (resumed && resumed.status !== 'succeeded') {
                logger.warn('main', `Resume of ${issue.key} ended with status ${resumed.status}`);
              }
            }
          } catch (resumeError) {
            logger.error('main', `Failed to resume issue ${issue.key}: ${resumeError}`);
          }
        }

        // --- Process queued issues through the crash-safe Omega workflow ---
        const queuedIssues = await stateManager.getIssuesByStatus('queued');

        for (const issue of queuedIssues) {
          try {
            const result = await runIssueWorkflow(issue, config);
            if (result.status !== 'succeeded') {
              throw new Error(`Workflow ended with status ${result.status}`);
            }
            const updated = await stateManager.getIssue(issue.key);
            logger.info('main', `Issue ${issue.key} pipeline complete: status=${updated?.status ?? 'unknown'}`);

            // Small pause between issues
            await new Promise(r => setTimeout(r, 1000));
          } catch (fixError) {
            logger.error('main', `Failed to process issue ${issue.key}: ${fixError}`);
            // Mark issue as failed
            await stateManager.upsertIssue({
              ...issue,
              status: 'failed',
              lastError: String(fixError),
              updatedAt: new Date().toISOString(),
            });
          }
        }

        // --- Reporter phase: write morning report ---
        await reporter.runCycle();

        // --- Poll wait before next cycle ---
        if (Date.now() - startTime < timeLimitMs) {
          logger.info('main', `Cycle ${cycleCount} complete, waiting ${pollInterval / 1000}s before next cycle`);
          await new Promise(r => setTimeout(r, pollInterval));
        }

      } catch (cycleError) {
        logger.error('main', `Error in cycle ${cycleCount}: ${cycleError}`);
        // Continue to next cycle despite individual errors
      }
    }

    // 7. Time limit reached - write final morning report
    logger.info('main', 'Time limit reached, writing final morning report');
    await reporter.runCycle();

    logger.info('main', 'Tech Debt Night Crew orchestrator shutting down gracefully');

  } finally {
    // 8. Release lock
    releaseLock();
    logger.info('main', 'Lock released');
  }
}

// Run the main function
main()
  .then(() => {
    logger.newRun();
    process.exit(0);
  })
  .catch((error) => {
    logger.error('main', 'Fatal orchestrator error', { error: String(error) });
    releaseLock();
    process.exit(1);
  });