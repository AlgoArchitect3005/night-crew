# Tech Debt Night Crew - Updated Implementation Plan

## Folder Structure

```
night-crew/
├── LICENSE                    (keep existing MIT)
├── README.md                  (rewrite)
├── .gitignore                 (extend: node_modules, .env, dist, state.json — NOT runs/)
├── .env.example               (placeholders only)
├── .env                       (not committed - runtime)
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── .github/
│   └── workflows/
│       └── sonarqube.yml      (SonarQube Cloud scan with coverage)
├── src/
│   ├── index.ts               (entry: long-running orchestrator loop)
│   ├── config/
│   │   └── index.ts           (Zod-validated env + SonarQube EU region URL)
│   ├── agents/
│   │   ├── scout.ts           (Omega agent: fetch & queue SonarQube issues)
│   │   ├── fixer.ts           (Omega agent: branch + Tirion via CommandSubagentRunner)
│   │   ├── gatekeeper.ts      (Omega agent: PR + quality gate + merge/retry)
│   │   └── reporter.ts        (Omega agent: morning markdown report)
│   ├── state/
│   │   └── manager.ts         (omega-memory FileMemoryStore + PID lock file)
│   ├── logging/
│   │   └── logger.ts          (timestamped logs to runs/ — committed)
│   ├── sonarqube/
│   │   └── client.ts          (fetch wrapper for api.sonarcloud.io EU V2)
│   ├── github/
│   │   └── client.ts          (fetch wrapper for GitHub REST API)
│   ├── tirion/
│   │   └── runner.ts          (CommandSubagentRunner profile for `tirion --prompt`)
│   ├── omega/
│   │   ├── workflow.ts        (defineWorkflow with 4 tool steps + handoffs)
│   │   └── runner.ts          (AgentWorkflowRunner + checkpoint saver + resume)
│   ├── memory/
│   │   └── store.ts           (omega-memory FileMemoryStore for durable state)
│   └── types/
│       └── index.ts           (shared interfaces)
├── runs/                      (created at runtime - timestamped logs, COMMITTED)
├── state.json                 (created at runtime - per-issue status, gitignored)
└── .omega/
    └── lock.json              (PID lock file, gitignored)
```

---

## State & Persistence (Cookbook 39 + omega-memory)

### State File Format (`state.json` — gitignored)

```json
{
  "version": 1,
  "lastRun": "2024-01-15T10:30:00.000Z",
  "issues": [
    {
      "key": "AYz123...",
      "rule": "typescript:S1234",
      "file": "src/foo.ts",
      "line": 42,
      "severity": "MINOR",
      "type": "CODE_SMELL",
      "effort": "10min",
      "status": "queued | fixing | checking | pr_opened | merged | failed | skipped",
      "branch": "fix/AYz123...",
      "prNumber": 123,
      "retryCount": 0,
      "lastError": null,
      "updatedAt": "2024-01-15T10:30:00.000Z"
    }
  ],
  "humanReview": [
    {
      "key": "AYz123...",
      "rule": "typescript:S1234",
      "file": "src/foo.ts",
      "line": 42,
      "reason": "Security hotspot"
    }
  ]
}
```

**Status Flow (idempotent, crash-safe):**
```
queued → fixing → checking → pr_opened → merged (success)
                    ↘ failed (after 2 retries)
                    ↘ skipped (no-op/already fixed)
```

### Crash Safety (Cookbook 39 Pattern)

- **Omega Workflow**: `defineWorkflow` with 4 tool steps (scout, fixer, gatekeeper, reporter), one per superstep
- **Checkpoint Saver**: `onEvent` handler writes `after_superstep` checkpoints to `state.json.tmp` → atomic rename
- **Resume**: `AgentWorkflowRunner.resume(workflow, input, { checkpoint })` restores completed nodes
- **Idempotency Keys**: Every external call (GitHub branch/PR, SonarQube analysis) uses issue key as idempotency key
- **omega-memory**: `FileMemoryStore` (AES-256-GCM) for durable per-issue records; `InMemoryMemoryStore` for hot queue

### Lock File (`.omega/lock.json`)

```json
{ "pid": 12345, "startedAt": "2024-01-15T10:00:00.000Z", "supervisorId": "night-crew-main" }
```
- Written on startup, removed on clean exit
- Treated as **stale** if `process.kill(pid, 0)` throws `ESRCH` (process not running)
- Stale lock → auto-remove and proceed (killed process can restart)

---

## Agent Responsibilities (Omega SDK: Roles + Handoffs)

