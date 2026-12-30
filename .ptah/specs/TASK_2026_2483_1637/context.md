# TASK_2026_2483_1637 ? Harvest: later merge does not correct a cancelled-fallback verdict

GitHub issue #1637 (upstream Hive-Academy/PtahCode), deferred from PR #1626
(skills-harvest learning loop, PR 1a), CodeRabbit finding CR-8 on
`libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts`.

## Problem

`harvestCompletedSpec` computes a task-level verdict:

- with a merged ledger record, the latest work review decides;
- without one, a `cancelled` carrier is reconciled as `failed` (the carrier
  fallback).

`SkillInvocationEventStore.reconcileTaskEvents` selects and updates only rows
with `reconciled_at IS NULL` (one-time reconciliation). So when the first
harvest sees `cancelled` without a merged record, every event of the task is
flipped to failed and stamped. If a merged record with a succeeded work review
appears later, the harvester computes `succeeded`, but the store finds no open
rows. The harvest marker already matches the unchanged artifacts, so the
harvest reports `already-harvested` and the failed rows stay failed although
the work passed and merged.

## Evidence

- `spec-harvester.service.ts:394-405` ? fallback verdict and reconcile call.
- `skill-invocation-event.store.ts:196-251` ? `reconciled_at IS NULL` select
  and guarded update.
- `spec-harvester.service.ts:409-424` ? marker check after reconciliation.
- `resolve-completion.ts` ? a merged record completes a cancelled carrier with
  the `carrier-cancelled-but-merged` note.

## Scope

In:
- do not reconcile a cancelled carrier while no merged record exists;
- regression spec: cancelled spec harvested first, then a merged record with
  a succeeded review appears; the rows end succeeded;
- keep the marker/grade behaviour and the one-time reconciliation contract
  for every other case.

Out:
- replacing already-reconciled rows (approach 1: verdict provenance and replay
  semantics in the store), see `decisions.md`;
- historical rows reconciled as failed before this fix (they carry no
  provenance that could distinguish a fallback from a final verdict);
- task-end-hook outcome changes (the deferred harvest still writes its marker
  and reports `harvested`, so the hook records success).

## Acceptance

- A cancelled spec without a merged record leaves its events unreconciled
  (`reconciled_at` NULL) and counts the `cancelled-awaiting-merge` reason.
- A later harvest with a merged record and a succeeded review reconciles those
  rows to succeeded.
- Done / merged cancelled / retired-cancelled behaviour is unchanged.
