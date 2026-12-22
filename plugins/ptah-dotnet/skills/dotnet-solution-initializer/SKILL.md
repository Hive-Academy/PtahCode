---
name: dotnet-solution-initializer
description: "Bootstraps .NET workspaces. Use to start .NET, ASP.NET Core, or Blazor projects, or add .NET to an existing workspace."
---

# .NET Solution Initializer

Two-stage bootstrap for .NET workspaces, specializing the same Stage A contract [`saas-workspace-initializer`](../../../ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md) uses for the Node/TypeScript stack: mandatory discovery, domain + layout design, a written roadmap, a foundation-only scaffold, then a hard stop. This skill owns discovery, domain modelling, solution/project layout, and the Nx decision. It never runs `dotnet new`, `dotnet test`, or any MSBuild/NuGet/EF command itself -- those are Microsoft's `dotnet/skills` plugins, invoked by name.

## Division of labour

- **This skill owns**: discovery, bounded-context naming (via `ddd-architecture`), solution/project layout (via [`dotnet-solution-architect`](../dotnet-solution-architect/SKILL.md)), the `.ptah/roadmap.md` contract, and the Nx-or-not decision (via [`nx-dotnet-workspace`](../nx-dotnet-workspace/SKILL.md)).
- **Microsoft's `dotnet/skills` owns**: `dotnet new` execution (`dotnet-template-engine`, skill `template-instantiation`), test running (`dotnet-test`), EF Core/data (`dotnet-data`), MSBuild (`dotnet-msbuild`), NuGet (`dotnet-nuget`), ASP.NET Core (`dotnet-aspnetcore`), Blazor (`dotnet-blazor`). These install through the external-marketplace flow with explicit user consent -- `dotnet` and `dotnet-template-engine` are pre-selected for every `.NET` stack profile; the rest are offered, not forced.

Do not duplicate Microsoft's mechanics. When a step in this skill needs a command run, name the Microsoft skill that runs it and stop there.

## Contract

Same shape as `saas-workspace-initializer`'s Stage A:

```
a) Discovery        — mandatory two-round AskUserQuestion: business, then .NET stack
a2) Domain + layout design — ddd-architecture names bounded contexts/aggregates;
                     dotnet-solution-architect derives the solution/project layout
b) Roadmap          — write `.ptah/roadmap.md` (same schema as the SaaS initializer)
c) Foundation       — scaffold ONLY what Stage B depends on, handing execution off
                     to the Microsoft skills named above
d) Handoff          — emit "Foundation complete. Next tasks (run each in a new session): ..."
e) STOP             — do not implement domain features in this session
```

Stage B (every roadmap item beyond Foundation) runs later, one item per session, via `/orchestrate <slug>` or the `plan` phase -- identical to the SaaS flow.

## Step a) Discovery — mandatory, two-round `AskUserQuestion`

Discovery is not optional and answers are never assumed. Ask every choice question through the `AskUserQuestion` tool (2-4 options each) -- not as prose. If the `AskUserQuestion` tool is unavailable in this harness, ask the same question in plain text, listing the same options, and wait for the answer before proceeding -- the tool may degrade, the question may not. Never answer a discovery question on the user's behalf. Never proceed to Step a2 or scaffolding while a required question is unanswered.

If the seed prompt already contains an intake block (product, users, constraints, platform = `.NET`), read it first. Acknowledge what it already answers and skip those questions; still ask everything the intake block leaves open.

### Round 1 — Business (identical to the shared contract)

Ask exactly the five questions from [`saas-workspace-initializer` Step a, Round 1](../../../ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md): what is being built, who the customer is, core jobs-to-be-done/candidate domains, MVP scope, and monetization. Nothing about Round 1 changes for .NET -- the business questions are stack-agnostic by design.

