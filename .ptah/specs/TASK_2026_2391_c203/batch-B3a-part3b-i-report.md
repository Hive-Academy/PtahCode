# Batch B3a part 3b (i): search worker partition field (S4)

Scope: item 3 of the part-3b handoff only. Graph and vector specs belong to a sibling developer,
who also owns the handoff record status (left `pending`, untouched).

## Files (libs/backend/memory-curator/src/lib)

- MODIFIED `search-worker.port.ts`: `ISqliteSearchWorker` memory reads take a trailing optional partition.
- MODIFIED `search-worker.protocol.ts`: adds `memoryPartitionSchema`. Adds an optional `partition` to the `memory`, `list`, `graph` and `chunks` queries.
- MODIFIED `search-worker.client.ts`: adds the `partitionField()` helper. The client sends the key only when a partition is given.
- MODIFIED `search-worker.client.spec.ts`: adds the `SearchWorkerClient memory partition` describe block.

## New signatures (port and client)

```ts
graphMemories(params: ResolvedMemoryGraphParams, deadlineMs?: number, partition?: MemoryPartition): Promise<MemoryGraphResult | null>;
searchMemory(query: string, topK: number, workspaceRoot?: string | null, deadlineMs?: number, partition?: MemoryPartition): Promise<MemorySearchResponse>;
listMemories(workspaceRoot: string, limit: number, partition?: MemoryPartition): Promise<MemoryListPage>;
getChunks(memoryId: string, partition?: MemoryPartition): Promise<readonly MemoryChunk[]>;
```

`MemoryPartition` is imported as a type from `@ptah-extension/memory-contracts`. The new parameter is trailing and optional, so existing call sites compile unchanged.

## Protocol

```ts
export const memoryPartitionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unowned'), root: z.string().nullable().optional() }).strict(),
  z.object({ kind: z.literal('owned'), ownerBotId: z.string().min(1), root: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('workspace'), root: z.string().min(1) }).strict(),
]);
```

- The `memory`, `list`, `graph` and `chunks` query objects each get `partition: memoryPartitionSchema.optional()`.
- A compile-time guard (`partitionWireCheck`) checks that every `MemoryPartition` can be assigned to `z.input<typeof memoryPartitionSchema>`.
- The parsed output types the unowned `root` as an optional key (`root?: string | null`). `MemoryPartition` instead declares a required key that may be `undefined`. So when B3b uses the parsed value on the worker side, it should normalise unowned to `{ kind, root: p.root }` before passing it as a `MemoryPartition`.

## Tests added (14)

- `it.each` over 4 partitions: unowned `/ws`, unowned `null`, owned, workspace. Each case sends memory, list, graph and chunks queries with the partition and checks that every sent query has `partition` equal to the input. It also checks that `searchWorkerQuerySchema.parse` keeps the partition unchanged.
- "omits the partition key when none is given": `'partition' in query === false` for all 4 queries, and each query still parses.
- `it.each` over 8 invalid partitions: an unknown kind, an empty ownerBotId, an empty owned root, a missing ownerBotId, an empty workspace root, a null workspace root, a numeric root, and an extra key on unowned. Both `memoryPartitionSchema` and a `chunks` query that carries the value reject each one.
- "accepts an unowned partition without a root".

## Checks (worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/search-worker.client.spec.ts`: 1 suite passed, 53/53 tests passed.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: 3 errors, all `memory.store.ts(303/329): Property 'writeCounts' does not exist`. They come from the concurrent store edit, not from these files. None of the errors are in `search-worker*`.
- `npx eslint <4 files>`: exit 0. All 4 files were also formatted with Prettier.

## Call sites for the store/search developers (no changes made)

- `memory.store.ts`: `graphMemories`, `listMemories` and `getChunks` (handoff lines about 179, 210, 216).
- `memory-search.service.ts`: `searchMemory` (about line 344, B3b).
- `search-worker-runtime.ts` ignores `partition` until B3b.

## Decisions

- The unowned `root` is `nullable().optional()` on the wire. This matches `string | null | undefined`. Options were a required nullable key or a transform. Optional keeps legacy semantics and keeps the client spread simple. This is reversible.
