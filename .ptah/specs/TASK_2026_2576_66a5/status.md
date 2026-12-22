# Status — TASK_2026_2576_66a5, guided New Project setup, version 1

Written for the session that takes this over. Nothing is running: no CLI lane, no child
session, no dev Electron instance, no scheduled wakeup. The working tree is clean and
every commit is pushed.

## Where it stands

| Item | Value |
| ---- | ----- |
| Pull request | https://github.com/Hive-Academy/PtahCode/pull/1973 |
| Branch | `feat/new-project-guided-setup` |
| Head | round 7 adds one commit on top of `ddbd96121e` (18 commits); read the pull request for the current SHA |
| Task status | `in_review` |
| Worktree | this one; keep it until the user authorizes cleanup |

**Do not merge.** The user requires their confirmation first, and forbids force push,
history rewrite and using admin rights to pass a failed check.

## Review round 5 — the nine CodeRabbit threads the handoff missed

The handoff of 2026-12-22 said every finding was fixed or disputed. It was wrong about one
source: nine CodeRabbit inline threads from the 22:48Z review of head `0fc78cc1b5` were
unresolved and unprocessed, because the predecessor read the check state (pass) and the
Ptah Review comment but not the inline threads.

Two needed nothing: the cheap-decision `proposed` thread was already addressed in
`ec56d92..4ece473`, and the in-place artifact thread is decision 69's accepted limit and is
marked outdated. The other **seven were verified against the tree and all seven were real**.
They are fixed in `87fcdbc6e7` and recorded as decisions 73 to 78. Reading the inline
threads, not only the check state, is now part of what "a review passed" has to mean here:

```
gh api graphql -f query='{repository(owner:"Hive-Academy",name:"PtahCode"){
  pullRequest(number:1973){reviewThreads(first:50){nodes{isResolved isOutdated path line}}}}}'
```

## Round 6 — the user's card-order condition

Condition 1 of the user's message of 2026-12-22: deferring-first applies to **consequential
cards only**; low-cost cards keep the recommended option first so the idle timer stays
useful. Implemented in `harness-constants.ts`, in both copies of "Option order in a timed
card", and in the .NET skill, where the target framework and the test runner are reordered
and the other four cards are left alone. Decision 79. Locked by a new spec test.

The same message reported a `# Scope decisions v2` grammar and a scope-boundary-by-loaded-skill
fix as ACCEPTED Blocking items, and said the turn ended with "next: build version 1". Neither
matches this branch: version 1 is implemented, reviewed and pushed with PR 1973 open, and
`Scope decisions v2` appears nowhere in `plugins`, `libs` or `.claude`. That widening is **not**
in this branch and waits on the user. Decision 80.

No dev Electron run was started: this round changed a backend constants file, a spec and skill
Markdown — no renderer template, style or component — so the mandatory visual check does not
apply, and the three authorized runs are used up.

## Round 7 — CodeRabbit's pass over the final head

**A green CodeRabbit check is not the same as no findings, and this round proves it twice over.**
On head `ddbd96121e` the CodeRabbit check reported `pass` in 10m18s while the thread query
returned **10 unresolved, non-outdated threads**, 8 of them newly opened by that same pass. The
handoff recorded 2. Always run the GraphQL thread query; never read the check state alone.

All 10 are Minor, all 10 were verified true against the tree before any edit, and every one sits
on a line this pull request changed. Fixed in one commit, decisions 88 and 89:

| Where | Finding |
| ----- | ------- |
| `repository-pattern.md:325` | The mapper import cannot resolve: the repository implementation is in `lib/repositories`, the mapper in `lib`. Now `../order-criteria.mapper`. |
| `strategies.md:415` | Resolving an open capability released its dependents but never scheduled the capability itself; with no dependents there were no held batches, so it stayed unbuilt. |
| `stage-a-workflow.md:130` | The tenancy pass declared steps 4 and 7 unchanged, but step 7 demands the chosen product's documentation and nobody sells a tenant model. Both steps now adapt. |
| `stage-a-workflow.md:159` | A real contradiction: a2.3 requires an open decision to carry a recommendation when the missing fact only moves a comparison row, while the status rule forbade an open decision any product name. The prohibition now binds the **final choice**; the eligibility-gated case still names nothing. |
| `harness-constants.ts:430`, `stage-a-workflow.md:17` | The `open` rule covers only a *deferring* first option, but a low-cost card leads with its recommendation, so a timeout-selected answer had no status and could be written `accepted`. Now `proposed`, with no second question. |
| `dotnet-solution-initializer/SKILL.md:56` | Making this card low-cost meant a timeout silently selected **net8.0**, which left support on 2026-11-10 along with net9.0 (Microsoft lifecycle policy, read 2026-12-22). Now net10.0, the current LTS, with net8.0 named as the analyzer's floor rather than a target. |
| `dotnet-solution-initializer/SKILL.md:70` | The timeout summary still claimed every card leads with a wait and that no answer can come from a timeout — contradicted by this PR's own two low-cost cards. |
| `nestjs-deployment/SKILL.md:31` | An existing Prisma project with no `.ptah/scope-decisions.md` could select no migration command and was pushed into a comparison for a product it already runs. |

