# Gate 2 plan review (cross-side): parts A, G/H/I, index batches B1-B4 — TASK_2026_2379_60cb

**Verdict: REVISE** (0 blockers, 4 major, 6 minor). The designs are concrete and the cited source is accurate. The major findings are batch-scope and behaviour-contract gaps that a team-leader would hit at execution.

## Citation spot-check

All of these were read in the worktree and match the plan:

- `spawn-route-resolver.ts:23-83`: early return without a ranker, `throw` on `unavailable`, the CLI-enum fall-through that sets `ptahCliId` (dogfood 34), and the route-plus-pin `rank({pin, calibration})` call without phase kind (dogfood 14/15/35).
- `route-decide.service.ts:271-334`: synthetic phase `'spawn'`, `unknown lane` conflation at 297-298, and `alternative = {laneId,total}` at 328.
- `gather.ts:312-340`: a failed or timed-out `rows()` returns `rows: []`, `failed: true`.
- `agent-tool.dispatcher.ts:450-528`: no resolver, `beginSpawn` before the gate (dogfood 33).
- `tool-description.builder.ts:651` and `nav/inspect.ts:32`: both carry `(?!-)`. The replacement `^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$` is equivalent and RE2-safe.
- `persistence-sqlite/migrations`: the last file is 0082, so 0083 (A) and 0084 (F) are free.
- `score.ts:408-447`, `spread.ts:175-178`, `routing-constants.ts:37-43`: `LIMIT_ADJUST` and `legacyLimitAdjustment`.
- `hard-constraints.ts:153`: lane-wide `at-limit`.
- `phase-plan.ts:505-517`: `implementersOf` filters on `implement` only (H4).
- `lane-limit-lookup.service.ts:143,223-246`: the `NO_USAGE_SOURCE_CLIS` early return (finding 22 is real).
- `route-off-golden.spec.ts:239-259`: the harness `limits` map is empty.
- `route-candidate-source.port.ts:6-16`.
- `route-namespace.builder.ts:99-130`.

Two citations are off. `LaneModelSource` is cited at `cli-adapter.interface.ts:163-164` in the index, but `lane-outcome.types.ts:88` says 142-143. `route-namespace.builder.ts:104-109` is cited in I7 and the builder is cited as `~99-128` in the index; both are close enough.

## Findings

