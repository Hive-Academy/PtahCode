# PR 4 progress handoff

Implemented Progress state, Progress RPC and Memory progress UI. Host startup, host push projections and the coordinator are separate units. The optional capability is exported from the status service file. No barrel or registration edits.

## Files changed

- `libs/backend/memory-curator/src/lib/embedder/embedder-status.service.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.spec.ts`
- `libs/frontend/chat/src/lib/settings/advanced-settings.component.ts`
- `libs/shared/src/lib/types/rpc/rpc-persistence.types.ts`
- `libs/frontend/chat/src/lib/settings/memory-index-status.service.ts`
- `libs/frontend/chat/src/lib/settings/memory-index-status.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/memory-index-progress.component.ts`
- `libs/frontend/chat/src/lib/settings/memory-index-progress.component.spec.ts`

## Exported signatures

Shared exports, with the stage and reason unions expanded.

```ts
export interface ReembedProgressWire {
  readonly jobId: string;
  readonly generation: number;
  readonly sequence: number;
  readonly stage: 'preparing' | 'downloading' | 'hashing' | 'embedding' | 'waiting' | 'failed' | 'ready';
  readonly memory: Readonly<{ done: number; total: number }>;
  readonly code: Readonly<{ done: number; total: number }>;
  readonly reasonCode?: 'busy' | 'low-disk' | 'checkpoint-pressure' | 'offline' | 'unavailable' | 'failed';
}

export interface EmbedderStatusWire {
  readonly ready: boolean;
  readonly downloading: boolean;
  readonly progress?: number;
  readonly downloadTarget?: 'embedder' | 'reranker';
  readonly reembed?: ReembedProgressWire;
  readonly error?: { readonly code?: string; readonly message: string };
}
export function projectEmbedderStatus(snapshot: EmbedderStatusWire): EmbedderStatusWire;
```

Memory curator public surface in `embedder-status.service.ts`. Disposable comes from the worker client.

```ts
export interface EmbedderStatusError {
  readonly message: string;
  readonly code?: string;
}
export type EmbedderStatusSnapshot = EmbedderStatusWire;
export interface ReembedProgressSource {
  snapshot(): ReembedProgressWire | undefined;
  on(event: 'change', listener: (snapshot: ReembedProgressWire) => void): Disposable;
  retry(): Promise<void>;
}
export interface EmbedderStatusChangeListener {
  (snapshot: EmbedderStatusSnapshot): void;
}
export class EmbedderStatusService {
  constructor(logger: Logger, embedder: IEmbedder, curator: MemoryCuratorService, coordinator?: ReembedProgressSource);
  dispose(): void;
  retry(): Promise<void>;
  getStatus(): EmbedderStatusSnapshot;
  on(event: 'change', listener: EmbedderStatusChangeListener): Disposable;
  ensureReady(): Promise<void>;
  recordError(error: EmbedderStatusError): void;
}
```

RPC and renderer public surfaces. The existing AdvancedSettingsComponent API is unchanged.

```ts
export class EmbedderRpcHandlers {
  static readonly METHODS: readonly ['embedder:status', 'embedder:retry'];
  constructor(logger: Logger, rpcHandler: RpcHandler, embedderStatus: EmbedderStatusService);
  register(): void;
}
export class MemoryIndexStatusService {
  constructor();
  readonly status: Signal<EmbedderStatusWire | null>;
  readonly retrying: WritableSignal<boolean>;
  readonly retryFailed: WritableSignal<boolean>;
  retry(): Promise<void>;
}
export class MemoryIndexProgressComponent {}
```

## Decisions

- The coordinator registration unit should use `Symbol.for('PtahReembedCoordinator')` for the optional fourth argument. This follows existing token conventions without editing the DI files. The registration unit can centralize the token later. The coordinator should synchronously publish the resumed state before retry resolves.
- Use an opaque job ID of 1 to 128 ASCII letters, digits, underscores or hyphens. Advance sequence within a generation and generation after ready. The two counters count chunks and distinct code content. The coordinator owns enumeration and reuse. A zero total is unknown until ready.
- Both host push bridges can call `projectEmbedderStatus(snapshot)` from shared to match RPC. Stage transitions are immediate. Intermediate notifications share a 250 ms timer. Disposal releases both subscriptions and the timer.
- The Electron-only RPC is consumed inside the deferred memory-upkeep row. The component-scoped service observes the existing eager VecEmbedderRecoveryService signal before hydration. Angular releases the effect on destruction. Separate RPC pulls allow a newer push to win without overwriting the global signal. The only active fallback described here is keyword search during the local rebuild. Hosted provider details belong to PR 5.

## Verification

- Passed 8 tests with `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/embedder-rpc.handlers.spec.ts`.
- Passed `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`.
- Passed 10 tests with `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/memory-index-progress.component.spec.ts libs/frontend/chat/src/lib/settings/memory-index-status.service.spec.ts` after adding a late hydration regression test.
- Passed 26 tests with `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/advanced-settings.component.spec.ts`.
- Passed `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`.
- Passed `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`.
- Ptah diagnostics exceeded the 1024 MB limit for the combined check and for RPC even when narrowed to the handler. The focused RPC Jest and TypeScript checks above passed. Narrow diagnostics were clean for shared and both memory-curator files. No findings in the five requested chat files. Ptah reported 395 errors in other chat files.

## Deviations and remaining verification

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts` — not run, coordinator runs it.
- `npx eslint <changed files>` — not run, coordinator runs it.
- The parent reserved these checks while another lane edits memory-curator. No builds, Nx, verification wrappers or git commands. Electron screenshots in both themes and host integration remain with the coordinator. Component tests rendered the panel in Jest.
