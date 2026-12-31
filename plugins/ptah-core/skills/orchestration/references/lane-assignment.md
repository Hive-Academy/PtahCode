# Lane Assignment

When orchestration work runs on CLI lanes instead of (or under) subagents: who may spawn, what each
kind hands off, what never goes to a lane, and how to run phases — up to a whole task — on lanes.
How to run any lane (discovery, addressing, prompts, resume, review, revise cap) is the
[agent-lanes skill](../../agent-lanes/SKILL.md); nothing here repeats it.

---

## Executor selection

| Executor      | Use when                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task subagent | Work needs deep reasoning, a repo specialist role, or close coordination with this session. Brief it with the context it needs.                         |
| CLI lane      | A fresh agent can complete a written brief: independent review, tests, docs, research, second-vendor opinion, or parallel file-disjoint implementation. |
| Neither       | Q&A or one permitted, localized edit needing no exploration.                                                                                            |

## Who spawns

| Actor               | May spawn                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Orchestrator**    | Every subagent, every batch executor (subagent or lane), every lane a phase is assigned to                                                                    |
| **Team-leader**     | Nothing. It recommends executors in `batches.md`; you act on them                                                                                             |
| **Other subagents** | CLI lanes for their own sub-tasks, when Gate 0.1 left lanes `enabled` or `auto` and the kind is not on the never list below. They own what their lanes return |

## Gate 0.1 outcome

Reuse any matching current phase route from a `Routing:` reminder or make the initial `stage:'gate-0.1'` call to `ptah_route_decide` with the real planned phases, the user
`request`, chosen `taskType` and `depth`, and `phases` (`id`, `kind`, optional `role`,
`reviews`, `shape`, `weight`). After the `batch` kind writes `batches.md`, make one more `stage:'gate-0.1'` call with one phase per batch, its shape and weight, and the same preferences. Re-key each user pin to the `id` of the batch phase it covers and include `pinReason` (e.g. `user: explicitly requested this lane`) on every intentional pin. A current user pin still wins. For one-off ad hoc lane work outside a plan, omit lane selectors and pass phase context (`phase`/`taskKind` and optional `routingContext`) so `ptah_agent_spawn` auto-ranks. `shape` is
`mechanical|logic|contract|test|docs|review`; `weight` is the integer 0-200000 token
estimate for the batch read and write sets from `ptah_count_tokens`, plus 10% framing.
Pass explicit user `pins` and known `preferenceSource`/`preferences` when
available. The default result is a Decision Brief: read `phases[]`, one card per phase
(`phase`, `kind`, `status`, `source`, `do`, `why`, `confidence`, `fallbacks`, `warnings`,
`reviews`, `report`). Act on it as follows:

For fixes, put `Fix <outcome>. Write <paths>. Read <paths:lines>. Verify <focused command>.`
in `ptah_session_start.task` and `ptah_session_send.message`. Pass that brief to a permitted
`ptah_agent_spawn` lane even for several edits in one file. Report missing scope before expanding it.

- A `chosen` card is the executor: spawn with `do.tool` and the card's `do.args` copied as
  they are, plus the phase prompt. `ptah_agent_spawn` takes `task`; `ptah_session_start` takes
  the phase prompt in `task`, plus `branch`; `Agent` takes `description` and `prompt`. Do not hand-assemble
  cli, model, tier, effort, taskKind or route. A user-pinned lane/model wins.
- An `unavailable` card has no `do`; its `exclusion.reason` says why. Follow the existing
  disclosed fallback and record it.
- On a failure, take the first `fallbacks[]` entry whose `on` contains the observed trigger
  (`at-limit`, `spawn-failed`, `spawn-refused`, `run-failed`, `review-rejected`) and run its `do`
  the same way. With no matching entry, follow the disclosed fallback.
- A card's `truncated` names the arrays (`fallbacks`, `warnings`) cut to fit the result budget.
  Such an array is incomplete, not empty: call `ptah_route_decide` again for fewer phases (for
  example only that phase) to recover the entries before you rely on it.
- Act on `warnings[]` by code (for example `near-limit`, `near-limit-concentration`,
  `cold-evidence`, `independence-weakened`, `effort-below-policy`, `no-fallback`,
  `reviews-ignored`, `recent-usage-limit`). A `detail` text explains the code.