**Option order.** `AskUserQuestion` resolves a card nobody answered by selecting its first option, on both the idle timeout and a lost webview. So the first option of a **consequential** card waits and ends the turn: `Stop here and wait for me`. Consequential here means the app shape, data access, auth shape, the deployment topology and the Nx workspace question — each one is costly to reverse. Topology is asked in Step a2 rather than Round 2, but it is consequential on the same terms and gets the same deferring-first card. A consequential card that comes back with only its first option selected is unanswered. Say so and do not proceed on it.

On a consequential card, `Recommend for me` is **not** a deferring option. It hands the choice to the architect, which is a decision, and a timeout must never be able to make it. It goes second, after the waiting option, and the recommendation stays labelled. This overrides the usual habit of listing the recommended option first.

**A low-cost card keeps the recommended option first**, labelled, with the waiting option last. The target framework and the test runner are low-cost: either is a small edit later, so a card the user never sees should resolve to the sensible default instead of stalling the run. Do not extend this to the other four.

Four options is the card limit, so a card that needs a waiting option, a delegation and the real choices groups the choices rather than dropping the waiting option.

Do not start Round 2 until every Round 1 question is answered.

### Round 2 — .NET Stack (ask after Round 1 is complete)

1. **Target framework** (low-cost) — net10.0 (LTS, recommended) / Another release (net11.0, or an older target this project is pinned to) / Stop here and wait for me
   - net10.0 is the current LTS and the right default for a new solution; say that in one sentence on the card. `@nx/dotnet`'s MSBuild analyzer sets a *floor* of net8.0, and a floor is not a target: net8.0 and net9.0 both reached end of support on 10 November 2026 ([dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core), read 22 December 2026), so a new project must not start on either. Re-check the support table before repeating this: these dates move.
   - Another release -> ask which one in the same turn, in plain text. net11.0 is the current STS, two years of support against three, and differs from net10.0 in support window rather than in anything this skill decides. An older target belongs only to a project a dependency pins there; say on the card that it is out of support if it is.
2. **App shape** — Stop here and wait for me / Web API / Blazor / Minimal API + Worker. (If none fits, the user types `Class library` in Other, which the rows below still cover.)
   - Web API -> hands off to `dotnet-aspnetcore` in Stage B
   - Blazor -> hands off to `dotnet-blazor` in Stage B
   - Minimal API + Worker -> hands off to `dotnet-aspnetcore` for the API half, plain worker-service templates for the background half
   - Class library -> no web framework hand-off; the foundation is a library solution only
3. **Data access** — Stop here and wait for me / Leave open for the sourcing pass / EF Core / Dapper
   - Leave open for the sourcing pass -> persistence stays undecided here. Step a2 classifies it and the sourcing pass settles it, and the foundation then follows whatever that pass recorded — including nothing at all, if it is still open when the foundation is built.
   - EF Core -> hands off to `dotnet-data` in Stage B for `DbContext`, migrations, and provider wiring
   - Dapper -> no Microsoft skill owns this; `dotnet-solution-architect` places the query layer, Stage B implements it directly
4. **Auth shape** — Stop here and wait for me / Leave open for the sourcing pass / Built-in JWT (ASP.NET Core Identity) / External provider
   - `External provider` names a vendor class, not a product. The product question stays open for the sourcing pass either way.
5. **Test framework** (low-cost) — xUnit (recommended) / Another runner (MSTest or NUnit) / Stop here and wait for me
   - xUnit is the default `dotnet new` and `dotnet-test` both assume absent a stated preference; say that in one sentence on the card.
   - Another runner -> ask which one in the same turn, in plain text.
   - Whichever is chosen, test project setup itself is `dotnet-test`'s job, not this skill's
6. **Nx-managed workspace?** — Stop here and wait for me / Recommend for me / Yes / No
   - Full decision logic, prerequisites, and caveats live in [`nx-dotnet-workspace`](../nx-dotnet-workspace/SKILL.md) -- invoke it now to get the recommendation and record the answer, don't re-derive the logic here.
   - Recommend for me -> the `nx-dotnet-workspace` default: Yes for multi-project or mixed .NET+frontend solutions, No for a single service. Never force either answer.

