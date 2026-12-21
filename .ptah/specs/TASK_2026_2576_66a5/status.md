# Status — 2026-12-21, Phase 4 (version 1 implementation) in progress

The Phase 2 hold was lifted by the user, and the "no product code" limit was lifted for version 1
of the New Project flow. Phases 1 to 3 are finished. Phase 4 is the current work.

## Phase 4 — version 1 implementation

Scope the user authorized: the architect identity, the commodity order with no hidden vendor
default, a UI/UX stage using the existing skills, and the `AskUserQuestion` timer kept. The
knowledge memory and its storage stay out of scope, with a named seam in the plan (section 10.3).

| Item | State |
| ---- | ----- |
| Five skill slots reach a new workspace | **Done.** `StackSkillSet` gains `design` and `surface`; all three profiles filled; `collectProfileSkillSlugs` returns five. |
| Architect identity in the seed prompt | **Done.** `NEW_PROJECT_IDENTITY`, six commitments, ahead of the steps. Bulleted, not numbered, so the procedure steps are the only numbered list. |
| Reordered procedure steps | **Done.** Ten steps, eleven with a design skill installed. Round 1, then Round 2a, then the domain model with classification, then the sourcing pass, then the record, then the layout, then design, roadmap, scaffold, AI team. |
| Stage A workflow rewritten | **Done.** `stage-a-workflow.md` carries the Round 2a split, the seven-step sourcing order, the timer rules, and the record fields. `init-saas.md` and both copies of `strategies.md` follow it. |
| Subdomain classification | **Done.** `ddd-architecture/SKILL.md` gains the class table and the "a class must have a consequence" rule. |
| The ORM in a domain interface | **Done.** `repository-pattern.md` specifications now carry domain criteria; the ORM translation moved to infrastructure. |
| Vendor-neutral environment keys | **Done.** `workspace-setup.md` writes a key only for an adopted capability. |
| Stage B guard | **Done.** The same paragraph at the top of eight handoff skills. |
| Skill-mirror gate | **Done.** `scripts/validate-skill-mirrors.mjs` over 20 paired skills, wired into `content-manifest.yml`, three known-drifted files baselined with a rot guard. |
| `content-manifest.json` | **Regenerated.** It was stale, so CI would have failed on the first push. |
| Scoped checks | **Pass.** Tests `1 task: 1 succeeded`; lint and typecheck `4 tasks: 4 succeeded`; `eslint` and `node --check` clean; mirror gate and manifest check clean. |
| Independent code review | **Running** (antigravity, whole diff). |
| Commit, push, pull request, CI | Not started. |
| One comparison run in the dev instance | Not started. Announced before it begins. |

The re-review of `visual-architect-plan.md` returned REVISE. Every Blocking and Serious finding is
now fixed in the plan, and the fixes changed the implementation in four places: the record keeps
the version 1 grammar with three fields added rather than a new `tech-decisions` fence; the timer
rules gained a fourth rule that ends the turn on a deferring answer; the mirror gate moved from
`validate-deps` to `content-manifest.yml` with a baseline; and four offenders that were called
Stage B are Stage A and are therefore inside version 1. Decisions 30 to 39 in `decisions.md`
record each reversal with its evidence.

## Phase 3 — visual architect, complete

The user's direction: keep the workflow and the `AskUserQuestion` timer. Fix the presentation and
the vendor defaults. No product code, no push, no pull request.

| Item | State |
| ---- | ----- |
| 1. Prototype that teaches the domain model | **Published.** `prototype/index.html`, artifact `e0753f58-781e-4960-bc10-53f72d52bd84`. Checked in a browser in both themes; 4 screenshots beside it. |
| 2. Evidence for why the flow produced no visual | **Done.** Tool present, `PTAH_UI_HINT` present, `surfaceHookGuidance` returns NULL for the seed prompt and injects for an ad-hoc request (probe run against the real module). `buildProcedureSteps` asks for no visual. |
| 3. The plan | **Written and reviewed twice.** `visual-architect-plan.md`; `visual-architect-plan-review.md` (REVISE, 3 Blocking, fixed) and `visual-architect-plan-rereview.md` (REVISE, fixed in Phase 4). |
| 4. Payments as the worked example in the prototype | **Done.** `research-payments.md`, official sources, check date 2026-12-21. |
| 5. Skill vendor-default audit | **Done.** `skills-vendor-audit.md`, 143 findings across 34 skill and file pairs. Audit only at the time; the skills are changed in Phase 4 under the user's later authorization. |