- On a review card, `reviews.covers` names the author phases the verdict targets;
  `reviews.authorFamilies` and `reviewerFamily` show the independence.
- Before spawning, read `unavailable[]` (executors removed for every phase) and `lanes[]`
  (limit state and which phases share each lane). Avoid piling phases onto a near-limit lane.
  A lane entry's `modelsAtLimit.models` names provider-scoped model-pool keys, not model ids or
  patterns (for example `antigravity/claude-gpt`, `antigravity/gemini`) — one key per pool the
  provider enforces separately; `modelsAtLimit.window` is the pool's display label (for example
  `Claude and GPT`). A pool key blocks only that pool; the lane can still be spawned for a model
  outside it.
- Report with the card's `report` and the route's `learn.afterRun` (`ptah_outcome_report`).
  After a fallback, report `routingSource:'pin'`.
- Re-decide when a `refreshIf` condition holds or after `expiresAt`.
- Request `detail:'trace'` only to audit or dispute a pick. It nests the full roster row under
  each card as `trace` (candidates, scores, exclusions) and adds `overallSource`,
  `overallConfidence`, `excluded` and `reasons` at the top level.
- Record in `decisions.md`, per phase: phase, `do.tool`, executor, `confidence.band`,
  `confidence.decidedBy` and `warnings`.

Pass `preferences.prefer` selectors as candidate ids or display names, or family or
CLI values (`kimi code` matches a display name). Earlier entries rank higher and add
a boost of 12, 8, 4 or 2 points to the total. A boost never pins a lane.

For system CLI cards other than `claude`, `do.args.model` is absent (the lane default) unless
the decision chose an exact ID from that CLI's live model list. Never invent a model id.
System CLI resolution is request `model` -> `agentOrchestration.<cli>Model` setting -> native
CLI default.

Record the result in `decisions.md` as listed above. Only when the host reports routing is unavailable,
disclose that notice and use unpinned phase-context spawns or reasoned pins.

