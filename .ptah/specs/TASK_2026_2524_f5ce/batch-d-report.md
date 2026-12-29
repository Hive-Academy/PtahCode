# Batch D — plan limit cards

Both findings are fixed in the chat-ui view models. The PlanLimitCardVm type is unchanged.

## #1806

provider-limit-card-vm.ts keeps the hit notice first and appends the failure cause after the supplied notice using the same period and space separator. It trims both strings and skips the cause when the supplied text already contains it, ignoring case.

provider-limit-card-vm.spec.ts covers stale timing with a CLI exit error, an embedded uppercase cause and a missing notice. stats-limit-view-model.spec.ts checks that the session card shows the cause exactly once alongside stale timing and cooldown, with and without windows. Both session and provider cards pass cardNotice output through the same deduplication logic.

## #1807

stats-limit-view-model.ts keeps the session owner represented and adds a lane owner only in the single-owner branch. Mixed and untracked groups leave configured owners eligible for separate cards. lane-tiles.ts groups runs into owner and model subgroups and does not suppress configured cards. It needed no changes.

stats-limit-view-model.spec.ts checks that a mixed Ollama Cloud group has no windows and both configured accounts retain their own cards and windows. The single-owner case checks that only the lane row appears.

## Checks

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts
```

Before the fixes, 4 tests failed and 96 passed (exit 1). After the fixes, both suites and all 100 tests passed (exit 0).

```sh
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
```

Passed without diagnostics (exit 0).

```sh
npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts
```

Exited 0. ESLint skipped @nx/enforce-module-boundaries for all four files because no cached project graph was available.
