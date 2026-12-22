# D1 / D3 rereview — TASK_2026_2577_b7a3

Focused review of two rewritten sections of `implementation-plan.md` only:
"Retrieval contract for skills" (D1) and "Every remaining `IndexKind` branch"
(D3). Other plan sections were not re-reviewed.

Skills: `agent-lanes` loaded. This review is not UI work, so
`ui-ux-designer` and `angular-frontend-patterns` were not required.

VERDICT: REVISE

## BLOCKING DEFECTS

1. **D1 injection cannot travel through `UserPromptSubmitCallbackRegistry`.**
   Plan `implementation-plan.md:866-868` says host injection runs at Rank 3
   `UserPromptSubmitHookHandler` **through** `UserPromptSubmitCallbackRegistry`.
   The registry exists (`user-prompt-submit-callback-registry.ts:20-24`) and
   `CallbackRegistryBase.register` accepts a host callback
   (`callback-registry.base.ts:24-46`). Callbacks are
   `(payload) => void | Promise<void>` (`callback-registry.base.ts:4-6`).
   `notifyAll` only emits (`callback-registry.base.ts:53-55`). The handler
   calls `fanOut` and ignores any return (`user-prompt-submit-hook-handler.ts:91-97`,
   `142-176`). Prompt text is composed only later, from local strings
   (`:123-125`). A registry subscriber cannot add `additionalContext`.
   **Fix:** inject by calling `KnowledgePromptInjector` inside the handler
   and adding its block to the `:123-125` join, the same way
   `surfaceHookGuidance` is used at `:120-122`. Keep the registry for
   notify-only side effects, if any.

2. **D1 Rank 3 plus a user-message relevance gate does not reach a Stage A
   decision question asked on a later turn.**
   The hook fires on `UserPromptSubmit` (`user-prompt-submit-hook-handler.ts:75-83`).
   Stage A asks every choice through `AskUserQuestion`
   (`plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:5`).
   Tenancy is Round 2 question 5 (`:27`); auth shape is Round 2 question 4
   (`:26`); billing is conditional question 6 (`:33`). Those questions are
   asked by the agent after Round 1 (`:17`, `:19`). `AskUserQuestion` parks
   the current turn (`sdk-query-options-builder.ts:1112-1116`); the answer
   returns as a tool result, not as a new user prompt. So the later turn on
   which the skill asks `tenancy-model` / `authentication` / `billing-model`
   does not run `UserPromptSubmitHookHandler`. Rank 3 can fire on a later
   **user chat message**. It cannot fire at the moment the skill asks the
   named question. The plan's own test "A tenancy question on turn 5"
   (`implementation-plan.md:934-936`) assumes the user typed that question.
   Stage A does not work that way. The claim at `:1020-1023` that Rank 3
   "can fire on the later turn where a named decision step is actually asked"
   is false for this skill.
   **Fix:** name a seam that runs when the agent asks the question (or when
   `AskUserQuestion` is issued), or rewrite U9 limit 2 and the four tests so
   they no longer claim Stage A step coverage. Do not keep Rank 3 relevance
   gating as the mechanism that "reaches" those later-turn questions.

3. **D3 missed fail-open production site
   `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts:51`.**
   The mandated search hit this line. The plan's group tables do not list it.
   Real code:

   ```ts
   const root =
     kind === 'memory'
       ? (/* SELECT workspace_root FROM memories WHERE id=? */ ...)
       : memoryIdOrCodeRoot;
   ```

   A `'knowledge'` kind takes the `else` branch and treats the second
   argument as a workspace root, which is the **code** path. Callers today
   pass `'memory'` or `'code'` (`memory.store.ts:814`,
   `code-symbol.store.ts:444-446`, `reembed-coordinator.ts:828`). After
   `IndexKind` widens, any knowledge caller of `queueWorkspaceVectors` is
   silently mis-rooted. The plan's binding rule (`implementation-plan.md:453-454`)
   requires knowledge to fail closed. This site fails open.
   **Fix:** add `:51` to group 1, replace the binary test with an exhaustive
   `switch` / `never` check, and make `'knowledge'` return without queueing
   (or use a knowledge-specific root lookup). Do not leave the `else` as the
   code path.

