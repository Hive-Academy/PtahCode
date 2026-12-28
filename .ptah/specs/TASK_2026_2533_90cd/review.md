# PR3 independent review — TASK_2026_2533_90cd

**Verdict: REVISE**

Reviewed `git diff main...HEAD` on `feat/router-pr3-base-knowledge` (bb89febb6d, 64d6c3626b, afd1705d72, 59eda885bd) against the PR3 plan and ownership table. Focus was correctness and safety, not style.

## Findings

1. **major** — `libs/shared/src/lib/types/benchmark-source.schema.ts:174-191` and `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts:287-290`

   Settings get/set/import and the Angular preview accept a local row that reuses a packaged `[board, revision, row]` identity with different evidence. The shared registry schema only compares local documents with each other. Packaged priors are not in that check.

   Evidence: a registry whose local row copies `CAPABILITY_SEED.priors[0]` (`terminal-bench-4.1` / `legacy-2026-11-29` / row `17789f1b32492e6455562f041e980324`) with `rank: 2`, `population: 2` passes `SourceRegistrySchema`. `new StrengthProfileIndex(registry, CAPABILITY_SEED.priors)` then throws `Conflicting benchmark evidence`. `BenchmarkSeedLayer.forGeneration()` catches that throw (`seed-layer.ts:289-293`) and keeps the last valid registry, or the packaged default on first load. `settings:set` still saves the conflicting object because it only runs `SourceRegistrySchema`. The UI read-back therefore shows the new source while routing keeps the previous priors.

   The plan requires conflicting duplicates to be rejected at the validation boundary (`implementation-plan.md:167,173`). Local-vs-local conflicts are already rejected there (`benchmark-source.schema.spec.ts:76-107`).

   Fix: reject a local row that conflicts with enabled packaged evidence before save, using the same `[board, revision, row]` identity and comparable payload as `StrengthProfileIndex`. Keep the error to a field path and one-based row number. Add a settings/schema case that copies a packaged identity with a different rank and asserts refusal with no write.

2. **major** — `libs/backend/lane-routing/src/lib/pipeline/gather.ts:787-796`

   Production routing never passes the supported-effort catalog into `CapabilityMatrixStore.load()`. Gather starts the matrix load with only `nowMs`, `outcomeQueries`, and optional `choice`, then later uses the catalog only in `diagnoseCatalog()` (`gather.ts:324,749-770`).

   The plan requires nearest-effort fallback to stay inside measured **supported** efforts (`implementation-plan.md:166`). `StrengthProfileIndex.resolve()` honors `supportedEfforts` when present (`strength-profile.ts:166-181,243`). The store applies that only when `catalogLanes` is supplied (`capability-matrix.store.ts:308`, `seed-layer.ts:126-130`). The store spec shows the score change: with a catalog that supports only `low`, a max-only packaged row resolves to neutral 50; without the catalog the same pair scores 65 (`capability-matrix.store.spec.ts:1236-1245`). `catalogLanes` appears in production store/gather code only as a diagnostic input.

   Fix: bind the settled supported-effort catalog once before the routing snapshot is finalized, and use that same catalog for seed projection, local smoothing, and choice evidence. Keep the current missing-catalog fallback when the listing times out. Add a gather-level test that an unsupported nearby effort is excluded from both the prior and the local anchor.

3. **minor** — `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts:427-430`

   If `SourceRegistrySchema.safeParse(next)` fails during save, the component always reports the 1 MiB total-limit message. A conflict, reserved id, or other registry error would be described as a size failure.

   Fix: map the first schema path through the same safe `issueText()` used by import preview, and keep the size message only when the serialized registry exceeds `MAX_SOURCE_REGISTRY_BYTES`.

## Questions

- Electron visual review of the new Decision Matrix source section was not part of this source review. Template compilation and both-theme screenshots remain coordinator work.

## Checks run

Focused Jest, one suite group at a time, all exited 0:

- `libs/shared/.../benchmark-source.schema.spec.ts` — 26 passed
- lane-routing: `strength-profile`, `model-registry`, `capability-matrix.store`, `capability-seed.asset`, `model-refine`, `decision-payload`, `route-off-golden`, `score-choice` — 169 passed
- rpc-handlers: `settings-rpc.handlers`, `capability-matrix-rpc.handlers` — 72 passed
- frontend chat: `benchmark-sources.component`, `decision-matrix-page.component` — 18 passed
- platform-core: `file-settings-keys`, `file-settings-manager` — 230 passed

These passing suites do not cover findings 1 or 2. Finding 1 was reproduced directly against the schema, `StrengthProfileIndex`, and `BenchmarkSeedLayer`. Finding 2 is visible in `gather.ts` and in the store catalog test.

Scoring math otherwise matches the plan on the covered path: rank → `20+60p`, identity/effort/stale confidence, one shrinkage, 80/20 at 3:1 → 65, tags only from fresh evidence with adjusted score ≥65 and at most 3. Off-mode golden output is unchanged. Model-refine drops strength hints before shrinking width. `refresh-capability-seed.mjs` stays offline, rebuilds deterministically, replaces the asset atomically, and refuses a bad snapshot hash. The Angular section uses OnPush and signals, reads back after save, and keeps the previous list on refusal.
