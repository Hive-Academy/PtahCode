# Plan part DF - TASK_2026_2354_d7a8 (seed data, scoring harness, risks)

Scope: workstream D (R13-R17, AC5, AC6), workstream F (R21-R24, AC8, AC9), the `## Scoring` rows
that D owns, the harness shape for all rows, risks for the whole task. Evidence reuses
`implementation-plan.md` (evidence table) plus the citations below. Paths are relative to the
worktree `D:/projects/PtahCode/.claude-worktrees/auto-lane-routing`; `LR` = `libs/backend/lane-routing/src/lib`.

## Seed data design

Verified today:
- Row schema `SeedSourceRowSchema` (sourceId, licenseId, fetchedAt, sourceRow, benchmarkModel,
  benchmarkEffort, taskKind, asOf, note, sourceRef, value label|score), strict: `LR/matrix/seed-source.ts:19-41`.
- Alias schema `SeedAliasSchema` (sourceId, benchmarkModel, benchmarkEffort, targets 1..16 of
  {family, model, effort?}), strict: `seed-source.ts:45-64`.
- `compileSeed` is pure, exact key `[sourceId, benchmarkModel, benchmarkEffort]`, counts
  `noAlias`, `duplicate`, `invalid`; an invalid alias is skipped silently: `seed-source.ts:127-190` (135).
- Staleness: `isStale` = `now - asOf > STALENESS_AGE_MS` (180 days): `seed-source.ts:84-87`,
  `LR/routing-constants.ts:225-226`.
- Compiled seed today = one stale, unmatched GLM-5 row + one alias: `LR/matrix/seed-matrix.ts:42-64`, `seed-aliases.ts:6-13`.
- `buildSeedMatrix(nowMs)` has three production callers: store `load` and `readMergedView`
  (`capability-matrix.store.ts:215,235`), `deriveChoiceEvidence` default (`choice-evidence.ts:275`,
  already takes `seedProfiles?` at 228-232), `deriveLocalMatrix` (`local-derivation.ts:261`, no seed parameter at 76-79).
- User overlay `capability-matrix.json` is read at most once per `load`, keeps `lastValidUser` on a bad
  edit and reports `matrix-invalid:` reasons capped at 20: `capability-matrix.store.ts:47-53,55,70,262-323`.
- The matrix RPC reads `readMergedView()` per call: `libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.ts:87`.
- Store is built in `LR/di/register.ts:128-143`; `registerLaneRoutingServices(container, logger)` is
  asserted verbatim by `apps/ptah-electron/src/di/container.smoke.spec.ts:821,892` and called by
  `libs/backend/cli-engine/src/lib/container.ts:887`.
- No lib imports a `.json` module and `tsconfig.lib.json` has no `resolveJsonModule`; spec fixtures are read
  with `join(__dirname, '__fixtures__', ...)` (`LR/pipeline/route-off-golden.spec.ts:548`); `*.test-support.ts`
  is excluded from the lib build (`libs/backend/lane-routing/tsconfig.lib.json:19-24`).

**Document format (`schemaVersion: 1`).** One JSON document, identical for the packaged asset and the user file:
`{ "schemaVersion": 1, "generatedAt": "YYYY-MM-DD", "rows": SeedSourceRow[], "aliases": SeedAlias[], "gaps": SeedGap[] }`.
- `rows` keep `SeedSourceRowSchema` unchanged (it already carries source reference, exact source-row label,
  fetch date, publication date `asOf`, license id).
- `aliases` gain one required field `evidenceRef: NonBlank(500)`: the public page that states that the target model id
  is the benchmark model (R15). Cross-row rules added in the document parser: `fetchedAt >= asOf`; `licenseId`
  is a declared SPDX-style id or exactly `NOASSERTION`; two rows with the same `[sourceRef, sourceRow]` and different
  `taskKind` are both rejected (`copied-task-kind`, the R16 guard against carrying an `implement` value).
- `gaps` (informational, no ranking effect): `{ family, models: string[], reason, checkedSources: string[] }`.
- An unknown `schemaVersion` makes the whole document invalid.

