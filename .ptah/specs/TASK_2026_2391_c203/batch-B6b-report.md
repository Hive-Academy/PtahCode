# Batch B6b report: unowned-only corpus

Implemented by a subagent that stopped at a budget handoff before verification. The coordinator
ran the checks.

## Changes (`libs/backend/memory-curator/src/lib/knowledge-agents/`)

- `corpus-suggestion.service.ts`: both suggestion queries (concept clusters and type fill) add a
  fixed `AND m.owner_bot_id IS NULL`.
- `corpus.store.ts`: the priming join `getCorpusMemoriesForPriming` adds
  `AND m.owner_bot_id IS NULL`, with a matching doc comment.
- `knowledge-agent.service.ts`: comment only. Corpus building calls `searchIndex` without a
  partition, which already reads only unowned memories.
- No revision bump. Corpus operations write only `corpora` and `corpus_memories`, never
  `memories`, so `markPartitionsChanged` has nothing to mark.

## Specs (real SQLite, migration 0088, owned rows seeded next to unowned)

- `corpus.store.spec.ts` (+2): priming returns only unowned members, even when an owned id is a
  listed member; owned rows are byte-identical after every corpus operation, including delete.
- `corpus-suggestion.service.spec.ts` (+4): a concept used only by owned rows is never suggested;
  owned rows don't push an unowned cluster over the threshold or change its members or concepts;
  owned rows never create or enlarge a type suggestion; owned rows are byte-identical after
  suggesting.
- `knowledge-agent.service.spec.ts` (+3): building by filter and by text stores only unowned
  members; rebuild and delete never add or change owned rows.

## Results

- jest (3 specs, `--runInBand`): 48/48 passed.
- eslint (6 files): 0 errors, 2 warnings.
- tsc: covered by the batch `-t lint,typecheck` verify run.

## Deviations

None.
