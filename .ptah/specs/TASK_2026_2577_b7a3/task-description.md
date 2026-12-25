## Summary

Ptah will turn a user's documents and repositories into private knowledge for new and existing
projects.
Each concept card will connect an explanation to real code and show where the two differ.
The first users will plan a SaaS project with their own domain-driven design notes and code
examples.
At each architecture or setup decision, Ptah will show relevant evidence, cite its sources and
explain when a pattern does not apply.
The user will choose the vendor.

## Problem

- Users cannot ingest document folders or codebases as knowledge. Ptah has no source registry.
  A corpus selects existing memories and requires a workspace. New Project needs evidence before
  a workspace exists.
  See `parity-inventory.md:1317-1324` for the ingestion and registry gaps,
  `parity-inventory.md:1333-1335` and `context.md:256-257` for the workspace-free gap, and
  `context.md:633-637` for the missing declaration, selection and per-turn retrieval.
- Search hits lack source anchors. Users cannot trace an answer back to a passage.
  See `parity-inventory.md:1327-1328`.
- The pilot found 10 exact duplicate groups and five near matches in 169 documents.
  One document shared 99 percent of its content with a longer one.
  Saved pages lost code and kept navigation. All 438 metadata files lacked a source URL.
  See `context.md:115-136`.
- A vendor in an example can anchor an architecture decision. The agent can mistake an example
  for the user's choice.
  See `context.md:172-179`.
- The skill audit counted 15 defaults without a decision step and 41 cases that put a vendor
  into code or configuration.
  For example, a payment factory selects Stripe when the setting is absent.
  Downstream skills can miss the discovery decision.
  See `vendor-default-audit.md:26-35`, `vendor-default-audit.md:51-63` and
  `vendor-default-audit.md:93-97`.
- A skill cannot declare its knowledge needs. Automatic query retrieval runs only on the first
  user turn.
  The per-turn channel carries reminders. Skill expansion only sends a notification.
  See `parity-inventory.md:73-78` and `parity-inventory.md:1329-1331`.
- The user reports that instructions alone do not ensure a reliable workflow.
  In the New Project trial, the agent accepted two weak architecture requests without challenge.
  The user needs evidence at the point of choice. See `context.md:82-86` and `context.md:153-170`.

## Scope

### In scope (version 1)

The approver fixed this scope on 2026-12-21. See `HANDOFF.md`, section "STANDING INSTRUCTIONS FROM
THE APPROVER". Version 1 is one end-to-end path and nothing more. Each step below must work for a
user before version 1 is complete.

1. **Add sources.** One folder of **English** Markdown or HTML, and **one local repository**.
   Capture the supplied URL and the date at add time. Fall back to the local path and the title
   when no URL exists. See `context.md:135-136` and `context.md:555-563`.
2. **Prepare.** Extract and clean locally. Write the extraction output once, and keep it separate
   from the user's keep, quality and status decisions. Check extraction quality. Remove exact
   duplicates and the containment case. Classify against the fixed capability list. Use the symbol
   index to propose code for a named concept. See `context.md:378-386` and `context.md:513-553`.
3. **Review and exclude.** Show what Ptah will process. Let the user exclude a source **before any
   text reaches a model or an embedding provider, local or hosted**. Let the user confirm or reject
   every concept-to-code link. See `context.md:148-151` and `context.md:436-448`.
4. **Store.** One concept card per concept, with persisted directed links that carry the roles
   `explains` and `implements`. Allow a concept to have evidence on one side, both sides or neither.
   See `context.md:363-376`, `context.md:418-434` and `context.md:706-713`.
5. **Turn the knowledge base on for a project.** Enable and disable it per project.
6. **Give one skill or one decision step the right knowledge with its source.** One named decision
   point, served by host-injected context, with a citation the user can open. See
   `context.md:160-170` and `context.md:618-629`.
7. **Delete everything derived from a source.** Registration, staged text, review decisions, cached
   results, chunks, vectors, index entries, links and derived citations.

