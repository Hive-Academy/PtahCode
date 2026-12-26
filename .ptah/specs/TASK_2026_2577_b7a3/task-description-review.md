# Task description review — TASK_2026_2577_b7a3

Reviewed-Run: 1521e97c-7ab8-4ee3-b3ee-1c761349651c
Reviewer family: grok

## Verdict

REVISE. The document names the right problem and many of the hard gates. Three
`decisions.md` citations point at the wrong lines, and version 1 still asks for
the whole feature. Those defects are fixable by revision.

## Blocking defects

1. Wrong citation for the scope proposal.
   `task-description.md:45` says "Treat this scope as a proposal for user
   approval. See `decisions.md:22-42`."
   `decisions.md:22-42` is D13, the storage recommendation, and the D13
   correction about retention SQL. It does not discuss version 1 scope.
   The user-reserved scope question is at `decisions.md:73`.
   This blocks because a reader who follows the citation lands on storage, not
   on the scope decision. Fix: cite the lines that actually hold the scope
   question, or drop the citation.

2. Wrong citation for P1 and P2.
   `task-description.md:90` says "Apply P1 and P2 provisionally until plan
   approval. See `decisions.md:33-49`."
   `decisions.md:33-49` is still the D13 retention correction. P1 and P2 are at
   `decisions.md:81-84`. The parent-session note that the user confirms them
   with the plan is at `decisions.md:75-79`.
   This blocks because the class dimensions and agreement values are core
   version 1 rules, and the cited lines do not contain them. Fix: cite
   `decisions.md:75-84`.

3. Wrong citation for the embedding-model deferral.
   `task-description.md:104-105` says "Defer any production model change until
   the user reviews the language comparison and cost. See `decisions.md:27-32`."
   `decisions.md:27-32` is archive and delete SQL. The model-change question is
   pending item 2 at `decisions.md:71`.
   This blocks because the multilingual decision is user-reserved, and the
   citation does not support the deferral. Fix: cite `decisions.md:71`.

4. Version 1 is the whole feature.
   `task-description.md:43-70` puts source registry, five source types, local
   extraction, quality, exclusion, dedup, classification, concept cards, link
   confirmation, claim comparison, chunking, embedding, skill declarations,
   host injection, New Project gating, skill rewrites, a standing vendor check
   and bilingual evaluation into version 1.
   `context.md:586-590` requires version 1 to stay small.
   This blocks because the labeled first version cannot be built and shown in a
   few weeks. Fix: cut version 1 to the smallest path that proves private
   ingest, cited retrieval and one New Project decision, and move the rest to
   later phases.

5. Hierarchical handling of the 187,000-word document has no acceptance test.
   `context.md:143-144` requires hierarchical handling because a flat chunk
   list over 187,000 words will flood any result set.
   Criterion 9 at `task-description.md:183-185` asks only to chunk by heading
   and to retrieve one section of a book.
   A tester cannot tell whether the large document is stored as a hierarchy or
   as a flat list. Fix: add a criterion that uses a document of that size and
   shows that retrieval returns a section, not the sibling flood.

6. A CLI lane with no knowledge has no acceptance test.
   `task-description.md:102-103` says "Defer wider skill corrections beyond the
   first use case and direct CLI lane retrieval. State when a lane lacks
   knowledge."
   `context.md:641-643` says the first version must accept that lanes have no
   knowledge or pass it in the lane brief.
   No numbered criterion checks that a lane states the gap. Fix: add a
   criterion that starts a CLI lane with no knowledge and shows the stated gap.

7. Origin trust is required, then deferred, with no version 1 rule.
   `context.md:137-139` says retrieval precedence must use origin, and
   AI-generated notes must not outrank the user's own decisions.
   `task-description.md:100-101` defers ranking by origin.
   Criterion 6 stores origin. Criterion 14 never mentions origin.
   A tester cannot tell which item wins when an AI-generated note and a user
   decision disagree. Fix: either add a version 1 precedence rule for origin,
   or record that `context.md:605` overrides `context.md:137-139` and say what
   the agent does in that conflict.

