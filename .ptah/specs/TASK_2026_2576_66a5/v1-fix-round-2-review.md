VERDICT: REVISE

| Finding | Fixed (yes/partly/no) | Evidence as file:line |
|---|---|---|
| 1. Stage A part numbers | yes | `stage-a-workflow.md:61,67,95,122–126,137,171`, `plugins/ptah-nx-saas/commands/init-saas.md:21`, `.claude/commands/init-saas.md:21`, `ddd-architecture/SKILL.md:65` agree on domain, topology, sourcing and layout in that order. |
| 2. Six .NET cards defer first, maximum four choices | partly | `dotnet-solution-initializer/SKILL.md:44–73` has 4, 4, 4, 4, 4 and 3 choices. Three first options still delegate a decision. |
| 3. Generic always owes comparison | yes | `dotnet-solution-initializer/SKILL.md:85–98` explicitly requires comparison even on agreement and leaves the product open for “External provider”. `harness-constants.ts:365–380` covers every generic capability. |
| 4. Early .NET answers | yes | `harness-constants.ts:294–302` allows announced provisional answers. `dotnet-solution-initializer/SKILL.md:57–65,75–83` treats data and auth that way and asks no early tenancy question. Downstream use remains defective. |
| 5. Page denominator | yes | `harness-constants.ts:38–45,380,398–410` counts one sourcing page and five applicable stages, six with screens and a designer. |
| 6. Deliberate design skip | yes | `harness-constants.ts:285–291,404–410` separates wait, skip, accept and edit in that order. |
| 7. Junior reader | yes | `harness-constants.ts:46–50` limits definitions to domain and technical terms. |
| 8. Extraction cost | yes | `stage-a-workflow.md:71–74` identifies lost shared transactions and the need for consistency and failure handling. |
| 9. Named sequences | yes | `harness-constants.spec.ts:44–69,522–553` maps each numbered line to one marker in output order and compares against independent arrays. Deleting record shortens the array. Swapping sourcing and topology reverses two distinct entries even after renumbering. Unknown lines remain visible. |
| 10. Setup guard | yes | `.github/workflows/content-manifest.yml:43–65` identifies setup. Failed or skipped setup cannot equal success. Cancellation vetoes the mirror step. After successful setup a manifest failure alone does not veto it. |

## New and remaining defects

**Serious — A .NET timeout can still select defaults.** `dotnet-solution-initializer/SKILL.md:36,44,50–51,62–73,85–87` and `harness-constants.ts:285–289`. A first-only reply means unanswered, yet “Recommend for me” also delegates framework, tests and Nx and instructs the agent to move on. “Leave open for the sourcing pass” similarly doubles as permission to advance. A lost view and a deliberate click are indistinguishable. Reserve option one for waiting and end the turn on it. Put recommendations on concrete choices or accept explicit delegation by typed reply. Keep intentional deferral to sourcing separate from timeout.

**Serious — Provisional choices still drive .NET layout and scaffolding.** `dotnet-solution-initializer/SKILL.md:82–98,113–117,139–149` and `harness-constants.ts:348–380,392–395`. Reconciliation can start sourcing before topology. Layout then explicitly reads Round 2 data access and foundation triggers read discovery. Choosing EF Core initially and switching to Dapper can still produce an EF migration. Classify, settle topology, then reconcile once through sourcing. Feed the resulting recorded choices to layout and foundation and leave open items unscaffolded.

**Serious — Restarting setup changes an existing selection.** `harness-rpc.handlers.ts:1009–1017,1085–1097,1122–1125`, `skill-sync-gate.ts:193–206`, `implementation-plan.md:21–23,151–152`. Every profile contributes all five slugs before effective disables are considered. The selected-mode union persists the designer even for a deliberately empty or previously configured workspace. Filtering the resulting prompt cannot undo that write. Filter disabled skills and owners before merging. Add the designer automatically only for a fresh eligible selection, preserving existing selections and all-mode.

**Moderate — A matching slug can invoke the wrong designer.** `harness-workspace-context.service.ts:356–371`, `harness-rpc.handlers.ts:967–987,1137–1145`, `harness-constants.ts:252–253,398–402`, `implementation-plan.md:153–154`. An active custom descriptor named `ui-ux-designer` can match its own effective descriptor, then lose its provenance when reduced to a slug. The prompt treats it as the bundled role even if the bundled plugin is absent. Preserve public discovery results and derive separate prompt IDs requiring a unique invocable descriptor from the expected owner.

**Moderate — Billing branches on the wrong answer.** `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:48` and `.claude/skills/saas-workspace-initializer/references/stage-a-workflow.md:48`. Trial-to-paid is third. The grouped usage, seat or hybrid answer is fourth. Trigger the follow-up by the grouped label in both copies.

**Moderate — The orchestration handoff still disagrees with its brief.** `orchestration/references/strategies.md:303–318,358,370–382,407`. Phase 0b now exists, but the diagram still requests tenant model and integrations that the brief excludes. Batch 1 still looks to Phase 0 for decisions deferred to 0b. Mirror the four brief sections in the diagram and use the recorded 0b outcomes for foundation scope in both copies.

**Minor — Missing branch coverage.** `harness-constants.spec.ts:522–567` and `harness-rpc.handlers.spec.ts:1873–1896`. The named cases omit .NET without design. A reorder confined to that path escapes the test. Add the explicit 12-step sequence and assert the design instruction itself is absent on failed writes.

## Decisions

I scored the logic **5/10**. The procedure order and failure fallback work, which rules out a foundational failure. Timed defaults and stale decisions on ordinary paths prevent a sound rating. I evaluated early collection separately from later consumption, following `decisions.md:60–61`. This distinction can be changed without changing code.

Static tracing of `stack-profiles.ts:55–64,116–125,182–191` and `harness-constants.ts:240–253,310–321,398–412,456–460` gives 11/12 steps for base, Python and Other and 12/13 for .NET without/with design. Only .NET inserts Nx. Surface adds no step. Failed allowlist writes, reconciliation failures and discovery exceptions suppress named instructions at `harness-rpc.handlers.ts:988–996,1032–1052,1134–1145`. No live timeout, mutation or CI run was performed.

## Commands and results

All area diffs exited 0. The later status-only commit changed only `task.md`.

```sh
git diff main...HEAD -- libs/backend/rpc-handlers
git diff main...HEAD -- libs/shared
git diff main...HEAD -- plugins/ptah-nx-saas
git diff main...HEAD -- plugins/ptah-dotnet
git diff main...HEAD -- plugins/ptah-core
git diff main...HEAD -- plugins/ptah-react .claude
git diff main...HEAD -- scripts .github package.json content-manifest.json
git diff main...HEAD -- plugins/ptah-angular
```

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts` exited 0. Both suites passed, 153 tests. Node warned about loading the Jest configuration as an ES module.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts libs/shared/src/lib/types/stack-profile.types.ts libs/shared/src/lib/constants/stack-profiles.ts scripts/validate-skill-mirrors.mjs` exited 0 with one max-lines warning at `harness-rpc.handlers.ts:867` and zero errors.

Scoped `ptah_get_diagnostics` reported zero errors and warnings for the six TypeScript files. ESLint was launched before the compiler session's exit was confirmed. No source files were edited.