4. **D3 required regression does not catch group 1 hazards.**
   Plan `:511-515` registers a knowledge namespace, runs the reembed
   coordinator and workspace vector targets, and asserts no knowledge
   namespace id appears and no `code_symbols_vec_*` table gains a row.
   Group 2 keeps the coordinator and targets on literal lists
   (`reembed-coordinator.ts:460`, `:517`;
   `workspace-vector-targets.ts:431`). Those loops never pass `'knowledge'`
   into `processIndex`, `page`, `scanCoverage`, or `queueWorkspaceVectors`.
   The regression therefore passes while group 1 sites remain fail-open.
   **Fix:** keep that end-to-end check, and add direct calls with
   `kind: 'knowledge'` (or a knowledge handle) to each group 1 function:
   `handleFor` / table name, `scanCoverage`, `ReembedCoordinator.page` and
   `reconcile`, `queueWorkspaceVectors`, `retire` / `page` / `planPage` /
   `processPage`. Assert throw, empty, or a knowledge-only table name.
   Never assert only that the coordinator "did not see" knowledge.

5. **D1 decision-state filter depends on a `tech-decisions` fence that does
   not exist.**
   Plan `:970-972` says version 1 parses a fenced `tech-decisions` JSON
   block in `.ptah/scope-decisions.md`. Search of `libs/`, `apps/`,
   `plugins/`, and `.claude/` found zero `tech-decisions` hits. The skill
   format is "one section per question, with the chosen value and a
   one-sentence rationale" (`stage-a-workflow.md:38`;
   `plugins/ptah-nx-saas/commands/init-saas.md:31`). The cited extractor
   reads a `stack-summary` fence, not scope decisions
   (`stack-summary.extractor.ts:11`). Until answers exist, every capability
   would be treated as `open` (`:974`), which is a different contract from
   parsing a fence the skill never writes.
   **Fix:** parse the documented section format, or change the skill
   (blocked by U6). Do not cite a fence that is not in the tree.

## NON-BLOCKING OBSERVATIONS

- `surfaceHookGuidance` is gated by `ptahUiHint` (`user-prompt-submit-hook-handler.ts:120-122`).
  Copying that gate would disable knowledge injection whenever the UI hint
  is off. The injector must not sit behind `ptahUiHint`.
- Main-thread composition is skipped when `input.agent_id` is set or
  `resolvedSessionId` is missing (`:99-101`). Subagent prompts still fan
  out (`:91-97`) but get no `additionalContext`.
- Command-center sessions prepend a second `UserPromptSubmit` matcher
  (`sdk-query-options-builder.ts:1837-1841`). That matcher resets state; it
  does not compose knowledge. "One block per turn" still needs the injector
  itself to return one block.
- Plan group 1 header says those sites "MISLABEL knowledge as code"
  (`implementation-plan.md:456`). Several do the opposite or neither:
  `reembed-coordinator.ts:608` skips the code hashing branch for knowledge;
  `workspace-vector-targets.ts:63` is a code-only `resolveMisses` guard;
  `:118`, `:130`, `:166`, `:203`, `:274` send every non-code kind down the
  **memory** path. `vector-coverage.ts:33,83,90,93` send knowledge down the
  **code** path. The required action (exhaustive branch) is still right;
  the group label is not.
- Plan cites `workspace-vector-targets.ts` without `providers/`. The file
  is `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts`.
- Plan group 1 quote for the workspace sites is `handle.kind === 'code'`.
  Line 63 is `kind === 'code'`, not `handle.kind`.
- `search-worker-host-calls.ts:199` tests `SearchWorkerQuery.kind`
  (`memory` | `symbols` | …), not `IndexKind`. Mapping non-memory to
  `'code'` is already how `'symbols'` is handled. Widening `IndexKind`
  does not by itself change this line.
- `validSpace` currently rejects `'knowledge'`
  (`vector-index-schema.service.ts:57-59`), so `handleFor` throws before
  the ternary (`:104-107`). After `validSpace` is widened, `:107` becomes
  the silent collision the plan describes.
- `needsDeleteTrigger` (`:124-125`) is also a silent orphan hazard for
  local knowledge. `:107` is still the more dangerous of the two because
  it aliases code table names.
- Plan `:957` says the injector returns `''`. The copied pattern returns
  `null` (`ptah-ui-hint.ts:100-102`). Harmless if the join still uses
  `filter(Boolean)`.
- CLI runtime has no `UserPromptSubmit` hook. Rank 3 injection is an
  Electron / agent-sdk chat path. The plan already notes CLI lanes have no
  memory wiring (`:1007-1009`).
