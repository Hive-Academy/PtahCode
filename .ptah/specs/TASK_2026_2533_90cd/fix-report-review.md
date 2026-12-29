# PR3 review fixes · TASK_2026_2533_90cd

All three findings in review.md are addressed on feat/router-pr3-base-knowledge, starting at 59eda885bd. Changes remain uncommitted. The unrelated epic context edit, review input, golden spec, golden fixture and build outputs were left untouched.

## 1. Packaged evidence at the settings boundary

- `libs/backend/lane-routing/src/index.ts`
- `libs/backend/lane-routing/src/lib/matrix/strength-profile.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts`

The public lane-routing helper compares validated enabled local rows with enabled packaged priors. It shares identity, normalized score and signature functions with StrengthProfileIndex and applies the same known-model filter. Retrieval time and tag order do not affect equivalence. The shared settings validator calls it for settings:set, settings:get and settings:import. Failures contain only the setting path and one-based positions. Both backend projects carry scope:extension and type:feature tags. tsconfig.base.json maps the public entry point, already imported at runtime by capability-matrix-rpc.handlers.ts.

The RPC tests use the shipped Astra implement row. Rank 2 of 2 conflicts on row 2, blocks writes and import, and yields the same safe external-read error. Rank 1 of 2 with a different retrieval date is accepted. Disabling either source removes the active conflict.

## 2. Settled catalog for routing

- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts`
- `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts`

The store prepares concurrent user, seed and outcome reads under the gather deadline. Gather creates one catalog after listing settles and passes it to the prepared snapshot function and diagnostics. Seed projection runs once. Local smoothing and choice evidence consume those same projected profiles. The existing load method uses the same preparation for direct callers and still waits for the view write. Routing queues the diagnostic view write without waiting for disk I/O. A failed refresh is logged and the queue can continue.

The real-store gather cases cover live and cached low-only catalogs. Both exclude the max-only measurement from the low prior and local anchor (50 each). A listing that exhausts the gather deadline preserves ready matrix data and the missing-catalog fallback (65 each). The unchanged golden suite passed. Final worktree status showed no golden changes.

## 3. Save validation message

- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts`

Preview and save share a validator that measures compact JSON in UTF-8. Only values above MAX_SOURCE_REGISTRY_BYTES get the total-limit message. Other failures use issueText with the first schema path. A rendered Angular component test rolls the clock back after loading the registry, triggers a toggle, and checks for row 1 and fetchedAt with no size warning or write. Existing oversized preview coverage passed. No template or style changes. Both angular-frontend-patterns and ui-ux-designer were available. This round used the DOM spec for the message and did not run an Electron build or visual session.

## Focused verification

352 tests passed across 9 suites. All three library type checks passed. Commands ran serially with npm offline and the CLAUDE.md machine lock. Final commands and results follow.

- `node scripts/verify.mjs --exec --task review-route -- npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/matrix/strength-profile.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts` — Passed 281 tests in 7 suites, including the unchanged off-mode golden suite.
- `node scripts/verify.mjs --exec --task review-rpc -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts` — Passed 58 tests. Node emitted a Jest config ES module warning.
- `node scripts/verify.mjs --exec --task review-chat -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts` — Passed 13 tests.
- `node scripts/verify.mjs --exec --task review-route-ts -- npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` — Passed, exit 0.
- `node scripts/verify.mjs --exec --task review-rpc-ts -- npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — Passed, exit 0.
- `node scripts/verify.mjs --exec --task review-chat-ts -- npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Passed, exit 0.
- `node scripts/verify.mjs --exec --task review-lint -- npx eslint libs/backend/lane-routing/src/index.ts libs/backend/lane-routing/src/lib/matrix/strength-profile.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts libs/backend/lane-routing/src/lib/pipeline/gather.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts` — Exit 0 with zero errors. The existing max-lines warning remains in gather.ts (1030 counted lines, limit 700).

Earlier focused runs passed 264 routing tests before adding the cached listing case and seed catalog suite, and 56 RPC tests before the two disabled-source cases. The first lint run also flagged the store length. Extracting catalog diagnostics resolved that warning.