### 1. Scout Agent (`src/agents/scout.ts`)
- **Role**: `scout` — single tool step in workflow
- **Tool**: `sonarqube_search_issues` (wraps `GET /issues/search` on `https://api.sonarcloud.io`)
- **Filters**: `types=CODE_SMELL,BUG`, `severities=MINOR,MAJOR`, `statuses=OPEN`
- **Security hotspots** (`type=SECURITY_HOTSPOT`) → `humanReview[]` in memory
- **Ranking**: severity desc (MAJOR > MINOR), effort asc (quick wins first)
- **Output**: Write issues to omega-memory store with `status: "queued"`

### 2. Fixer Agent (`src/agents/fixer.ts`)
- **Role**: `fixer` — tool step per queued issue (parallelizable via workflow edges)
- **Tool**: `tirion_fix` (wraps `CommandSubagentRunner` with `tirion --prompt`)
- **Per issue**:
  1. Create branch `fix/<issue-key>` in target repo (idempotent: `GET /ref/heads/fix/...` first)
  2. Spawn `tirion --prompt "Fix <rule> in <file>:<line>"` (cwd = target repo, timeout 5min)
  3. Commit changes, push branch
- **Rate limit (HTTP 429)**: Exponential backoff via `fetch` retry (1s, 2s, 4s, max 30s)
- **Crash safety**: State saved after branch push (`status: "checking"`)

### 3. Gatekeeper Agent (`src/agents/gatekeeper.ts`)
- **Role**: `gatekeeper` — tool step per checking issue
- **Order (idempotent)**:
  1. **Open PR** (if not exists): `POST /repos/{owner}/{repo}/pulls` with `head: fix/<key>`, `base: main`
  2. **Wait for SonarQube PR analysis**: Poll `GET /api/v2/pullRequests/{prKey}/quality-gate` on `api.sonarcloud.io`
  3. **Check quality gate**: If `PASSED` → **merge PR** (`PUT /repos/{owner}/{repo}/pulls/{number}/merge`)
  4. **If FAILED**: Close PR, increment `retryCount`, if `< 2` → back to `fixing`, else `status: "failed"`
- **Idempotency**: Check PR exists before creating; check merge status before merging

### 4. Reporter Agent (`src/agents/reporter.ts`)
- **Role**: `reporter` — final tool step
- **Input**: Full omega-memory store snapshot
- **Output**: `runs/report-YYYY-MM-DD.md` with:
  - **Fixed & Merged**: rule, file, line, PR link
  - **Failed**: rule, file, line, error, retry count
  - **Needs Human Review**: rule, file, line, reason (security hotspots)
  - **Skipped**: rule, file, line, reason
- Runs once per orchestrator cycle

---

## Orchestrator: Long-Running Loop (`src/index.ts`)

```typescript
// Pseudocode
async function main() {
  const config = loadConfig();
  const runner = createWorkflowRunner(config); // AgentWorkflowRunner + checkpoint saver
  const startTime = Date.now();
  const timeLimitMs = config.timeLimitHours * 3600 * 1000;

  while (Date.now() - startTime < timeLimitMs) {
    const checkpoint = await loadCheckpoint(); // from state.json
    const result = checkpoint
      ? await runner.resume(workflow, input, { checkpoint })
      : await runner.run(workflow, { targetRepo: config.targetRepo });

    await writeReport(result); // reporter agent output
    await sleep(config.pollIntervalMs); // e.g., 15 min
  }
}
```
- **Configurable time limit** via `TIME_LIMIT_HOURS` env (default: 8h)
- **Poll interval** via `POLL_INTERVAL_MS` env (default: 15min)
- Writes morning report at end of each cycle
- Graceful shutdown on SIGTERM: saves checkpoint, releases lock

---

## SonarQube Cloud API (EU Region)

| API Version | Host | Base Path |
|-------------|------|-----------|
| V1 | `sonarcloud.io` | `/api/...` |
| **V2 (preferred)** | **`api.sonarcloud.io`** | **`/...`** |

**Use V2**: `https://api.sonarcloud.io` for all calls
- Issues search: `GET /organizations/{org}/issues/search`
- Quality gate for PR: `GET /pullRequests/{prKey}/quality-gate`
- Auth: `Authorization: Bearer <SONAR_TOKEN>`

---

## GitHub Actions Workflow (`.github/workflows/sonarqube.yml`)

```yaml
name: SonarQube Cloud Scan
on:
  push:
    branches: [main]
  pull_request:
    types: [opened, synchronize, reopened]

jobs:
  sonarqube:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm ci
      - run: npm run build
      - run: npm test -- --coverage
      - name: SonarQube Cloud Scan
        uses: SonarSource/sonarcloud-github-action@v2
        env:
          SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
        with:
          args: >
            -Dsonar.projectKey=${{ secrets.SONAR_PROJECT_KEY }}
            -Dsonar.organization=${{ secrets.SONAR_ORG }}
            -Dsonar.javascript.lcov.reportPaths=coverage/lcov.info
            -Dsonar.typescript.lcov.reportPaths=coverage/lcov.info
```
- Runs on `main` and PRs
- Uploads coverage for quality gate
- Requires `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY` secrets