| Sev | Part | Finding | Evidence | Required change |
| --- | --- | --- | --- | --- |
| major | Index B2/B3 | **I3-I5 delivery has no owner.** GHI I3 carries per-pool summaries through `route-namespace.builder.ts:99-112` (`effectiveLaneState` yields one lane state today). That file is in `vscode-lm-tools`, but B2 scope is shared, cli-agent-runtime and auth-providers, and B3 is lane-routing only. The same applies to I5's formatter sharing at `agent-limit.formatter.ts:199-220` (vscode-lm-tools). B3 would then score pool state it cannot receive. | `route-namespace.builder.ts:99-112` (`state: effectiveLaneState(entry, checkedAt)`); `plan-part-GHI.md` I3-I5; index B2/B3 rows | Add `vscode-lm-tools` to B2 or B3 and name the file edits (route-namespace builder pool map, formatter classification). Alternatively move the pool-map plumbing into B1 with G3, which already edits that builder. |
| major | Index B4/B5 vs I8 | **I8 is split across batches B4 and B5.** I8 needs the `rpc-routing-evidence.types.ts` DTO, the `routing-evidence-rpc.handlers.ts` read path and `routing-evidence.service.ts`. The index puts the "I8 formatter" in B4 (no rpc-handlers in B4 scope) and the "I8 DTO" in B5. The I8 tests (`RPC/.../routing-evidence-rpc.handlers.spec.ts`, `LR/evidence/routing-evidence.service.spec.ts`) cannot pass after B4, so criterion I8 is red or unverified until F lands. | Index lines 137-138 and test row 121; GHI I8 | Move the whole I8 (DTO, handler, evidence service, formatter) into one batch. Preferably put it in B4 and add rpc-handlers to the B4 scope, or list I8 under B5 and drop it from B4. State that I8 closes at B5. |
| major | A §3 / index B4 | **Stdio `off` and unpinned behaviour is undefined, so it risks a regression.** Stdio has no resolver or ranking today (`agent-tool.dispatcher.ts:454-528`). Plan A says "an unpinned, unrouted call retains automatic ranking" and 1.9 says unpinned spawns "pick a ranked lane". On stdio that is new behaviour. `rank()` still throws `pick.reason` for an unpinned `unavailable` (`spawn-route-resolver.ts:51`), so stdio auto-detect spawns used by nested provider lanes, platform-cli and cli-engine could start failing with `no eligible lane`. The plan also never says whether `off` on stdio skips the ranker. | Resolver `:51,:82`; stdio `:464-528`; A §3 bullet 2; criteria 1.9, 1.18 | Specify: (a) stdio unpinned/unrouted spawns do not rank unless a route or pin is present, or ranking failure falls back to today's auto-detect without an error; (b) `off` makes no ranker call on either transport; (c) add a test in `spawn-routing-compat.spec.ts` for an unpinned stdio spawn with a throwing ranker. |
| major | Index B4 | **B4 verify scope omits `cli-engine`.** Plan A 1.19 modifies `libs/backend/cli-engine/src/lib/bootstrap/harness-boot.spec.ts` and creates a `platform-cli` spec. B4's Nx list names platform-cli but not cli-engine, so the benchmark-harness regression path is never run in the inner loop. B4 also bundles 10 projects and 5 sub-areas (A, H3 runtime, 0083, I6, I8) in one batch. | Index line 137; plan-part-A 1.19 (line 81) | Add cli-engine to B4. Split B4 into B4a (shared DTOs, rank `cause`, resolver, dispatchers, `pinReason`, setting, dogfood) and B4b (H3 runtime, `'route'` sources, 0083, I6 gate). The dependency order is B4a, then B4b, because the outcome fields consume the resolver's override marker. |
| minor | A §3 | **Latency of advise mode.** Every named spawn in the default `advise` mode waits for a full gather plus ranking, up to 8000+250 ms (`ROUTE_DEADLINE_MS['gate-0.1']`, `ROUTE_RETURN_RESERVE_MS`) when a source hangs, inside the dedupe attempt and before admission. The plan accepts this but sets no tighter spawn-specific budget, and G3's 25 ms margin does not shorten it. | `routing-constants.ts:46,49`; `route-decide.service.ts:274` | Give the spawn path a smaller `deadlineAtMs` (for example 3 s) than the roster gate, or record the 8 s as a decision. Add a test that a hung limit read still lets the pin start within the budget. |
| minor | A §2 / `off` | **`off` plus an unavailable ranker is ambiguous.** The text says `off` keeps legacy routing, and legacy throws on any `unavailable` (`spawn-route-resolver.ts:51`). The degraded table says "missing ranker, no-ranking, throw and timeout all degrade". It does not say whether `off` degrades or still throws for no-ranking. | A §2 bullet 2, §3 bullet 3; criterion 1.1 | State one rule. Recommended: `off` makes no ranker call and never degrades or throws on ranking, because ranking-free pins are the legacy contract on stdio. Test it. |
| minor | Index evidence row | **Stale golden statement.** The index says the H1 golden changes "only if the harness adds `limitEvidence`... otherwise unchanged" (evidence row for `route-off-golden`). Decision 16 and GHI H1 say the fixture changes on purpose. The harness has an empty `limits` map (`route-off-golden.spec.ts:246-248`), so the change exists only because the plan injects synthetic `no-usage-source` evidence. | Index "Golden" row; `route-off-golden.spec.ts:239-259`; decisions 16 | Align the index row to decision 16. Add new golden cases with `no-usage-source` evidence and keep the existing no-evidence cases unchanged. That way the off-mode golden still pins the real no-evidence behaviour and the diff is additive. |
| minor | A §4 / H3 | **Enum consumers of `'route'`.** Adding `'route'` to `OUTCOME_MODEL_SOURCES` and `OUTCOME_EFFORT_SOURCES` (`lane-outcome.types.ts:89,92`) may break exhaustive switches or labels outside the listed files, in the renderer, `routing-evidence` schemas and `routing_evidence` formatting. The SQLite columns are plain TEXT (0078), so persistence is safe. The plan only lists the lane-outcomes schema and store. | `lane-outcome.types.ts:89-93`; `0078_lane_outcome_choice_keys.ts:8-13` | Add a dependents sweep for both constants to the B4 checklist (`ptah_get_dependents` on `lane-outcome.types.ts`). List any renderer or routing-evidence consumer in the batch scope. |
| minor | A §1 | **Setting default must stay in step.** Plan A edits `file-settings-keys.ts:142,387`, `file-settings-manager.ts:50-57` and `settings-export.types.ts:90`, and also adds a reader in lane-routing. The Electron host registration is not named. The reader's `advise` fallback on read failure is good; it needs a test that a persistence read error logs once and yields `advise`, not `off`. | `host-routing-setting.ts` sibling; A §1 bullet 1 | Add that test to the Setting spec. Confirm the platform-cli host binds the same settings port (`spawn-routing-compat.spec.ts` covers it). |
| minor | G3 / A | **Shared mutable `rowsById` in the route-candidate source.** `rows()` does `rowsById.clear()` then refills (`route-namespace.builder.ts:~120`). A's identity recheck and G3's parallel singleton reads call into the same source within one spawn. Two concurrent `rankForSpawn` calls on one session would race on that map. | `route-namespace.builder.ts` (`rowsById.clear()` in `rows`) | Build a per-call source, or make the refill atomic (build a new map and swap). Add a concurrent-spawn test. |