When the user picks "Recommend for me," give the one-sentence rationale from the table above before moving on. Discovery answers override every default in this skill.

Questions 2, 3, 4 and 6 are the consequential ones and each leads with `Stop here and wait for
me`, as the rule in Round 1 requires, so none of those four answers can come from a timed-out or
undelivered card. Question 6 offers `Recommend for me` second: that is the user handing the choice
over on purpose. Questions 3 and 4 offer `Leave open for the sourcing pass` second: that is the
choice not being made yet at all.

Questions 1 and 5 are the low-cost pair and lead with their recommendation, so a card the user
never saw does resolve — to net10.0 and to xUnit. That is deliberate, and it is also why neither
answer counts as confirmed: a reply carrying only the first option may be a click or may be the
timer. Record both as `proposed`, never as `accepted`, and ask no second question. Either is a
small edit later, which is the whole reason they are classified low-cost.

### Two Round 2 answers are provisional until Step a2 classifies them

`ddd-architecture`, which Step a2 invokes, classifies every context and capability as `core`,
`supporting` or `generic`, and requires that class to have a consequence: a `generic` capability is
adopted unless the user overrides with a stated reason. Questions 3 (data access) and 4 (auth
shape) are asked here, before that class exists.

Treat both answers as provisional, and say so when asking them. Once Step a2 has classified
persistence and identity:

- If the answer was `Leave open for the sourcing pass` or `None (yet)`, record the capability as
  open and run the sourcing pass for it after classification. Do not let an unanswered card become
  a settled technology.
- If the class is `generic` and the answer named a specific product or a build-it-yourself
  approach, run the sourcing pass for that capability even when the two appear to agree. A
  `generic` class means the comparison is owed; agreeing with the first option the user saw is not
  the same as having compared. `External provider` names a class, not a product, so the product
  question is still open.
- If the class is `core` or `supporting` and agrees with the answer, record it and move on. This is
  the common case.
- If the class contradicts the answer -- identity classified `generic` while the answer was
  "Built-in JWT (ASP.NET Core Identity)", for example -- put it back to the user once, with what
  the class implies and what their answer costs. Their decision stands either way, and an answer
  kept against the class is recorded as an override with their reason.

Never silently keep an answer the classification contradicts. A class that changes nothing is not
a classification, and this is the .NET path's version of that rule.

The provisional answers above are handled on the Node/TypeScript path by asking these two
questions after the domain model rather than before it (see
`saas-workspace-initializer/references/stage-a-workflow.md`, Step a2.3). The
.NET path keeps its single Round 2 because `dotnet-solution-architect` needs the target framework,
app shape and test framework together; the reconciliation above is what keeps the shared contract
honest without splitting that card.

The reconciliation runs in part 3 of Step a2, after the classes and the topology exist and before
the solution layout reads anything. It never runs in part 1: a class without a topology cannot
settle how many deployment units a capability serves.

**Reclassification happens on the published page, not on a card**, exactly as in the shared
contract, and it is a different mechanism from the reconciliation above: that one resolves a
contradiction the user has not yet seen, this one lets the user move a class they have. The Step
a2 page lists every capability with its class and one plain sentence of why, and both the page and
the sentence announcing it tell the user: to move a capability to another class, reply with its
name and the class. Record the new class with status `accepted` -- the user chose it -- and re-run
the sourcing pass for that capability alone. If the solution layout has already been published,
re-derive it and publish the revision, and record any decision the new class overturns as
superseded rather than deleting it. Add nothing to any Round 2 card for this: those cards are
already at the two-to-four option cap.

## Step a2) Domain + Solution Layout Design

Run after discovery, before Step b (Roadmap) and before any scaffolding.

Run the four parts in this order. Each part consumes the recorded output of the one before it, so
reordering them lets a provisional answer reach the layout.

