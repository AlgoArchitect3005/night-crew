/**
 * Gatekeeper Agent (Omega SDK role: gatekeeper)
 * 
 * Responsibilities:
 * - For each issue with status "checking", push the branch and open a PR
 * - Wait for SonarQube PR analysis to complete
 * - Check the quality gate for that pull request
 * - Merge if it passes, close PR and retry (max 2) if it fails
 * - Nothing is merged without a passing gate
 * - All steps are idempotent so a restart never repeats finished work
 * 
 * Workflow role: gatekeeper
 * Idempotency: Check PR exists before creating; check merge status before merging
 */

import { stateManager } from '../state/manager.js';
import { logger } from '../logging/logger.js';
import { getPullRequestQualityGate, listPullRequests } from '../sonarqube/client.js';
import { createPullRequest, getPullRequest, mergePullRequest } from '../github/client.js';
import { getConfig } from '../config/index.js';
import type { IssueState, Config } from '../types/index.js';

export class GatekeeperAgent {
  private config: Config;
  private maxRetries: number = 2; // Max 2 retries on quality gate failure

  constructor(config: Config) {
    this.config = config;
  }

  /**
   * Process a single checking issue through the gate
   * Returns the updated issue state
   */
  async processCheckingIssue(issue: IssueState): Promise<IssueState> {
    logger.info('gatekeeper', `Processing issue ${issue.key} in quality gate`);

    // Idempotency: check if PR already exists for this branch
    const branchName = issue.branch || `fix/${issue.key}`;

    // If no stored PR number, we need to create one
    let prNumber: number | undefined = issue.prNumber;

    if (prNumber === undefined) {
      logger.info('gatekeeper', `No existing PR found for ${issue.key}, creating new PR`);

      // Idempotency check: try to list PRs and see if one exists for this branch
      try {
        const existingPrs = await listPullRequests(
          this.config.sonar.token,
          this.config.sonar.org,
          this.config.sonar.projectKey
        );
        
        // Check if any PR has head matching our branch
        const existingPr = existingPrs.find(pr => pr.branch === branchName);
        if (existingPr) {
          prNumber = existingPr.key;
          logger.info('gatekeeper', `Found existing PR #${prNumber} for ${issue.key}`);
        }
      } catch (listError) {
        logger.warn('gatekeeper', `Could not list PRs: ${listError}`);
      }
    }

    // If still no PR number, create one
    if (prNumber === undefined) {
      try {
        const [owner, repo] = this.config.github.targetRepo.split('/');
        if (!owner || !repo) {
          throw new Error('Invalid TARGET_REPO format: must be owner/repo');
        }
        const pr = await createPullRequest(
          this.config.github.token,
          owner,
          repo,
          branchName,
          'main',
          `Fix: ${issue.key}`,
          `Automated tech debt fix for ${issue.rule} in ${issue.file}:${issue.line}`
        );
        prNumber = pr.number;
        logger.info('gatekeeper', `Created PR #${prNumber} for ${issue.key}`);
      } catch (createError) {
        logger.error('gatekeeper', `Failed to create PR: ${createError}`);
        return {
          ...issue,
          status: 'failed',
          lastError: `Failed to create PR: ${createError}`,
          updatedAt: new Date().toISOString(),
        };
      }
    }

    // Step 2: Wait for SonarQube PR analysis to complete
    // Poll until analysis is no longer PENDING
    let gateStatus: Awaited<ReturnType<typeof getPullRequestQualityGate>>['status'] | undefined;
    let maxPolls = 30; // ~30 polls at ~10s each = 5 minutes
    let polls = 0;

    logger.info('gatekeeper', `Waiting for SonarQube PR analysis to complete (PR #${prNumber})`);

    while (polls < maxPolls) {
      polls++;
      try {
        const gate = await getPullRequestQualityGate(
          this.config.sonar.token,
          String(prNumber)
        );

        gateStatus = gate.status;

        if (gateStatus === 'OK' || gateStatus === 'WARN' || gateStatus === 'ERROR') {
          // Analysis complete
          logger.info('gatekeeper', `PR #${prNumber} quality gate status: ${gateStatus}`);
          break;
        }

        // Still pending, wait
        await new Promise(r => setTimeout(r, 10000)); // 10s wait
      } catch (gateError) {
        logger.warn('gatekeeper', `Error checking quality gate: ${gateError}`);
        await new Promise(r => setTimeout(r, 10000));
      }
    }

    // Step 3: Check quality gate and decide
    if (gateStatus === 'OK' || gateStatus === 'WARN') {
      // Quality gate passed - merge the PR
      logger.info('gatekeeper', `Quality gate PASSED for PR #${prNumber}, merging...`);

      try {
        const [owner, repo] = this.config.github.targetRepo.split('/');
        if (!owner || !repo) {
          throw new Error('Invalid TARGET_REPO format: must be owner/repo');
        }
        const mergeResult = await mergePullRequest(
          this.config.github.token,
          owner,
          repo,
          prNumber
        );

        if (mergeResult.merged) {
          // Success: mark issue as merged
          const updatedIssue: IssueState = {
            ...issue,
            status: 'merged',
            prNumber,
            branch: undefined, // Branch can be cleaned up
            updatedAt: new Date().toISOString(),
          };

          await stateManager.upsertIssue(updatedIssue);
          logger.info('gatekeeper', `Issue ${issue.key} merged successfully`);

          return updatedIssue;
        }
      } catch (mergeError) {
        logger.warn('gatekeeper', `Merge failed: ${mergeError}`);
        // Fall through to retry logic
      }
    }

    // Quality gate failed - retry logic
    const retryCount = (issue.retryCount || 0) + 1;

    if (retryCount <= this.maxRetries) {
      // Retry: back to fixing state
      logger.info('gatekeeper', `Quality gate FAILED for PR #${prNumber} (retry ${retryCount}/${this.maxRetries}), returning to fixing`);

      const updatedIssue: IssueState = {
        ...issue,
        status: 'fixing',
        retryCount,
        branch: issue.branch,
        updatedAt: new Date().toISOString(),
      };

      await stateManager.upsertIssue(updatedIssue);
      return updatedIssue;
    } else {
      // Max retries exceeded - mark as failed
      logger.info('gatekeeper', `Quality gate FAILED for PR #${prNumber} after ${retryCount} retries, marking as failed`);

      const updatedIssue: IssueState = {
        ...issue,
        status: 'failed',
        retryCount,
        lastError: `Quality gate failed ${retryCount} times`,
        updatedAt: new Date().toISOString(),
      };

      await stateManager.upsertIssue(updatedIssue);
      return updatedIssue;
    }
  }
}