# TASK_2026_2379_60cb · B4a part 2

## Acceptance evidence

| Requirement | Focused evidence |
| --- | --- |
| File settings and export | `registers the file-backed spawn routing policy with advise as its default`, `persists spawn routing policy changes and advances the routing generation`, and `exports the spawn routing policy key with the lane-routing default`. |
| H3 precedence and capability checking | `resolves model with request %s, route %s and setting %s` and `resolves effort with request %s and routed execution effort %s` exercise precedence, the default marker and unsupported effort. `applies the same blocked-route model check in preview and execution` uses the real manager entry points. |
| Effective choice versus routed choice | `uses %s policy to select adapter options and outcome sources` exercises `advise` and `off`. The adapter and completion assertions distinguish execution's model and effort sources from the trusted route choice. `leaves the routed values null when routing supplies only display defaults` covers absent execution effort. |
| Route identity and historical data | `attributes the %s and records only verified override identity` covers a verified override, synthetic pin and policy off. `registers 0083 and preserves existing rows with null route identity` exercises the nullable SQLite columns. The SQLite store tests cover round trips, synthetic pin rows, and reading pre-0083 rows. |
| Source enum consumers | The Codex test `names the spawn route for a routed model rejection` and the Grok model-rejection label table cover `route`. SQLite and key-value fixtures round-trip both new provenance values. Searches in the renderer found no direct source enum consumer. |

## R2-3

> R2-3 | B4a, B5 | Rollback keeps migrations. A revert of A or F behavior must keep the 0083/0084 migration modules and index entries; a DB above the bundled max refuses to open. Test: open a migrated DB with the audit disabled.

The SQLite test `reopens a database migrated through 0083 and reads and writes outcomes with spawn routing off` applies the actual migration chain, checks the recorded version, persists the `off` policy, and reopens the DB. It reads an existing override, updates it, applies a deliverables report with competing routing attribution, and writes a legacy pin row with null identity. The CLI runtime's separate `off` case verifies that an off policy snapshot suppresses routed model and effort during execution.

A rollback of A behavior must keep migration 0083 and its index entry. When 0084 lands, the same rule applies to F. `migration-runner.ts:93-98` throws when the DB's highest applied version exceeds the bundled maximum. `refuses to start when the DB version exceeds the bundled max` exercises that guard.

## Scope and integration decisions

- The CORE default is asserted equal to the public lane-routing constant in the SDK export spec so platform-core retains its shared-layer dependency direction in both production and tests.
- The shared tree was reserved for part 1 and remained outside this edit. The runtime exports `TrustedSpawnRouteFacts` for B4b. Trusted transport code can attach `pinOverride: true` after verifying the original route against the different pin, plus the `spawnRoutingPolicy` snapshot. The lane-outcomes boundary extends the shared record with the nullable identity fields.
- HTTP and stdio context wiring and end-to-end transport acceptance belong to B4b. The SDK-handle path accepts the resolved model source so the provider entry point can preserve provenance.
- Copilot still submits explicit and configured effort to ACP for session validation. A route effort requires a match in its native effort list.

## Files changed

- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
- `libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.spec.ts`
- `libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.ts`
- `libs/backend/agent-sdk/src/lib/types/settings-export.types.spec.ts`
- `libs/backend/agent-sdk/src/lib/types/settings-export.types.ts`
- `libs/backend/cli-agent-runtime/src/index.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-model-rejection.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-model-rejection.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts`
- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts`
- `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts`
- `libs/backend/lane-outcomes/src/lib/store/key-value-lane-outcome.store.spec.ts`
- `libs/backend/lane-outcomes/src/lib/store/lane-outcome.store.ts`
- `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts`
- `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts`
- `libs/backend/lane-outcomes/src/lib/write/outcome-write-pipeline.spec.ts`
- `libs/backend/lane-outcomes/src/lib/write/pipeline.test-support.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0083_lane_outcome_route_identity.spec.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0083_lane_outcome_route_identity.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
- `libs/backend/platform-core/src/file-settings-keys.spec.ts`
- `libs/backend/platform-core/src/file-settings-keys.ts`
- `libs/backend/platform-core/src/file-settings-manager.spec.ts`
- `libs/backend/platform-core/src/file-settings-manager.ts`

## Verification

Focused Jest passed 898 tests across 16 suites. Commands ran from the assigned worktree. The PowerShell launcher was `npx.cmd --no-install`.

**platform-core** — exit 0, 221 tests across 2 suites.

```powershell
npx.cmd --no-install jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/file-settings-keys.spec.ts libs/backend/platform-core/src/file-settings-manager.spec.ts
```

**agent-sdk** — exit 0, 13 tests across 1 suite.

```powershell
npx.cmd --no-install jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/types/settings-export.types.spec.ts
```

**cli-agent-runtime** — exit 0, 511 tests across 7 suites.

```powershell
npx.cmd --no-install jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-model-rejection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts
```

**lane-outcomes** — exit 0, 64 tests across 3 suites.

```powershell
npx.cmd --no-install jest --config libs/backend/lane-outcomes/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts libs/backend/lane-outcomes/src/lib/store/key-value-lane-outcome.store.spec.ts libs/backend/lane-outcomes/src/lib/write/outcome-write-pipeline.spec.ts
```

**persistence-sqlite** — exit 0, 44 tests across 2 suites.

```powershell
npx.cmd --no-install jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0083_lane_outcome_route_identity.spec.ts libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts
```

**acp-runtime** — exit 0, 45 tests across 1 suite.

```powershell
npx.cmd --no-install jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.spec.ts
```

**TypeScript** — all 14 commands exited 0, including both shared-host entry projects and the lib and spec configurations of each edited project.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-core/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json
```

**ESLint** — exit 0, zero errors and 10 existing warnings. The module-boundary rule skipped because a cached project graph was unavailable.

```powershell
npx.cmd --no-install eslint libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.ts libs/backend/agent-sdk/src/lib/types/settings-export.types.spec.ts libs/backend/agent-sdk/src/lib/types/settings-export.types.ts libs/backend/cli-agent-runtime/src/index.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-model-rejection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-model-rejection.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts libs/backend/lane-outcomes/src/lib/store/key-value-lane-outcome.store.spec.ts libs/backend/lane-outcomes/src/lib/store/lane-outcome.store.ts libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts libs/backend/lane-outcomes/src/lib/write/outcome-write-pipeline.spec.ts libs/backend/lane-outcomes/src/lib/write/pipeline.test-support.ts libs/backend/persistence-sqlite/src/lib/migrations/0083_lane_outcome_route_identity.spec.ts libs/backend/persistence-sqlite/src/lib/migrations/0083_lane_outcome_route_identity.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts libs/backend/platform-core/src/file-settings-keys.spec.ts libs/backend/platform-core/src/file-settings-keys.ts libs/backend/platform-core/src/file-settings-manager.spec.ts libs/backend/platform-core/src/file-settings-manager.ts
```

Jest emitted configuration-loader warnings. Preliminary verification caught stray template-literal escapes in the new migration, a missing metadata polyfill in the first default assertion, and an existing mock assertion that needed the new fourth model-resolution argument. The final results above include their corrections.