**Layers and precedence (R13).** Seed = first valid of: user seed `{ptahHomeDir}/routing/capability-seed.json`
→ packaged asset → compiled fallback. The user overlay `capability-matrix.json` stays a separate layer above the seed;
`indexMatrix([user, local, seed])` order and outcome blending are unchanged (`capability-matrix.store.ts:236-240`).
- Packaged asset: `LR/matrix/seed/capability-seed.asset.ts`, a data-only module exporting `CAPABILITY_SEED_ASSET: unknown`
  holding the JSON literal. It is bundled into Electron and `cli-engine` alike, so it is machine independent and needs
  no `resolveJsonModule`, no asset copy rule and no host path injection (see Decisions D1).
- Compiled fallback: the empty valid document `{schemaVersion:1, rows:[], aliases:[], gaps:[]}`, i.e. neutral scores.
  `SEED_SOURCE_ROWS` / `seed-aliases.ts` are removed (replace, not accumulate); the GLM-5 row moves into the asset only
  if lane-3 re-verifies it.
- New `SeedSourceLayer` (in `LR/matrix/seed-document.ts`): `readSeed(nowMs) -> { matrix, origin: 'user'|'packaged'|'fallback', diagnostics }`.
  The store owns one instance, calls it once per `load` and per `readMergedView`, and passes the resulting profiles to
  `deriveChoiceEvidence(…, seed.profiles)` and a new `deriveLocalMatrix(summaries, nowMs, seedProfiles)` parameter, so
  every caller sees one seed per call. `buildSeedMatrix` is deleted with its callers updated.

**Reload triggers.** Every `CapabilityMatrixStore.load` and `readMergedView` (hence every routing call and every
`getCapabilityMatrix` RPC) re-reads the user seed file once. No watcher, no timer, no new RPC (Decisions D2).

**Missing / invalid behavior.**
- Missing user file (`isMissingFile`, store.ts:722-729): use packaged asset; no template is written; no diagnostic.
- Unreadable or not JSON or wrong `schemaVersion` or zero valid rows from a non-empty `rows` array ("wholly invalid"):
  keep the last valid user-origin seed in memory if one exists, else the packaged asset; same rule one level down
  (invalid asset → fallback). Each case adds a `seed-invalid:` diagnostic naming the file and cause, never parser text.
- Partly invalid: valid rows and aliases are used; each rejected entry is counted and reasoned.

**Diagnostics (R14).** `compileSeed` result widens to `rejected: { invalidRow, invalidAlias, duplicateAlias, noAlias,
duplicate, copiedTaskKind }` plus `reasons: string[]` (`seed-invalid: <file> rows[3].asOf: …`, capped at 20 like
`MAX_MATRIX_INVALID_REASONS`). The store appends seed reasons after `matrix-invalid:` reasons in
`CapabilityMatrixSnapshot.reasons` (store.ts:126-127); the logger warns once per changed diagnostic set.

**Load-time catalog match (R17).** Pure `matchSeedToCatalog(matrix, lanes, nowMs)` in `LR/matrix/seed-catalog-match.ts`,
where `lanes: readonly { family: string; modelIds: readonly string[] }[]` is built by the caller from
`LaneCatalogSnapshotReader.entries()` (`LR/catalog/lane-catalog.types.ts:14-27`) and `LaneCandidate.family`
(`LR/ranking/candidate.types.ts:20-34`). Exact string equality on `profile.family` and `profile.model`; returns
`{ matched: [{family, model, taskKind, stale}], unmatchedProfiles, freshMatchedFamilies }`. The store calls it in
`load` and logs/reports a `seed-unmatched:` reason when a seeded profile matches no lane. Ranking is unaffected: a
profile that matches nothing is never resolved (store.ts:476-512). Settled by the orchestrator (D19): `MatrixLoadInput`
(`store.ts:95-99`) carries only `nowMs`, `outcomeQueries` (`laneId`, `subagent`; `store.ts:89-93`) and `choice`, so the
store cannot see a family. Add an optional field `catalogLanes?: readonly { family: string; modelIds: readonly string[] }[]`
to `MatrixLoadInput`. The gate gather step fills it from the lanes it already has. When it is absent, the store skips the
catalog match and reports no `seed-unmatched:` reason (existing callers stay valid).

