# Context - TASK_2026_2484_1598

GitHub issue: Hive-Academy/PtahCode#1598 - "Setup treats Claude quota errors as successful
project analysis".

## Observed defect

A real packaged Electron run on a Claude Subscription whose weekly quota was exhausted
persisted the provider's refusal text into all four Setup analysis Markdown files, marked
every phase `completed` with a verified output hash, showed "Analysis complete" and wrote
an analysis index into the project `CLAUDE.md`. The demo workspace was otherwise untouched,
so no useful analysis existed.

The issue's exact raw SDK envelope was not captured in the rehearsal. The fix therefore
reads every failure field the supported SDK types expose instead of assuming the quota
arrived as one particular subtype.

## Where the defect lives

- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts`
  - `createTextCapturingStream`: accepted any `result` with `subtype === 'success'` as a
    success, ignoring `is_error`, `api_error_status`, assistant `error` and a rejected
    `rate_limit_event`.
  - `recordPhaseOutcome` / `completeOrFailPhase`: a file's existence and hash were treated
    as proof of useful output, and captured text was promoted to a phase file without any
    structural check.
- Downstream consequences: `finish()` sees every phase completed, so the manifest is
  `completed`, the UI's `completedLiveResult()` shows "Analysis complete", and
  `AnalysisClaudeMdLinker` indexes the four files.

## Scope

In scope:

- Structured failure detection in the SDK stream (result `is_error`, error subtypes,
  `api_error_status`, assistant `error`, rejected `rate_limit_event`, `api_retry`).
- A phase with such a failure is `failed`, never `completed`, and its failure text is not
  persisted over a previous valid phase file.
- Stop the run after a confirmed quota failure instead of fanning out into the three
  remaining provider calls.
- The final UI progress label must not say "Analysis complete" when the run failed.
- Focused regressions for rejection and for ordinary valid analysis acceptance, including
  manifest, UI label and CLAUDE.md index consequences.

Out of scope (adjacent, recorded in decisions.md):

- Redesigning the model picker or provider subscription limits.
- Migrating already-poisoned completed manifests from older builds.
- Archiving a previous completed analysis directory when "Start fresh" deletes it.
- Real-provider verification: no provider quota is available in this environment, so
  acceptance criterion 7 is not verifiable here; unit-level synthetic streams stand in.