## Cross-part conflicts and ordering

- **Order G, I shared, H/I ranking, A:** it is dependency-safe. B3 (H3 promotion in ranking) before B4 (the runtime consuming `routeFacts.model`) is correct. B1 before B4 on `gather.ts` is correct, because A needs row-read success distinct from failure and G rewrites that region.
- **Shared files:** `gather.ts` is touched by B1 (G) and B4 (A, via `rows()` success). `route-decide.service.ts` is touched by B3 (cap slicing, H2/H4) and B4 (`rankForSpawn` cause, alternative model/effort, I6). `tool-description.builder.ts` is touched by B1 (dogfood 37) and B4 (`pinReason` text). The sequential order resolves them, but the team-leader must hand B4 the B1/B3 merged state. B4 must rebase onto B3, not branch from main.
- **`agent-process.types.ts`:** B4 extends `alternative`, and I8 (GHI) extends a different file, so there is no conflict.
- **Dogfood 37 ownership:** plan A §5 owns it and the index puts it in B1. That is fine, but A's "assign overlapping builder files to a single writer" now means two writers across batches. This is acceptable only because they are sequential.
- **Decision 17 (H3):** the plan satisfies it. Route model sits between request and setting, source `route`, effort source appended not inserted, and `alternative.model/effort` come from the scored row.

## Criteria coverage

- A 1.1-1.20 all have a design and a test row (checked the table lines for 1.1-1.20).
- G1-G4 and I1-I8 all have a design and a test row.
- H1-H5 test rows are listed in the index (`score.spec`, `spread.spec`, `hard-constraints.spec`, `phase-plan.spec`, `model-refine.spec`, `route-decide.gate.spec`). The H part of GHI was only partly readable here (29 lines elided in the viewer), so H2-H5 designs were checked via the index evidence table only.

## Logic checks that pass

- **Unknown-lane vs `no-ranking`:** the `cause` discriminator is correct, and the host identity check using the spawn lane registry is sound. It addresses the real mechanism: a failed `rows()` gives an empty inventory (`gather.ts:333-336`), which `route-decide.service.ts:297-298` then reports as `unknown lane`.
- **Watchdog:** it observes late rejections, ignores late success and cleans up timers.
- **Enforce:** it refuses before `beginSpawn`. `force` cannot bypass it.
- **Migration numbering:** 0083 for A, 0084 for F, registered in order.
- **RE2-safe pattern:** it is equivalent to the lookahead rule, and the recursive spec walk is sound.
- **platform-cli and cli-engine:** both are covered by tests, but see the major finding on scope and stdio defaults.