## Research procedure (lane-3)

Input is evidence, not memory. The lane reads the live model lists first and never treats the list in this plan
(codex `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, …; antigravity
`claude-opus-5-5-medium`, `gemini-4-hydrogen-high`; Kimi Code via ptah-cli) as a source of truth:
1. Live lists: `~/.codex/models_cache.json` for codex, `ptah_agent_list` output / each CLI's model list for antigravity
   and Ptah CLI providers, and the saved effective models. Record each family with its exact ids and read date in the
   batch report (not in the asset: the asset stays machine independent).
2. Sources, in this order (public, row-level, dated): SWE-bench Verified official leaderboard (swebench.com) and the
   board already cited (`seed-matrix.ts:36-37`) for `implement`; Terminal-Bench leaderboard (agentic terminal work,
   `implement`); Aider polyglot leaderboard (code editing, `implement`); LiveCodeBench (`implement` only if its task
   matches); vendor model cards / release posts only as alias evidence, never as a score. Any source whose task clearly
   is review, test writing, research or docs may seed that kind; none is assumed to exist.
3. Per row: `sourceId`, `sourceRef` (URL of the exact board view), `sourceRow` (the row label verbatim), `benchmarkModel`,
   `benchmarkEffort` (verbatim or null), `taskKind`, `asOf` (the result's publication date, not the fetch date),
   `fetchedAt`, `licenseId` (the license the source declares for its data, else `NOASSERTION`), `note`, `value`
   (score mapped to the 0-100 scale only by the documented rule in the note, or a label).
4. Alias rule: an alias exists only when a public page (`evidenceRef`) names the same model identity as the installed id
   (same model, same version, same effort setting where the id encodes one). No fuzzy match, no case folding, no family
   inference, no "newer version of" equivalence.
5. Never invent a value, date or license; never copy an `implement` value to another task kind; one row per kind per source row.
6. Coverage: target fresh (asOf within 180 days of `generatedAt`) matching rows for at least two installed families. If
   evidence supports fewer, ship every supportable row and add a `gaps` entry per unsupported family with the sources
   checked; report the gap in the batch report and PR. A gap is never filled.

## Scoring harness

- Location: one metric spec per owning project, beside the feature: `LR/scoring/lane-routing.metrics.spec.ts` (rows 3, 4,
  6, 7, 8, 10, 11 of `## Scoring`) and `libs/backend/vscode-lm-tools/src/lib/scoring/spawn.metrics.spec.ts` (rows 1, 2,
  5, 9, 12). Each project owns a small `scoring.test-support.ts` (pinned baselines + `recordMetric`); two uses stay
  separate per the simplicity rule. Metric specs reuse the feature fixtures; they assert the target and do not recompute ranking.
- Row computation from fixtures: rows 1/2/12 count spawn records with complete facts over the automatic, pinned,
  route-only, resume fixture set (part AB); rows 3/4/8/11 parse queued reminder fixtures (part CE); row 5 inspects winners,
  alternatives, roster and reminder over cooldown/full-window/grok fixtures; row 9 counts decision-caller spy calls; row 10
  counts POST spy calls per fake-clock fixture; row 6 = `matchSeedToCatalog(compile(asset), FIXTURE_CATALOG, FIXED_NOW).freshMatchedFamilies`
  against the asset's own `gaps` (≥2, or all evidenced + one gap per missing family); row 7 = every compiled cell has all
  provenance fields, `rejected` totals are 0 for the asset, and every asset row's `[sourceRef, sourceRow]` is unique per kind.
- Baselines pinned as fixtures: `SCORING_BASELINES` in each `scoring.test-support.ts`, literal text copied from
  `task-description.md` Scoring with its citation (`context.md:15-22`, `context.md:41-86`, `decisions.md:34-43`). A spec
  asserts each baseline entry exists for every row the project owns.
- Table for the PR: when `PTAH_SCORING_OUT=<file>` is set, `recordMetric` appends one JSON line
  `{id, metric, baseline, target, value, pass}`; unset (CI default) it writes nothing. `scripts/routing-scoring-table.mjs <file>`
  renders the markdown table in `## Scoring` order and fails when any of the 12 ids is missing or `pass` is false. The
  coordinator runs the two focused jest commands with the variable set, then the script, and pastes its output.

