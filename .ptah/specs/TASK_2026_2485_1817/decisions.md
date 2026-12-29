# Decisions - TASK_2026_2485_1817

Each decision lists what was chosen, the options weighed, the evidence, and
whether it is cheap to reverse.

## 1. Record the table in the existing `checks` job, before the eager-closure gate

- **Decision**: one step in the `checks` job, guarded by the same
  `hashFiles` condition as the eager-closure gate, placed immediately before
  that gate.
- **Options**: a separate job (needs the stats file via an artifact upload and
  download, or a second full build); the same job after the gate.
- **Evidence**: the webview build output exists only inside `checks`
  (`.github/workflows/ci.yml`, `nx affected -t build`), and the issue asks for a
  minimal CI change. Before the gate, a failing eager-closure gate still leaves
  the size table in the summary.
- **Reversible**: yes - moving the step is a two-line CI edit.

## 2. Gzip is computed from the emitted text assets, not read from the stats

- **Decision**: raw bytes come from `outputs[file].bytes`; gzip is
  `zlib.gzipSync(..., { level: 9 })` over the emitted file in `browser/`, and
  only for text extensions. A missing or already-compressed file shows `-`.
- **Options**: raw size only; a heuristic estimate (e.g. raw / 3).
- **Evidence**: the metafile carries only `bytes`, `inputs` and `imports`
  (`scripts/eager-closure-gate.js`, `scripts/electron-only-chunks.js`), so no
  compressed size is available in the stats. A real measurement is exact and
  deterministic; an estimate would be a made-up number in a record. Gzipping a
  `.woff2` or image would report a fake saving, hence the text-extension
  filter.
- **Reversible**: yes - drop the column or the filter without touching callers.

## 3. Record only; no size gate or threshold

- **Decision**: the script never fails the caller. A missing or malformed stats
  file, bad arguments or an unwritable summary file print a warning and the
  exit code stays 0; the CI step also has `continue-on-error: true` and
  `|| true`, so it can neither fail the job nor skip the eager-closure gate
  that follows it. No budget is added to CI.
- **Options**: fail the build on a threshold; compare against the base branch.
- **Evidence**: issue #1817 asks to record, not to gate, and the Angular
  budgets in `apps/ptah-extension-webview/project.json:63-74` (`initial` warns
  at 2.5 MB, fails at 4.1 MB) are already the enforced limit. A natural
  follow-up is a base-branch comparison once the stats file is kept as an
  artifact.
- **Reversible**: yes - a threshold can be added later behind a flag.

## 4. `.cjs` pure module + CLI, `scripts/*.spec.ts` for the test

- **Decision**: `scripts/bundle-size-table.cjs` exports pure functions and runs
  as a CLI (`require.main === module`); the spec is
  `scripts/bundle-size-table.spec.ts` under the existing scripts Jest config.
- **Options**: a `.ts` script run through `ts-node`; a `.mjs` script with a
  `node --test` spec.
- **Evidence**: `scripts/jest.config.ts` matches only `**/*.spec.ts`, and the
  `checks` job already runs `npm run test:scripts`, so the test needs no CI
  change. The local Node is 22 while CI pins 24, so plain CommonJS runs
  everywhere without a type-stripping flag. This mirrors
  `scripts/perf/streaming-load-metrics-lib.cjs` + `streaming-load-metrics.spec.ts`.
- **Reversible**: yes - the module is plain functions with no consumers beyond
  the spec and the CLI.

## 5. Table content: exact bytes and human sizes, source maps excluded

- **Decision**: columns `Chunk | Bytes | Raw | Gzip`; the Markdown summary adds
  exact totals. `*.map` outputs are excluded.
- **Options**: human sizes only; every output including maps.
- **Evidence**: human sizes round at one decimal, too coarse to compare a
  changed chunk, while the stats file is not kept as an artifact. Source maps
  double the raw total and are not shipped.
- **Reversible**: yes - a column or filter is one line.