- `.claude/skills/saas-workspace-initializer/references/stage-a-workflow.md:38`
  matches the plugin copy. Still Markdown only.

## AREA 1 verification (items 1-8)

| # | Claim | Result | Evidence |
| --- | --- | --- | --- |
| 1 | `surfaceHookGuidance` is a pure function of the prompt returning text or null | PASS | `ptah-ui-hint.ts:100-103`: `export function surfaceHookGuidance(prompt: string): string \| null { const route = routeSurfaceRequest(prompt, { skillLookup: true }); return route.kind === 'report' ? route.guidance : null; }`. No I/O, no session state. Plan cite `:100-103` is correct. |
| 2 | Handler calls it per user prompt and joins several `additionalContext` parts; hook fires on every user prompt | PASS | Call is on `:121` inside `createHooks` (`:120-122`). Join is `:123-125`: `[pointer, reminder, surface].filter(Boolean).join('\n\n')`. No first-turn counter. Spec invokes the same callback twice (`user-prompt-submit-hook-handler.spec.ts:118-129`). Early return for subagent / missing session (`:99-101`) skips composition, not the hook registration. |
| 3 | `UserPromptSubmitCallbackRegistry` exists and can carry a host callback | PASS for existence; FAIL as an injection path | Class at `user-prompt-submit-callback-registry.ts:20-24`. `register` at `callback-registry.base.ts:24-46`. Spec registers host callbacks (`user-prompt-submit-callback-registry.spec.ts:37`, `:50-51`). Callbacks cannot return context (blocking defect 1). |
| 4 | `.ptah/scope-decisions.md` has no host parser in `libs/` or `apps/` | PASS | `ptah_grep` for `scope-decisions` in `libs/` and `apps/`: 0 hits. Repo Markdown hits only: `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:114,124`; `plugins/ptah-nx-saas/commands/init-saas.md:31`; `plugins/ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md:28`; `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:38,94`; plus the `.claude/` copies of the nx-saas command and skill (`:31`, `:28`, `:38`, `:94`). No TypeScript reader or writer. |
| 5 | Stage A records answers, not pending questions, and defines no open/proposed/accepted status | PASS | `stage-a-workflow.md:38`: "Record answers in `.ptah/scope-decisions.md` (one section per question, with the chosen value and a one-sentence rationale)." `:94` only checks the file exists. Grep for `open\|proposed\|accepted` in that file hits only `:7` ("leaves open"), not a status field. |
| 6 | 600-character cap is reminder-queue only | PASS | `next-turn-reminder.queue.ts:9`: `const MAX_TEXT_LENGTH = 600`. Applied only in `put` at `:57`: `text: text.slice(0, MAX_TEXT_LENGTH)`. Handler join at `:123-125` does not slice. Cap does not constrain the whole hook. |
| 7 | At most one injection per turn follows from the hook structure | PASS only for one `UserPromptSubmit` | One handler matcher composes one `additionalContext` per submitted user prompt (`:123-134`). That is one block per **user prompt**, not per Stage A question. `AskUserQuestion` continuations stay inside the same turn and do not re-enter the hook (blocking defect 2). |
| 8 | The four named tests for U9 limit 2 are testable as written | PARTIAL | Off-topic → `null`, one block per prompt, and no repeat in a session are unit-testable on the injector. "A tenancy question on turn 5" is testable only if the **user** typed that question. It does not test a Stage A `AskUserQuestion` on turn 5. As a proof of U9 "named decision steps", the first test is not the scenario the skill actually runs. |

**Later-turn Stage A question:** this design does **not** let host injection
reach a Stage A decision question that the skill asks on a later turn. Rank 3
runs when the user submits a chat prompt. Stage A asks tenancy, authentication,
and billing through `AskUserQuestion` inside an already-started turn. Those
questions never produce `UserPromptSubmit`.

## AREA 2 — IndexKind hit list versus the plan

Search: `kind === 'memory'`, `kind !== 'memory'`, `kind === 'code'`,
`kind !== 'code'`, and `['memory', 'code']` in
`libs/backend/memory-curator`, `libs/backend/persistence-sqlite`, and
`libs/backend/workspace-intelligence`.

Counts match the plan's "62 matches in 20 files":
memory-curator 51 / 17 files, persistence-sqlite 11 / 3 files,
workspace-intelligence 0.

### Full hit list

**persistence-sqlite production**

