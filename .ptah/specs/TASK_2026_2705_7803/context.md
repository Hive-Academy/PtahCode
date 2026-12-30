# Shorten the CI jobs of a pull request

Make pull-request CI finish sooner without checking less. Branch `ci/faster-jobs`,
stacked on `ci/test-cache-and-cache-producers`.

## Scope

1. Split `typecheck` into two balanced matrix shards.
2. Refresh the shard weights from two full runs (52784053145, 52784810121).
3. Skip the Linux platform binary install when the modules exist.
4. Skip the `better-sqlite3` rebuild in the git job when the binary loads.
5. Jest transform cache: measure first.

## Decisions

- The git job and the Electron perf job probe only the unrs binding. The lockfile
  holds no `rollup` package, so the composite action probe would never pass there.
  The composite actions stay as they are: a change there changes their cache keys.
- No cache for the `better-sqlite3` binary: version 13 loads a shipped Node-API
  prebuild, so a load probe replaces the rebuild.
- Typecheck weights live in `.github/ci/test-weights.json` under `typecheck`.
- No typecheck restore key without the shard number: it would take the other
  shard's entry of the same pull request before the entry of main.
- Jest transform cache: left out. 186 MB and 235 MB (36 MB and 54 MB as
  zstd) for `chat` and `rpc-handlers`, 793 of 4841 spec files. A full set is
  about 0.3-0.55 GB per push to main, and the repository already held 11.5 GB of
  caches against the 10 GB limit.
