# Batch 2 — Startup lifecycle and history

## Changed files and symbols

- `session-spawner.service.ts` adds `runAcceptedStart`, `listStartup`, `onStartupChanged` and `cancelQueuedStart`. It updates `start`, `status`, `stop`, `dispose` and `clearFinished` to share startup history and cancellations.
- `session-spawner.port.ts` adds lifecycle states, typed rollback phases, and accepted-start IDs on refusals. The coordinator authorized the type exports in `libs/backend/cli-agent-runtime/src/index.ts`.
- `session-child.registry.ts` adds `restoreStartup`, `updatePending`, `onSlotReleased` and `onRemoved`. Updated `finishPending` retains failures even after the provider record was registered.
- `session-memory-admission.ts` adds `SessionSlotAdmission` and `SessionSlotTicket`.
- `session-child-start.store.ts` adds `SessionChildStartStore` with `load`, `save` and `saveAfterClear`. It replaces a bounded, allowlisted JSON document atomically at `<globalStoragePath>/child-session-starts.json`.
- `session-queued-format.ts` updates `formatQueuedChild`, `queuedStartText` and `formatStartingChild`. `session-tool-handlers.ts` updates `formatChild`, `formatRollback`, `sessionStartReply` and `sessionStopReply`.

## Public Batch 3 contract

Exports from `@ptah-extension/cli-agent-runtime`

```ts
interface SessionChildReconciliation {
  readonly branch: string;
  readonly worktreePath: string;
  readonly baseSha: string;
}
type SessionChildStartupState =
  | { readonly kind: 'queued'; readonly reason: 'memory' | 'slot'; readonly detail: string }
  | { readonly kind: 'provisioning'; readonly stage: 'routing' | 'checkout' | 'provider' }
  | {
      readonly kind: 'failed';
      readonly detail: string;
      readonly refusal: SessionSpawnRefusalCode;
      readonly rollback?: readonly SessionChildRollbackStep[];
    }
  | {
      readonly kind: 'reconciliation-required';
      readonly detail: string;
      readonly worktree?: SessionChildReconciliation;
      readonly rollback?: readonly SessionChildRollbackStep[];
    };
interface SessionChildStartupRow {
  readonly revision: number;
  readonly childSessionId: string;
  readonly workspaceRoot: string;
  readonly label: string;
  readonly branch: string;
  readonly startedAt: string;
  readonly state: SessionChildStartupState;
}
interface SessionChildStartupSnapshot {
  readonly revision: number;
  readonly rows: readonly SessionChildStartupRow[];
}
type SessionChildStartupUpdate =
  | { readonly kind: 'changed'; readonly row: SessionChildStartupRow }
  | {
      readonly kind: 'removed';
      readonly revision: number;
      readonly workspaceRoot: string;
      readonly childSessionId: string;
    };
type SessionChildStartupCancelResult =
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'already-advanced' }
  | { readonly kind: 'unavailable' };

// Optional on ISessionSpawner and implemented by SessionSpawnerService.
listStartup?(workspaceRoot: string): SessionChildStartupSnapshot;
onStartupChanged?(listener: (update: SessionChildStartupUpdate) => void): () => void;
cancelQueuedStart?(workspaceRoot: string, childSessionId: string): Promise<SessionChildStartupCancelResult>;
```

Subscribe before the scoped snapshot. Revisions are monotonic within the host lifetime. Adoption removes the startup row. RPC must validate workspace authority. Cancellation compares the current queued state synchronously, and its settled state follows through the update stream. MCP snapshots expose the detailed state as `SessionChildSnapshot.startup`.

## Queue wake

Memory availability is sampled by one unref'd one-second interval per gate. Sustained free memory wakes the FIFO head on the next eligible poll. A transient spike between polls can be missed. Threshold zero bypasses the probe. Slot admission has a separate FIFO and wakes on registry capacity release, with the same one-second fallback. A slot waiter enters memory admission after reserving. Both waiting stages have the configured 60–600 second deadline, default five minutes. The checkout lease has a separate deadline with the same setting. Lease acquisition clears that timer and changes the row from queued for slot to provisioning. Cancellation settles tickets and aborts the signal supplied to Batch 1 create. Timers require a responsive host.

## Specs

`session-child-start.store.spec.ts`, `session-spawner.service.spec.ts`, `session-spawner.start-guard.spec.ts`, `session-child.registry.spec.ts`, and `session-tools.spec.ts`.

The suites cover both queue reasons, one-second memory polling, zero threshold, expiry, cancellation at admission release and during lease wait, capacity recovery, owned status, failure and reconciliation across restart, and history clear racing prior writes.

## Verification

Scoped `ptah_get_diagnostics` returned unavailable twice at its 45-second compiler deadline. The native focused TypeScript commands below are the fallback. Both Jest commands use `TS_NODE_TRANSPILE_ONLY=true` and `TS_NODE_IGNORE_DIAGNOSTICS=5107` for Jest config loading.

- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-child-start.store.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.start-guard.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.spec.ts` — PASS on the final source, 4 suites and 383 tests. The initial run failed on stale expectations and missing-file error handling across Jest realms, which were corrected.
- `npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.spec.ts` — PASS on the final source, 1 suite and 128 tests.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — PASS.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — PASS.
- `npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` — PASS.
- `npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` — PASS.
- `npx.cmd eslint libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.port.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-memory-admission.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child-start.store.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child-start.store.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.start-guard.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.spec.ts libs/backend/cli-agent-runtime/src/index.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-queued-format.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tool-handlers.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.spec.ts` — PASS (exit 0). The spawner and MCP handler emitted two maximum-line-count warnings. `@nx/enforce-module-boundaries` was skipped because the cached project graph was unavailable.

## Decisions

- Capacity scheduling. Options were a separate scheduler or a second shared gate with a reservation adapter. Chose the second gate because the existing implementation already supplies FIFO order, polling and deadlines. Capacity waiters cannot occupy memory FIFO space. The adapter is replaceable behind the spawner.
- Storage. Options were the async workspace state API or a host-local JSON document. Chose the document because construction can hydrate it before the existing synchronous status methods return. The store is replaceable behind the port. Terminal history follows the existing 20-ended-record registry retention. The active and terminal document limit is 256 total rows. Explicit history clear writes synchronously so an immediate restart cannot restore cleared rows.

## Unverified

Electron restart during a live Git checkout, Windows real-worktree state, and Sessions panel integration require integrated verification. The lifecycle contract reports unresolved attempts and blocks an implicit retry on the same branch. This batch provides no automated reconciliation command.

The lane exposed no host skill catalogue or loader for this backend task.