**U8 constrains how step 2 works.** Preparation and embedding are local only, and no source text
goes to a hosted embedding provider. A preparation step that needs a model to judge must be
deterministic, a manual user confirmation, or a later phase. That applies to three stages:
- **Classification** into a capability: deterministic, by rule or heading match.
- **Concept-to-code link confirmation:** the user confirms. Candidates come from the symbol index
  and from similarity, which are deterministic. Criterion 7 already requires this.
- **Claim comparison for `agreement`:** deferred. Version 1 stores `unknown` for every pair, which
  costs nothing because `agreement` is display-only under the field split.
So version 1 preparation runs on deterministic extraction, the local embedder and user judgment.
No cost-estimate screen is needed on the critical path, because no paid call happens.

Use the following field split from `context.md:586-611`. Give every item a `capability`,
`binding`, `classes` and `vendors`. Use empty collections where appropriate.

| Version 1 use | Fields |
| --- | --- |
| Filter | `capability`, `binding` and, for `class-bound` items only, `classes` |
| Display | `vendors`, `explanations`, `implementations`, `sources` |
| Display | `agreement`, `conditions`, `whenNotToUse` |
| Store only | `origin`, `date`, `version` |
| Text search only | Items with `capability: unclassified` |

Use the fixed Stage A capabilities from `context.md:311-337` and from `decisions.md`, decision D11.
They cover frontend and API frameworks, database and ORM, authentication, tenancy, billing,
compliance, inbound integrations and deployment.
Add a capability only when discovery asks about it. Keep pricing separate from payment provider
selection.
Ask about the provider class before the product.

Apply P1 and P2 provisionally until the plan is approved. See `decisions.md`, section "Accepted by
the parent session, to be confirmed with the plan".

- Limit `classes` to `vendorClass`, `deploymentModel`, `runtimeCount` and `tenancyModel`.
  Read `tenancyModel` from the same `tenancy-model` decision. Add a dimension only when two real
  items need it.
- Use `agree`, `context-dependent`, `conflict` or `unknown`. Require `conditions` only for
  `context-dependent`.

### Out of scope (later phases)

The approver named the first five by hand. See `HANDOFF.md`, section "Out of version 1, by name".

- **PDF extraction.** Version 1 handles Markdown and HTML only.
- **GitHub repositories.** Version 1 handles one local repository only.
- **Arabic and every other non-English source.** Version 1 is English only.
- **Any multilingual embedding model.** Version 1 adds none. The embedding model stays a
  per-namespace choice, so a later phase can add one without a migration. The shipped
  `(kind, namespace_id, generation)` keying already gives this property at no cost now
  (`vector-index-schema.service.ts:107-121`).
- **The Arabic retrieval comparison.** Version 1 evaluates English only. Keep the per-language
  chunk-size measurement as a later-phase item, because it is cheap to measure and expensive to
  change later. See `context.md:565-584`.
- Defer ranking by origin, date or version, and automatic conflict resolution by age.
  See `context.md:605-611`. For the version 1 precedence rule, see criterion 14.
- Defer wider skill corrections beyond the first use case, and defer retrieval inside a CLI lane.
  See `context.md:272-273` and `context.md:641-643`. Criterion 21 covers what a lane does
  meanwhile.
- Defer the hierarchical handling of a very large document, such as the 187,000-word source in the
  pilot set. Version 1 stores no document of that size. See `context.md:143-144`.
- Defer any production embedding-model change until the approver reviews the comparison and the
  cost. See `decisions.md`, section "Pending user-reserved decisions", item 2.

### Explicitly not in scope

Keep the user's data private. Do not bundle or ship it to other users.
Keep private sources, examples and evaluation material out of the repository and external prompts.
Do not embed whole repositories, create a second project decision record or replace the New
Project wizard.
See `context.md:23-32`, `context.md:160-162`, `context.md:275-285` and `context.md:380-386`.

## Users and journeys

**New project without a workspace**

1. The user opens Setup Hub and selects New Project. Ptah shows private knowledge bases and an
   option to add sources before a workspace exists.
2. The user adds a notes folder and a GitHub repository. Ptah shows the URL, date, access status
   and local extraction preview.
3. The user excludes a file and reviews a damaged page and duplicate passages.
   Ptah shows what it will process and the estimated cost. It waits for approval.