## Batches (lane-3)

Token figures from `ptah_count_tokens` (whole files: store 6,029; store.spec 8,523; seed-source 1,364; seed-source.spec
1,339; seed-matrix.spec 3,309; local-derivation 3,052; choice-evidence 2,385), prorated for ranges, plus estimated writes.

| Id | Deps | Write set | Read set | Covers | Est. tokens |
| --- | --- | --- | --- | --- | --- |
| D1 document + validation | Batch 0 | CREATE `LR/matrix/seed-document.ts`, `LR/matrix/seed-document.spec.ts`; MODIFY `LR/matrix/seed-source.ts`, `LR/matrix/seed-source.spec.ts` | `seed-source.ts:1-190`, `seed-source.spec.ts` all, `LR/matrix/matrix.schema.ts` (AsOf, SourceId, NonBlank), `routing-constants.ts:220-230`, `capability-matrix.store.ts:55-78,633-720` | R14, R16 guards; AC5 diagnostics; row 7 | ~9,500 |
| D2a store layering + reload | D1 | The four MODIFY files of the D2 row below only. | | | |
| D2b seed removal | D2a | DELETE `seed-matrix.ts`, `seed-aliases.ts`, `seed-matrix.spec.ts`; move its cases into the D1 and D4 specs (at most 5 writes). | | | |
| D2 (combined design reference; executed as D2a then D2b) | D1 | MODIFY `capability-matrix.store.ts`, `capability-matrix.store.spec.ts`, `local-derivation.ts`, `choice-evidence.ts`; DELETE `seed-matrix.ts`, `seed-aliases.ts`, `seed-matrix.spec.ts` (it imports the deleted modules at `seed-matrix.spec.ts:14-22`; its cases move into the D1 and D4 specs in the same batch, so D2 leaves no broken spec) (+ move `seed-matrix.spec.ts` cases into D1/D4 specs) | `capability-matrix.store.ts:193-430,722-739`, `store.spec.ts:400-440` + its seed cases, `local-derivation.ts:70-90,250-270`, `choice-evidence.ts:220-280`, `seed-matrix.spec.ts` all | R13; AC5 precedence, missing, wholly-invalid, same-process reload | ~13,500 |
| D3 catalog match + metrics | D2 | CREATE `LR/matrix/seed-catalog-match.ts` + spec, `LR/scoring/scoring.test-support.ts`, `LR/scoring/lane-routing.metrics.spec.ts` (D rows only; C/E rows appended by lane-2), `scripts/routing-scoring-table.mjs` | `lane-catalog.types.ts:1-38`, `candidate.types.ts:1-50`, `capability-matrix.store.ts:224-260`, `task-description.md:87-104` | R17 matching; rows 6, 7; R22 table | ~8,000 |
| D4 researched asset | D1 (runs after D1 in lane-3, before D2, per the binding wave table in implementation-plan.md) | CREATE `LR/matrix/seed/capability-seed.asset.ts`, `LR/matrix/seed/capability-seed.asset.spec.ts` | `seed-source.ts:18-66`, `seed-document.ts` (D1), `seed-matrix.ts:7-56` (prior exclusions), live model lists | R15, R16, R17; AC6; rows 6, 7 data | ~7,000 + research |

