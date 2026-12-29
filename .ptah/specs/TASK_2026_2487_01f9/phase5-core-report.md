# PR 5 backend core

## Outcome

Implemented workspace consent, provider routing, memory and code catch-up, search fallback and settings RPC. Local remains the default. The renderer can supply a key to the dedicated set operation and receives only key presence. Provider calls resolve credentials through the host AuthSecretsService. The worker receives route metadata and inference results. Hosted consent covers the normalized endpoint, provider, embedding and reranking models, width, workspace root and revision. Loopback settings expose the normalized endpoint.

## Decisions

- Reused the phase 4 registry and leases for both kinds. Readiness belongs to a workspace and generation even when code vectors are shared. A matching namespace alone does not establish coverage. This query guard can be adjusted independently of the schema.
- Kept the host's existing local singleton. The host gate finds its router through a weak association with that instance, avoiding a second instance or changes to Electron construction. Minimal hosts without the worker factory and secrets keep local inference. A future change to host construction could pass the router directly.
- Reserved 1,200 ms from the original absolute search deadline for local inference and final lookup, including the existing 200 ms lookup margin. A short budget skips hosted inference. These margins can be tuned without changing the RPC contract.
- Conflicting roots use local inference and a separate cache key. The admitted partition still controls row access. Reranking verifies every candidate's persisted text and partition before hosted dispatch.
- Local indexing has priority. Scoped background work uses bounded pages, validates source ownership before dispatch and publish, and resumes from persisted jobs. Transient failures back off in memory. Credential failures and repeated failures pause until a settings change, explicit retry or restart. A revoked root's cleanup retains code keys still needed by an authorized root.

## Files

Under `libs/backend/memory-curator/src/`

- `index.ts`
- `lib/code-symbol.store.ts`
- `lib/di/register.spec.ts`
- `lib/di/register.ts`
- `lib/di/tokens.ts`
- `lib/memory-rerank.ts`
- `lib/memory-search.service.ts`
- `lib/memory.store.ts`
- `lib/providers/embedding-http.ts`
- `lib/providers/embedding-provider-router.spec.ts`
- `lib/providers/embedding-provider-router.ts`
- `lib/providers/provider-response.ts`
- `lib/providers/workspace-embedding-settings.spec.ts`
- `lib/providers/workspace-embedding-settings.ts`
- `lib/providers/workspace-indexing.spec.ts`
- `lib/providers/workspace-vector-targets.ts`
- `lib/reembed-coordinator.ts`
- `lib/search-worker-host-calls.spec.ts`
- `lib/search-worker-host-calls.ts`
- `lib/search-worker-host-embedder.ts`
- `lib/search-worker-runtime.ts`
- `lib/search-worker.client.spec.ts`
- `lib/search-worker.client.ts`
- `lib/search-worker.port.ts`
- `lib/search-worker.protocol.ts`

Under `libs/backend/rpc-handlers/src/`

- `lib/handlers/embedder-rpc.handlers.spec.ts`
- `lib/handlers/embedder-rpc.handlers.ts`
- `lib/handlers/embedding-settings.handlers.spec.ts`
- `lib/handlers/embedding-settings.handlers.ts`

## Deviations and limits

- Extended the internal worker protocol, runtime, bridge, client and port. The phase 4 bridge assumed the local width and needed to carry the actual fallback route and degraded ranking flag. Symbol requests also needed to preserve caller deadlines through the worker.
- Added an optional dispatch check to the existing HTTP adapter after asynchronous credential resolution and DNS pinning. Changed response field access to bracket notation for the RPC project's strict index-signature settings.
- Added the coordinator and search regression cases in the focused workspace-indexing, provider-router and worker suites. No new schema, frontend or Electron entry-point edits.
- Tests use SQLite fixtures and fake provider transports. Live accounts, a packaged Electron session and the concurrent frontend work were outside this verification. No builds, Nx, verify wrappers or git operations were run.

## Checks

- Focused Jest with `--runInBand --coverage=false --runTestsByPath` passed 493 tests in 20 memory-curator suites and 11 tests in two RPC suites. Provider and indexing fixtures cover explicit consent, copied settings, loopback display, two endpoints, conflicting roots, mixed reranking candidates, key lookup, worker replies, same-width isolation, timeout and API fallback, in-flight revocation, restart, catch-up and shared-key cleanup.
- Memory-curator suites were `providers/workspace-embedding-settings.spec.ts`, `providers/embedding-provider-router.spec.ts`, `providers/workspace-indexing.spec.ts`, `di/register.spec.ts`, `reembed-coordinator.spec.ts`, `memory.store.spec.ts`, `code-symbol.store.spec.ts`, `memory-search.budget.spec.ts`, `memory-search.service.spec.ts`, `memory-rerank.spec.ts`, `search-worker-host-calls.spec.ts`, `search-worker-runtime.spec.ts`, `providers/embedding-http.spec.ts`, `providers/openai-compatible.spec.ts`, `providers/voyage.spec.ts`, `providers/cohere.spec.ts`, `providers/jina.spec.ts`, `search-worker.client.spec.ts`, `search-worker-host-embedder.spec.ts`, `providers/embedding-endpoint.spec.ts`.
- RPC suites were `embedder-rpc.handlers.spec.ts` and `embedding-settings.handlers.spec.ts`.
- `npx ts-node --transpile-only tools/di-lint/check-injects.ts` passed. All 2,430 injection sites resolved across 1,139 tokens.
- `npx eslint` on the 29 touched TypeScript files returned zero errors. Four max-lines warnings remain in code-symbol.store.ts, memory-search.service.ts, memory.store.ts and reembed-coordinator.ts.
- Ran `npx prettier --write` on changed files.
- Focused `npx tsc --noEmit` passed for `tsconfig.lib.json` and `tsconfig.spec.json` in both memory-curator and rpc-handlers. The final memory library and spec checks ran separately after the last edits.
- `ptah_get_diagnostics` on the 29 files timed out and its retry reported a 1,024 MB memory limit. The independent TypeScript checks above provide the type-check evidence.
- `npx prettier --check` passed for all 29 TypeScript files and this report.
