# FR1: fix round for the renderer review

Read first, all binding: briefs/common.md, decisions.md (newest entry wins), code-logic-review-renderer.md (the findings, with file, sequence and proposed fix),
design-spec.md lines 140-200 and 280-400 (approved words, states and focus rules), implementation-plan.md section 8.

Fix S1 to S7, M1, M2, N1, N2, N3 and N4. Do not fix M3 (file of another pull request; later batch) or N5 (batch B16).

Write set, nothing else:
- libs/frontend/core/src/lib/services/cli-setup.service.ts and .spec.ts
- libs/frontend/chat/src/lib/settings/providers/cli-setup/: cli-setup-action.component, cli-setup-guide.component (each .ts and .spec.ts)
- libs/frontend/chat/src/lib/settings/ptah-ai/: lanes-add-more-strip.component, cli-orchestration-matrix.component (each .ts and .spec.ts)
- libs/frontend/chat/src/settings-embed.ts
- libs/frontend/onboarding/src/lib/ready/: ready-connection-step.page, provider-panel.component, connection-choice.component, setup-strip.component (each .ts and .spec.ts)
- .ptah/specs/TASK_2026_2596_5000/reports/FR1.md

Coordinator rulings:
- S1: restore the old rule. A saved Antigravity connection with `authenticationCheckedOnOpen === true` can Continue. The strip word stays "Not verified".
- S2: `ready` wins over a finished `kill-failed` run in the row, the chip, the strip and Details. Check again calls `refreshState(id)` and then detects. When a
  completed check still finds the tool missing, offer Retry. The host refuses a second install while the old process lives. While the run snapshot is `running`
  and the stop is not confirmed, do not offer Retry.
- S3: never lose a check. One queued follow-up for each provider is enough. A `succeeded` run with the tool still missing shows Check again, not an empty row.
- S4: move focus only if the active element is `body` or was inside the action of that card when the run ended. No focus move for a run that was finished at mount.
- S5: a saved connection outside the five shows the present words "Set in Providers" with a neutral icon, and a reason text. As on the old page, no plain Continue.
  Say in the report which reason text you used; use existing product words.
- S6: bounded retries (for example 3, with growing delay) while connected; stop on disconnect and destroy; no timer leaks. Codex in-app sign-in does not depend on
  `service.available`. A remote client and a non-Electron host must still never see Install.
- S7: follow design-spec.md:386-393. Never take focus from another control.
- M2: put the `no-installer` refusal in the shared root store next to the stop state. Delete the proxy `laneSetupService`, its provider and `LaneInstallerAvailability`.
  One store and one name; rename `CliInstallStopStore` if the new name is clearer.
- N1: a cancelled run does not produce the "Still not found" toast.

No visible text or layout change other than these. No change in other files: if a fix needs one, finish the rest and report the exact change.
For each finding add a test that fails without the fix and that follows the sequence of the review. Keep the existing tests; change one only if it asserts the defect.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task FR1-<name> -- <command>`):
- jest for the changed specs of each library, plus cli-orchestration-matrix.writes.spec.ts and provider-setup-wizard.component.spec.ts unchanged
- `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json` and the same for libs/frontend/onboarding
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`
- `npx eslint <changed files>`
Report: reports/FR1.md, maximum 80 lines: one row for each finding (fix, test name), check results with counts, open points.