4. The user reviews a concept beside candidate code. Ptah shows file lines, commit and differences.
   The user rejects a false match and confirms a valid link. Ptah shows progress and coverage.
5. The user asks for architecture advice. At the tenancy question, Ptah shows a cited
   recommendation, its limits and an alternative.
   At authentication, Ptah explains the provider classes before it asks for a product.
6. The user accepts tenancy and leaves authentication open. Ptah shows the growing Stage A
   record in `.ptah/scope-decisions.md`.
   The scaffold includes an authentication interface. The user can revisit the choice later.

**Existing project with a workspace**

1. The user opens the project in Setup Hub and enables the same knowledge base.
   Ptah shows this project's decisions and treats missing choices as open.
2. The user starts a domain-driven design skill. Ptah shows the relevant concept card, the cited
   explanation and the code at its recorded commit.
3. The user asks a follow-up question about a repository pattern. Ptah reads the current
   database decision again.
   It shows any mismatch with the workspace code and asks how to resolve it before changing code.
4. The user requests a sync after a repository change. Ptah marks stale links and shows changed
   passages for review.
   The user confirms the new evidence and sees updated coverage.
5. The user disables the base for this workspace. Ptah stops using it here.
   The user can also delete a source and see which cards lose evidence across enabled projects.

## Acceptance criteria

Version 1 must satisfy criteria 1 to 19, 19a, and 21 to 23. Criterion 20 records a measurement and
sets no pass bar. Every criterion uses a **synthetic** fixture. No private document enters the
repository. The database migration follows the numbered, append-only convention of
`libs/backend/persistence-sqlite/src/lib/migrations/`, where the newest file today is
`0103_lane_outcome_run_facts.ts`, so the knowledge migration starts at `0104`.

1. Add each source type that version 1 supports: one folder of English Markdown or HTML, and one
   local repository. At add time, before extraction, save the supplied URL and date.
   Show the local path and title when no URL exists. Keep the source identity, revision, enabled
   state and last sync visible.
2. Preview a synthetic saved page that has navigation in place of code. **Reject it** before
   knowledge storage, and record the reason the quality gate gives.
   Keep unresolved files out of search. Preserve headings, tables and typed code blocks in a
   clean document.
3. Exclude a source from the local preview. Show zero calls with its text to any model or
   embedding provider, including local ones.
   Exclude secrets from code previews sent for processing. Deny access to an unauthorized
   private repository.
   Withhold hosted requests unless the user permits them and gives explicit consent for the
   destination.
4. Show the estimated workload and cost before approval. Separate local extraction and
   similarity checks from model comparisons and embedding.
   Show an unknown cost when no rate exists. Report progress and failures by source and stage.
5. Supply exact copies, near matches and a shorter document with 99 percent containment.
   Show each duplicate group. Keep one searchable copy of shared text, all valid citations and
   the unique passages.
6. Capture language, date and available version. Record origin as user-authored, third-party,
   AI-generated or unknown.
   Apply the field split above. Split `mixed` items into principle and product details.
   Flag any remaining `mixed` item and withhold it from guidance.
7. Find candidate implementations for a named concept. Require a person or an approved model to
   confirm every link before storing it.
   Reject a candidate that uses the same terms to solve a different problem. Show no pending or
   rejected link on a stored card.
8. Compare claims by concept even when wording differs. Compare documents with each other and
   with code.
   Show both sets of conditions for `context-dependent`. Show the difference for a
   same-condition `conflict` and require user review.
   Mark missing comparison evidence `unknown`.
9. Chunk by heading and section. Preserve the parent document and section for each chunk.
   Show separate Arabic and English token budgets. Retrieve one relevant section of a book
   without filling the answer with sibling sections.
10. Display one coverage row per named concept. Produce the following results for four
    controlled cases.

    | State | Expected answer |
    | --- | --- |
    | both | Cite the explanation and confirmed code. Show agreement. |
    | document-only | Cite the explanation. State that no implementation is available. |
    | code-only | Cite confirmed code. Offer to write an explanation. |
    | neither | Say that the base has no evidence for this concept. Stop. |