| File:line | Code | Plan |
| --- | --- | --- |
| `vector-index-schema.service.ts:59` | `(kind === 'memory' \|\| kind === 'code')` | Six-site item 1 |
| `vector-index-schema.service.ts:107` | `kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec'` | Group 1; quote matches |
| `vector-index-schema.service.ts:125` | `handle.kind === 'memory' \|\| handle.space.providerId !== 'local'` | Six-site item 3 |
| `vector-index-schema.service.ts:131` | `if (kind === 'code')` | Six-site item 4 |
| `vector-index-schema.service.ts:348` | `owner.kind === 'code'` | Group 4 |
| `vector-index-schema.service.ts:492` | `kind === 'memory' && space.providerId === 'local'` | Group 4 |

**memory-curator production**

| File:line | Plan |
| --- | --- |
| `code-symbol.store.ts:1288,1305` | Group 4 |
| `code-vector-backfill.ts:74,95` | Group 4 |
| `code-vector-keys.ts:23,44,84` | Group 4 |
| `memory-graph.ts:332` | Group 3 |
| `memory-search.service.ts:739` | Group 3 |
| `memory-vector-backfill.ts:39,67` | Group 3 |
| `memory.store.ts:767` | Group 3 |
| `providers/workspace-vector-targets.ts:51` | **MISSED** (fail-open, blocking defect 3) |
| `providers/workspace-vector-targets.ts:63,118,130,166,203,274` | Group 1 |
| `providers/workspace-vector-targets.ts:431` | Group 2 |
| `reembed-coordinator.ts:460,517` | Group 2 |
| `reembed-coordinator.ts:514` | **MISSED** (`this.active?.kind === 'code'`) |
| `reembed-coordinator.ts:523` | **MISSED** (`kind === 'memory' && this.manual`) |
| `reembed-coordinator.ts:608,767,891` | Group 1 |
| `reembed-coordinator.ts:649,651,689` | **MISSED** (memory-manual guards) |
| `scoped-vector-search.ts:24` | Group 4 |
| `scoped-vector-search.ts:86` | Group 5 |
| `search-worker-host-calls.ts:199` | Group 1 |
| `search-worker-host-calls.ts:116,126,146,149,196,201` | **MISSED** (`SearchWorkerQuery.kind`, not `IndexKind`) |
| `search-worker.protocol.ts:173` | Group 3 |
| `vector-coverage.ts:33,83,90,93` | Group 1 |

**specs (plan group 6)**

| File:line | Plan |
| --- | --- |
| `vector-index-schema.service.spec.ts:182,184,316,387` | Group 6; quotes match |
| `reembed-coordinator.spec.ts:725,957,960` | Group 6; quotes match |
| `migration-runner.spec.ts:957` | Group 6 |
| `embedding-provider-router.spec.ts:83,96` | Group 6 |
| `diagnostics.service.spec.ts:12` | Group 6 |
| `memory-graph.spec.ts:84` | Group 6 |

Plan group 5 also cites `scoped-vector-search.ts:73`:
`reader.lookup(localSpace(), 'memory')`. That line is a hardcoded `'memory'`
argument, so the mandated binary-kind search does not hit it. The cite is
real.

### Missed production sites

| Site | Fail-open for `'knowledge'`? |
| --- | --- |
| `workspace-vector-targets.ts:51` | **Yes.** Non-memory takes the code root path. BLOCKING. |
| `reembed-coordinator.ts:514` | No vector write by itself. Manual rebuild releases only an active **code** job. A knowledge active job would not be released. Inventory gap. |
| `reembed-coordinator.ts:523` | Ready-skip exception is memory-manual only. Knowledge ready would skip. Not a silent code/memory vector write. |
| `reembed-coordinator.ts:649,651,689` | Memory-manual flags. Knowledge would not take those branches. If knowledge entered `processIndex`, `:767` / `:891` (already listed) would still send it down the code page/count path. |
| `search-worker-host-calls.ts:116,126,146,149,196,201` | Not `IndexKind`. `parent.kind` is a search-worker query kind. `:199` already maps non-memory to `'code'`. |

The only missed **fail-open** `IndexKind` site is `:51`.

### Spot-checks (quoted plan text versus real line)

