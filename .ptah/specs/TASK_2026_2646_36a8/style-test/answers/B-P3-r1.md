**Don't merge yet.** Fix the locale cache bug first, then get CI green.

Risks:
- `error` `search-index.ts:118`: the cache key ignores locale, so results in two languages can mix. This is a correctness bug and blocks merge.
- `warn` `index-worker.ts:40`: the retry loop has no upper bound. It can spin forever on a persistent failure.
- CI: 6 of 9 passed, 1 failed (`e2e-shard-2`), 2 still running. The failure is unexplained, and the two running checks could still fail.

Also: the new spec covers the tokenizer, but the worker has no test.

Decision needed:
1. **Request changes (recommended).** Add locale to the cache key, bound the retry loop, add a worker test, and find out why `e2e-shard-2` failed. Re-review after CI finishes.
2. Merge after the locale fix and a green CI run, and file the retry bound and worker test as follow-up issues. This is faster, but it ships an unbounded retry loop and an untested worker.