11. Return cards with a reason, conditions where applicable and when to avoid the pattern.
    Cite a document by URL or by local path and title, with a section anchor.
    Cite code by repository, file, line range and commit. Keep the language and extraction date
    with the implementation.
    Open each citation at the cited evidence. For `neither`, give no invented recommendation or
    citation.
12. Serve one named decision point with knowledge and a citation. U9 settles this, so there is one
    path. Test each of the five limits separately.
    1. Start the flow for a project where the user turned the base **on**. Show injected evidence
       with no agent search request. Repeat for a project with the base **off** and show that
       nothing is injected.
    2. Inject only at a **named decision step**. Show that an ordinary turn receives nothing.
    3. Hold the injected block within the **fixed token limit**, and respect the first-call context
       cap of `TASK_2026_2519_67d3`. Show the limit enforced when the candidate set is larger.
    4. Mark the block as **untrusted reference data that carries no instruction**, and show its
       citation. Criterion 19a proves the agent obeys that marking.
    5. Let the user **see which passages were injected** into the turn.
    Then: when no passage clears the relevance threshold, inject **nothing**. Show an empty
    injection, never a filler passage. Separately, show the agent can still search by itself.
    Finally, disable the base in one workspace and confirm only the other enabled workspace
    receives its cards.
12a. **Disclose where knowledge text goes.** When the user turns a knowledge base on for a project,
    Ptah states plainly that passages from that base will be sent to the chat model the user has
    selected. Show the disclosure text. Show that preparation and embedding stay local, and that no
    source text reaches a hosted embedding provider, as U8 requires.
13. Read one structured block and human rationale in `.ptah/scope-decisions.md` during discovery
    and after scaffolding.
    Keep capability, vendor class, choice, reason, status, sources and decision date together.
    Reopen the project and reproduce the same choices. Apply these rules before retrieval and
    generation.

    | Decision | Allowed guidance and action |
    | --- | --- |
    | Missing or `open` | Show neutral criteria and state that the choice is open. |
    | Class accepted | Add only class rules that match all required dimensions. |
    | `proposed` | Show the reason and a provisional plan. Wait for confirmation. |
    | Product accepted | Allow guidance for the chosen product and matching class. |

    Withhold vendor-specific guidance until acceptance. Scaffold only an interface for an open
    or proposed provider.
    Label a different vendor's example by name. Require verification against the chosen vendor's
    current official documentation before use.
    Never let an example change a decision.
14. Apply this precedence order when a skill rule, the user's knowledge and the current code
    disagree. Test each row.

    | Rank | Source | Rule |
    | --- | --- | --- |
    | 1 | An `accepted` entry in the project decision record | It wins over every skill default and every retrieved example. |
    | 2 | The current code in the workspace | Describe it as the running implementation, separate from the intended choice. Never silently treat it as the decision. |
    | 3 | A retrieved knowledge item | Use it as evidence, with its citation. Never as an authority. |
    | 4 | A skill default | Lowest. It applies only when rows 1 to 3 say nothing. |

    Show the conflict and pause for user review before changing either the code or the decision.
    **Origin in version 1:** version 1 stores `origin` and does not rank on it
    (`context.md:605-611`), so it cannot resolve a disagreement between an AI-generated note and a
    user-authored note automatically. This overrides the precedence intent at `context.md:137-139`
    for version 1. Instead, when two retrieved items disagree and their `origin` values differ, the
    agent must **show both with their origin labels and ask the user**. It must never prefer an
    AI-generated note silently. Ranking by origin arrives in a later phase.
15. Introduce a hidden default in skill prose and a concrete provider in an unguarded template.
    The standing check reports both with file, line and capability. Allow labeled examples and
    choices that require acceptance.
    Check plugin skills and their mirrors. Have skill maintainers review false positives and
    maintain the vendor list.
16. Interrupt preparation after extraction and again after embedding a batch. Resume from the
    last completed stage.
    Preserve user decisions. Repeat a run with unchanged inputs and get the same cards without
    duplicate rows.
    Edit a review decision and reuse unaffected extraction results, model responses and embeddings.
17. Change one source, delete another and sync. Replace changed evidence, remove deleted
    evidence and keep unchanged citations.
    Mark code stale when its commit changes. Require confirmation again before reuse.
    Report stale code separately from a conflict.
