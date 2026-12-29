# widget-feed-service

A synthetic service used as the local-repository fixture. It is not built, not
linted and not typechecked: the compiler and ESLint both ignore this corpus
tree (see `tsconfig.json` and `eslint.config.mjs` of this library).

## Layout

- `src/feed.service.ts` — the ranked-feed read path.
- `src/ingest.service.ts` — the write path and its idempotency rule.
- `docs/architecture.md` — the one design note the repository carries.

## Running

There is nothing to run. Ingestion reads the files; it never executes them.
