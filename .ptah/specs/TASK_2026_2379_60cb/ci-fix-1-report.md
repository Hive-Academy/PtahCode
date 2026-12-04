# TASK_2026_2379_60cb CI fixes

Target PR head `a141c9f3d5` on `feat/host-routing-hooks`. The checks run in the shared task worktree and include its existing in-flight changes.

## Failure decisions

1. **Intended · capability-matrix snapshot shape.** [Plan H3](plan-part-GHI.md#h--equal-evidence-fair-caps-concrete-spawns-and-cross-family-review) requires supported pair effort in both ranking modes. B3b exposes `resolvePair` in `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts:295`, and the legacy scorer consumes it at `libs/backend/lane-routing/src/lib/ranking/score.ts:149–160`. Updated the off and explicit-off key assertions with an H3 comment. The existing choice evidence and figure assertions still check their mode-specific behavior.
2. **Intended · system CLI promotion over the sentinel.** H3 at `plan-part-GHI.md:60` accepts a usable phase seed for a listed model. The fixture lists `candidate` with its own implement seed of 90 and a family user cell of 66. The legacy assertion passes no choice history at all, so that exact seed is its evidence. The own-profile check in `libs/backend/lane-routing/src/lib/ranking/score.ts:402–417` rejects family-only profiles. The sentinel bypass at lines 171–175 implements the H3 behavior described in `review-b3b.md:13,22` and `b3b-fix-report.md:5–6`. The updated spec at `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts:83` pins seed-backed promotion in both modes. The seven/eight-success boundary remains covered against a configured concrete fallback at line 92. Both tests cite H3.
3. **Regression · empty choice evidence skipped prior-only promotion.** H3 at `plan-part-GHI.md:60` applies in both modes. The review's no-configured-model observation does not apply to this fixture because it configures `selected`. The competitor `other` has its own phase seed of 90 and clears the legacy closeness test with a total of 95. The choice scan intentionally gates seed-only challengers at `libs/backend/lane-routing/src/lib/ranking/score.ts:261`, but the fallback that reuses legacy prior-only promotion at line 272 had excluded system CLI lanes. Removed that exclusion. The spec at `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts:118` checks `other`, reported provenance, total 95, and the choice policy effort of medium.
4. **Regression · inspector omitted reported groups.** I1/I2 at `plan-part-GHI.md:76–77` require stable pool/window identity, raw group labels for display, and most-restrictive classification for unknown models. B2 normalizes the two raw groups into separate pools at `libs/shared/src/lib/utils/plan-limits/model-pools.ts:75–85`. The shared classifier returns a single most-restrictive pool and its windows at `libs/shared/src/lib/utils/plan-limits/lane-state.ts:381–386`. The inspector used that subset for its account card. The chat-ui plan builder now renders windows from each applicable pool in snapshot order while deriving the indicator from the shared classification. It uses pool-qualified tile IDs to preserve same-key windows and lane references. See `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:104–167`, `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:214`, and `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/lane-tiles.ts:295–307`. Shared group lookup at `libs/shared/src/lib/utils/plan-limits/model-pools.ts:52` also handles malformed stored groups before the case-insensitive trim. The inspector tests at `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts:222,255` cover captions, legacy/malformed groups, full labels, and duplicate window keys across pools.

## Checks

The focused Jest checks passed for all four reported failures. The full lane-routing and chat-ui projects found no additional failing suites.

```powershell
npx.cmd --no-install jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts
```

Exit 0. Seven suites and 254 tests passed. This covers failures 1–3.

```powershell
npx.cmd --no-install jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts
```

Exit 0. One suite and 14 tests passed after the source fix. The final focused rerun below includes the additional shared-key test.

```powershell
npx.cmd --no-install jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/plan-limits/model-pools.spec.ts libs/shared/src/lib/utils/plan-limits/lane-state.spec.ts libs/shared/src/lib/utils/plan-limits/window-state.spec.ts
```

Exit 0. Three suites and 101 tests passed. Node emitted a module-loader warning for the shared Jest config.

```powershell
npx.cmd --no-install jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false
```

Exit 0. 70 suites and 1,682 tests passed. One suite and eight tests were skipped. No additional failing suite.

```powershell
npx.cmd --no-install jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false
```

Exit 0. 118 suites and 2,082 tests passed. No additional failing suite.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

Exit 0. Lane-routing library typecheck passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

Exit 0. Lane-routing spec typecheck passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
```

Exit 0. Chat-ui library typecheck passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json
```

Exit 1. TypeScript reported 21 diagnostics in untouched files. See the details below.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.lib.json
```

Exit 0. Shared library typecheck passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.spec.json
```

Exit 0. Shared spec typecheck passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
```

Exit 0. Platform-cli library typecheck passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
```

Exit 0. Cli-engine library typecheck passed.

```powershell
npx.cmd --no-install eslint libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/shared/src/lib/utils/plan-limits/model-pools.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/lane-tiles.ts
```

Exit 0. Zero errors. The existing non-null assertion in plan-limit-tiles.ts:228 raised one warning. ESLint skipped the Nx module-boundary rule because no cached project graph was available.

```powershell
npx.cmd --no-install jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts
```

Exit 0. One suite and 15 tests passed, covering the original caption failure and the same-window-key regression.

```powershell
npx.cmd --no-install eslint libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/shared/src/lib/utils/plan-limits/model-pools.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/lane-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts
```

Exit 0. All eight changed TypeScript files checked, including the added inspector test. Zero errors, with the same non-null assertion warning and skipped module-boundary rule.

### Chat-ui spec typecheck diagnostics

- `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-avatar.component.spec.ts` — 171 TS1501, 174 TS1501.
- `libs/frontend/chat-ui/src/lib/atoms/streaming-quotes.component.spec.ts` — 23 TS2339.
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-activity.component.spec.ts` — 1457 TS2322, 1493 TS2322.
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-metrics.spec.ts` — 60 TS2820.
- `libs/frontend/chat-ui/src/lib/molecules/setup-plugins/skill-sh-browser.component.spec.ts` — 117 TS2345.
- `libs/frontend/chat-ui/src/lib/molecules/thinking-block.component.spec.ts` — 53 TS2352.
- `libs/frontend/chat-ui/src/lib/molecules/tool-execution/tool-output-display.component.spec.ts` — 661 TS2352.
- `libs/frontend/chat-ui/src/lib/organisms/display-panel/display-file-viewer.component.spec.ts` — 403 TS2347.
- `libs/frontend/core/src/testing/mock-rpc-service.ts` — 54 TS2352, 60 TS2352, 66 TS2352, 69 TS2352.
- `libs/shared/src/lib/types/capability-id-codec.ts` — 289 TS2737, 290 TS2737.
- `libs/shared/src/lib/types/messages/attention-identity.ts` — 20 TS2737, 22 TS2737, 24 TS2737, 24 TS2737, 24 TS2737.

The existing inspector spec supplied the UI reference for captions, order, and full window labels. Angular's rendered DOM assertions passed. Browser screenshot verification was unavailable because there was no active app page and this task disallowed serve and dev commands. The Angular frontend patterns and UI/UX designer skills were available. No CLI-specific skill was found in the worktree skill search.