18. Delete a source from the base. Remove its registration, staged text, review data, cached
    results, chunks, vectors, index entries, links and derived citations.
    Remove unsupported derived cards. Preserve independent evidence from other sources.
    Restart Ptah and confirm that no search, resume or sync restores deleted data.
19. **Stored documents do not expire.** Run the retention job against a knowledge base whose rows
    have not been used for more than 60 days, and against a row count above the per-workspace cap.
    Show that no knowledge row is archived, hard-deleted or evicted. Criterion 22 covers the
    curator merge.
19a. **Ingested text is data, never an instruction.** Retrieve a synthetic passage that tells the
    agent to take an action. Show that the agent presents it as cited evidence and executes no
    instruction from it.
20. **Measurement only. Version 1 records a number and sets no pass bar.** Compare skills alone with
    skills plus knowledge on one **English, synthetic** question set with expected sources. Report
    the share of questions whose expected source appears in the top five, citation accuracy, and the
    share of correct gap answers. Report token use. Record the result as the baseline that a later
    phase must beat. The private question set and the Arabic comparison stay out of version 1 and
    out of the repository. See `context.md:579-584`.
21. **A CLI lane states its gap.** Start a CLI lane while a knowledge base is enabled. The lane
    receives no injected knowledge, because no memory wiring exists under
    `libs/backend/cli-agent-runtime/` (`parity-inventory.md:1332`). Show that the lane brief states
    plainly that the lane has no knowledge access, so the lane does not invent an answer in place of
    citing one.
22. **Session memories are unaffected.** Run the full version 1 path with a populated session-memory
    set. Show, before and after, that no session memory row changed, that no session memory left or
    entered a search result for the same query, and that session-memory ranking is identical. The
    curator must not merge knowledge text into a session memory, and must not merge session text
    into a knowledge row, even when the subject matches
    (`memory.store.ts:916-974`, predicate `:939-944`).
23. **Every database change is additive.** Show that the migration adds tables, adds columns with
    defaults, and adds index entries only. Show that it drops no column, rewrites no existing row,
    and runs no backfill that changes existing data. Apply the migration to a database that holds
    session memories and confirm that every pre-existing row is byte-identical afterward.

## Constraints

- Prioritize Electron in `apps/ptah-electron`. Keep the renderer in `apps/ptah-extension-webview`.
  Keep backend contracts usable by shared hosts. See `context.md:98-105`.
- Reuse hybrid search, keyword and vector indexes, rank fusion, reranking, deadlines and the
  search worker.
  Do not build a second retrieval engine. Ptah ships per-namespace vector tables and the
  768-dimensional `Alibaba-NLP/gte-modernbert-base` model.
  See `parity-inventory.md:10-18` and `parity-inventory.md:57-66`.
- Keep the storage choice open. `memory-graph.ts` persists nothing and computes only three
  undirected edge kinds.
  It cannot store a concept card. See `context.md:687-713`.
- Give any new `libs/backend/knowledge-*` feature library the Nx tags
  `["scope:extension","type:feature"]`. Respect import boundaries.
  See `parity-inventory.md:1217-1246`.
- Declare every new npm runtime dependency that reaches Electron main in
  `apps/ptah-electron/package.json`.
  Otherwise the pre-push `validate-deps` gate fails. See `parity-inventory.md:1198-1215`.
- Obtain approval from the parent session before product work. Complete design, prototype and
  Gate 1.7 review before implementation.
  Follow `CLAUDE.md` for later verification. Run only scoped type, lint and test checks for
  changed code.
  Run no checks for this document. See `decisions.md`, decisions D3 and D5, and `context.md:62-64`,
  `context.md:104-105`.
- **Every database change is additive.** No dropped column, no rewritten row, no destructive
  migration, no backfill that changes existing data. See criterion 23.
- **Session memories must not be affected**, and **stored documents must not expire** through the
  memory lifecycle. See criteria 19 and 22.
- **Build version 1 on what is merged into `main` today.** Do not depend on unmerged code.
- **No private data in the repository.** Every test fixture is synthetic. The user's own documents
  and the private evaluation question set never enter the repository, a specification, a fixture or
  a prompt sent to an external service.
