# Phase Catalog

The active contract uses phase kinds. Read `../phases/<kind>.md` for each kind's inputs, deliverable, verdict, acceptance step, tool profile and discipline. User-authored agent files remain available by explicit `phase.role` selection; keep their file paths and existing membership checks. [Lane assignment](lane-assignment.md) selects the executor for a kind.

## Phase kinds

| Kind              | Purpose and typical output                                                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan`            | Requirements in `task-description.md`; include the user's words and required skills.                                                                                                                                                                                   |
| `architecture`    | Technical plan in `implementation-plan.md`; use inventory-only mode to read old code and write `parity-inventory.md` before design where required.                                                                                                                     |
| `batch`           | Decompose approved work into `batches.md`, with required skills in each entry and executor prompt.                                                                                                                                                                     |
| `implement`       | Code and evidence per batch for backend, frontend or infrastructure; read the batch, plan and conventions. For BUGFIX, read `task.md`, `context.md` and available research. Do not edit `batches.md`. UI lanes with browser tools render and screenshot their changes. |
| `review`          | Independent logic and style review, including the combined diff and any new public API. Outputs include `code-logic-review.md` and `code-style-review.md`.                                                                                                             |
| `document-review` | Cross-side artifact verdict before the plan, design or architecture gate.                                                                                                                                                                                              |
| `research`        | Compare technical options in `research-report.md`; after QA, record follow-up improvements and debt in `future-enhancements.md`.                                                                                                                                       |
| `tests`           | Write and run tests; record evidence in `test-report.md`.                                                                                                                                                                                                              |
| `docs`            | Design-integrated content in `content-specification.md`, using the project design system.                                                                                                                                                                              |
| `visual-review`   | Render UI and compare dark and light screenshots with the approved prototype, or before/after screenshots when no new surface is designed. Write `visual-review.md` and `screenshots/`.                                                                                |
| `design`          | Discover constraints and produce `design-spec.md` and `prototype/` with `README.md` and screenshots. Revise through Gate 1.7.                                                                                                                                          |
| `completion`      | Audit parity, accepted reviews and gates before presenting QA choices.                                                                                                                                                                                                 |

## Selection

| Request               | Phase path                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Implement feature     | `plan` -> [inventory -> `design` -> prototype -> Gate 1.7] -> `architecture` -> `batch` -> `implement` -> `tests` / `review` |
| Fix bug               | [`research`] -> `batch` -> `implement` -> `tests` / `review`                                                                 |
| Research              | `research` -> [`architecture`]                                                                                               |
| Review style or logic | `review`                                                                                                                     |
| Review rendered UI    | `visual-review`                                                                                                              |
| Test                  | `tests`                                                                                                                      |
| Architecture          | `architecture`                                                                                                               |
| Landing page          | `design` -> prototype -> Gate 1.7 -> `docs` -> `implement`                                                                   |
| Brand or visual       | `design` -> prototype -> Gate 1.7                                                                                            |
| Content               | `docs`                                                                                                                       |
| Infrastructure        | `plan` -> `architecture` -> `batch` -> `implement` -> `tests`                                                                |

These paths retain the conditional inventory, cross-side design review and Gate 1.7 in [SKILL.md](../SKILL.md#task-folder). Choose eligible live executors by capability and availability. Phase definitions are the source of discipline; the appendix below records old aliases and their original details for compatibility.

## Invocation

Invoke a chosen executor with a self-contained prompt, absolute task folder, required skill ids from the host list (or none), context and an absolute deliverable path. Require the deliverable on disk and a `WROTE: <absolute path>` reply with a one-line verdict. Subagents have no UI channel and may answer inline if no path is given. For `design`, require both `design-spec.md` and `prototype/` (including `README.md` and `screenshots/`) and a separate confirmation for each. For a user-authored agent, keep the existing `Task({ subagent_type: '<agent-file-name>', description, prompt })` shape and explicit role membership check.

For built-in subagents use the existing invocation shape:

```ts
Task({
  subagent_type: '<legacy alias>',
  description: '<bounded phase task>',
  prompt: `You are <agent> for TASK_[ID].
**Task Folder**: <absolute path>
Phase kind: <kind>
Required Skills: <listed ids or none>
Read: <absolute inputs>
**Deliverable**: <absolute deliverable>. Write it with the Write tool. Do NOT return content inline.
Reply WROTE: <absolute path> and one-line verdict.`,
});
```

For `review`, `document-review` and `visual-review`, add one more fact line before `Read:`:
`Reviewed-Run: <runId>` — the kept identifier of the run under review, never the reviewer's own
(the Ptah `ptah-run: runId=...` tag kept from the reviewed run's own Agent result, or that
reviewed run's `agentId` with no tag kept). Never construct or guess this value, and never
substitute the reviewer's own id; when none was kept, state that in the prompt and omit the line.
The phase file's own Return value contract tells the reviewer to copy it back verbatim.

Only the orchestrator acceptance step records states in `batches.md`; specialists do not edit `task.md` or `batches.md`. The design phase owns `<taskFolder>/prototype/`; inventory, design, cross-side review and Gate 1.7 precede the next phase when UI is added or redesigned. For final QA, run the selected `tests`, `review` and rendered-UI `visual-review` invocations in parallel where independent. Independent file-disjoint implementation batches may also run in parallel, one executor each.

### Skill routing

The orchestrator and `architecture`/`batch` phases put `Required Skills:` (listed ids or `none`) in each brief and executor prompt. Load matching listed skills; an absent optional skill does not block work.

| Stack / layer cue                                                    | Candidate skill id(s)            |
| -------------------------------------------------------------------- | -------------------------------- |
| Domain modeling, bounded contexts, aggregates, CQRS                  | `ddd-architecture`               |
| Behavior-preserving refactor, file splitting, deduplication          | `humanize-library`               |
| UI/UX design system, tokens, visual specs, prototypes                | `ui-ux-designer`                 |
| Landing copy, blog posts, technical docs, video scripts              | `technical-content-writer`       |
| Authoring or updating agent skills                                   | `skill-creator`                  |
| New Nx + NestJS + Angular/React SaaS bootstrap                       | `saas-workspace-initializer`     |
| Nx workspace layout, library boundaries, tags (Angular/NestJS)       | `nx-workspace-architect`         |
| NestJS providers, Prisma/ZenStack, auth, RBAC, multitenancy          | `nestjs-backend-patterns`        |
| NestJS service decomposition, retries, events/SSE, dynamic modules   | `resilient-nestjs-patterns`      |
| Inbound webhooks, signature verification, idempotent handling        | `webhook-architecture`           |
| SaaS tiers, licenses, subscriptions, checkout/billing flows          | `saas-platform-patterns`         |
| NestJS Docker builds, deploy migrations, health checks, cloud deploy | `nestjs-deployment`              |
| Angular components, signals, RxJS interop, routing, forms            | `angular-frontend-patterns`      |
| Angular GSAP scroll, parallax, timeline motion                       | `angular-gsap-animation-crafter` |
| Angular 3D scenes, particles, lighting/materials                     | `angular-3d-scene-crafter`       |
| React component composition, compound components, context APIs       | `composition-patterns`           |
| React / Next.js performance, data fetching, bundle/re-render tuning  | `react-best-practices`           |
| React / Next.js in Nx monorepos, library boundaries, App Router      | `react-nx-patterns`              |
| New .NET / ASP.NET Core / Blazor workspace bootstrap                 | `dotnet-solution-initializer`    |
| .NET solution and project layout, Clean Architecture / slices        | `dotnet-solution-architect`      |
| .NET in Nx (`@nx/dotnet`) setup and targets                          | `nx-dotnet-workspace`            |

### Document review

Use a role only if its output contract allows `<artifact-stem>-review.md`; otherwise use a generic subagent or a CLI lane without `role`. Supply absolute paths to the artifact, the user's exact request, project rules, prior approved artifacts and `parity-inventory.md` where applicable; for design also supply `prototype/` and screenshots. A CLI lane declares the same review path in `deliverables`.

After an artifact returns, the orchestrator invokes an independent cross-side `document-review` before its gate. Supply absolute paths to the artifact, exact user request, project rules, prior approved artifacts, and parity inventory where applicable; for design, include prototype and screenshots. Read-only on source and artifacts; write only `<artifact-stem>-review.md`. Require APPROVED or REVISE, each requirement traced to an artifact section (missing items cite their source), lane-introduced constraints, parity deltas, feasibility evidence, numbered `file:line` findings, review-state fields, `WROTE: <absolute path>` and headline. A CLI lane declares that path in `deliverables`. Use the cross-side fallback rule when needed. The reviewer must not silently weaken requirements. A REVISE verdict goes back for one bounded revision and re-review. Record reviewer family and any weaker-evidence fallback.

## Parallel QA

| Choice      | Independent phase invocations                                 |
| ----------- | ------------------------------------------------------------- |
| `tests`     | `tests`                                                       |
| `logic`     | `review` for code logic                                       |
| `style`     | `review` for public API style                                 |
| `visual`    | `visual-review` for rendered UI                               |
| `reviewers` | `review` for logic and style, plus applicable `visual-review` |
| `all`       | `tests`, `review`, and applicable `visual-review`             |

Run selected independent QA phases in parallel when file ownership permits. Each writes its report; the orchestrator accepts the evidence before completion.

## Compatibility appendix

This is an optional legacy path; active routing uses phase kinds.

The following rows preserve retired aliases, the old capability matrix (**P** primary, **S** secondary, **-** not applicable), invocation context and instruction, and profile timing/read/parallel hints. They are historical compatibility data; active routing uses phase kinds. CLI delegation **P** suited parallel analysis, per-module tests and multi-file reviews; **S** suited occasional subtasks; **-** did not spawn lanes. The batch phase recommends lanes in `batches.md` without spawning; visual review needs browser tools and design needs interactive discovery. See [lane-assignment.md](lane-assignment.md).

| Legacy alias (`subagent_type`) | Phase kind and definition                                                          | Capabilities: code, design, review, plan, research, content, browser, CLI | Invocation: description; context; deliverable; instruction                                                                                                                                                                                                                                                                                                                                                                                                                 | Profile: invoked when; reads; runs alongside                                                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| project-manager                | Retired; alias of `plan` -> `../phases/plan.md`                                    | -, -, -, **P**, S, -, -, S                                                | Create requirements; `**User Request**: "<the user's words>"`<br>`Required Skills: <skill ids or none>`; `task-description.md`; Analyze the request and write the requirements.                                                                                                                                                                                                                                                                                            | FEATURE / DOCUMENTATION / DEVOPS phase 1, or unclear scope; request, `context.md`; —                                                                                                                                               |
| software-architect             | Retired; alias of `architecture` -> `../phases/architecture.md`                    | -, **P**, S, **P**, S, -, -, S                                            | Design implementation / inventory only; `**Requirements**: task-description.md (inventory-only: task.md + context.md)`<br>`**Mode**: plan or inventory-only`<br>`Required Skills: <skill ids or none>`; `implementation-plan.md` (inventory-only: `parity-inventory.md`); Design the technical implementation plan and write `Required Skills:` for downstream phases; inventory-only mode reads OLD code and writes only the parity inventory before design.              | After PM; REFACTORING / DEVOPS; architectural decision needed; inventory-only before design when required, plan after any required Gate 1.7; `task-description.md`, research; inventory-only: `task.md`, `context.md`, OLD code; — |
| team-leader                    | Retired; alias of `batch` for legacy reads; final audit uses the completion phase. |
| backend-developer              | Retired; alias of `implement` -> `../phases/implement.md`                          | Historical capability only                                                | Use phase kind `implement` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                               | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| frontend-developer             | Retired; alias of `implement` -> `../phases/implement.md`                          | Historical capability only                                                | Use phase kind `implement` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                               | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| devops-engineer                | Retired; alias of `implement` -> `../phases/implement.md`                          | Historical capability only                                                | Use phase kind `implement` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                               | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| senior-tester                  | Retired; alias of `tests` -> `../phases/tests.md`                                  | Historical capability only                                                | Use phase kind `tests` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                                   | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| code-style-reviewer            | Retired; alias of `review` -> `../phases/review.md`                                | Historical capability only                                                | Use phase kind `review` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                                  | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| code-logic-reviewer            | Retired; alias of `review` -> `../phases/review.md`                                | Historical capability only                                                | Use phase kind `review` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                                  | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| visual-reviewer                | Retired; alias of `visual-review` -> `../phases/visual-review.md`                  | Historical capability only                                                | Use phase kind `visual-review` for current work.                                                                                                                                                                                                                                                                                                                                                                                                                           | Legacy records only; rename a custom agent                                                                                                                                                                                         |
| researcher-expert              | Retired; alias of `research` -> `../phases/research.md`                            | -, -, -, -, **P**, S, -, **P**                                            | Research X; `**Research Question**: "<the question>"`<br>`Required Skills: <skill ids or none>`; `research-report.md`; Compare the options, recommend one.                                                                                                                                                                                                                                                                                                                 | Technical unknowns, BUGFIX with unknown cause, RESEARCH; question, `context.md`, external docs; —                                                                                                                                  |
| modernization-detector         | Retired; alias of `research` -> `../phases/research.md`                            | -, -, S, -, **P**, -, -, S                                                | Analyze future improvements; `**Changes**: batches.md`<br>`Required Skills: <skill ids or none>`; `future-enhancements.md`; Find follow-up improvements and tech debt.                                                                                                                                                                                                                                                                                                     | Final phase, after QA; `batches.md`, changed files; —                                                                                                                                                                              |
| ui-ux-designer                 | Retired; alias of `design` -> `../phases/design.md`                                | -, **P**, -, S, -, S, -, -                                                | Create design and prototype; `**Goal**: <what to design>`<br>`**Parity**: parity-inventory.md when required`<br>`Required Skills: ui-ux-designer`; `design-spec.md` + `prototype/`; Load `ui-ux-designer` when the host lists it; run niche discovery, build the design system and prototype (README.md + screenshots/); disclose lane-introduced constraints; revise until Gate 1.7 is approved. The visual-review phase still gives the independent dark+light evidence. | CREATIVE; any flow with added/redesigned UI, after required inventory; brand input, references, `context.md`, parity inventory; — (prototype + Gate 1.7 before the next phase of the flow)                                         |
| technical-content-writer       | Retired; alias of `docs` -> `../phases/docs.md`                                    | -, S, -, -, -, **P**, -, S                                                | Create content; `**Design System**: the project's design system in docs/design-system/`<br>`**Goal**: <what to write>`<br>`Required Skills: technical-content-writer`; `content-specification.md`; Load `technical-content-writer` when the host lists it and write design-integrated content.                                                                                                                                                                             | CREATIVE after the design system exists; blogs, docs, scripts; the project's design system (docs/design-system/), brief, source; other content-writer instances                                                                    |

## Outcome reports

- **Subagent outcomes**: if `ptah_outcome_report` is listed, call it once after each Agent run with
  `{kind:'deliverables', target, paths, taskKind, taskId, routingSource}`. Take `target` from that
  run's Agent result: the Ptah `ptah-run: runId=...` tag gives `{runId}`; otherwise use the
  result's `agentId` as `{agentId}`. If neither exists, skip the report. Keep the `runId` with
  each run, including concurrent and repeated runs, and report background runs when their
  completion arrives. `taskKind` is one of `plan`, `implement`, `review`, `research`, `tests`,
  `docs`; use the Gate 0.1 row's `taskKind` and `source` when present. `held` and `queued`
  count as reported; do not repeat the call.
- **Review verdicts**: if `ptah_outcome_report` is listed, call it after each review verdict
  with `{kind:'review', target:{runId:<kept reviewed-run id>}, verdict}`. For a lane run
  without a kept `runId`, use `target:{agentId:<lane agent id>}`. Verdict is `approved`,
  `rejected` or `revise`. Skip either optional tool silently when it is not listed.