Record it in `context.md` under `## CLI Lanes`: the preference source, mode (`enabled` / `auto` / `disabled`), the
approval mode (`Approval: lane-review` / `Approval: user`, per
[checkpoints.md § Approval mode](checkpoints.md#approval-mode)) and the `ptah_agent_list` rows verbatim. Then, for `enabled` or `auto`, add this block to every subagent
prompt except batch phase:

```markdown
## CLI Lanes

Mode: <enabled — delegate bounded work by default | auto — delegate when it clearly helps>
Discovered lanes: <the ptah_agent_list rows>
Run lanes per the agent-lanes skill. You own the synthesis: verify lane output before it enters your deliverable.
```

For `disabled`, add nothing and never spawn a lane. Required reviews then use the disclosed same-side
fallback (agent-lanes §6) and the user approves each document gate; in `auto`, required reviews
count as useful lane work.
With `enabled` and a capable spawnable row, scoped tests, research and reviews default to lanes.
The live `ptah_agent_list` rows decide capability and availability; `AT LIMIT` is unavailable
even if its reset reads `reset unknown`.

## Batches on lanes

A CLI lane is the default executor for every bounded batch, sequential or parallel, when the batch
fits the cap and a capable lane is spawnable. Parallel batches still require independent,
file-disjoint tasks. A subagent executor must carry a `Subagent reason`. You spawn and merge
parallel lanes: [phase mode compatibility](phase-mode-compatibility.md#spawning-a-batch-executor).

## What each kind hands off

| Phase kind                      | Hands to a lane                                              | A task line that works                                                                                 |
| ------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `plan`                          | Codebase surveys, dependency and file-structure analysis     | "List every component under `<dir>` grouped by feature. Markdown table: name, path, inputs."           |
| `architecture`                  | Pattern analysis in named modules, dependency checks, spikes | "In `<dir>`, list every DI token, its type, and where it is provided. Flag circular-dependency risks." |
| `implement` (backend/front-end) | Test scaffolding, boilerplate inside the batch               | "Create unit-test scaffolding for `<Class>` in `<absolute path>`: one describe per public method."     |
| `implement` (infrastructure)    | Config and script generation                                 | "Write a multi-stage container file that installs with `npm ci`, builds, and ships a minimal image."   |
| `tests`                         | One lane per module for test generation                      | "Write unit tests for `<file>`: happy path and error cases for every public method."                   |
| `review` (style/logic)          | One lane per file across many files                          | "Review `<file>` for naming, error handling and type precision. Numbered issues with line references." |
| `research` (technical unknown)  | Separate aspects of one question in parallel                 | One lane on the external API surface, one on how this codebase already uses it.                        |
| `research` (modernization)      | One lane per module                                          | "Analyze `<dir>` for deprecated APIs and outdated patterns. Prioritized list."                         |
| `docs`                          | Feature research and section drafts                          | "Read `<dir>` and summarize its capabilities and integration points for developer docs."               |

## Capability rule and lane limits

The router does not refuse a lane by phase name. A phase that needs a capability goes to a
candidate whose effective tool list has it: `visual-review` and `design` need `browser` (a
`ptah_browser_*` tool). A candidate without it is not selected. When no candidate has it, the
router stops the phase with a clear reason (`missing-capability` or `capability-unknown`); it
does not fall back to an incapable candidate. A pin to an incapable candidate gives
`pin-unavailable` with the reason.

These items stay off lanes for other reasons:

- Requirements and plans that pass Gate 1 / Gate 2 (`task-description.md`, `implementation-plan.md`) as a
  subagent's _own_ deliverable — lanes may gather inputs, the subagent writes and owns the document.
  A phase assigned wholly to a lane (below) is the exception, and still passes Gate 1 / Gate 2.
- Git commits, and anything that asks the user.
- `design` discovery with the user — it is interactive. A lane can do the non-interactive design
  work when it has the `browser` capability.
- Final security-critical decisions. A lane document review may approve Gates 1, 1.7 and 2 in
  `lane-review` mode ([checkpoints.md § Approval mode](checkpoints.md#approval-mode)); in `user`
  mode its findings are advisory and you present them at the user gate. A review that needs
  evidence or tools the lane lacks states that limit and uses the agent-lanes §6 fallback instead of
  asserting approval. Design document review checks the spec, prototype and supplied evidence; it
  does not replace the browser-based visual review of the built UI.

---

## Assigning phases to lanes

Any phase can run on a lane instead of a subagent: PM, architect, a batch, a review. When every
authoring phase is a lane, the whole task runs on external lanes — a relay. Document reviews for
Gates 1, 1.7 and 2 use an independent reviewer on the opposite execution side unless a disclosed
fallback or a user-pinned same-side reviewer applies (agent-lanes §6). Shipping-code reviews use
an independent capable reviewer from a different family than the implementer when available. A whole-phase
lane still respects the batch cap (≤6 files, ≤2 libs, one scoped verification per batch). Lanes
have no tool-call ceiling; Ptah stops a lane only on a repeated-call loop (agent-lanes §8), so work
is split by scope, not by call count: an implement phase larger than one batch is spawned as
several sequential lanes, each with its own file list, not one long lane. Each lane writes its
deliverable early as a skeleton and fills it in as it goes, so any stop leaves usable output.

| Phase             | Deliverable                                                                                     | Default executor source when the user names none                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan`            | `task-description.md`                                                                           | Matching phase route from `ptah_route_decide` (or unpinned auto-rank with phase context)                                                                  |
| `architecture`    | `implementation-plan.md`                                                                        | Matching phase route from `ptah_route_decide` (or unpinned auto-rank with phase context)                                                                  |
| `implement`       | code in place + a report with evidence per task; **you** record `batches.md` after verifying it | Matching phase route from `ptah_route_decide` (or unpinned auto-rank with phase context)                                                                  |
| `review`          | `code-logic-review.md`                                                                          | Router-selected independent lane from a different family than the implementer; same-family exception requires a specific reason and weaker-evidence label |
| `document-review` | `<artifact-stem>-review.md` per plan, design and architecture artifact                          | Router-selected opposite execution side from the author, with the disclosed fallback in agent-lanes §6                                                    |

### Live phase-kind roster

- **Pinned** by the current user → verify availability in `ptah_agent_list`, pass the pin with `pinReason`
  (e.g. `user: explicitly requested this lane`), and use it when spawnable and capable. If the named lane
  is absent, stop and ask; do not invent a row.
- **Not pinned** → reuse the matching current phase route from the `Routing:` reminder or call
  `ptah_route_decide` with real phases (`stage: 'gate-0.1'`). For one-off ad hoc work, omit lane selectors
  and pass phase context (`phase`/`taskKind`, optional `routingContext`) so `ptah_agent_spawn` auto-ranks
  using host facts. Use `ptah_agent_list` for availability evidence only — never rank its rows manually or
  carry a fixed vendor list. For shipping-code review, keep a different family from the implementer; for
  document review, keep the opposite execution side from the author. Record `Review family` and the actual
  author/reviewer families.
- Record `phase → lane → model` in `context.md` and announce it as a table before spending.

Fill this roster from the `ptah_route_decide` Decision Brief (or current `Routing:` phase route), using `ptah_agent_list` only to verify availability — never a fixed vendor list:

| Phase          | Routed phase card          | Spawn args from route card | Deliverable              |
| -------------- | -------------------------- | -------------------------- | ------------------------ |
| `plan`         | `<chosen route card>`      | `<copied do.args + route>` | `task-description.md`    |
| `architecture` | `<chosen route card>`      | `<copied do.args + route>` | `implementation-plan.md` |
| `implement`    | `<chosen route card>`      | `<copied do.args + route>` | code + report            |
| `review`       | `<independent route card>` | `<copied do.args + route>` | `code-logic-review.md`   |

For shipping code, try `other family same capability`, then `same family other provider/model`,
then an independent `subagent` when no eligible lane can review. The latter two require a
specific exception reason and a weaker-evidence label. Record `Subagent reason` when falling back
to a subagent; never claim an unavailable review occurred. An in-process subagent reviewing code
written by an in-process subagent of the same family also needs the reason and label. For document
Gates 1, 1.7 and 2, keep the opposite-side protocol in [checkpoints.md](checkpoints.md#cross-side-review-protocol):
a same-side review goes to the user rather than approving the gate in `lane-review` mode.

### Constraints that survive pinning

1. The review lane is never the implement lane — review independence per agent-lanes §6.
2. Every gate stays with you: Gate 1 after the plan, Gate 2 after the architecture, approved before
   the next phase — by the cross-side reviewer in `lane-review` mode, by the user in `user` mode or on
   escalation. A lane returning `## Clarifications Needed` goes through Gate SR.
3. A phase you write in-process, because no suitable lane exists, is labelled as not an outside
   opinion in the summary.
4. Every plan, design and architecture artifact gets a cross-side document review before its gate
   (agent-lanes §6). A pinned roster that names no reviewer still gets one; the writer never
   reviews its own artifact.

### Flow

1. Create the task folder ([task-tracking.md](task-tracking.md#new-task)), or use the one the
   prompt says already exists.
2. Announce the roster, phase count and call count; get the go-ahead — this writes code.
3. For each phase in order: invoke the author with the prior approved artifact as an absolute input
   path, run the required independent review, pass the gate per the approval mode, then pass the
   approved artifact on.
4. Implement runs in place on the active branch. Use a worktree only if you fan one phase out to
   several lanes; say so and the added cost.
5. When the implement phase is the risky one, run implement + review as the `tribunal` skill's
   Crucible loop instead of a single review pass.
6. Verify with the project's typecheck, tests and lint; if review found a real defect, send it back
   per agent-lanes §6. Summarize which lane produced what, link every artifact, present the diff.
   Never commit without the user.

## Pre-flight routing

The host may already have run pre-flight routing. When a `Routing:` system reminder
is present, reuse its `taskType`, `depth`, and any matching current phase route
(`route: { routeId, phaseId }`) unless the user says otherwise; do not call stage
`pre-flight` again. When the reminder shows only labels, select the task pack and
establish its real planned phases first. Once planned phases exist, call
`ptah_route_decide` with those phases (`stage: 'gate-0.1'`) to route the plan, only for phases that
have no matching route in the reminder.
For one-off ad hoc work, omit lane selectors and pass
phase context (`phase`/`taskKind` and optional `routingContext`) so the router auto-ranks;
supply `pinReason` for any intentional pin, including an explicit user request. Otherwise,
call `ptah_route_decide` once with `{stage:'pre-flight', request}` and use non-null
`taskType.value` and `depth.value` (falling back to the classification rules in SKILL.md only for null values
or when routing is unavailable in this host). An explicit user choice wins. Record the
choice and any user override in `decisions.md`, along with each answer's `source`,
`confidence`, `fallbackCause` and the decoded `modelProposal.value` with its threshold,
plus `reasons` and `usage`.
