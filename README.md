# Tech Debt Night Crew

An overnight automation that works through SonarQube Cloud issues for a target
GitHub repo: it queues safe issues, fixes them with the `tirion` CLI worker,
opens a pull request, waits for the SonarQube PR analysis, merges only if the
quality gate passes, and writes a morning report.

The per-issue pipeline runs as an Omega workflow
(`@future-agi/omega-core`), checkpointed to disk after every superstep, so a
crash mid-issue resumes at the next unfinished step instead of repeating
completed work.

## Architecture

```
SonarQube Cloud ──► Scout ──► queue (omega-memory) ──► Fixer (tirion CLI)
                                                            │
                                              branch + commit + push
                                                            ▼
                                              Gatekeeper ──► PR ──► wait for
                                              SonarQube PR analysis ──► quality
                                              gate ──► merge, or close+retry (max 2)
                                                            │
                                              Reporter ──► runs/report-YYYY-MM-DD.md
```

- **Scout** (`src/agents/scout.ts`): fetches open issues via the SonarQube
  Cloud V2 API, ranks by severity then effort, queues `MINOR`/`MAJOR`
  code smells and bugs, and routes security hotspots to a human-review list.
- **Fixer** (`src/agents/fixer.ts`): creates `fix/<issue-key>` branch and runs
  `tirion --prompt "Fix <rule> in <file>:<line>"`.
- **Gatekeeper** (`src/agents/gatekeeper.ts`): opens the PR (reusing an
  existing one when present), polls the SonarQube PR quality gate, merges on
  `OK`/`WARN`, otherwise returns the issue to `fixing` — max 2 retries, then
  `failed`. Nothing merges without a passing gate.
- **Reporter** (`src/agents/reporter.ts`): writes
  `runs/report-YYYY-MM-DD.md` with fixed / failed / needs-review / skipped.

## Crash safety

Two layers:

1. **State store** (`src/memory/store.ts`): issue states live in
   `InMemoryMemoryStore` instances from `@future-agi/omega-memory`, persisted
   as AES-256-GCM-encrypted JSON snapshots under `.memory/` (keyed by
   `MEMORY_ENCRYPTION_KEY`). Every write is flushed atomically, so a restart
   reloads the exact queue.

   `FileMemoryStore` is deliberately not used: its dispatch lease relies on
   `fs.symlink`, which Windows denies without Developer Mode, so every `put()`
   fails with `EPERM` there.

2. **Workflow checkpoints** (`src/omega/workflow.ts`): each issue runs as an
   Omega `AgentWorkflow` (`input → fix → gate → output`). An `onEvent`
   handler writes `.omega/checkpoints/issue-<KEY>.json` atomically after every
   superstep. On restart, the orchestrator resumes `checking` issues from
   their checkpoint; completed steps are not re-run.

All external steps are idempotent (branch/PR existence checks, state upserts)
and HTTP 429 responses surface as retryable errors with backoff.

## Setup

```bash
npm install
cp .env.example .env   # fill in the values; never commit .env
```

Required env vars (see `.env.example`):

| Var | Purpose |
| --- | --- |
| `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY` | SonarQube Cloud (EU) API |
| `GITHUB_TOKEN`, `TARGET_REPO` (`owner/repo`) | target repository |
| `TIME_LIMIT_HOURS` | orchestrator runtime cap (default 8) |
| `POLL_INTERVAL_MS` | delay between cycles (default 900000) |
| `LOG_LEVEL` | `debug`/`info`/`warn`/`error` |
| `MEMORY_ENCRYPTION_KEY` | 64 hex chars; generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

The `tirion` CLI must be installed and on `PATH` for the Fixer step.

## Run

```bash
npm run dev      # tsx src/index.ts — long-running orchestrator loop
npm run build && npm start   # compiled output in dist/
```

Logs are JSON-lines files under `runs/` (committed by design): one
`run-<ts>.log` per orchestrator run plus `agent-<name>-<ts>.log` per agent,
and `report-<date>.md` morning reports.

## Test

```bash
npm test                  # vitest, 80% coverage thresholds enforced
npm test -- --coverage    # same, with the coverage report
npx tsc --noEmit          # typecheck
```

### Crash-resume test

`src/omega/resume-test.ts` is a self-contained demo (no secrets needed):

```bash
npx tsx src/omega/resume-test.ts
```

It spawns a worker process that runs a two-step workflow whose second step
hangs, SIGKILLs it mid-job, then resumes from the on-disk checkpoint. The
script asserts the finished first step ran exactly once and exits non-zero on
failure. Expect output like:

```
crash: worker killed by SIGKILL during second_task
effects: first=1, second-started=2, second-finished=1
resumed status: succeeded
PASS: resume did not repeat the finished first step
```

## CI

`.github/workflows/sonarqube.yml` runs `npm ci`, `npm run build`,
`npm test -- --coverage`, then a SonarQube Cloud scan on push/PR.