New user requirement of 2026-12-21: a tool named in a skill example must not become the user's
choice. The agent keeps the pattern and discusses the tool with real options. Recorded as
decisions 12 to 14 in `decisions.md` and as section 3 of `visual-architect-plan.md`.

## Phase 1 — complete, extended once with user evidence

The baseline run is finished and written up in `baseline-findings.md`, with `evidence/`.

Added on the user's instruction after the first report: sections 7 to 10 of
`baseline-findings.md` record the user's own feedback on the question format, the full
seven-question inventory with every option and explanation, which questions a non-architect can
really answer, and the `AskUserQuestion` timeout behavior. Section 9 is a new defect in its own
right: the card always displays `No timeout` while a five-minute timer auto-picks the first
option of every question. No live expiry was run; the behavior is confirmed by the code path and
by 24 of 24 passing tests in `ask-user-question.service.spec.ts`.

Two facts about the run that limit it:

- The roadmap step was never reached. The agent paused after the domain model to ask four
  follow-up questions and waited for a "go".
- At 9:18 PM a user turn appeared that this session did not send (a request for an HTML visual),
  and at about 9:24 PM the dev instance was closed by someone else. The run is a clean baseline
  only up to the domain model. Everything in `baseline-findings.md` §3 was captured before 9:18 PM.

## Phase 2 — complete as written, now frozen

Phase 2 had already finished before the user's stop message arrived. Nothing further was started
after it. No product code was changed, and nothing was committed or pushed.

Documents on disk, all reviewed:

| File | State |
| ---- | ----- |
| `task-description.md` | revised once after `task-description-review.md` (verdict REVISE) |
| `implementation-plan.md` | revised once after `implementation-plan-review.md` (verdict REVISE) |
| `implementation-plan-rereview.md` | verdict APPROVED, all findings FIXED |
| `decisions.md` | pre-flight and scope decisions with evidence |
| `research-report.md` | dated third-party citations |

**Where to pick it up.** The plan is approved by review but NOT by the user. Eight owner decisions
are open; they are listed in the plan's "Risks and open decisions" table, each with a
recommendation. Nothing may be implemented until the user answers those and approves the plan.

## Two corrections already folded into the documents

- `keepSelected` (`libs/backend/harness-sync/src/lib/state/skill-sync-gate.ts:193`) unions slugs
  and writes nothing under `all` mode. It does not prune. A new project still ends with three
  skills because its derived selection starts empty. `baseline-findings.md` carries this.
- ~~The claim that Paddle's acceptable-use policy excludes marketplaces rests on a search snippet
  with the page never opened. Treat it as unverified.~~ **Settled on 2026-12-21**, see
  `research-payments.md` §1. Paddle's own help-centre acceptable-use page (last updated
  2026-04-13) bans "any product or service that enables non-Paddle Sellers to sell products and
  services to customers" and names digital marketplaces. Polar's acceptable-use page carries the
  same two exclusions. The legal-site URLs return 404; the help-centre page is the source. The
  other verified payment disqualifiers stand: Stripe Managed Payments does not support Connect,
  and Lemon Squeezy closes 2027-03-31.

## Cleanup done

- The dev Electron instance this session launched is down. No process holds
  `/tmp/ptah-baseline-udd`, and the CDP port 9333 is closed.
- All six CLI lanes finished with exit code 0. None is running.
- The user's installed Ptah app was never touched and is still running.
- The test project workspace `<baseline-runs>/community-platform` is left in place
  as evidence. It is outside the repository and contains no product code.
