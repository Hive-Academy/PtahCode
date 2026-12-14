# Plan-limit card implementation

Analytics uses the shared ring layout. Named pools use smaller rings and a responsive grid. Each readable window has a named reset button with a detail disclosure for pace, estimates, observation age and available history. The dense rail uses pickPrimaryRow, an owner-aware headline and a mounted, initially hidden window list. Its count excludes placeholders and missing pools and counts a wholly unreadable reported group once.

The dashboard required only the layout binding. Both hosts already supply promoted usage. The card also treats remaining spend rows or usage cells as evidence because the dashboard can mark today's promoted “Not priced” value as muted. The Analytics header preserves the “Usage only” label for session-less Grok alongside its calm no-percentage body. A live owner status takes precedence. No billing calls, host adapters, transport, storage, identifiers or provider lists changed. The sole VM addition is optional LimitRowVm.stale.

I reviewed all seven inherited files against the spec. The shared badge catalogue and Lucide map implement OK with CircleCheck. The existing freshness calculation supplies the optional stale field. Both shared barrels now expose all badge factories, including staleBadge. The dense usage reason uses a three-line clamp. I completed the row’s status, reset, headline override and exhaustion edge behavior. The final review also caught a forced single-line “No reading” in the expanded rail’s narrow value column. That text now wraps and has regression coverage. No Git write commands ran.

## Verification

- `NX_DAEMON=false NX_PARALLEL=1 npx nx run-many -t typecheck,lint,test -p @ptah-extension/shared,@ptah-extension/ui,@ptah-extension/dashboard` — PASS, all nine targets, three cached on the final run. Earlier runs failed on template-string delimiters in a CSS comment, then on the obsolete one-line clamp expectation and missing Grok usage label. Fixed and reran.
- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts` — PASS, 21 tests.
- `npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.spec.ts` — PASS, 39 tests. An earlier malformed invocation passed source text as an argument. After correcting the command, the exhaustion assertion checks the visible column separately from accessible meter text.
- `ptah_get_diagnostics` on the 16 source and test files below — no errors in those files after using Angular Type<T> for three test helpers. The tool also reported 18 errors in 10 untouched sibling files outside this write set.

## Remaining verification

No build, serve, dev, package or e2e target ran. Electron visual review remains with the coordinator under CLAUDE.md and requirement 5. Capture an isolated instance in both themes at 1440px Analytics and 360px rail, plus the rail width boundaries of 300 and 560px. Confirm contrast, wrapping, equal card heights, side-by-side groups, selected and stale markers, promoted spend, Grok, the compact missing-key row, and actual keyboard and assistive technology behavior. Jest verifies the DOM, disclosure targets, names and activation. It cannot establish native Enter and Space handling, screen reader output or final rendered geometry. No live provider requests were exercised.

## Files

- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/index.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-badge.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-metric.component.spec.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-pool.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.spec.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-usage-rows.component.spec.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/frontend/ui/src/lib/plan-limits/plan-limit-usage-rows.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/shared/src/lib/utils/index.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/shared/src/lib/utils/plan-limits/index.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/shared/src/lib/utils/plan-limits/limit-badges.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/libs/shared/src/lib/utils/plan-limits/limits-view.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/.ptah/specs/TASK_2026_2482_d8c6/agent-output-dc6c4d1b-09bc-470b-b281-cdd7924ad615.md`