---

## Minimal Dependencies (Pinned Versions)

```json
{
  "dependencies": {
    "@future-agi/omega-core": "1.5.0",
    "@future-agi/omega-sdk": "1.5.0",
    "@future-agi/omega-memory": "1.5.0",
    "zod": "3.23.8"
  },
  "devDependencies": {
    "typescript": "5.5.4",
    "@types/node": "22.5.0",
    "vitest": "2.0.5",
    "@vitest/coverage-v8": "2.0.5",
    "eslint": "9.9.1",
    "@typescript-eslint/eslint-plugin": "8.3.0",
    "@typescript-eslint/parser": "8.3.0"
  }
}
```
- **No axios/p-retry**: Use built-in `fetch` with manual retry/backoff
- **Node 22.18+** required (for `node:sqlite` in omega-memory)
- **ESM** (`"type": "module"` in package.json)

---

## Renamed / Adjusted Files

| Old | New |
|-----|-----|
| `src/omega/runner.ts` | `src/tirion/runner.ts` |
| `src/omega/` | `src/omega/` (kept for workflow definition) |
| Plain functions | Omega workflow + agents |

---

## Build Steps Order

| Step | Action | Verification |
|------|--------|--------------|
| 1 | `package.json` with pinned deps | `npm ci` succeeds |
| 2 | `tsconfig.json` (strict, ES2022, NodeNext, ESM) | `npx tsc --noEmit` passes |
| 3 | Extend `.gitignore` (node_modules, .env, dist, state.json, .omega/) | `git status` clean |
| 4 | Create `.env.example` | Placeholders only |
| 5 | `src/config/index.ts` (Zod + EU SonarQube URL) | Validates required env |
| 6 | `src/types/index.ts` | Shared interfaces compile |
| 7 | `src/logging/logger.ts` | Writes to `runs/` |
| 8 | `src/state/manager.ts` (PID lock + stale detection) | Lock acquired/released |
| 9 | `src/memory/store.ts` (omega-memory FileMemoryStore) | Persists & recalls |
| 10 | `src/sonarqube/client.ts` (fetch + retry on 429) | Fetches issues (mock/test) |
| 11 | `src/github/client.ts` (fetch + retry) | Creates branch/PR (mock/test) |
| 12 | `src/tirion/runner.ts` (CommandSubagentRunner profile) | Spawns tirion (dry-run) |
| 13 | `src/omega/workflow.ts` (defineWorkflow: 4 tool steps) | Graph compiles |
| 14 | `src/omega/runner.ts` (AgentWorkflowRunner + checkpoint saver) | Resume from checkpoint |
| 15 | `src/agents/scout.ts` | Queues issues to memory |
| 16 | `src/agents/fixer.ts` | Fixes one issue, updates state |
| 17 | `src/agents/gatekeeper.ts` | Opens PR → gate → merge/retry |
| 18 | `src/agents/reporter.ts` | Generates markdown report |
| 19 | `src/index.ts` (long-running loop + time limit) | Runs cycle, writes report |
| 20 | `vitest.config.ts` + unit tests | `npm test` passes with coverage |
| 21 | `.github/workflows/sonarqube.yml` | CI runs SonarQube scan |
| 22 | Rewrite `README.md` | Documents setup & usage |
| 23 | **Full build + lint + test** | `npm run build && npm run lint && npm test` |

---

## Ready for Approval

This updated plan incorporates all requested changes:
- ✅ Omega SDK workflow with roles/handoffs (cookbook 39 pattern)
- ✅ omega-memory FileMemoryStore for crash-safe persistence
- ✅ Cookbook 41 scheduling concepts (long-running loop with time limit)
- ✅ Cookbook 52 `CommandSubagentRunner` for Tirion worker
- ✅ `runs/` committed, only `node_modules`, `.env`, `dist`, `state.json`, `.omega/` gitignored
- ✅ PID lock file with stale detection
- ✅ Gatekeeper: PR first → wait for PR analysis → quality gate → merge/retry (idempotent)
- ✅ Vitest unit tests + GitHub Actions SonarQube workflow with coverage
- ✅ Pinned versions, built-in `fetch`, `src/tirion/runner.ts`
- ✅ Long-running orchestrator loop with configurable time limit
- ✅ Correct SonarQube Cloud EU V2 URL: `https://api.sonarcloud.io`

**Please approve to begin implementation.**