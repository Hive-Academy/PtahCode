# Batch B6c report - safe `delivery:"now"` (item 9)

Written by the coordinator: the Kimi lane finished its edits and focused checks (see its
output) but exited without writing this file.

## Files changed
- `cli-agent-runtime/src/lib/cli-agents/agent-message-router.service.ts`: on the interrupt path
  (turn in flight, lane supports interrupt + continuation), a lane with declared `deliverables`
  is parked (`queueDeliverableReportLane` -> `park()`) instead of interrupted, even with
  `allowPartialTurnLoss: true`. Detail text leads with `DELIVERABLE_REPORT_QUEUE_DETAIL`
  ("Queued: this lane is writing a deliverable report; interrupting would discard it.").
  `logger.info` line for the downgrade. Steer (lossless) is unchanged.
- Undelivered check is conservative (`hasUndeliveredDeliverable`: any declared deliverable on a
  running lane). `review-deliverable.reader.ts` is review-lane-only with fs deps, so not reused.
- Specs: `agent-message-router.service.spec.ts`, `messaging/agent-message-coordinator.service.spec.ts`.
- `vscode-lm-tools/.../tool-description.builder.ts`: `delivery` and `allowPartialTurnLoss` schema
  text say deliverable lanes queue; `mcp-contract.sweep.spec.ts` tools/list size pin updated;
  `effective-tool-list.spec.ts.snap` hash updated.

## Checks
Lane (per its output): cli-agent-runtime specs pass, tsc lib+spec exit 0; ESLint 0 errors.
Coordinator union check: see `decisions.md` D13.
