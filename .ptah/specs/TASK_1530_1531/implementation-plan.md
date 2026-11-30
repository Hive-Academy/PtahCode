# #1531 — scheduled jobs run as persisted interactive sessions

## Status

#1530 is fixed and verified (see below). This plan covers #1531 only. It is
written AFTER reading the real session machinery, not just the issue text —
the scope is larger than "swap `oneShot` for `interactive`", and the plan
says so explicitly in Risks.

## What exists today

- `JobRunner.dispatch` (`libs/backend/cron-scheduler/src/lib/job-runner.ts`)
  resolves a per-workspace provider/model via `IWorkspaceLlmResolver`, then
  calls `InternalQueryService.execute(...)`, which calls
  `SdkQueryRunner.runOneShot(...)`
  (`libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts`).
  `buildOneShotOptions` hard-codes `persistSession: false` and
  `maxTurns: input.maxTurns ?? DEFAULT_ONE_SHOT_MAX_TURNS` (25). No
  compaction, no subagents/lanes, no MCP beyond what `includeConnectors`
  wires in.
- A REAL, resumable, UI-visible session is owned by
  `SessionLifecycleManager`
  (`libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts`,
  ~1100 lines). It is built around a `tabId` (a renderer chat tab):
  `register(tabId, config, abortController)` creates the record,
  `executeQuery(config)` / `sendMessage(...)` drive turns, and a long list of
  collaborators (compaction coordinator, subagent budget monitor, idle
  compaction, session-end callbacks, context-usage port) assume a live UI
  tab is behind the session for its whole life.
- Session transcripts/metadata are a JSON file store, not SQLite —
  `libs/backend/persistence-sqlite/src/lib/migrations/0050_session_organization.ts`
  says this directly: "Sessions themselves live in the JSON session store,
  so there are NO foreign keys to them." `job_runs.session_id` already
  exists (migration 0076) and is already written by `JobRunner` today — it
  just names a session that `persistSession: false` never created, so it
  points at nothing. Making that id resolve to a real, openable session is
  the core of #1531.
- `#1530`'s fix (this PR) added `isNativeRuntimeRefusal` handling in
  `JobRunner.dispatch`: a job whose resolved provider cannot run in the
  background (Codex, provider-sessions) is now skipped with a clear reason
  instead of failing every fire. #1531's per-job provider (item 4 below)
  must keep funneling through that same check.

## Proposed design

1. **New `HeadlessSessionRunner` in `agent-sdk`** (new file, e.g.
   `libs/backend/agent-sdk/src/lib/helpers/headless-session-runner.service.ts`).
   A thin façade over `SessionLifecycleManager` for callers with no renderer
   tab: it mints a synthetic tab id (`cron:<runId>`), calls `register` +
   `executeQuery` with `persistSession: true`, drains the stream the same
   way `JobRunner.dispatch` does today, and on completion leaves the session
   registered (does NOT call `endSession`) so it stays open in the sessions
   list exactly as a chat tab the user closed would. This isolates every
   "does this even make sense for a tab-less caller" question in one file
   instead of spreading tab-shaped assumptions into `cron-scheduler`.
2. **`JobRunner.dispatch`** calls `HeadlessSessionRunner.run(...)` instead of
   `InternalQueryService.execute(...)` for prompt (non-`handler:`) jobs.
   `cwd`, `model`, `auth` resolution (including the #1530 native-runtime
   skip) stays exactly as it is now — only the execution call changes.
   `maxTurns` comes from the job row (see migration below), default raised
   from 25 to a much higher number (proposal: 200, matching the budget
   language in the issue) when the column is `NULL`.
3. **Migration 0082** (`libs/backend/persistence-sqlite/src/lib/migrations/0082_cron_job_budget.ts`):
   ```sql
   ALTER TABLE scheduled_jobs ADD COLUMN max_turns INTEGER;
   ALTER TABLE scheduled_jobs ADD COLUMN provider_id TEXT;
   ALTER TABLE scheduled_jobs ADD COLUMN model TEXT;
   ```
   All three nullable, all three default to "inherit" (today's behavior:
   workspace provider, no turn cap beyond the new default). Register at
   `{ version: 82, name: '0082_cron_job_budget', sql }` in
   `migrations/index.ts`. Spec asserts position by version, not array end:
   `MIGRATIONS[MIGRATIONS.findIndex((m) => m.version === 81) + 1]` equals the
   new entry (mirrors `0079_lane_outcome_calibration.spec.ts`), so a
   concurrently-merged migration after 81 does not break the test.
4. **`ScheduledJob` type + `job.store.ts`** (`libs/backend/cron-scheduler/src/lib/types.ts`,
   `job.store.ts`): add `maxTurns: number | null`, `providerId: string | null`,
   `model: string | null`, threaded through `create`/`update`/row-mapping.
5. **Per-job provider override**: when `job.providerId` is set,
   `JobRunner.dispatch` resolves auth for THAT provider (not the workspace's
   active one) — needs a new `IWorkspaceLlmResolver` entry point or a second
   call shape (`resolveForProvider(providerId, workspaceRoot)`), reusing
   `WorkspaceProviderProfileResolver.buildProfile` under the hood. Falls
   back to the existing workspace-active resolution when `providerId` is
   `null`. The #1530 native-runtime skip applies here unchanged.
6. **MCP tools** (`ptah_cron_create` / `ptah_cron_update`) and the **Schedules
   UI** — found at `libs/frontend/cron-scheduler-ui`, specifically
   `cron-job-form.component.ts` (create/edit form) — get two new optional
   fields: "Max turns" (number) and "Provider" (the same provider picker
   chat uses). Blank means inherit, matching the migration defaults.
   `cron-job-detail-drawer.component.ts` and `cron-run-history.component.ts`
   are where a run's (now real) session link and skip reason already
   render, so step 7 below is mostly verifying those, not writing new UI.
7. **`ptah_cron_runs` / run history drawer**: once `session_id` resolves to a
   real session, the drawer's existing "open session" affordance (if any)
   starts working for job runs too — verify it does not assume oneShot's
   `persistSession: false` shape anywhere.

## Risks (why this is flagged as possibly too large for one PR)

- `SessionLifecycleManager` is not designed for a caller with no renderer
  tab. Idle-compaction timers, context-usage reporting and session-end
  callbacks may all assume a live IPC channel to a tab that, for a cron
  firing, never existed. Each of these needs a no-op-safe path for a
  headless tab id, and a wrong guess here risks a leaked session, a stuck
  idle timer, or a crash on IPC send to a tab that is not there — the kind
  of defect that would not show up in a focused Jest test and needs a real
  Electron run to catch.
- Concurrency: `JobRunner.maxConcurrentJobs` (default 3) assumes a cheap
  one-shot subprocess per run. A persisted session with compaction and
  subagents is a heavier object; whether the existing cap is still the
  right one needs a decision, not a guess.
- Migration 0082 is this PR's only truly cheap, low-risk part. Everything
  from step 1 (the new headless runner) onward touches code the chat UI
  depends on for correctness today.

## Recommendation

Given the risk above, I plan to send this plan now and keep going on steps
3–4 (migration + type/store plumbing — additive, low-risk, fully covered by
Jest) while flagging that steps 1–2 and 5–7 (the actual session-execution
swap and the UI) are the part I want a go-ahead on before touching
`SessionLifecycleManager`, per the task's own "ask me before continuing"
clause for exactly this situation.
