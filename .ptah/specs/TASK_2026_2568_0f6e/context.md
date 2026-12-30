# Context — wire skill list into F3 (skills_delivered)

Follow-up from TASK_2026_2559_0595 (PR A, https://github.com/Hive-Academy/PtahCode/pull/1958),
which shipped `skills_delivered` and `skill_delivery` as always-null on `lane_outcome_records`
(migration 0103 already added both columns; no new migration needed here).

## Why it was deferred

The delivered-skill list is available at spawn time as `resolvedSkills` (`{name, text}[]`) in
`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts`
(`executeNamespaceSpawn`). That function already derives `skillDelivery: 'inline'` for the
*tool's own return value* at two call sites (around lines 1038 and 1138 as of PR A's head), but
only on that return value — it never reaches the long-lived `AgentProcessInfo` record that
`lane-completion-outcome.ts` reads at completion.

Both spawn-construction methods in
`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
(`doSpawnSdk` and `spawnFromSdkHandle`) build `AgentProcessInfo` field-by-field from a typed
`request`/`meta` object — neither spreads the caller's object, so nothing passes through
silently. `SpawnAgentResult.skillDelivery` (shared/agent-process.types.ts:755) is `'inline'`
only, no skill names.

## What this task needs to do

1. Add `skillDelivery?: OutcomeSkillDelivery | null` and `skillsDelivered?: readonly string[] | null`
   (or equivalent) to the shared `AgentProcessInfo` type
   (`libs/shared/src/lib/types/agent-process.types.ts`).
2. In `agent-namespace.builder.ts`, carry `resolvedSkills.map(s => s.name)` into the spawn
   request at both call sites (the `ptah-cli` branch around line 1038 and the system-CLI branch
   around line 1138 as of PR A's head — line numbers will have moved).
3. In `agent-process-manager.service.ts`, map the new field into `info` in both `doSpawnSdk`
   (builds `info` from `request: SpawnAgentRequest`) and `spawnFromSdkHandle` (builds `info`
   from a typed `meta` object).
4. In `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`
   (`completionFacts` or the `recordLaneCompletion` call site), read `info.skillDelivery` /
   `info.skillsDelivered` and pass them through, keeping the "null means unknown, never `[]`
   for unknown" rule PR A established everywhere else in this data.
5. Touches three Nx projects (`shared`, `vscode-lm-tools`, `cli-agent-runtime`) plus
   `lane-outcomes` for any reader-side assertions — each needs its own test coverage. Scoped
   verify per CLAUDE.md: `--related` then `-t lint,typecheck` on the affected projects, never
   workspace-wide.

## Non-goals

- No new migration: columns already exist (migration 0103, `skills_delivered_json`,
  `skill_delivery`).
- Do not touch the `skillsLoaded` field/column — that is a separate, already-wired concept
  (reported post-hoc via `SkillTelemetrySeam`, joined in `lane-outcome-reader.service.ts`), not
  the same thing as the spawn-time `skillDelivery`/`skillsDelivered` this task is about.

## Cancelled (2026-12-29)

Issue #2107 closed as not planned. No current decision uses the missing delivery fields, and existing telemetry already records which skills agents report loading.

Issue and task sync (goal G7). It can be opened again when there is new evidence.