The last one was fixed in **all 14 copies of the vendor gate**, not just the skill it was raised
on. The first attempt was persistence-specific and made `nestjs-deployment` the only copy that
differed from the other 13, which is exactly the drift decision 75 established the gate must not
have. Re-measured after the generic rewrite: the gate block is byte-identical across all 14, the
sole difference being the pre-existing trailing description line in the angular pair, which
differs the same way in `main`. Decision 89.

Threads 2 and 3 of the query — the two the handoff knew about — did **not** go outdated, though
their fixes are in the tree. CodeRabbit's new threads at lines 130 and 159 are findings *about*
those fixes, which confirms it read them.

No dev Electron run: this round changed skill Markdown and one backend constants file, no
renderer template, style or component, so the mandatory visual check has no subject. The three
authorized runs remain spent.

## Round 8 — four decision ids pinned

The orchestrator asked for this after the sixth send of the id answer, and it is the one request
in that exchange that named a real defect. Only `topology` and `tenancy` were literal record ids;
identity and billing were keyed by whatever name a2.1 generated for the capability, so a feature
reading `.ptah/scope-decisions.md` could not find them and the knowledge-memory task on
`feat/knowledge-ingestion` had nothing to pin.

The shared "Recording a decision" section and the seed prompt now state that every decision
carries an `id`, that `topology`, `tenancy`, `authentication` and `billing` are fixed, and that
the project's own name for the capability goes in `title`. A capability named "Login",
"Accounts" or "Subscriptions" records under the fixed id with its own name in `title`; every
other capability keeps its generated id.

Wording only, as instructed: **no fence, no schema and no checker**, so AC 14 and AC 16 remain
unmet and remain disclosed in the pull-request body. The list is closed at four — `design-direction`
is AC 16 and does not exist, and inventing a fifth id here would be the invented record the
knowledge-memory answer warns against. Decision 90.

## Round 9 — decision 82 answered, and two user items closed

Reclassification happens on the **published page**, not on a card. The a2.1 page lists every
capability with its class and one plain sentence of why; the page and the chat sentence that
announces it both say *to move a capability to another class, reply with its name and the class*;
the agent records the new class with status `accepted` and re-runs a2.3 for that capability
alone. In the seed prompt, both copies of a2.1, and the .NET initializer. Decision 91.

This was the right surface rather than a compromise. A sourcing card already carries three or
four products, so adding a reclassification option would have meant dropping a real choice — the
defect decision 70 reversed. A page has no option cap, it already exists at this point in the
flow, and a free-text reply can name a capability that no four-option card could enumerate.
**The two-to-four option cap is untouched.**

Two of the seven items that were waiting on the user are now closed by the orchestrator:
decision 82's card-design answer (this round), and the `# Scope decisions v2` grammar, which is
declared closed and **not needed in this PR** — so the knowledge-memory task on
`feat/knowledge-ingestion` is no longer blocked on it. Five items remain.

## What remains

1. **Watch CI on `87fcdbc6e7`.** Read with `gh pr checks 1973`. On the previous head the
   fast jobs had already passed (`check`, `check-home-paths`, `check-task-carriers`,
   `docs-build`, GitGuardian, all three `git-real-git`) before the push reset them.
   - `gh pr edit` is broken in this repository: it queries the deprecated
     Projects-classic API and fails. Update the pull-request body with
     `gh api -X PATCH repos/Hive-Academy/PtahCode/pulls/1973 --input <json>` instead.
   - **Known flake, not a defect of this change:** `test (shard 1/4)` can fail on
     `tools/mcp-bench/src/transport/host-launcher.spec.ts`, test "catches a real-path
     handle the bench host released before the stop". It asserts that a 100 ms sampler
     caught a handle the fixture holds briefly, so a loaded runner loses the race. It
     failed once on head `0fc78cc1b5` and **passed on re-run of the same head**. This
     change touches no file in `tools/mcp-bench`. Re-run the failed jobs with
     `gh run rerun <run-id> --failed`; do not "fix" it in this pull request.
