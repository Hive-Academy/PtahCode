# L1 local first-call telemetry

Implemented batches 1 and 3 with A1, A2, A3, A5 and A6. No MCP observation, identifier registry or host registration change.

## Local schema

S0015 was the highest migration. S0016 adds only `session_first_call_metrics` in the existing local sessions.sqlite store. The table is STRICT. SQLite assigns `id INTEGER PRIMARY KEY` for ordering. Every measurement is a nullable INTEGER with a CHECK from 0 through 9007199254740991.

| Measurement | Columns |
| --- | --- |
| System sections | `identity_chars`, `core_chars`, `full_preamble_chars`, `ui_chars`, `user_system_chars`, `style_chars`, `guidance_chars`, `memory_snapshot_chars`, `named_corpus_chars` |
| Other materialized additions | `phase_chars`, `skills_chars`, `recall_chars`, `symbols_chars` |
| System total and preset | `host_system_chars`, `sdk_preset_chars` |
| First live root response | `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens` |

Lengths use JavaScript string length. The final system count includes actual preset append separators or sums full blocks once. The full preamble excludes embedded core. Recall and symbols travel with user input and are measured separately. Zero means observed absent. Unknown SDK preset and style-file bodies and unavailable counters are NULL.

## Privacy and lifecycle evidence

- **stores only numeric first-call fields and never logs, uploads or reaches Sentry** exercises the real builder and synchronous latch with secret markers, frozen allowlisted samples, successful, throwing and rejecting sinks, logger and console spies, fetch and Sentry event, message, exception, breadcrumb and span spies. Assembly payload logs and both RPC guidance lengths were removed. Only QueryConfig carries section lengths outside SDK options.
- **skips replay, errors, subagents, streams and totals and latches even absent or partial usage** checks first-response semantics and absent sinks. **captures one live response per cold or resumed query and ignores released taps** covers parallel launches, duplicate responses, abort and stream end. The executor checks registry and query identity before delivery. Each launch owns its tap. Build rollback aborts it.
- **measures only materialized phase and skill text** and **counts full blocks once and separates the preamble from its embedded core** cover sizing.
- **keeps first calls primary-only and silently tolerates missing or failing writers** verifies the composite bypasses secondary ledgers and error reporting. The optional injection keeps existing host constructors usable. No SQLite dependency was added to SDK or platform consumers.
- **binds only the exact numeric schema in stable order** and **binds only integers or null and silently drops invalid samples and closed database writes** cover validation, actual local inserts, closed handles and flush isolation. The test stubs unrelated shutdown reconciliation after closing the handle. One prepared insert bypasses aggregation, billing, sync, retries and failedWrites. No IDs other than local row order, timestamps, content, names, hashes, paths or JSON are stored.
- **S0016 preserves populated v15 usage rows and totals on upgrade and rerun** and the fresh installation test verify migration behavior.

## L1 files changed

- `libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts`
- `libs/backend/platform-core/src/index.ts`
- `libs/backend/platform-core/src/first-call-metrics.ts`
- `libs/backend/platform-core/src/first-call-metrics.spec.ts`
- `libs/backend/platform-core/src/composite-session-usage-sink.ts`
- `libs/backend/platform-core/src/composite-session-usage-sink.spec.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.spec.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/first-call-metrics.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/first-call-metrics.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/first-call-metrics.privacy.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`

## Focused verification

Final runs passed 829 tests across 11 suites, with zero failures. Platform-core passed 14, persistence-sqlite 170 and agent-sdk 645 including the golden matrix and UI-hint compatibility suite. All four library type-checks exited 0. ESLint exited 0 for 19 files with 0 errors and 5 warnings (three file lengths, one unused variable and one non-null assertion). The Nx module-boundary rule skipped because no cached project graph was available.

The supplemental `ptah_get_diagnostics` request for the 19 files exceeded its 1024 MB limit. The four separate `tsc` commands below supplied the library type-check results.

The shared worktree changed during testing. L1 did not edit the golden spec, fixture, memory or prompt sources. The golden run used the sibling lane's updated fixture and prompt sources. It does not independently establish a pre-cut baseline. No live host, A/B or workspace-wide checks were run in this lane.

```bash
npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/first-call-metrics.spec.ts libs/backend/platform-core/src/composite-session-usage-sink.spec.ts
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/first-call-metrics.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/first-call-metrics.privacy.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.golden.spec.ts libs/backend/agent-sdk/src/lib/helpers/../message-transform/assistant-message.transformer.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ptah-ui-hint.spec.ts
npx tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx eslint libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts libs/backend/platform-core/src/index.ts libs/backend/platform-core/src/first-call-metrics.ts libs/backend/platform-core/src/first-call-metrics.spec.ts libs/backend/platform-core/src/composite-session-usage-sink.ts libs/backend/platform-core/src/composite-session-usage-sink.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/first-call-metrics.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/first-call-metrics.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/first-call-metrics.privacy.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts
```

