# Whole-fix lane — TASK_2026_2549_3549

## Outcomes and changed files

1. `protocol-dispatcher.ts:1575` verifies the host card’s target, options, owner, canonical folder and policy before honoring a Pi pin under enforce. `native-tool-bridge.ts:691` asks for a CLI or configured agent ID before a lane-less fresh spawn can reach approval. `native-tool-bridge.spec.ts` exercises the real resolver, ordinary HTTP routing, refusal, and approved launch options.
2. `pi-runtime.ts:815` emits the observed subtotal when a later inference fails. `provider-session-events.ts:15` carries the incomplete marker. `provider-session-usage-ledger.ts:170` counts the turn once, carries forward its known cost and marks pricing partial. Covered in `pi-runtime.spec.ts`, `pi-restored-stats.spec.ts` and `provider-session-usage-ledger.spec.ts`.
3. `apps/ptah-electron/project.json:660` adds the Pi worker to the dependencies of bundle validation. `pi-packaging.spec.ts` checks the target configuration.
4. `pi-consent.ts:109` checks all three OpenAI reasoning fields across frames per choice. `pi-consent.spec.ts` asserts that the host withholds both fragments.
5. `pi-billing.ts:5` aggregates one-hour writes for live and restored usage. `pi-isolation.ts` and `pi-restored-stats.ts` use the shared calculation. `provider-session-events.ts` and `provider-session-usage-ledger.ts` carry the subset to the existing pricing function. Runtime and restore specs cover mixed write durations. Optional context-token changes were omitted.
6. `providers-settings.component.ts:1147` filters Pi before computing remote cards and catalog entries. `providers-settings.component.spec.ts` covers configured and unconfigured entries on both remote host modes.
7. `bootstrap.ts:673` uses the packaged worker path helper in `pi-isolation.ts:41`. `pi-isolation.spec.ts` checks both separators, development mode and similarly named directories.
8. `pi-composition.ts:61` statically imports history, prompt, restored stats and the runtime. `pi-packaging.spec.ts:39` follows runtime imports through local modules. Before the correction it failed on both history → images and prompt → inference → images, which reach `@ptah-extension/vscode-core`. Both guard tests now pass.

## Checks


- Jest passed all 881 tests in 23 suites. Electron Pi passed 580/580 across 20 suites, native tool bridge 30/30, usage ledger 97/97 and provider settings 174/174.
- TypeScript passed 9/10 configurations. Electron app and spec, backend vscode-lm-tools, agent-sdk and provider-session-contracts lib and spec, and frontend chat lib passed. Frontend chat spec reported 370 diagnostics, zero in the two changed provider files. Examples include TS2352 in resize-handle.component.spec.ts:7 and agent-card-truncation.spec.ts:138.
- ESLint on changed files finished with 0 errors and 84 warnings, including an ignored project.json.
- The coordinator owns the Electron build and startup retest for item 8. This lane did not launch Electron or exercise live providers. The frontend chat spec type-check remains open.

## Round 2

1. `provider-session-usage-ledger.ts:223` returns a null exact price for incomplete Pi turns. `provider-session-usage-capture.ts:98` stores a null turn total with unpriced authority and keeps the observed subtotal on the model row. Ledger and capture specs cover the live payload, session subtotal and validated sink contribution.
2. `pi-runtime.ts:816` emits zero counts, host model and billing basis when interrupted before usage arrives. `provider-session-usage-ledger.ts:297` reports partial pricing even without a model rate. Covered in `pi-runtime.spec.ts` and `provider-session-usage-ledger.spec.ts`.
3. `pi-tools.ts:44` names both cli and ptahCliId in a fresh-lane refusal. `pi-tools.spec.ts` checks the reason passed back to the model after a failed preview.
4. `pi-packaging.spec.ts:11` scans Electron source for relative, computed and workspace-package runtime imports. It allows the two named Git watcher imports in heavy boot. An in-memory copy of provider-session composition demonstrates detection of both relative and computed imports outside di/pi.
5. `pi-restored-stats.ts:36` marks each affected turn incomplete, retaining observed counts regardless of receipt order. `pi-restored-stats.spec.ts` compares live and restored per-model cost and checks the case with no observed receipts.

- Jest passed 691/691 tests across 22 suites (all 20 Electron Pi suites, 583 tests, and both agent-sdk usage suites, 108 tests).
- TypeScript passed all four round 2 configurations (Electron app/spec and agent-sdk lib/spec). ESLint finished on all 11 changed source and spec files with 0 errors and 4 warnings (three non-null assertions in the runtime spec and runtime file length).
- No cross-lane joins or open implementation items. Electron startup and live-provider behaviour were outside the permitted checks.

## Round 3

- `provider-session-usage-capture.ts:59` persists incomplete Pi model rows with null cost and unpriced authority, including a zero observed subtotal.
- `provider-session-usage-capture.spec.ts:109` seeds a resumed ledger from a validated capture row using SQLite’s null-cost rule. Before the fix, a later priced turn produced an exact model cost of $0.006 on resume. Both live and resumed model costs now remain null. The test exercises the persistence contract in memory.
- `pi-packaging.spec.ts:30` excludes filenames containing `.spec.` or `.test.` from the Electron import guard. Tests cover both exclusions and detection of prohibited production imports.
- All 15 tests in the two changed specs passed. TypeScript passed all four configurations (agent-sdk lib/spec and Electron app/spec). ESLint reported 0 errors and 0 warnings across the three changed files.