## Non-blocking findings

1. Wrong citation for the workspace-free New Project need.
   `task-description.md:14-17` says "New Project needs evidence before a
   workspace exists" and cites `context.md:633-637`.
   Those lines list missing skill declarations, ingestion, corpus selection and
   per-turn retrieval. They do not mention a missing workspace.
   The workspace-free gap is at `parity-inventory.md:1333-1335` and
   `context.md:256-257`. Fix: cite those lines.

2. The pipeline citation does not cover classification.
   `task-description.md:54-56` says "Classify the documents first" and cites
   `context.md:378-386` and `context.md:513-553`.
   `context.md:378-386` is concept-first code mining. `context.md:513-553` is
   the decision split and contradiction pass. Classification appears at
   `context.md:20` and `context.md:78`. Fix: cite those lines for classify.

3. Criterion 12 depends on an open user decision.
   `task-description.md:202-204` starts with "With host injection approved".
   Open question 5 at `task-description.md:347` still asks whether host
   injection is allowed. If the user refuses injection, criterion 12 cannot
   run. Fix: write the pass condition for both answers.

4. Several criteria bundle independent outcomes.
   Criterion 3 joins exclusion, local providers, secrets, private repositories
   and hosted consent. Criterion 6 joins metadata, the field split and mixed
   items. Criterion 12 joins New Project, skill expansion, later turns and
   workspace disable. Criterion 13 joins the record file, reopen, decision
   states and vendor labels. Criterion 19 joins retention, curator merge and
   prompt injection. A single fail hides which outcome failed. Split them.

5. Criterion 2 uses an untestable choice.
   `task-description.md:154` says "Flag it for review or reject it before
   knowledge storage." Either result can pass. Name the required action for
   the damaged-page fixture.

6. Criterion 20 has no pass bar.
   `task-description.md:252-258` asks to report hits, citation accuracy and
   gap answers. It never says what score passes. A tester can only confirm
   that a report exists. Add the minimum result that counts as a pass, or
   state that version 1 only records the measurement.

7. The risk text overstates age deletion for a new tier.
   `task-description.md:318-321` says the lifecycle job would destroy ingested
   documents and that knowledge must be exempt from age and capacity eviction.
   `decisions.md:29-40` says a new tier is never archived or hard-deleted, and
   that only `OVER_CAP_SQL` still counts it. The 60-day `recall` fact is true.
   The age exemption claim is too broad if storage uses a new tier. Align the
   risk with the D13 correction.

8. Host-injection evidence was marked unverified in context.
   `context.md:616` says the injection-point claims "still need a confirming
   read." `task-description.md:61-64` treats `context.md:618-629` as settled.
   This review confirmed first-turn injection at
   `sdk-query-options-builder.ts:2754-2771` and notify-only expansion at
   `user-prompt-expansion-hook-handler.ts:55-74`. The document should cite the
   code, or keep the confirming-read limit.

9. Out-of-evidence claims omit several uncited facts.
   The summary at `task-description.md:3-10` states the product behavior with
   no `file:line`. "The user will choose the vendor" has no citation.
   `task-description.md:273-274` proposes a new `libs/backend/knowledge-*`
   library name. Criterion 9's "book" fixture is unnamed. These belong in
   `task-description.md:349-362` or need citations.

10. Style issues that hurt clarity.
    Criterion 2's "or" leaves two passing outcomes. Criterion 12's opening
    condition hides the fail path. Some criteria run past one outcome in one
    sentence. Possessives such as "user's" are not contractions. No semicolon
    was found.

## Citation spot-check

Each row is one cited location. Claim, verdict and note follow the table.

