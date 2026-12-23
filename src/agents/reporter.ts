/**
 * Reporter Agent (Omega SDK role: reporter)
 * 
 * Responsibilities:
 * - Writes a short, honest morning report (markdown file) with what was fixed
 * - What failed and what needs human attention
 * - Runs once per orchestrator cycle at the end of a run cycle
 * - Reads full state snapshot from omega-memory
 * - Output: runs/report-YYYY-MM-DD.md
 * 
 * Workflow role: reporter
 * Output format: markdown with sections for Fixed, Failed, Needs Human Review, Skipped
 */

import { stateManager } from '../state/manager.js';
import { logger } from '../logging/logger.js';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { IssueState, HumanReviewItem } from '../types/index.js';

export class ReporterAgent {
  /**
   * Generate the morning report markdown
   * Runs once per orchestrator cycle
   */
  async generateMorningReport(): Promise<string> {
    logger.reporter('Generating morning report');

    // Read all issues from state
    const allIssues = await stateManager.getAllIssues();
    const humanReview = await stateManager.getHumanReview();

    // Categorize issues by status
    const fixedAndMerged = allIssues.filter((i: IssueState) => i.status === 'merged');
    const failedIssues = allIssues.filter((i: IssueState) => i.status === 'failed');
    const checkingIssues = allIssues.filter((i: IssueState) => i.status === 'checking' || i.status === 'fixing');
    const queuedIssues = allIssues.filter((i: IssueState) => i.status === 'queued');
    const skippedIssues = allIssues.filter((i: IssueState) => i.status === 'skipped');

    // Build the report
    let report = `# Tech Debt Night Crew - Morning Report\n\n`;
    report += `*Generated: ${new Date().toISOString()}*\n\n`;

    // Fixed & Merged section
    report += `## ✅ Fixed & Merged\n\n`;
    if (fixedAndMerged.length > 0) {
      fixedAndMerged.forEach((issue: IssueState) => {
        report += `- **${issue.rule}** in ${issue.file}:${issue.line || '?'}`;
        if (issue.prNumber) {
          report += ` [PR #${issue.prNumber}](${issue.prNumber})`;
        }
        report += `\n`;
      });
    } else {
      report += `None this cycle.\n`;
    }
    report += `\n`;

    // Failed section
    report += `## ❌ Failed\n\n`;
    if (failedIssues.length > 0) {
      failedIssues.forEach((issue: IssueState) => {
        report += `- **${issue.rule}** in ${issue.file}:${issue.line || '?'}`;
        if (issue.lastError) {
          report += ` — ${issue.lastError}`;
        }
        report += `\n`;
      });
    } else {
      report += `None this cycle.\n`;
    }
    report += `\n`;

    // Needs Human Review section (security hotspots)
    report += `## 👁️ Needs Human Review\n\n`;
    if (humanReview.length > 0) {
      humanReview.forEach((item: HumanReviewItem) => {
        report += `- **${item.rule}** in ${item.file}:${item.line || '?'}`;
        if (item.reason) {
          report += ` — ${item.reason}`;
        }
        report += `\n`;
      });
    } else {
      report += `None this cycle.\n`;
    }
    report += `\n`;

    // Skipped section
    report += `## ⏭️ Skipped\n\n`;
    if (skippedIssues.length > 0) {
      skippedIssues.forEach((issue: IssueState) => {
        report += `- **${issue.rule}** in ${issue.file}:${issue.line || '?'}`;
        report += `\n`;
      });
    } else {
      report += `None this cycle.\n`;
    }
    report += `\n`;

    // Queue summary
    report += `## 📋 Queue Summary\n\n`;
    report += `- **Queued:** ${queuedIssues.length} issues waiting\n`;
    report += `- **In Progress:** ${checkingIssues.length} issues being fixed/checked\n`;
    report += `\n`;

    return report;
  }

  /**
   * Write the report to runs/ folder
   */
  writeReport(report: string): string {
    const runsDir = join(process.cwd(), 'runs');
    mkdirSync(runsDir, { recursive: true });

    const dateStr = new Date().toISOString().split('T')[0];
    const reportPath = join(runsDir, `report-${dateStr}.md`);

    writeFileSync(reportPath, report, 'utf8');
    logger.reporter(`Report written to ${reportPath}`);

    return reportPath;
  }

  /**
   * Run the full reporter cycle - generate and write the report
   */
  async runCycle(): Promise<string> {
    const report = await this.generateMorningReport();
    const path = this.writeReport(report);
    logger.reporter(`Morning report cycle complete: ${path}`);
    return path;
  }
}