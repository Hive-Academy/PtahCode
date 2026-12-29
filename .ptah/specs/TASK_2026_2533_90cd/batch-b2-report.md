# PR3 B2 — TASK_2026_2533_90cd

## Changed files

- `scripts/refresh-capability-seed.mjs` validates pinned local snapshots and generates the asset with atomic replacement.
- `scripts/capability-seed/manifest.json` and `scripts/capability-seed/README.md` record the legacy inputs, local refresh procedure, and import template.
- `libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts` is the generated package. Its spec exercises the actual offline script.
- `libs/backend/lane-routing/src/lib/matrix/seed-layer.ts` and `model-registry.ts` project strength scores from reviewed aliases.
- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts` and its spec cover settings generations, read-back, v1 overrides, cache invalidation, and writes.
- `libs/backend/lane-routing/src/lib/matrix/local-derivation.ts` shares the projected prior with choice and dashboard smoothing.
- `libs/backend/lane-routing/src/lib/di/register.ts` wires the host workspace provider.
- `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts`, `libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts`, and `libs/backend/lane-routing/src/lib/scoring/lane-routing.metrics.spec.ts` use the new compiler.

## Decisions

- The worktree had no approved, licensed local board snapshot. The checked-in manifest uses the legacy fallback with the existing Terminal-Bench 4.1 attribution and `NOASSERTION`. It preserves 11 input labels, including seven strong (80), two good (65), and two weak (35), and preserves the true publication dates and 10 max / one high measurements. The old package's source row text and metric notes are absent. The v1 compatibility export is an empty seed document.
- A derived manifest pins one comparable local cohort and one task per board. Synthetic fixtures cover both directions, average ties, three independent boards across two tasks, opaque IDs, mirrors, empty input, and atomic refusal of a bad snapshot hash. The packaged refresh warning starts at day 150. Staleness continues to use the existing threshold of strictly over 180 days.
- The matrix validates the host registry once per routing configuration generation, with a matching event fallback for hosts without a write-time counter. Failed schema validation or conflicting enabled evidence retains the last accepted registry. A failed first read uses the packaged default. Generation warnings contain a fixed message, and the matrix's serialized v1 view contains derived cells only. A slow routing load from an older registry cannot replace the newer persisted view.
- The v1 override still uses its existing parser and retains the last valid override after an invalid edit. Enabled local sources fill its gaps, including effort-specific gaps when there is no override wildcard. Deleting the file restores the configured registry and weights. A known supported-effort catalog constrains nearest-effort fallback when supplied with a matrix load.

## Coverage

Counts are measured rows in the package. There are zero approved derived boards, one historical label source, 11 matched measurements, zero unmatched packaged rows, and one covered task kind out of six. Codex API uses the Codex family key. The additional projected implementation summaries cover 11 Codex native IDs and 8 Antigravity native IDs, including estimates. These add no measured rows or families.

| Family or provider group | Plan | Implement | Review | Research | Tests | Docs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Codex, including Codex API | 0 | 10 | 0 | 0 | 0 | 0 |
| Antigravity | 0 | 1 | 0 | 0 | 0 | 0 |
| Claude, including subagents and the Claude CLI provider alias | 0 | 0 | 0 | 0 | 0 | 0 |
| Copilot | 0 | 0 | 0 | 0 | 0 | 0 |
| Cursor | 0 | 0 | 0 | 0 | 0 | 0 |
| OpenCode | 0 | 0 | 0 | 0 | 0 | 0 |
| Pi | 0 | 0 | 0 | 0 | 0 | 0 |
| Grok | 0 | 0 | 0 | 0 | 0 | 0 |
| Kimi and Kimi Code | 0 | 0 | 0 | 0 | 0 | 0 |
| Ptah CLI provider keys, including OpenRouter and Z.AI, and custom providers | 0 | 0 | 0 | 0 | 0 | 0 |

Two of nine system family keys have measurements, or 2 of 54 system-family and task combinations. Additional provider keys all have the same zero coverage.

## B3 and B4 handoff

- B3 can use `ResolvedMatrixCell.strength` for allowlisted tags and confidence. It carries internal contributions for provenance. The decision payload should use only the allowlisted metadata. The effective prior score already includes uncertainty shrinkage.
- The matrix accepts `MatrixLoadInput.catalogLanes` for effort-aware projection and local smoothing. The existing gather path learns the supported-effort catalog after starting the matrix load. B3 should coordinate how to supply those late catalog results when it wires catalog-aware choice scoring. Pair and model summaries remain distinct.
- Both `load()` and `readMergedView()` return the accepted `benchmarkSources` and `unmatchedBySource`. B3 owns forwarding them through RPC and validation on writes. B4 owns the controls, import flow, and visual verification.
- When adding the first approved snapshot, record the offline acquisition procedure and update the fixture assumptions for its actual task and family coverage.

## Checks

Two consecutive refreshes from the checked-in manifest exited 0 and both produced SHA-256 `ff2ea95f00dbbef0a4de41d983e86f75237908265b77d9eee7b7826c47f4743a`. The asset spec also compared the complete bytes of two independent outputs against the checked-in asset.

```sh
node scripts/refresh-capability-seed.mjs && \
  sha256sum libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts && \
  node scripts/refresh-capability-seed.mjs && \
  sha256sum libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts
```

Focused Jest exited 0 with 217 tests in 10 suites.

```sh
npm_config_offline=true npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts \
  libs/backend/lane-routing/src/lib/di/register.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts \
  libs/backend/lane-routing/src/lib/scoring/lane-routing.metrics.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/model-registry.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/strength-profile.spec.ts
```

The lane-routing library type check exited 0.

```sh
npm_config_offline=true npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

Focused ESLint exited 0 with no errors or warnings.

```sh
npm_config_offline=true npx eslint \
  libs/backend/lane-routing/src/lib/di/register.ts \
  libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts \
  libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/local-derivation.ts \
  libs/backend/lane-routing/src/lib/matrix/model-registry.ts \
  libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/seed-layer.ts \
  libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts \
  libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts \
  libs/backend/lane-routing/src/lib/scoring/lane-routing.metrics.spec.ts \
  scripts/refresh-capability-seed.mjs
```

`ptah_get_diagnostics` on the 11 changed TypeScript files reported zero errors and warnings. `ptah_get_dependents` indexed the matrix store in a partial workspace graph. Targeted `ptah_grep` checked the routing callers and settings providers. `ptah_inspect` confirmed the branch and the B2 write set. All verification ran offline.