1. **Domain model and classes.** Invoke the `ddd-architecture` skill (ptah-core plugin) with the Round 1 answers -- jobs-to-be-done, candidate domains, MVP scope. It names the bounded contexts and aggregates exactly as it does for the Node/TypeScript path, and classifies each context and each capability as `core`, `supporting` or `generic`; nothing about either is .NET-specific.
2. **Topology.** Recommend one deployment unit with strictly separated projects as the starting point, and separate units only for a stated reason -- more than one team shipping, one module with a different load shape, or a compliance boundary. A request for microservices is a goal to weigh, not the answer. **Ask it, do not just record it**: topology is consequential, so it gets a deferring-first card with the recommendation labelled second, and the answer decides the status -- `accepted` when the user chose it, `open` when the card came back carrying only its waiting option, and `proposed` when you had to settle it to keep going. Record it as decision `topology`. Do not let part 3 consume a topology nobody confirmed without saying so.
3. **Sourcing pass and reconciliation.** Two jobs, and the second is the larger one. Reconcile the provisional data-access and auth-shape answers against the classes from part 1, per the rule above. Then run the shared sourcing pass for **every non-`core` capability part 1 classified**, not only those two: a project that classifies payments or notifications as `generic` owes the same comparison, and skipping it means no decision for that capability ever reaches the layout or the roadmap. Record each settled capability in `.ptah/scope-decisions.md` with its class, vendor class and reason. Topology comes first because a capability's sourcing depends on how many deployment units read it.
4. **Solution layout.** Invoke [`dotnet-solution-architect`](../dotnet-solution-architect/SKILL.md) with the bounded contexts from part 1, the topology from part 2, and the **recorded decisions from part 3** -- never the raw Round 2 data-access or auth answers, which part 3 may have changed. App shape and test framework come from Round 2 directly: part 3 does not touch them. It decides Clean Architecture vs vertical slices, project naming, `ProjectReference` direction, Central Package Management, and test project placement.
5. Invoke [`nx-dotnet-workspace`](../nx-dotnet-workspace/SKILL.md) with the Round 2 Nx answer to get the concrete `nx add @nx/dotnet` steps (or confirmation that plain `dotnet new sln` is the right call) -- do this even when the answer was "No," so the roadmap can record why Nx was skipped.
6. All outputs seed Step b's roadmap: bounded contexts become Phase 3 (Domain Modules) items; the solution/project layout becomes the Foundation phase's project list.

## Step b) Roadmap