| Cited location | Verdict |
| --- | --- |
| `parity-inventory.md:1317-1324` | SUPPORTS |
| `parity-inventory.md:1333-1337` | SUPPORTS |
| `context.md:633-637` | WRONG LINES |
| `context.md:115-136` | SUPPORTS |
| `vendor-default-audit.md:26-35` | SUPPORTS |
| `vendor-default-audit.md:51-63` | SUPPORTS |
| `parity-inventory.md:73-78` | SUPPORTS |
| `decisions.md:22-42` | WRONG LINES |
| `context.md:378-386` | SUPPORTS |
| `context.md:513-553` | SUPPORTS |
| `context.md:363-376` | SUPPORTS |
| `context.md:418-434` | SUPPORTS |
| `decisions.md:33-49` | WRONG LINES |
| `decisions.md:27-32` | WRONG LINES |
| `parity-inventory.md:10-18` | SUPPORTS |
| `context.md:687-713` | SUPPORTS |
| `parity-inventory.md:37-41` | SUPPORTS |
| `context.md:641-643` | SUPPORTS |
| `vendor-default-audit.md:195-212` | SUPPORTS |
| `context.md:586-611` | SUPPORTS |
| `decisions.md:10-12` | SUPPORTS |
| `context.md:618-629` | SUPPORTS |
| `embedder-worker-protocol.ts:16-17` | SUPPORTS |
| `memory-graph.ts:3` | SUPPORTS |
| `user-prompt-expansion-hook-handler.ts:55-74` | SUPPORTS |

1. `parity-inventory.md:1317-1324`
   Claim: No document ingestion and no source registry.
   Note: Lines 1317-1324 name both gaps.

2. `parity-inventory.md:1333-1337`
   Claim: New Project has no workspace scope.
   Note: Lines 1333-1335 state the gap. Lines 1336-1337 are a different gap.

3. `context.md:633-637`
   Claim: New Project needs evidence before a workspace exists.
   Note: Those lines list missing declarations, ingestion, corpus selection
   and per-turn retrieval. They do not mention a missing workspace.

4. `context.md:115-136`
   Claim: 10 exact groups, five near matches, 99 percent overlap, 438 files
   with no URL.
   Note: The counts sit at 123-126. Saved-page loss sits at 131-134.

5. `vendor-default-audit.md:26-35`
   Claim: 15 defaults with no decision step and 41 vendor cases in code.
   Note: The case table holds 15 and 41.

6. `vendor-default-audit.md:51-63`
   Claim: A payment factory selects Stripe when the setting is absent.
   Note: The audit quotes the factory. Source line
   `third-party-integration.md:51` matches.

7. `parity-inventory.md:73-78`
   Claim: First-turn retrieval, reminder channel, notify-only skill
   expansion, no skill declaration.
   Note: Code confirms first-turn injection and notify-only expansion.

8. `decisions.md:22-42`
   Claim: Treat this scope as a proposal for user approval.
   Note: Those lines are D13 storage and the retention correction.

9. `context.md:378-386`
   Claim: Documents first, then symbol-index search for named concepts.
   Note: The lines support targeted code mining. They do not say
   "classify first".

10. `context.md:513-553`
    Claim: Keep decisions separate from extraction. Exclude before any
    model call.
    Note: Lines 513-534 support the split and the exclusion gate.

11. `context.md:363-376`
    Claim: One concept per card, with explanations and implementations.
    Note: The card table is at 365-372.

12. `context.md:418-434`
    Claim: Four coverage states, including neither.
    Note: The table and the honest stop are at 425-432.

13. `decisions.md:33-49`
    Claim: Apply P1 and P2 until plan approval.
    Note: P1 and P2 are at `decisions.md:81-84`.

14. `decisions.md:27-32`
    Claim: Defer any production model change.
    Note: The model question is at `decisions.md:71`.

15. `parity-inventory.md:10-18`
    Claim: Hybrid stack, `gte-modernbert-base` at 768, per-namespace tables.
    Note: Code at `embedder-worker-protocol.ts:16-17` and
    `vector-index-schema.service.ts:107-121` matches.

