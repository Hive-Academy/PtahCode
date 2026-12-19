# PR 5 contracts and persistence

Implemented Provider wire contract, Secret slot and Workspace persistence. No changes to memory-curator or host handlers.

## Files

- `libs/backend/persistence-sqlite/src/index.ts`
- `libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0099_embedding_workspace.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
- `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts`
- `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts`
- `libs/backend/platform-core/src/index.ts`
- `libs/backend/platform-core/src/provider-key-slots.spec.ts`
- `libs/backend/platform-core/src/provider-key-slots.ts`
- `libs/shared/src/lib/types/rpc.types.ts`
- `libs/shared/src/lib/types/rpc/embedding-settings.contract.spec.ts`
- `libs/shared/src/lib/types/rpc/rpc-persistence.types.ts`

## Shared exports

The existing shared barrel exposes these declarations. The three new RPC registry entries map `embedder:settings`, `embedder:configure` and `embedder:key` to the corresponding Params and Result pairs below. The existing status and retry entries are unchanged.

```ts
export type EmbeddingProviderId = 'voyage' | 'cohere' | 'jina' | 'openai-compat';

interface EmbeddingDestinationWire {
  readonly endpoint: string;
  readonly model: string;
  readonly dimension: number;
}

/** Local defaults are host-owned. Compatible servers use the local reranker. */
export type EmbeddingConfigWire =
  | { readonly providerId: 'local' }
  | (EmbeddingDestinationWire & {
      readonly providerId: 'openai-compat';
      readonly rerankModel?: never;
    })
  | (EmbeddingDestinationWire & {
      readonly providerId: Exclude<EmbeddingProviderId, 'openai-compat'>;
      readonly rerankModel?: string;
    });

export type EmbedderSettingsParams = Record<string, never>;

export interface EmbedderSettingsResult {
  /** Host-issued opaque binding to the displayed workspace. */
  readonly workspaceRevision: string;
  readonly config: EmbeddingConfigWire;
  readonly revision: number;
  readonly consentRequired: boolean;
  readonly optedIn: boolean;
  readonly hasKey: boolean;
  readonly effectiveProvider: EmbeddingConfigWire['providerId'];
  readonly reasonCode?: NonNullable<ReembedProgressWire['reasonCode']> | 'consent-required' | 'missing-key' | 'invalid-response' | 'rate-limited' | 'timeout' | 'revision-conflict';
  readonly reembed?: ReembedProgressWire;
}

export interface EmbedderConfigureParams {
  readonly workspaceRevision: string;
  readonly expectedRevision: number;
  readonly config: EmbeddingConfigWire;
  readonly allowHosted: boolean;
}

/** A selection conflict returns the current snapshot with revision-conflict.
 * A stale workspace binding must be rejected before reading another root. */
export type EmbedderConfigureResult = EmbedderSettingsResult;

/** Write-only ingress to main. Never trace or persist the request payload. */
export type EmbedderKeyParams = {
  readonly workspaceRevision: string;
  readonly providerId: EmbeddingProviderId;
  readonly endpoint: string;
} & ({ readonly action: 'set'; readonly value: string } | { readonly action: 'delete'; readonly value?: never });

export interface EmbedderKeyResult {
  readonly hasKey: boolean;
}
```

## Platform-core exports

```ts
export function embeddingProviderKeySlot(providerId: string, endpointId?: string): string;
```

Added `NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES.embeddingProviderKey` with literal value `'embedding.'`. Pass the returned slot ID to AuthSecretsService. Fixed native destinations use `embedding.voyage`, `embedding.cohere` and `embedding.jina`. Compatible destinations use `embedding.openai-compat.<endpointId>`. Main must derive endpointId from the validated canonical endpoint including the path, using the same lowercase SHA-256 hex digest as Space.endpointId. Invalid provider or missing/malformed compatible digest throws a constant RangeError. No endpoint URL or secret is part of the error.

## Persistence-sqlite exports

```ts
export interface EmbeddingWorkspaceRow {
  readonly workspace_root: string;
  readonly provider_id: 'local' | 'openai-compat' | 'voyage' | 'cohere' | 'jina';
  readonly endpoint: string | null;
  readonly model_id: string | null;
  readonly dim: number | null;
  readonly rerank_model: string | null;
  readonly selection_revision: number;
  readonly consent_digest: string | null;
  readonly consent_at: number | null;
}

export function readEmbeddingWorkspace(db: SqliteDatabase, workspaceRoot: string): EmbeddingWorkspaceRow | null;
```

Migration 0099 exports `sql` and registers after 0098. Its relational table `embedding_workspace` has the columns above. The canonical workspace root is the primary key. Store positive safe integer revisions, paired nullable lowercase SHA-256 consent digest and integer timestamp, a nonempty canonical endpoint and model for providers, integer dim 32–4096 and optional native-only rerank model. Local rows clear all destination and consent fields. A missing row means local revision zero. Reads are parameterized and return host-private data.

## Decisions

- Preserve a local row on disable to keep selection revisions increasing. Deleting the row would let stale revision-zero saves succeed. Wave 2 owns compare-and-set, endpoint authorization and consent verification.
- A same-workspace selection conflict can return the current snapshot with `reasonCode: 'revision-conflict'`. Reject a stale workspace token before reading the new workspace. Only the set request has write-only ingress. Handlers must reject unknown fields, suppress payload tracing, and return only the declared response fields.
- Reuse PR 4 numeric namespace and generation names, width checks, memory triggers and bounded retirement. BYO code triggers use the registry namespace and delete by old.vector_id when a code_vector_keys row is removed. The ingestion layer must check the final eligible reference before deleting that key. Occurrence deletion alone cannot release a shared vector. Local code retains PR 4 cleanup. These choices can be revised in host code or schema maintenance. Persisted schema changes require a forward migration.

## Checks

All 96 tests passed in four focused suites with a disposable HOME.

```sh
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/embedding-settings.contract.spec.ts
npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/provider-key-slots.spec.ts
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts
```

- Shared passed 7 tests for registry membership, local and hosted configs, conflict fixtures and secret separation. Spec type checks also enforce bound writes and excluded fields.
- Platform-core passed 22 tests. The change classifier uses the same storage key on save, rotation and deletion. Tests exercise that key, ordinary SDK identities, invalid identities and destination isolation. Actual secure-store operations belong to the handler integration.
- Persistence passed 67 tests, including fresh and upgrade paths with and without vec, retained 0098 vectors, two connections, 768→1536→768, equal-width provider isolation, stale updates, restart, deletion, repair and width validation.
- `npx tsc --noEmit --project <project>/tsconfig.<kind>.json --pretty false` passed for lib and spec in libs/shared, libs/backend/platform-core and libs/backend/persistence-sqlite.
- `ptah_get_diagnostics` reported zero errors and warnings on the changed TypeScript files after retry. `npx eslint` on all twelve TypeScript files exited zero with three existing rpc.types.ts warnings for unused SkillSynthesisEnhanceNowParams and SkillSynthesisEnhanceNowResult and file length.
- Ran `npx prettier --write` on new files and selected changed files or ranges.

## Deviations and boundaries

The parent authorized the additional platform-core barrel export. PR 4 already supported per-namespace tables, so this change extends that implementation. No git writes, builds, Nx, live providers or writes to the real home store. The dependency graph remained in building status during impact checks. Focused source inspection and the checks above supplied verification.