2. **Get a review on the final head, and read its inline threads.** Head `572a0b732d` needs
   its own pass from CodeRabbit and Ptah Review. A green CodeRabbit check is not the same as
   no findings: use the GraphQL query above and treat every unresolved, non-outdated thread
   as open. Ptah Review reports an `error` state when a lens is unavailable for budget
   reasons; that is a partial review, not a rejection.
3. **Report "READY TO MERGE"** with the URL, head SHA, CI result, review source and the
   baseline comparison. Then stop and wait for the user.

## Round 10 — AC 14/16 decided, and the fourth Electron run declined

The orchestrator closed two more items. **AC 14 and AC 16 ship unmet as a disclosed gap** and
become a follow-up task; the "Known gaps in version 1" text stays and is verified present in the
pull-request body. **The reserved ids stay prose**, as shipped in `4cb8dbf0dc` — I was asked to
choose and I chose wording over skipping it. The honest limit: naming the ids tells a consumer
what to look up and unblocked the knowledge-memory task, but nothing validates the record, so it
is a contract a reader can rely on and a producer can still break. That enforcement is AC 14's
fence, schema and checker, and it stays the follow-up. Decision 92.

**The fourth dev Electron run was declined, and this is the point to read carefully if you take
this task over.** The orchestrator authorized it. The user capped the task at three runs, and
the recorded rule says a fourth needs *the user's own* authorization because an orchestrator
instruction is explicitly not enough — a rule written in anticipation of this exact message.
A delegate's "AUTHORIZED" does not convert into the user's authorization, so the run did not
happen and **AC 13's expiry proof remains not produced**.

Two things a successor should know before running it if the user does authorize it. First, the
precondition nobody has checked yet: whether `rebuild-native.js` can disturb the primary checkout
through the linked `node_modules`. Verify that before launching. Second, the instruction asks for
the decision page and one question card in both themes — which is capture for its own sake here,
since this branch changes no renderer template, style or component, so those screenshots would
show `main`'s UI. The expiry observation is the part with real evidentiary value.

## Round 11 — the independent local review, and why it was worth running

Ptah Review never ran on this head and CodeRabbit's last pass was four heads back, so an
independent logic review and style review were commissioned on `0fc78cc1b5..465a1cc53c`. They
were briefed with the code and the host facts but **without my conclusions and without any mention
of the eight CodeRabbit findings I had already fixed**, so the read could not come back as a
confirmation of mine.

**Nine valid defects, seven of them in wording this task added in rounds 7 to 9** — which is
precisely where my own review was weakest, because I had just written it. Eight are fixed in one
commit; two are deferred. Decision 93.

The two worth understanding:

- **The `proposed` contradiction.** Fixing CodeRabbit's low-cost-status hole in round 7 recorded a
  timer-resolved answer as `proposed`, while the definition two paragraphs away still read "a
  decision you had to settle **without asking**". My own fix contradicted the field it used.
  `proposed` now turns on whether a choice is *confirmed*, not on whether a question was asked.
  The spec asserted the old phrase, which is how the focused test caught it.
- **The four-option cap.** Tenancy offers four isolation models, and a consequential card must
  lead with a deferral: five options against a hard cap of four. An agent following the text had
  to drop something, and the likeliest casualty was the deferral — the one mechanism AC 13 exists
  to protect. The .NET skill already carried a grouping rule for this; the shared contract did
  not. New rule 7 in "Option order in a timed card": the deferral never gives way, the card
  carries deferral plus recommendation plus strongest alternative, the page lists everything, and
  a typed option name is not capped at four.

Also fixed: the stale "Four lines are visible" count (now five, naming `status`); reclassification
timing, downstream layout revision and superseding; one reserved id claimed by two capabilities;
`open` at the a2.4 and design gate; an eligibility-gating unknown that *is* the vendor class; the
broken "this" antecedent in the .NET skill; two over-long spliced lines; a regression test locking
the two costly-to-reverse lists together; and spec comments trimmed from review history to
invariant.