Write `.ptah/roadmap.md` following [`saas-workspace-initializer`'s `references/roadmap-format.md`](../../../ptah-nx-saas/skills/saas-workspace-initializer/references/roadmap-format.md) -- the schema is stack-agnostic (phases, slugs, charters, `Depends on:` lines) and is not duplicated here. Read it before writing.

.NET-specific notes for the Foundation phase:

- Every Foundation item this skill scaffolds is checked off `[x]`, exactly as in the shared schema.
- A typical .NET Foundation phase: `solution-init` (solution file + project skeletons via `dotnet-template-engine`), `cpm-baseline` (`Directory.Packages.props` + `Directory.Build.props` + `global.json` via `dotnet-solution-architect`), `test-baseline` (test project wiring via `dotnet-test`), and -- only when Round 2 chose Yes -- `nx-integration` (`nx add @nx/dotnet` via `nx-dotnet-workspace`).
- Domain Modules phase items map 1:1 to the bounded contexts from Step a2, same as the SaaS path.

## Step c) Foundation Scaffold

Scaffold ONLY what is load-bearing for Stage B. This skill designs the layout; it does not execute scaffolding commands itself.

### Always hand off

- **Solution + project skeletons**: invoke `dotnet-template-engine`'s `template-instantiation` skill with the project layout `dotnet-solution-architect` produced (project names, `dotnet new` templates, target framework). That skill already asks its own clarifying questions and runs `dotnet new --dry-run` before committing -- do not re-ask what it will ask.
- **Test project wiring**: invoke `dotnet-test` with the Round 2 test framework answer. If `dotnet-test` is not yet installed, say so and point at the external-marketplace install flow before proceeding -- it is not one of the plugins auto-required by the `.NET` stack profile.
- **CPM + build props + SDK pin**: apply `dotnet-solution-architect`'s `Directory.Packages.props`, `Directory.Build.props`, and `global.json` output directly (these are Ptah's own layout decisions, not Microsoft's execution mechanics).

### Include only when discovery makes them load-bearing

| Trigger from discovery                      | Add to foundation                                                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| App shape = Web API or Minimal API + Worker | Hand off to `dotnet-aspnetcore` for the API project skeleton                                                                       |
| App shape = Blazor                          | Hand off to `dotnet-blazor` for the Blazor project skeleton                                                                        |
| Recorded persistence decision = EF Core     | Hand off to `dotnet-data` for the initial `DbContext` and migration baseline                                                       |
| Nx answer = Yes                             | Hand off to `nx-dotnet-workspace` for `nx add @nx/dotnet` and the inferred-target verification                                     |
| Recorded identity decision names a provider | Foundation records the provider choice only; concrete wiring is a Stage B item, same rule as the SaaS path's external-auth trigger |

The persistence and identity rows read the decision that Step a2 part 3 recorded in
`.ptah/scope-decisions.md`, never the Round 2 answer. A Round 2 answer of EF Core that part 3
changed to Dapper must not leave an EF Core migration in the foundation. A capability part 3 left
open fires no trigger at all.

If a trigger does not fire, do NOT scaffold the corresponding piece. Stage B creates it later with full context.

### Verification before handoff

- `dotnet build` succeeds across the solution.
- If the Nx answer was Yes: `nx graph` renders and `nx run-many -t build,test` passes (remember `--no-restore` is the default -- run an explicit `dotnet restore` or `nx run-many -t restore` first on a clean checkout).
- `.ptah/roadmap.md` and `.ptah/scope-decisions.md` exist and are committed-ready.

## Step d) Handoff

Emit exactly this block, with the next phase's items expanded:

```
Foundation complete.

Roadmap written to .ptah/roadmap.md.
Scope decisions recorded in .ptah/scope-decisions.md.

Next tasks (run each in a NEW chat session, one at a time):

  /orchestrate <slug-1>   # <charter one-liner>
  /orchestrate <slug-2>   # <charter one-liner>
  ...

Each task will activate the relevant companion skill
(dotnet-solution-architect, and Microsoft's dotnet-aspnetcore /
dotnet-blazor / dotnet-data / dotnet-test as needed) and pick up
dependencies from the roadmap.
```

List only the next phase's items (typically Domain Modules). Do not list every roadmap item.

## Step e) STOP

After the handoff block, the session is done. Do not:

- Implement any bounded-context project, controller, or service beyond the foundation scope above.
- Pre-create empty stubs for future roadmap items.
- Re-enter discovery for items already on the roadmap.
- Run Microsoft's execution skills (`dotnet-test`, `dotnet-data`, `dotnet-aspnetcore`, `dotnet-blazor`, `dotnet-msbuild`, `dotnet-nuget`) yourself instead of handing off -- that duplicates work they already do correctly and drifts from their maintained behaviour.

If the user pushes for "just one more thing" in the same session, decline and point them at `/orchestrate <slug>` in a fresh chat.

## Requires

- `ddd-architecture` (ptah-core plugin) — Step a2 uses it to name bounded contexts. If unavailable, tell the user to enable ptah-core before Step a2.
- `saas-workspace-initializer` (ptah-nx-saas plugin) — the shared Stage A contract this skill specializes: Round 1 business questions, the roadmap schema, the handoff shape. If it is not installed, tell the user to enable it; do not paraphrase the contract from memory.
- `dotnet-solution-architect` — the solution/project layout in Step a2 and the CPM/build-props output in Step c. If it is not installed, tell the user to enable it before Step a2.
- `nx-dotnet-workspace` — the Nx-or-not recommendation and the concrete `nx add @nx/dotnet` steps. If it is not installed, tell the user to enable it; do not re-derive its decision logic here.
