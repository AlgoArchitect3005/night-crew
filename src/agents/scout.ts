/**
 * Scout Agent (Omega SDK role: scout)
 * 
 * Responsibilities:
 * - Fetches open issues from SonarQube Cloud API for the target project
 * - Ranks them by severity (MAJOR > MINOR) and effort (quick wins first)
 * - Queues only safe issues (code smells, minor bugs)
 * - Security hotspots go to "needs human review" list
 * - Persists progress to omega-memory state file after each step (crash-safe)
 * 
 * Workflow role: scout
 * Tool: sonarqube_search_issues (wraps GET /issues/search on api.sonarcloud.io)
 */

import { stateManager } from '../state/manager.js';
import { logger } from '../logging/logger.js';
import { searchSonarIssues } from '../sonarqube/client.js';
import type { Config } from '../types/index.js';
import type { IssueState, HumanReviewItem } from '../types/index.js';

export class ScoutAgent {
  private config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  /**
   * Fetch and rank SonarQube issues, queue them to state
   * Returns array of issue keys that were queued
   */
  async fetchAndQueueIssues(): Promise<{ queued: string[]; humanReview: HumanReviewItem[] }> {
    logger.sonarqube('Fetching issues from SonarQube Cloud');

    try {
      const issues = await searchSonarIssues(
        this.config.sonar.token,
        this.config.sonar.org,
        this.config.sonar.projectKey
      );

      logger.sonarqube(`Fetched ${issues.length} issues`);

      const queued: string[] = [];
      const humanReview: HumanReviewItem[] = [];

      // Sort: severity desc (MAJOR > MINOR), then effort asc (quick wins first)
      const sortedIssues = [...issues].sort((a, b) => {
        const severityOrder = { BLOCKER: 4, CRITICAL: 3, MAJOR: 2, MINOR: 1, INFO: 0 };
        if (severityOrder[a.severity] !== severityOrder[b.severity]) {
          return severityOrder[b.severity] - severityOrder[a.severity]; // desc
        }
        // Then by effort - shorter effort first (quick wins)
        if (a.effort && b.effort) {
          const effortA = parseInt(a.effort);
          const effortB = parseInt(b.effort);
          if (!isNaN(effortA) && !isNaN(effortB)) {
            return effortA - effortB; // asc
          }
        }
        return 0;
      });

      for (const issue of sortedIssues) {
        // Security hotspots go to human review list
        if (issue.type === 'SECURITY_HOTSPOT') {
          const humanItem: HumanReviewItem = {
            key: issue.key,
            rule: issue.rule,
            file: issue.component,
            line: issue.line,
            reason: 'Security hotspot',
          };
          humanReview.push(humanItem);
          // Still add to state but marked for review
          await stateManager.upsertIssue({
            key: issue.key,
            rule: issue.rule,
            file: issue.component,
            line: issue.line,
            severity: issue.severity as 'MINOR' | 'MAJOR' | 'CRITICAL' | 'BLOCKER' | 'INFO',
            type: issue.type as 'CODE_SMELL' | 'BUG' | 'SECURITY_HOTSPOT',
            effort: issue.effort || '10min',
            status: 'queued',
            retryCount: 0,
            updatedAt: new Date().toISOString(),
          });
          continue;
        }

        // Code smells and minor bugs are safe to queue
        // (only MINOR and MAJOR; BLOCKER/CRITICAL/INFO are excluded)
        if ((issue.severity === 'MINOR' || issue.severity === 'MAJOR') && (issue.type === 'CODE_SMELL' || issue.type === 'BUG')) {
            await stateManager.upsertIssue({
              key: issue.key,
              rule: issue.rule,
              file: issue.component,
              line: issue.line,
              severity: issue.severity as 'MINOR' | 'MAJOR' | 'CRITICAL' | 'BLOCKER' | 'INFO',
              type: issue.type as 'CODE_SMELL' | 'BUG' | 'SECURITY_HOTSPOT',
              effort: issue.effort || '10min',
              status: 'queued',
              retryCount: 0,
              updatedAt: new Date().toISOString(),
            });
            queued.push(issue.key);
        }
      }

      // Save human review list to memory
      for (const item of humanReview) {
        await stateManager.addHumanReview(item);
      }

      logger.scout(`Queued ${queued.length} issues, ${humanReview.length} security hotspots`);
      return { queued, humanReview };

    } catch (error) {
      logger.sonarqube(`Error fetching SonarQube issues: ${error}`);
      throw error;
    }
  }
}