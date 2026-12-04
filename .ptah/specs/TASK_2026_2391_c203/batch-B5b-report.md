## Collector

**Files**

- MODIFIED `libs/backend/memory-curator/src/lib/curator-llm/merge-candidate-collector.ts`:
  `collect(drafts, workspaceRoot, signal?, access?: AdmittedBotAccess)`. With `access`:
  tier 1 calls `findMergeCandidates([...subjects], scope, undefined, undefined, access.partition)`
  (store defaults 5/50 kept), and tier 2 calls
  `searchRich(query, TIER2_PER_DRAFT_LIMIT, scope, undefined, access.partition, botCacheKeyPrincipal(access))`.
  Without `access`, both calls use the same arguments as before (`(subjects, scope)` and
  `(query, 5, scope)`). The header doc now describes the partition rule.
- MODIFIED `libs/backend/memory-curator/src/lib/curator-llm/merge-candidate-collector.spec.ts`:
  adds a `bot access partition` block with a partition-aware fake store and search. The rows are
  owner A, owner B and unowned, at one root. The cases are:
  - An owned bot A gets only A's rows (no B rows, no unowned rows). The exact partition and
    principal arguments are asserted.
  - A workspace bot C gets only the unowned rows of its root, under principal `['bot','bot-c']`.
  - The ordinary path gets the unowned rows, and its calls have exactly `(['alpha'], '/ws')` and
    `('alpha x', 5, '/ws')`.

**Decisions**

- Tier 1 passes `undefined` for the two limits rather than the literals 5 and 50, so the store
  stays the single owner of those defaults. Reversible.

**Verification** (from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/curator-llm/merge-candidate-collector.spec.ts`:
  1 suite, 25/25 passed (`.ptah/tmp/b5b2-jest.log`).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0, 0 errors
  (`.ptah/tmp/b5b2-tsc.log`). `tsconfig.spec.json`: exit 0, 0 errors (`.ptah/tmp/b5b2-tsc-spec.log`).
- `npx eslint` on both files: exit 0, no findings (`.ptah/tmp/b5b2-eslint.log`).

**Out-of-scope observation**

- `MemorySearchService.searchRich` (memory-search.service.ts:378) forwards `partition` to
  `searchWorker.searchMemory` but not `principal`. On the worker path, the bot's cache-key
  principal is therefore not passed on. Partition filtering still applies. This needs a check by
  the owner of the search file.

## Service (memory-curator.service.ts + spec) — B5b successor

### CurateInput shape
`CurateInput` gained a trailing optional `access?: AdmittedBotAccess` (from `@ptah-extension/memory-contracts`). All other fields are unchanged.

### What B5c trigger/boot callers must pass
- Pass `{ ...existingInput, access }`, where `access` is the object from the resolver's `{ kind: 'bot', access }`. Pass that same object. Never rebuild it, because `assertAdmitted` checks identity.
- `workspaceRoot` may be omitted, `null`, or equal to `access.partition.root`. Any other root rejects with `MemoryOwnershipError('ROOT_RULE_VIOLATION')` before queueing or any provider call. A missing or null root is replaced with the partition root.
- A non-admitted access rejects with `OWNER_CONTEXT_MISSING`.
- If the owner is deleted mid-pass, `curate` rejects with `MemoryOwnershipError('OWNER_NOT_LIVE')`. Rows committed earlier in the pass stay; nothing commits after the refusal. Callers must treat any `MemoryOwnershipError` rejection as a deferral: do not call `markProcessed`, and the boot callback returns `'failed'`.

### Behaviour
- Coalescing key: a bot pass gets the prefix `bot:<principal>:<kind>:<owner>|` before `<root>::<sid>`. The ordinary key is unchanged, and `rekeySession` still splits on the last `::`. A bot pass and an ordinary pass of the same session never coalesce. Two bot passes with the same principal and partition do coalesce.
- The access is passed only when present, via `...accessArg`. With access: `collect(drafts, root, signal, access)`, `getMergeTarget(id, root, access.partition)`, `appendChunks(id, chunks, opts, access)` and `insertMemoryWithChunks(insert, chunks, access)`. Ordinary calls keep their previous arity, and a spec asserts it.
- The per-record catch rethrows `MemoryOwnershipError`. Other errors are still counted in `skipped++`.

### Decisions
- An `owned` pass skips `triggerCorpusAutoRebuild`. Corpora contain unowned rows only (B6), so the rebuild would have nothing to pick up. A `workspace` pass still rebuilds. Reversible.
- A `null` workspaceRoot with access counts as "no root named" and is normalised to the partition root, not rejected. Reversible.

### Spec cases added (new describe "bot access passthrough (bots phase 2a, B5b)")
The collector is mocked through `jest.spyOn(MergeCandidateCollector.prototype, 'collect')`. Cases against a real fixture store:
- owned insert lands at owner A / W1, and the same access object reaches `collect`
- a pass with no root takes the partition root
- merge into the owned row appends; a forced unowned candidate of the same subject is refused as `ineligible`
- workspace bot C writes an unowned W1 row
- a tombstone during resolve gives `OWNER_NOT_LIVE` and no new rows

Cases on the entry checks and a mock store:
- root mismatch gives `ROOT_RULE_VIOLATION` with no extract call
- a forged access gives `OWNER_CONTEXT_MISSING`
- ordinary call arity is unchanged
- trailing args on a bot pass are the same partition and access objects
- bot and ordinary passes do not coalesce; bot and bot do

### Results (worktree root)
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-curator.service.spec.ts`: 86 passed, 86 total.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0.
- `npx eslint <service.ts> <service.spec.ts>`: 0 errors and 1 warning. The warning is `max-lines` on memory-curator.service.ts (739 against a limit of 700). The HEAD version lints clean, so this change introduced it.

### Open
- **max-lines warning (introduced here).** Fix: move `botKeyPrefix` and `bindToPartition` (about 25 lines) plus the access doc into a small sibling module, for example `curator-bot-access.ts`. That alone may not reach 700, so it may also need an extraction from the existing pass logic. Both are outside this two-file scope and need a coordinator decision.
- **PreCompact path.** The PreCompact path in `start()` still curates without the owner resolver. It is assigned to a later batch.