Write sets: each ≤ 6 files and lane-routing only (D3's script is outside any Nx project). D2 touches 4 modified + 2
deleted files: if the team-leader counts deletions, split the `local-derivation`/`choice-evidence` change into D2b.
Lane verify commands (only these; no `npm run verify`, no `nx`):
- D1: `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-source.spec.ts`
- D2: same config with `…/matrix/capability-matrix.store.spec.ts …/matrix/local-derivation.spec.ts …/matrix/choice-evidence.spec.ts`
- D3: same config with `…/matrix/seed-catalog-match.spec.ts …/scoring/lane-routing.metrics.spec.ts`
- D4: same config with `…/matrix/seed/capability-seed.asset.spec.ts`
- Every batch: `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json`, then `--project …/tsconfig.spec.json`,
  and `npx eslint <changed files>`.

## Risks and compatibility

- `platform-cli` / `cli-engine`: the asset is a TS module, so `cli-engine/src/lib/container.ts:887` needs no change; the
  `registerLaneRoutingServices(container, logger)` signature stays, keeping `container.smoke.spec.ts:821,892` green.
  Coordinator runs `npm run verify -- --related -p lane-routing,cli-engine,ptah-electron` after D2.
- Seed removal: `buildSeedMatrix` and `SEED_SOURCE_ROWS` are lane-routing internal; confirm `LR/../index.ts` exports
  neither before deleting. Checked by the orchestrator (D19): `libs/backend/lane-routing/src/index.ts` exports no seed
  symbol, and no file outside `libs/backend/lane-routing` uses `SEED_SOURCE_ROWS`, `SEED_ALIASES`, `buildSeedMatrix`,
  `SEED_SOURCE_REF`, `SEED_NOTE` or `compileSeed`. The rule below applies only if that changes. If exported, keep the name pointing at the new layer only
  until no importer remains, and record it.
- Nx boundaries: all D files are inside `lane-routing`; no new project, no new tag; cross-lib imports only via
  `@ptah-extension/shared` and `@ptah-extension/platform-core` as today (`seed-source.ts:1-3`, store imports).
- Shared Nx cache: lanes do not run `nx`; the coordinator does not set `NX_CACHE_DIRECTORY`; any edit in lane-routing
  invalidates its test cache, so the coordinator uses `--related`, not the full target.
- Memory rule: at most one heavy check at a time from this task; lanes run only the focused commands above, one at a time;
  no check of lane-routing while lane-2 or lane-3 edits it (lane-2 and lane-3 both write lane-routing: file-disjoint, but
  checks wait for both to pause).
- Data risk: public boards lag installed ids, so the most likely result is a reported gap, not two families. Neutral is correct then.
- Behavior risk: per-load file read adds one `readFile` per routing call; it already happens for the overlay, so the
  cost doubles a small read. Accepted; no cache.
- Ranking drift: a richer seed changes winners in existing ranking fixtures. Fixtures that need a stable seed inject
  the fallback layer through the store dependency rather than reading the shipped asset.

## Decisions

- D1 Packaged asset as a data-only TS module, not a `.json` import or an Electron `assets/` file. Options: JSON + `resolveJsonModule`
  (touches tsconfig of every consumer that compiles lane-routing sources), Electron asset path (needs host path injection,
  breaks the verbatim smoke assertion, needs a CLI equivalent), TS module. Evidence above. Reversible.
- D2 Reload = re-read on every `load`/`readMergedView`, no watcher, no new RPC. Mirrors the overlay (store.ts:48). Reversible.
- D3 Compiled fallback = empty document (neutral), and the old compiled rows are removed. Task decision "neutral where evidence is absent".
- D4 Alias evidence is a required `evidenceRef` field; copied-kind detection by `[sourceRef, sourceRow]` uniqueness. Reversible.
- D5 One metric spec per owning project plus an opt-in JSONL recorder and a render script. Keeps CI output unchanged.

## Lane-introduced constraints

- The two-family target is evidence-gated; `gaps` in the asset is the machine-checkable gap report.
- `fetchedAt >= asOf` and the `[sourceRef, sourceRow]` per-kind uniqueness rule are added validation, beyond R14's list.
- A wholly invalid document is defined as unparseable, wrong `schemaVersion`, or a non-empty `rows` array with zero valid rows.

## Open questions

- Batch 0 owner (part AB) may prefer to create both `scoring.test-support.ts` files; if so D3 only appends D rows.
- Closed (D19): the store cannot reach a family today; the optional `catalogLanes` field of `MatrixLoadInput` supplies it.

## Revision 1 resolution (orchestrator)

- Serious 6 (D2 broken spec): resolved. D2 deletes `seed-matrix.spec.ts` and moves its cases in the same batch.
- Minor (D4 order): resolved. D4 follows D1 and precedes D2, as in the index.
- Blocking 3 (spawn metrics batch): resolved in `implementation-plan.md` (new batch AB5 creates `libs/backend/vscode-lm-tools/src/lib/scoring/spawn.metrics.spec.ts` and its `scoring.test-support.ts`).
