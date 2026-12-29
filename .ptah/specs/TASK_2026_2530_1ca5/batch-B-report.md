# Batch B — Review lane distribution

The regression test completes triage, all four lenses, and batch verification under the six-launch cap. With real selection and admission over a fake gateway, the four completed lenses use Codex, Antigravity, Codex, Antigravity. Antigravity has unknown quota. The at-limit lane receives zero calls. The broken profile receives one call, is skipped even when pinned for verification, and becomes eligible on a fresh attempt.

## Files changed

Paths in the first four rows are relative to `libs/backend/review-core/src/lib/`.

| Files | What changed and why |
| --- | --- |
| `lanes/review-lane-admission.service.ts`, `lanes/review-lane-admission.service.spec.ts` | Admission reserves a budget unit synchronously. One-shot settlement refunds a proven non-start. Concurrency release stays independently idempotent, including during cross-PR contention. |
| `lanes/review-lane.runner.ts`, `lanes/review-lane.runner.spec.ts` | Preparation and typed non-start failures refund the lease. Started and ambiguous spawn failures consume it. Typed host refusals with known deterministic configuration errors exclude the lane. A manager-wide concurrency refusal stops the lens with a capacity cause. |
| `lanes/review-lane-attempt.ts`, `lanes/review-lane-selection.ts`, `stages/lens-stage.runner.ts`, `stages/lens-stage.runner.spec.ts` | The attempt excludes deterministic refusals from fresh listings. Completed lenses and reused checkpoints supply family and lane histories. Equal diversity priorities prefer the least-used family, then lane, then pool order. Older checkpoints with only a family contribute just that family. The existing ordinal bound, abort and resume scenarios pass. |
| `lanes/review-stop-cause.ts`, `lanes/review-stop-cause.spec.ts` | Classifies budget, operator reserve and review capacity separately. An empty selection uses the existing no-room value. |
| `libs/backend/review-contracts/src/lib/review-run.schema.ts` | Added the three admission causes and retained all legacy values. |
| `libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.ts` and its `.spec.ts` | Mapped each gate to its own explanation. Legacy no-room rows now read “No selectable lane.” |

## Focused verification

- Review-core Jest passed 118 tests across the changed admission, runner, stop-cause and lens-stage specs.
- Review-runs-ui Jest passed all 8 cause-presentation tests, including earlier-try counting.
- Both Jest calls used the project's Jest config with `--runInBand --coverage=false --runTestsByPath`. There is no dedicated review-run schema spec.
- `npx tsc --noEmit --project <project>/tsconfig.lib.json` passed for review-core, review-contracts and review-runs-ui.
- `npx eslint <changed files>` exited successfully. The runner has two existing preserve-caught-error warnings. The module-boundary rule reported a missing cached Nx project graph and skipped its check.
- Applied the workspace Angular frontend patterns and UI/UX skills to the text map. The optional typescript-advanced-types skill was unavailable.

The gateway supplies the started flag and a human-readable refusal reason. Attempt exclusion recognizes known host messages. An unrecognized typed non-start still receives its refund and remains eligible for later lenses.