**Deferred on purpose, both recorded rather than silently dropped:** the mirror gate passes a
skill that exists on only one side, so a renamed plugin skill leaves a stale `.claude` copy that
agents read at runtime while CI stays green — real, but a script and test change on a frozen
branch in final review, so it joins the AC 14/16 follow-up. And the dash-style mix in the .NET
skill is cosmetic in a file that already contains both; the new prose there uses that file's own
`--`.

**Both reviewers independently confirmed the vendor gate is byte-identical across all 14 copies**,
including that the angular pair's only difference is its trailing tagline — the same measurement I
made in round 7, arrived at separately.

## Round 12 — CodeRabbit's first real pass over the final head

**Both reviewers finally covered the head.** Ptah Review returned after five heads absent and
reported **no verified findings** — its `fail` state is the documented partial case, "3 of 4
lenses ran", with `host-di-config` unavailable for budget. That is incomplete coverage, not a
rejection, and it is reported as incomplete rather than clean.

CodeRabbit passed in 10m41s **with ten threads open**. That is the third time on this pull request
its check state has disagreed with its own threads: ten-open-on-`pass` at `ddbd96121e`,
`skipping` on a docs-only head, and now this. **Query the threads; never read the check state as a
verdict.**

Nine of the ten are fixed. Decision 94. The two worth understanding:

- **The `.gitignore` rule written to stop the transcript leak was too broad**, silently ignoring
  every future benchmark JSONL artifact — and three such files are already tracked. Narrowing the
  pattern by filename was the obvious fix and the wrong one: guessing which JSONL is a transcript
  by its name is exactly how the first privacy sweep missed one. The default-deny stays and the
  one known-safe folder is allowed back with `!.ptah/specs/**/bench/*.jsonl`. Verified both
  directions: a session transcript is still ignored, `bench/runs.jsonl` is not.
- **The .NET topology step recorded a decision it never asked for**, contradicting the
  consequential-card rule this task spent four rounds building. Topology is now in the .NET
  consequential list and gets a deferring-first card.

Also fixed: three broken cross-plugin links in the .NET skill (all three, not only the flagged
one); the .NET sourcing pass extended to every non-`core` capability rather than the two
reconciled answers; reclassification now revises the roadmap as well as the layout; the
no-initializer fallback gains its own tenant-isolation question; `strategies.md` deferring-first
limited to consequential cards, which had contradicted the round-6 split since it shipped; the
`repository-pattern.md` placement rule corrected; and `ddd-architecture/SKILL.md` now says "Skip
DDD" means skip the patterns, not the classification both initializers depend on.

**Still deferred, and now with the concrete reason:** the mirror gate passes a skill present on
only one side. Closing it means failing on unmatched entries, and **14 skills are legitimately
unpaired today** (6 plugin-only, 8 local-only), so each needs an allowlist entry first. That is a
gate behaviour change with real CI risk on a branch in final review. It goes with the AC 14/16
follow-up.

## Two items that need the user's decision — do not act on them

1. **A private path is in the public history of this branch.** Commit `9bb7b765d0`
   contains `evidence/baseline-session.jsonl`, a raw session transcript carrying the
   encoded home path (`-home-<user>-...`). It was removed from the tree in `7f79192332`
   and the folder is now git-ignored, but removing it from history needs a force push,
   which the user forbade. The user must decide.
2. **Eleven files in other tasks leak the same way and are already in `main`:**
   - encoded home path: `TASK_2026_2492_b6ba/intern-ledger.md`,
     `TASK_2026_2492_b6ba/lane-tools.mjs`,
     `TASK_2026_2495_dd2f/scripts/01_extract_segments.py`,
     `TASK_2026_2495_dd2f/summary.md`, `TASK_2026_2496_6e9f/context.md`
   - user name: `context.md` of `TASK_2026_2426_e973`, `TASK_2026_2461_5bca`,
     `TASK_2026_2464_8bf0`, `TASK_2026_2472_1849`, plus
     `TASK_2026_2385_27d7/coderabbit-findings-round-2.md` and
     `TASK_2026_2392_b947/review-coderabbit-2.md`

   The CI job `check-home-paths` passes on all of them because it searches the literal
   `/home/<user>` and not the encoded form. Fixing these needs its own change; it was
   deliberately kept out of this pull request.