16. `context.md:687-713`
    Claim: `memory-graph.ts` cannot store a concept card.
    Note: Code confirms a read-time graph, three undirected kinds, no writer.

17. `parity-inventory.md:37-41`
    Claim: Unused `recall` rows hard-delete after 60 days.
    Note: `memory-lifecycle-config.ts:14-15` has 30 and 60.

18. `context.md:641-643`
    Claim: CLI lanes have no knowledge wiring.
    Note: The lines say a lane gets no injected context.

19. `vendor-default-audit.md:195-212`
    Claim: Add a standing check for new defaults.
    Note: The audit recommends a dedicated tool.

20. `context.md:586-611`
    Claim: Version 1 field split.
    Note: The table matches the document table.

21. `decisions.md:10-12`
    Claim: Obtain plan approval before product work.
    Note: D3 records user approval. D5 defers design.

22. `context.md:618-629`
    Claim: Host injection at discovery, expansion and later turns.
    Note: The table names those points. Context still asked for a
    confirming read.

23. `embedder-worker-protocol.ts:16-17`
    Claim: Local model is `Alibaba-NLP/gte-modernbert-base` at 768.
    Note: Direct code read.

24. `memory-graph.ts:3`
    Claim: Three undirected edge kinds.
    Note: Direct code read.

25. `user-prompt-expansion-hook-handler.ts:55-74`
    Claim: Skill expansion only sends a notification.
    Note: The handler calls `notifyAll` and returns `continue`.

## Acceptance criteria assessment

| Criterion | Testable |
| --- | --- |
| 1 | YES |
| 2 | PARTLY |
| 3 | PARTLY |
| 4 | YES |
| 5 | YES |
| 6 | PARTLY |
| 7 | YES |
| 8 | PARTLY |
| 9 | PARTLY |
| 10 | YES |
| 11 | PARTLY |
| 12 | PARTLY |
| 13 | PARTLY |
| 14 | YES |
| 15 | PARTLY |
| 16 | YES |
| 17 | YES |
| 18 | YES |
| 19 | PARTLY |
| 20 | NO |

1. Add-time URL and date, path fallback, and visible source fields are
   observable.
2. "Flag it for review or reject it" lets two different actions pass.
3. The outcomes are observable, but five independent gates share one number.
4. Cost, unknown rate, and per-source progress can be seen.
5. Exact copies, near matches and 99 percent containment are fixture tests.
6. Metadata capture is observable. "Apply the field split" and mixed-item
   judgment need a named rule.
7. Confirm every link, reject the false match, hide pending links.
8. Conditions and conflict review are observable. "Even when wording differs"
   needs a fixture.
9. Heading chunks and language budgets are observable. The 187,000-word
   hierarchy is not named.
10. Four controlled cases have expected answers, including neither.
11. Citation fields are observable. "Conditions where applicable" is soft.
    Several display rules share one number.
12. The injection checks are observable only if host injection is approved.
13. The decision table is observable. The criterion also bundles record shape,
    reopen and vendor labels.
14. Follow the accepted decision, show code drift, pause before change.
15. The standing check can report file and line. Maintainer review of false
    positives is a process, not a product result.
16. Interrupt, resume, keep decisions, and repeat with the same cards.
17. Change, delete, sync, stale code and reconfirm.
18. Delete derived data and confirm it stays gone after restart.
19. Retention, curator merge and prompt injection are three tests in one
    number.
20. It asks for a report. It names no score that separates pass from fail.

## Requirement coverage