| Plan cite | Real line | Match |
| --- | --- | --- |
| `vector-index-schema.service.ts:107` `kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec'` | same | yes |
| `search-worker-host-calls.ts:199` `parent.kind === 'memory' ? 'memory' : 'code'` | same | yes |
| `reembed-coordinator.ts:608` `kind === 'code' &&` | same | yes |
| `reembed-coordinator.ts:767` `if (kind === 'memory')` | same | yes |
| `reembed-coordinator.ts:891` `kind === 'memory'` | same | yes |
| `workspace-vector-targets.ts:63` listed under `handle.kind === 'code'` | `missingOnly && kind === 'code'` | line yes; quote no |
| `workspace-vector-targets.ts:118` `handle.kind === 'code'` | same | yes |
| `workspace-vector-targets.ts:166` `handle.kind === 'code'` | same | yes |
| `vector-coverage.ts:33` `kind === 'memory'` | same | yes |
| `reembed-coordinator.ts:460` `(['memory', 'code'] as const)` | same | yes |
| `reembed-coordinator.ts:517` `['memory'] : ['memory', 'code']` | same | yes |
| `workspace-vector-targets.ts:431` `['memory', 'code'] as const` | same | yes |
| `memory-search.service.ts:739` | `handle.kind !== 'memory'` | yes |
| `scoped-vector-search.ts:86` | `handle.kind !== 'memory'` | yes |
| `vector-index-schema.service.ts:348` | `owner.kind === 'code'` | yes |
| `vector-index-schema.service.ts:492` | `kind === 'memory' && space.providerId === 'local'` | yes |
| `vector-index-schema.service.spec.ts:184` | `kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec'` | yes |

Twelve-plus cites match the real lines. The workspace `:63` quote is wrong
(`kind`, not `handle.kind`). Path needs `providers/`.

### Group assignment

- **Group 1 fail-open:** `:107` yes, knowledge gets the code table base.
  `:199` maps non-memory search parents to `'code'`, but that kind is not
  `IndexKind`. `:608` does **not** send knowledge into hashing; knowledge
  falls through, then `:767` / `:891` send it down the **code** page and
  count paths. Workspace `:118+` send non-code to the **memory** SQL path.
  Coverage sends non-memory to the **code** path. All of those listed sites
  are silently wrong for `'knowledge'`. `:63` is a code-only extra, not a
  "non-code = memory" branch.
- **Group 2:** the three literals are real. Leaving them literal keeps
  `'knowledge'` out of those loops. Safe only while no other caller passes
  a knowledge kind into the same functions. Add the comments the plan
  already requires.
- **Group 3 fail-closed:** confirmed. `memory-search.service.ts:739` returns
  `null`. `memory-vector-backfill.ts:39` returns `null`; `:67` returns
  `false`. `memory-graph.ts:332` returns `null`. `memory.store.ts:767`
  skips the vec insert. `search-worker.protocol.ts:173` returns
  `undefined` for non-memory non-symbols.
- **Group 4 fail-closed:** confirmed. Code guards return `[]` / `null` /
  `false` or throw. `discardKeys` `:348` deletes `code_vector_keys` only
  for `'code'`. `install` `:492` drops the legacy memory trigger only for
  local memory.
- **Group 5:** `:86` fail-closes non-memory today (`return []`). `:73`
  always looks up `'memory'`. Knowledge search must pass an expected kind
  as the plan says.

### Most dangerous site

Confirmed, with one ordering caveat. `handleFor` at
`vector-index-schema.service.ts:107` is the silent destructive site: a third
kind takes the `else` base name `code_symbols_vec` and then
`:108` builds `code_symbols_vec_<namespaceId>`, colliding with code tables.
Today `validSpace` at `:59` still rejects `'knowledge'`, so `handleFor`
throws at `:104-106` before the ternary. After the plan widens `validSpace`
and `IndexKind`, `:107` is the most dangerous remaining site.

### Hardcoded `['memory','code']` lists

Confirmed safe **if left literal**:
`reembed-coordinator.ts:460`, `reembed-coordinator.ts:517`,
`workspace-vector-targets.ts:431`. `'knowledge'` cannot enter those
iterations. They do not protect `queueWorkspaceVectors` or `scanCoverage`
when some other caller passes a widened kind.

### Regression sufficiency

The mandated "no knowledge vector enters the code reembed path" test is
**not** sufficient for group 1. Literal group 2 lists make that test pass
without exercising `handleFor`, `scanCoverage`, `page`, or
`queueWorkspaceVectors` with `'knowledge'`. Stronger and cheaper tests are
direct unit calls of each group 1 function with kind `'knowledge'`,
asserting a throw or empty result and asserting the table base is not
`code_symbols_vec`.