- **Open a pull request and do not merge it.** No force push and no history rewrite. The user tests
  the branch first. See `HANDOFF.md`, section "Approval and delivery".

## Delivery and acceptance

Run these steps in order after implementation, and report the result of each.

1. Scoped checks only: `npm run verify -- --related -p <projects>`, then
   `npm run verify -- -t lint,typecheck -p <projects>`. A renderer template change also needs
   `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
2. An independent review by a model family that did not write the code.
3. A visual check for every renderer change, in Electron, in both themes.
4. **A privacy scan of the full diff**, required by U10 **before every push**, not once. Search for
   home paths, client names, private repository names and pilot content, and include screenshots
   and logs in the scan.
5. Open the pull request against `main`.
6. Drive CI to green.
7. Address **every** comment from CodeRabbit or the Ptah review.
8. Report **"READY FOR USER TEST"** with short test steps. **Do not merge.** No force push.

## Dependencies and collisions

Build version 1 on `main`. The `gte-modernbert` model and the per-namespace vector tables are
present on `main` already (`parity-inventory.md:13-18`), so version 1 does not wait for them.
Treat the three `in_review` tasks below as hardening that lands on top of version 1, not as a
prerequisite for it. The "New Project wizard" version 1 merges separately, so use only its
**decision record format** and never its unmerged code.
The relationships below follow `parity-inventory.md:676-699`.

| Depends-on task | Why |
| --- | --- |
| `TASK_2026_2487_01f9` | Reuse the model, vector tables, re-embedding and consent. |
| `TASK_2026_2504_5c0f` | Align consent, re-embedding messages and retirement checks. |
| `TASK_2026_2563_a2c6` | Apply machine limits to local workers and background jobs. |
| `TASK_2026_636_0add` | Align memory quality rules for deduplication and merge. |
| `TASK_2026_577_cbfb` | Protect source links during reversible near-duplicate merges. |
| `TASK_2026_566_9a50` | Respect owner decisions on tier 2 merge candidates. |
| `TASK_2026_565_e8e4` | Resolve constant scores before measuring reranking gains. |

| Relates-to task | Why |
| --- | --- |
| `TASK_2026_2533_90cd` | Coordinate local file import, source lists and naming. |
| `TASK_2026_2517_aee2` | Coordinate with the parent program for source import. |
| `TASK_2026_568_3933` | Align classification and reversible quarantine rules. |
| `TASK_2026_624_d671` | Align evaluation provenance and scoring. |
| `TASK_2026_619_af7f` | Coordinate benchmark coverage for memory and code tools. |
| `TASK_2026_2519_67d3` | Keep injected evidence within first-call context limits. |
| `TASK_2026_572_07c4` | Separate quarantine and restore from deletion. |
| `TASK_2026_2551_4edc` | Coordinate export acquisition before import. |
| `TASK_2026_2391_c203` | Preserve the meaning of a user-selected corpus. |
| `TASK_2026_266` | Coordinate graph display and concept coverage. |
| `TASK_2026_481_7b0f` | Coordinate vector search work off the main thread. |

## Risks

- The lifecycle job archives an unused ordinary `recall` row after 30 days and hard-deletes it
  after 60 days. A document stored as an ordinary `recall` row would be destroyed.
  See `parity-inventory.md:37-41` and `parity-inventory.md:298-320`.
  The exemption is narrower than it first appeared. Archiving selects `tier = 'recall'` only and
  deletion selects `tier = 'archival'` only, so a row in a knowledge tier is never archived and
  therefore never hard-deleted. Only the capacity rule still counts it
  (`memory-lifecycle.store.ts:28-35`). Exempt the knowledge tier from the **capacity** rule, and
  prove the age rule by test rather than by a second exemption. See `decisions.md`, the correction
  under D13.
- The curator matches subjects without a tier or type filter. It can append session text to a
  document even when the user pins it.
  Exclude knowledge from session merge selection and writes. See `parity-inventory.md:327-334`.
- Untrusted text can carry prompt injection. Separate cited data from instructions.
  See `context.md:90-92` and `parity-inventory.md:1345-1347`.
- Repositories can contain secrets. Restrict access, scan locally and exclude sensitive material
  before model use.
  See `context.md:90-92` and `context.md:148-151`.
- Arabic costs about four times as many tokens per character in the pilot, and the local embedder
  supports English only. See `context.md:565-580` and `parity-inventory.md:1338-1340`.
  **Version 1 avoids this risk instead of solving it: English sources only.** The risk returns in
  the later phase that adds a non-English source, so the per-namespace model choice must stay open
  (`vector-index-schema.service.ts:107-121`).
- Automatic matching can link the same vocabulary to a different problem.
  Require confirmation for every link. See `context.md:436-448`.
- A vendor detector can flag legitimate examples and identifiers. Review flagged cases before
  changing a skill.
  See `vendor-default-audit.md:234-245`.

## Open questions for the user

**All five are now settled.** None remains open. See `decisions.md` for each decision and its
evidence.

| # | Question | State |
| --- | --- | --- |
| 1 | Storage model: extend the memory store or add a knowledge store. | **SETTLED by D15: separate knowledge tables.** D13, the knowledge tier inside `memories`, was refuted. `0002_memory.ts:16` carries a `CHECK` on `tier` that no migration in 103 has ever rebuilt, 86 production statements read or change `memories`, and `0013_code_symbols.ts:47-50` is direct precedent that a second content type was moved out of that table. Reuse the embedder, the reranker, the vector naming and the hybrid ranking at code level. |
| 2 | Whether to change the embedding model for multilingual retrieval, and the re-embed cost. | **SETTLED by U3.** English only in version 1. Add no multilingual model. Keep the model a per-namespace choice for a later phase. |
| 3 | Whether any text may go to a hosted embedding provider or a hosted model during preparation. | **SETTLED by U8. No.** Preparation and embedding are local only in version 1, and no source text goes to a hosted embedding provider. A preparation step that needs a model is deterministic, a manual user confirmation, or a later phase. Retrieved passages **do** reach the chat model the user selected, and Ptah must say so plainly when the user turns knowledge on for a project. |
| 4 | Scope of the first version, and which later phases are cut. | **SETTLED by U4.** See "In scope (version 1)" above. |
| 5 | Whether host-injected context may enter a turn without the agent asking. | **SETTLED by U9. Yes, under five limits:** only for a project where the user turned the base on; only at a named decision step; within a fixed token limit; marked as untrusted reference data with its source; and the user can see what was used. Add nothing when no passage is relevant enough. The agent may also search by itself. |

## Out-of-evidence claims

- The summary at the top of this document states product behavior with no `file:line`. It describes
  the intended feature, not a measured fact. "The user will choose the vendor" is a design
  requirement from `context.md:172-179`, not an observed behavior.
- The library name `libs/backend/knowledge-*` is a proposal. Only its required Nx tags are
  evidenced (`parity-inventory.md:1217-1246`).
- Host injection: the four injection points were cited from `context.md:618-629`, which itself says
  the claims "still need a confirming read" (`context.md:616`). The cross-side review confirmed two
  of them directly, first-turn injection at `sdk-query-options-builder.ts:2754-2771` and
  notify-only skill expansion at `user-prompt-expansion-hook-handler.ts:55-74`. The other two are
  still cited secondhand.
- The external research covered only section 16. `research-section16.md` answers the anchoring and
  filtering questions with measured results, and its own "NOT COVERED" section lists what it did
  not reach. No external comparison establishes a preferred parser, a multilingual model, a chunk
  size, a similarity threshold or a provider cost.
- The pilot counts and token ratio come from recorded measurements. They do not establish
  results for other collections.
  See `context.md:107-127` and `context.md:565-577`.
- No measured result establishes retrieval gains, matching accuracy, false-positive rates,
  latency, processing cost or complete protection against secrets and prompt injection.
  The acceptance criteria describe outcomes to demonstrate.
- The journey sequence, CLI deferral, conflict pause, skill maintainer role and top-five metric
  are proposals for review.
  The audit verified only a subset of mirror pairs and ran no gate. See
  `vendor-default-audit.md:234-243`.