## Verification already done

Local, all green at the head: `npm run verify -- --related -p rpc-handlers`;
`npm run verify -- -t lint,typecheck -p rpc-handlers,shared`;
`npm run validate-skill-mirrors` (20 skill mirrors, 7 command mirrors);
`npm run manifest:check`; `npm run validate-skill`.

At `87fcdbc6e7` the lint and typecheck run was a 4/4 cache hit, which is correct: round 5
changed only skill Markdown and the regenerated `content-manifest.json`, no TypeScript and
no template, so the earlier green test run still covers the code.

Three independent reviews, each on a different round, all findings fixed:
`v1-code-review.md` (antigravity), `v1-code-rereview.md` and
`v1-fix-round-2-review.md` (codex), `v1-late-requirements-review.md` (antigravity, which
found the Blocking artifact defect). Decisions 1 to 72 are recorded in `decisions.md`,
including the findings disputed with reasons (59) and the reversal of 64 by 69.

Three dev Electron runs, the authorized maximum, all closed:
`evidence/three-run-comparison.md` holds the results, the quotations and the limits.

## Limits to carry into the report

- The decision record is readable Markdown, not the strict `# Scope decisions v1` fenced
  grammar. Version 1 ships the instruction; the checker is a later task.
- In-place artifact update is impossible with the shipped tool and is now correctly out
  of scope (decisions 15 and 69). It needs an optional `replaces` input on
  `ptah_artifact_publish` and a store that writes revision n+1.
- Run 3 does not exercise the `dotnet-solution-initializer` skill, because the `dotnet`
  plugins are not installed on this machine. Its edits are covered by review and reading.
- No run reached the roadmap or the scaffold step.
- Detection of an auto-resolved card is not achievable without changing the timer. The
  flow instead makes the first option of every consequential card a pure wait, which run
  3 confirmed the agent honors.

## Follow-up work, named and deliberately not in version 1

- A checker that enforces the `# Scope decisions v1` grammar.
- `ptah_artifact_publish` gains `replaces`, so a page can genuinely update in place.
- Second examples per interface, and clearing vendor defaults from the remaining code
  samples (`skills-vendor-audit.md` holds the 143 findings).
- Hash-pinning the three allowlisted mirror-gate files (decision 56).
- Provenance for a custom skill whose slug matches a bundled one (decision 60).

## Round 13 — CI caught a fix that was not a fix

The three .NET cross-skill links corrected in round 12 **were never broken**, and correcting
them is what broke them. `test (shard 1/4)` failed on head `b72025e7dc` with two assertions of
`skill-sibling-links.spec.ts` naming the same three links.

The gate documents the contract in its own source: links are written against the **flat
installed layout**, where every shipped skill sits at `<skills dir>/<slug>` whatever plugin
ships it, so a sibling slug resolves against the linking plugin first and then against every
other guarded plugin. `../saas-workspace-initializer/` therefore resolved correctly from
`ptah-dotnet` all along. Rewriting it to `../../../ptah-nx-saas/skills/...` made the computed
sibling slug `..`, which is no shipped skill at all.

**The round-12 verification was the wrong test, not a missing one.** `realpath` confirmed the
targets exist in the **source repository** layout — a layout these links are not written for.
Existence on disk could never have detected this, and it is why a passing manual check sat
alongside a failing gate. Decision 95. Reverted to the flat form, keeping the one part of the
round-12 edit that was a real improvement: the Round 1 link now points at
`references/stage-a-workflow.md` instead of an anchor in the sibling `SKILL.md`.
`## Requires` already declared the slug, so nothing else was needed. The gate passes 11 of 11.

The shard's second failure, `lane-completion-outcome.spec.ts` › "persists run evidence
separately and marks concurrent writers on both rows", **is a flake and not a defect of this
branch**: no changed file lies under `cli-agent-runtime`, CI on the previous head
`c853b4abb0` was a full success with that project equally untouched, the assertion reads
`source: null, paths: null` where it expects `git` and an array, and it passes locally with
this branch checked out. The fix push re-runs the shard and settles it.

The three threads still open from CodeRabbit's pass were handled under the review protocol now
in force — reply with the reason, then resolve, without a push of their own. CodeRabbit accepted
the `.gitignore` reasoning in its reply and declined to mark the mirror-gate deferral addressed,
which is the expected answer to a deferral.