| Requirement | Covered by |
| --- | --- |
| Q1 storage | Open question 1. Choice stays open. |
| Q2 multi-project scope | Scope 47-48. Criterion 12. |
| Q3 sources and code extract | Scope 49. Criteria 1 and 7. |
| Q4 pipeline, cost, review | Criteria 2, 3, 4, 5, 8, 16, 17. |
| Q5 skill retrieval contract | Criteria 10, 11, 12, 14. |
| Q6 Setup Hub surfaces | Journeys. Criteria 1, 4, 10. |
| Q7 safety and delete | Criteria 3, 18, 19. |
| Q8 Arabic and English | Criteria 9 and 20. |
| Q9 evaluation | Criterion 20. |
| Repeatable ingest | Scope 49-55. Criteria 1, 16, 17. |
| Skills use the knowledge | Criteria 12 and 13. |
| First use case | Journeys. Criteria 12 and 13. |
| Prepare before storage | Criteria 2, 5, 6, 9. |
| Exclusion before any model | Criterion 3. |
| URL and date at add time | Criterion 1. |
| Containment in dedup | Criterion 5. |
| 187,000-word hierarchy | NOT COVERED. |
| Confirm every code link | Criterion 7. |
| Four coverage states | Criterion 10. |
| Resume after interruption | Criterion 16. |
| Re-sync and remove | Criterion 17. |
| Delete derived data | Criterion 18. |
| Skill, knowledge, code clash | Criterion 14. Origin NOT COVERED. |
| CLI lane with no knowledge | NOT COVERED. |
| Citation path fallback | Criteria 1 and 11. |
| Origin, date, version store | Criterion 6. Ranking deferred. |
| Saved-page quality gate | Criterion 2. |
| Vendor example is not a choice | Criterion 13. |
| Fix SaaS and DDD defaults | Scope 65-68. Criterion 15. |
| Keep user data private | Lines 109-110. Criterion 20. |
| Do not embed whole repos | Line 111. |
| Reuse retrieval and 768-d model | Lines 265-269. |
| Graph cannot carry a card | Lines 270-272. |
| Survive 60-day recall delete | Criterion 19. Risk 318-321. |

Notes on thin or missing coverage:

- Q6: no criterion names Setup Hub.
- Prepare before storage: classification has no dedicated criterion.
- 187,000-word hierarchy: criterion 9 is only a partial heading rule.
- Skill, knowledge, code clash: origin trust is not covered.
- CLI lane with no knowledge: scope line 103 states the duty. No criterion
  tests it.

## Scope assessment

Version 1 is the whole feature with a version label. It needs at least these
subsystems: Setup Hub, a source registry, Markdown HTML and PDF extractors,
repository and GitHub ingest, a quality gate, an exclusion gate, dedup with
containment, classification, concept cards, symbol-index matching, link
confirmation, claim comparison, language-aware chunking, embedding, directed
links, coverage, skill declarations, host injection, decision-record gating,
skill rewrites, a standing vendor check, sync, resume, delete, retention
exemption, and a bilingual evaluation.

That set cannot be built and shown in a few weeks. A smaller first version
would keep one private base, Markdown ingest, exclusion before any model call,
dedup, cited concept cards, the four coverage states, and one New Project
decision with a cited answer. PDF and GitHub ingest, host injection at every
turn, skill rewrites, the standing check, and the model comparison can wait.

## What the document gets right

The four given facts are stated correctly: the local model is
`Alibaba-NLP/gte-modernbert-base` at 768 dimensions, per-namespace vector
tables are shipped, unused `recall` rows hard-delete after 60 days, and
`memory-graph.ts` cannot carry a concept card.

Criterion 3 requires the exclusion gate before any model or embedding call,
including a local one. Criterion 1 captures URL and date at add time.
Criterion 5 includes 99 percent containment. Criterion 7 requires confirmation
of every link. Criterion 10 includes the honest neither answer. Criteria 16,
17 and 18 cover resume, re-sync and complete deletion.

The field split matches `context.md:586-611`. The evaluation set of 20
questions with four in Arabic matches `context.md:579-584`. The Stripe default
claim matches the source line.

Reviewed-Run: 1521e97c-7ab8-4ee3-b3ee-1c761349651c
Verdict: REVISE
