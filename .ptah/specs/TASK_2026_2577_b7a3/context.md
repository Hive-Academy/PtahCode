# TASK_2026_2577_b7a3 — Knowledge ingestion for prepared agent memory

Task type: FEATURE. Depth: Full. Deliverables for this run: research and plan only. No product
code, no build, no commit before the user approves.

## Background

The user wants a repeatable workflow inside Ptah. The user gives Ptah a set of documents and
codebases. Ptah prepares that material and stores it as a knowledge memory that the agent and the
skills really use. The workflow must work for any user and any data set. It is not a one-time
script for one export.

The user states four requirements:

1. A repeatable workflow that takes documents and codebases and builds their proper memory.
2. Ptah skills must be compatible with that memory. When the user opens an existing project or
   plans a new one, the relevant knowledge already exists and supports the work.
3. First use case: the user's SaaS and domain-driven design notes, plus code examples from the
   user's repositories, used by the New Project flow to recommend architecture and setup.
4. The data must be prepared before storage: cleaned, deduplicated, classified and chunked
   correctly.

The user's own data stays private. Shipping bundled content to other users is out of scope.

## Host and session

- Worktree: `<worktree>`
- Branch: `feat/knowledge-ingestion`
- This is a child session. The parent session coordinates two related sessions:
  - "SaaS knowledge inventory" prepares the user's private NotebookLM export. It is the pilot data
    set. Its content is private and must never enter the repository, the specs or any prompt to an
    external service.
  - "New Project wizard trial" runs the current New Project flow and reports its findings.

## Gate 0.1 — CLI lanes

- `ptah_memory_search` for an execution preference returned no hits. Preference source: unknown.
- `ptah_agent_list` rows at 2026-12-21 19:00 UTC:
  - Installed with confirmed room: `codex` (weekly 28 percent).
  - Installed, limits unknown: `antigravity`, `grok`, `claude`.
  - At limit: `kimi` (monthly, resets 2026-12-25).
  - Not installed: `copilot`, `cursor`, `opencode`, `pi`, `codex-api`.
  - Ptah CLI available: `llama code` (Ollama Cloud), `unsloth intern` (Unsloth Local).
- Lane mode: **enabled** (no-preference default, a capable lane is spawnable).
- Approval mode for document gates: **user**. The user asked to stop for approval before any
  product code. This overrides `lane-review`.

## Phase plan

| Phase | Kind | Executor | Deliverable |
| --- | --- | --- | --- |
| p1-research-external | research | subagent `researcher-expert` (opus) | `research-report.md` |
| p2-inventory | research (inventory-only) | subagent `software-architect` (opus) | `parity-inventory.md` |
| p3-task-description | plan | codex lane | `task-description.md` |
| p4-review-description | document-review | grok lane | `review-task-description.md` |
| p5-architecture | architecture | codex lane | `implementation-plan.md` |
| p6-review-plan | document-review | grok lane | `review-implementation-plan.md` |
| Gate 2 | — | user | approval, then stop |

Route id: `78239bf5-dc79-4f46-94ed-2d0f9ff3a545`.

The `design` phase and Gate 1.7 are deferred. The feature adds renderer surfaces, so a design
specification and a prototype are required, but only after the user approves the plan. The
implementation plan names that gate as the first step of the build.

## Open design questions

The plan must answer each of these with a recommendation and the main alternative.

1. **Storage.** Extend memories and corpora, or build a separate knowledge store? Session memories
   are short, extracted and changeable. Documents are long, have a source file and need re-sync.
   Check how curation, ranking, decay, merge and deletion would treat a document chunk.
2. **Scope.** How does one knowledge base serve several projects, including a new project that has
   no workspace yet? Corpora are workspace-scoped today.
3. **Sources.** Markdown, HTML and PDF folders; local repositories and GitHub repositories. What do
   we extract from code? Compare the existing symbol index with curated pattern cards (problem,
   solution, when not to use it, source file, commit).
4. **Preparation pipeline.** Extract, clean, deduplicate, classify, chunk, embed. Which steps are
   deterministic and which need a model? What is the cost, and where is the user review step
   before storage? Cover changed and deleted sources, resume after interruption, contradictions
   and outdated content.
5. **Retrieval contract for skills.** How does a skill declare the knowledge it needs? How does it
   query? How do results cite the source? What happens when no knowledge exists? Compare
   agent-initiated search with host-injected context. The user's experience is that instructions
   alone do not make a workflow reliable, so the plan must assess that risk explicitly. Define
   precedence when a skill rule, user knowledge and the current code disagree.
6. **User interface.** Where does the user add sources, watch progress, review the prepared result
   and turn a knowledge base on for a project? How does the Setup Hub offer it for new and
   existing projects?
7. **Safety.** Ingested text is untrusted data and can carry prompt injection. Codebases can carry
   secrets. Repositories can be private. The user must be able to delete all derived data. Consent
   is required before text goes to a hosted embedding provider or model.
8. **Languages.** The sources are Arabic and English. The user asks questions in Arabic. The
   current embedding model is English only. Evaluate multilingual retrieval.
9. **Evaluation.** A small set of questions with expected sources, retrieval metrics, and an honest
   comparison of skills alone against skills plus knowledge.

## Constraints

- Electron first. `apps/ptah-electron` is the priority host. The renderer stays in
  `apps/ptah-extension-webview`.
- Do not design a competing store. Reuse or extend what `libs/backend/memory-curator` already
  provides unless the inventory proves that reuse is harmful.
- Respect Nx library boundaries and the `validate-deps` gate.
- Verification rules of `CLAUDE.md` apply to every later batch and lane.

## Pilot data set — measured shape

The "SaaS knowledge inventory" session measured the user's NotebookLM export. The numbers below
are its report, not an independent check. The content stays private. Only the shape is recorded
here.

| Property | Value |
| --- | --- |
| Files on disk | 1329 in 23 notebooks |
| Real text documents | 169 |
| Discarded | 271 slide images (PNG), metadata files, artifact web applications |
| Layout | One folder per notebook, with `Sources/` and `Notes/` |
| Source form | HTML plus a metadata JSON file per source |
| Metadata files | 438 |
| Origin | 100 third-party, 43 user-authored, 19 AI-generated, 7 unknown |
| Origin field | `originalSourceContentType`, values `MARKDOWN` or `URL`, separates them reliably |
| Source URL | Absent from every metadata file |
| Largest document | About 187,000 words (a full book) |
| Exact duplicate groups | 10 |
| Near-duplicate pairs | 5, including one document 99 percent contained in another |
| Languages | Arabic and English, exact mix not yet reported |

Requirements that follow from these numbers:

1. **Extraction quality gate.** Documents that began as Markdown keep headings (h3 to h6), typed
   code blocks and tables, so heading-based chunking suits them. Saved web pages extract badly:
   navigation survives and code is lost. The pipeline needs a quality check that rejects or flags
   such a file before it reaches storage. This is a pipeline stage, not an option.
2. **Citation fallback.** No metadata file carries a source URL. A citation must fall back to the
   local path and the document title.
3. **Origin and trust metadata.** Third-party, user-authored, AI-generated and unknown are four
   different trust levels. The retrieval precedence rules must use them. AI-generated notes must
   not outrank the user's own decisions.
4. **Version and date metadata.** Real conflicts in this set come from library versions and dates,
   not from opinions. Every chunk needs a date, and a document needs a version field where one
   exists.
5. **Hierarchical handling of very large documents.** One source is a full book. A flat chunk list
   over 187,000 words will flood any result set.
6. **Deduplication is required, not optional.** 10 exact groups and 5 near pairs appear in only 169
   documents. Containment (one document inside another) is a case the deduplication step must
   handle, not only pairwise similarity.
7. **Exclusion before any model call.** The set contained client-confidential documents, a personal
   document and an unauthorized copy of a book. The user review step must let the user exclude a
   source **before** any text goes to a model or to an embedding provider. A review step that runs
   after embedding is too late.

## New Project flow — trial findings

The "New Project wizard trial" session reports two defects in the current flow:

1. A multiple-choice flow did not teach a non-expert user.
2. The agent accepted two weak architecture requests without a challenge.

The user wants the orchestrator in project creation to act as an architect who explains visually.
Another session plans that flow. This design must define how that flow gets knowledge at each
decision point, and how each answer cites its source.

Consequences for this design:

- Knowledge must cover the negative case. A pattern card needs "when not to use it" so the agent
  can challenge a weak request with evidence, not with an opinion.
- Retrieval must happen at a named decision point, not only when the agent remembers to search.
  This strengthens the case for a host-injected or forced retrieval step over an instruction.
- The answer format must carry sources, because an explanation without a source cannot teach.

## Requirement: separate the concept from the tool in the example

The user added this requirement after the pilot measurements. It is mandatory, not optional.

User documents and Ptah skills often teach a correct pattern through one vendor. A note about
subscription billing may use Stripe. A note about a merchant of record may use Paddle. The agent
must keep the pattern and must not treat the vendor as decided. Today a retrieved example that
names a vendor anchors the decision, because the agent reads the example as the answer.

### Knowledge metadata

Every knowledge item carries three new fields:

| Field | Meaning |
| --- | --- |
| `capability` | The job the item is about, named independently of any product. Example: `subscription-billing`, `tax-compliance`, `transactional-email`, `object-storage`. |
| `vendors` | Every vendor the item names. Empty when it names none. |
| `binding` | How tightly the content depends on a vendor. |

The pilot session now adds these fields to its data, so the first data set arrives with them.

### Binding values

The user named three values: `neutral`, `vendor-specific` and `mixed`. The user also observed that
some principles change with the **vendor type**, not with the vendor. A payment processor and a
merchant of record differ in who owns tax calculation and remittance, who owns refunds and
chargebacks, and which webhook events exist at all. A principle that is true for every merchant of
record is not true for every payment processor, yet it is not specific to one product either.

**Recommendation: use four values, not three.**

| Value | Meaning | Example |
| --- | --- | --- |
| `neutral` | True for every way to deliver the capability. | "Make the webhook handler idempotent, keyed by event id." |
| `class-bound` | True inside one vendor class, false outside it. Carries a `vendorClass` field. | "The provider files and remits the tax" is true for a merchant of record, false for a payment processor. |
| `vendor-specific` | Depends on one product, its API or its current behavior. | "Use the `checkout.session.completed` event." |
| `mixed` | One item that carries both a principle and a product detail. The preparation step should split it. A `mixed` item that survives preparation is a defect to report, not a normal state. | A note that explains idempotency and then gives Stripe code. |

`class-bound` is the value that protects the user from the exact error named above. Without it, a
merchant-of-record rule looks neutral and leaks into a payment-processor design. The vendor class
is part of the architecture decision, so the New Project flow must decide the class before it
decides the product.

The main alternative is three values plus a free-text caveat field. It is rejected because a
free-text caveat is not machine-readable, so retrieval cannot filter on it.

### Retrieval in two steps

Retrieval reads the decision state for the capability and answers differently.

1. **Before the decision (`open`).** Return neutral principles and selection criteria. Return
   vendor examples only as labeled examples, never as the recommendation. The answer states that
   the vendor is not decided. The agent must discuss the decision with the user before it writes
   vendor-specific code.
2. **After the decision (`accepted`).** Return the guidance for the chosen vendor and for its
   class. When the best available example uses another vendor, the answer must say so, name the
   vendor it came from, and require verification against the chosen vendor's current official
   documentation before use.

`class-bound` items filter on the decided class. When the class is decided but the product is not,
retrieval returns `neutral` and `class-bound` items and still withholds `vendor-specific` items.

### Project decision record

A new artifact per project. Skills read it before they use any vendor-specific guidance.

| Field | Meaning |
| --- | --- |
| `capability` | The capability name, shared with the knowledge metadata. |
| `vendorClass` | The decided class, or empty. |
| `choice` | The decided vendor, or empty. |
| `reason` | Why. Free text written when the status becomes `proposed` or `accepted`. |
| `status` | `open`, `proposed` or `accepted`. |
| `sources` | The knowledge items that supported the decision. |
| `decidedAt` | Date, for later re-checks against changed vendor behavior. |

Status meanings:

- `open` — nobody decided. A skill must discuss it with the user before it acts. It must not pick a
  default silently.
- `proposed` — the agent recommends a choice and gives its reason. The user has not confirmed it.
  A skill may plan against it but must mark the plan as provisional.
- `accepted` — the user confirmed it. Vendor-specific guidance is now allowed.

The record must exist before a workspace exists, because the New Project flow decides most of these
before any code. The design must say where it lives in that case and how it moves into the project.

### Audit of existing skills for hidden vendor defaults

A skill that names a vendor in its own text defeats the whole mechanism, because the skill text
reaches the model whether or not retrieval ran. The design must cover two things:

1. **A one-time audit** of `plugins/*/skills/**` that finds every vendor name, every vendor-shaped
   code example and every default choice stated without a decision. It reports each one with a
   `file:line`, the capability it touches, and whether the default is acceptable.
2. **A standing check** that prevents a new hidden default. The cheapest credible form is a
   deterministic check over skill text against a vendor name list, run with the existing lint or
   validation gate, that requires any vendor mention to be marked as an example or tied to a
   capability. The design must state the false-positive cost and who maintains the vendor list.

The audit covers the skills for the first use case first: `plugins/ptah-nx-saas/skills/` and
`plugins/ptah-core/skills/ddd-architecture`.

### The decision record is `.ptah/scope-decisions.md` — verified

The user directed the design at the existing record and forbade a second one. I verified where that
file comes from. No `scope-decisions.md` exists in this repository, because the file is written into
the **generated project**, not into Ptah itself.

Evidence:

- `plugins/ptah-nx-saas/commands/init-saas.md:31` — "`.ptah/scope-decisions.md` — Step a discovery
  answers, one section per question with chosen value and rationale." Written at the workspace root
  of the new project.
- `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:38` — the
  same instruction inside Step a.
- `.../stage-a-workflow.md:94` and
  `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:114` — both initializers treat
  the file as a required Stage A output.

Three consequences for this design:

1. **The "no workspace yet" problem is already solved.** The record is created during Stage A
   discovery, before the scaffold. Retrieval during the New Project flow reads the partial record
   as it grows. The rule is: **a capability absent from the record is `open`.** No separate
   pre-workspace store is needed.
2. **One file, two readers.** The file is prose today. Retrieval must filter on it, so it needs a
   machine-readable part. Precedent exists: `stage-a-workflow.md:58` tells the author to match
   `roadmap-format.md` "exactly so Stage B sessions can parse it". The recommendation is the same
   treatment — a structured block holding the record rows, with the human rationale below it.
3. **The record is per project and lives with the project.** It is committed with the code, so it
   survives a new session and a new machine. Ptah does not need to own a copy.

### Capability taxonomy for version 1 — reuse the discovery questions

The open question was who writes the taxonomy and how it stays small. The answer is already in the
skill. Stage A discovery asks a fixed, small set of questions, and each question **is** a
capability. Reuse that list rather than invent one.

From `stage-a-workflow.md:21-36`:

| Capability | Source line | Asked |
| --- | --- | --- |
| `frontend-framework` | 21 | always |
| `api-framework` | 24 | always |
| `database-orm` | 25 | always |
| `authentication` | 26 | always |
| `tenancy-model` | 27 | always |
| `billing-model` | 33 | only when monetization is yes |
| `compliance` | 34 | only on an enterprise, health or finance signal |
| `inbound-integrations` | 35 | only when external services are named |
| `deployment-target` | 36 | only when the user has a fixed target |

This list is small, fixed, already asked of the user, and already recorded. The first version adopts
it unchanged and adds only what the first use case needs beyond it. The rule for adding a name is
therefore: a new capability enters the list only when the New Project flow asks a question about it.
An ingested document that matches no known capability gets `capability: unclassified` and stays
retrievable by text, but it never takes part in decision-state filtering.

The main alternative is a general capability taxonomy borrowed from a cloud service catalog. It is
rejected for version 1 because it is large, it is not tied to any question the flow asks, and an
unasked capability cannot have a decision state.

Note that `billing-model` in the skill means freemium against usage-based, which is a pricing shape,
not a vendor. The payments vendor and its class are not asked at all today. That is a gap the New
Project flow must close, and it is exactly where `vendorClass` belongs.

### Hidden vendor defaults already found in the first-use-case skill

I checked the primary skill while verifying the record. The audit requirement is already justified
by what is there. The inventory phase completes the full audit; these are the confirmed examples.

| Case | Evidence | Verdict |
| --- | --- | --- |
| Vendor as a labeled example | `stage-a-workflow.md:26` lists Clerk, Auth0, WorkOS, Cognito and Supabase Auth as options behind "External provider" | Acceptable form. Keep. |
| Default stated with no decision step | `stage-a-workflow.md:29` — "When the user picks 'Recommend for me,' choose Angular, NestJS, Prisma + ZenStack ... and built-in JWT" | A product choice made by skill text, not by a decision. Must write a record entry with status `proposed` and its reason. |
| Vendor baked into the scaffold | `stage-a-workflow.md:79` and `:81` add "Prisma + ZenStack baseline" and an initial `schema.prisma` | Generated code carries the choice. Must be gated on an accepted record entry. |
| Skill loading keyed to a product | `stage-a-workflow.md:22-23` — Angular loads `angular-frontend-patterns`, React loads `react-best-practices` | Acceptable, but it proves the choice must be recorded before Stage B reads it. |
| **The pattern to copy** | `stage-a-workflow.md:80` — external auth adds "`libs/shared/infrastructure/auth` with provider interface stub (**no concrete provider yet**)" | This is the correct behavior already present. Generalize it: an `open` or `proposed` decision scaffolds an interface, never a concrete provider. |

The last row is the most useful finding. The skill already knows how to defer a vendor choice in one
place. The design generalizes that single instance into the rule for every capability.

## Requirement: a codebase is evidence for a concept, not a second source

The user corrected the source model. Codebases do not sit beside the documents as a second input.
They show the document concepts in practice. The knowledge model must link a concept to its
explanation and to its real implementations, and must show when the two disagree.

This changes the unit of knowledge and the order of the pipeline.

### The unit is a concept card, not a chunk

| Field | Meaning |
| --- | --- |
| `concept` | The idea, named once. Example: "idempotent webhook handler". |
| `capability`, `vendors`, `binding`, `vendorClass` | As defined in the vendor requirement above. |
| `explanations` | The document chunks that explain the concept. Each carries source path, title, origin, date and language. |
| `implementations` | The code that does it. Each carries repository, file path, line range, commit identifier, language and the date it was extracted. |
| `agreement` | `agree`, `disagree` or `unknown`, with the difference written out when it is `disagree`. |
| `whenNotToUse` | Required by the New Project finding. The negative case. |

A retrieval answer for a decision or an explanation returns the card, so the explanation and the
implementations arrive together. The answer shape is a list of cards, not a list of chunks. This is
what lets the agent explain a pattern and point at working code in the same answer.

### Pipeline order follows from this

Documents come first and produce concepts. Code mining is then **targeted at the concepts that
already exist**. Ptah does not embed a repository and hope the pieces match. It takes a named
concept and looks for its implementations.

This answers the earlier question "what do we extract from code" without a new mechanism: the
symbol index finds candidates, and a concept card keeps only the ones that are real
implementations, each pinned to a commit.

### Disagreement

Three cases, and they need different treatment:

1. **The code does not do what the document says.** The document states a rule, the implementation
   breaks it. This is the valuable case: it is either a defect in the code or an outdated document.
2. **The code does more than the document says.** Usually a missing document, not a conflict.
3. **The document is for another vendor or another vendor class.** Already covered by the `binding`
   and `vendorClass` fields. Retrieval filters it before any comparison.

Detection is not deterministic. A model must compare an explanation with an implementation and
report agreement plus the difference. The cost is bounded, because the comparison runs per concept
and per implementation, and concepts are few. A card with `agreement: disagree` must be shown to
the user in the review step, because it is also the most likely place where preparation went wrong.

A stale implementation is a separate state from a disagreement. The commit identifier makes it
detectable: when the repository moved past the recorded commit, the card is stale and needs
re-verification, not a conflict report.

## Codebase pattern pilot — findings that change the model

Source, read-only, in another worktree. Do not edit it:
`<code-pilot-worktree>/.ptah/tmp/codebase-pattern-pilot/`
(`lessons.md`, `coverage.md`, `cards/`). 12 cards from Ptah, 24 concepts mapped. More cards from two
private repositories follow.

**Treat the cards as samples, not as validated knowledge.** The author read mainly document headings
rather than full text, and some code claims are marked unverified. The lessons are sound; the card
contents are not evidence.

### 1. The coverage table is the most useful output

The pilot's best artifact was not a card. It was a table showing, per concept, whether Ptah holds a
document only, code only, both, or neither.

This is a product feature, not a by-product. It shows the user what they actually know:

| State | What it means | What the agent should do |
| --- | --- | --- |
| Both | A concept with an explanation and working code | Full confidence. Cite both. |
| Document only | A principle with no implementation to point at | Explain, and say no implementation exists here. |
| Code only | Working code nobody wrote down | Offer to write the explanation. This is where new knowledge comes from. |
| Neither | A named concept with no support at all | **Say so and stop.** This is the honest "no knowledge" answer. |

The "neither" row answers an open question directly: what a skill does when no knowledge exists. It
reports the gap instead of inventing an answer. The coverage table is also the natural progress and
review screen in the user interface, and the natural evaluation report.

### 2. Automatic concept-to-code matching is unsafe and must be confirmed

The pilot found a concrete false positive. `libs/backend/auth-providers/` matches a document about
JWT authentication on keywords and on embeddings, but it solves a different problem: Ptah signing in
to model providers, not users signing in to a product.

The failure mode is **same vocabulary, different problem**. Embeddings cannot separate those, because
the vocabulary is what they measure. Keyword search cannot either.

**Therefore a person or a model must confirm each concept-to-code link before storage.** This moves
from a nice-to-have review step to a required pipeline stage, and it bounds the cost: confirmation
runs per candidate link, not per chunk. It also fixes the order: candidate generation is cheap and
automatic, admission is deliberate.

### 3. A disagreement is not always a conflict — store the conditions

The pilot found cases where a document and the code differ and **both are right in their own
context**. The example: running a database migration at deployment time against running it at
process start. Neither is wrong. They answer different operating conditions.

This refutes the three-case disagreement model recorded earlier in this document. A binary
`agree` or `disagree` loses the information that matters.

**Revised: every explanation and every implementation carries a `conditions` field**, and the
agreement value becomes:

| Value | Meaning |
| --- | --- |
| `agree` | Same conditions, same answer. |
| `context-dependent` | Different answers under different, stated conditions. Both are kept, each with its conditions. **This is a feature, not a defect.** |
| `conflict` | Same conditions, different answers. One is wrong or outdated. Goes to the user for review. |
| `unknown` | Not yet confirmed. |

Only `conflict` is a defect to report. `context-dependent` is knowledge worth more than either half,
because it is the knowledge a non-expert lacks, and it is exactly what the New Project flow needs to
explain a trade-off instead of asserting a default.

### 4. `class-bound` is the majority case, so the class system is the core of the model

Most pilot cards came out `class-bound`, not `neutral` and not `vendor-specific`. The earlier design
treated `class-bound` as a guard rail against one error. The pilot shows it is where most real
knowledge lives, so it needs first-class design.

It also shows the field name is too narrow. The pilot's classes were not vendor classes at all:
deployment model, and number of runtimes. A payment processor against a merchant of record is one
dimension among several.

**Recommendation: keep the accepted binding value `class-bound`, and generalize the field from
`vendorClass` to a small set of named class dimensions.** A card declares the dimensions it is bound
to, for example:

```
binding: class-bound
classes:
  deploymentModel: container
  runtimeCount: single
```

The vendor class stays one dimension among them, so the accepted decision holds and nothing already
labeled is wasted. The main alternative is a single free-text `vendorClass` string. It is rejected
for the same reason the free-text caveat was rejected: retrieval must filter on it.

**This needs the user's confirmation**, because it refines a field the user already accepted and the
pilot session is labeling data now. It is pending user decision 6.

The dimension list must stay small and fixed for the first version, under the same rule as the
capability taxonomy. The plan must propose the starting list from the pilot evidence and from the
Stage A questions, not invent one.

## Document pilot — process lessons

Read-only source in another worktree. Do not edit and do not copy its data:
`<document-pilot-worktree>/.ptah/tmp/saas-knowledge-inventory/pipeline-lessons.md`.
An evaluation set sits beside it: `eval-questions.jsonl`, 20 questions, 4 in Arabic. **It is private.
Never copy it into this repository.** The corpus is not final: exclusions and the concept, class and
tool labels are still to be applied.

### 1. Separate the decisions from the conversion — this is the pipeline architecture

The pilot's most important lesson. The user edits a keep, quality and status record. Only the later
steps run again. No new extraction and no new model call.

This is the answer to four separate problems at once, so the plan should adopt it as the pipeline
shape rather than as a feature:

| Problem | How the split solves it |
| --- | --- |
| User review before storage | The record **is** the review surface. The user edits it, not the content. |
| Cost | A changed decision replays the cheap steps only. Extraction and embedding do not repeat. |
| Resume after interruption | Extraction output and decisions are both durable, so a run restarts from the last stage. |
| Repeatability | The same sources plus the same decisions give the same result. The decisions are the user's, and they survive a re-run. |

The pipeline therefore has a **durable boundary** between extraction and conversion, with the
decision record on that boundary. Extraction writes once. Decisions are edited any number of times.
Conversion, chunking and embedding read both.

This also sets where the exclusion gate from the pilot measurements belongs: in the decision record,
before conversion, so a confidential or unlicensed source is excluded before any text reaches a
model or an embedding provider.

### 2. Contradiction detection needs its own pass, grouped by concept

Deduplication cannot find a contradiction, **because two contradictory documents can have low
similarity**. A document saying "run migrations at deployment" and one saying "never run migrations
automatically" may share few words.

So similarity clustering is the wrong grouping key for this pass. **The right key is the concept or
the capability**, which the concept card model already supplies. Contradiction detection runs inside
a concept group, over items that claim to answer the same question, whatever their wording.

This makes the two passes genuinely different and both necessary:

- Deduplication groups by **similarity** and removes redundancy. It is mostly deterministic.
- Contradiction detection groups by **concept** and compares claims. It needs a model.

It also connects to the agreement values from the codebase pilot. A contradiction between two
documents resolves to `context-dependent` or to `conflict` by exactly the same test as a
document-against-code difference: are the stated conditions the same or not? One rule serves both.

### 3. Capture the source URL and the date when the source is added

Not at extraction time. At **add** time, when the user supplies the source. The pilot measurements
already showed that no metadata file in the export carries a URL, so the information only exists at
the moment the user adds the material. If the pipeline waits until extraction, it is gone.

This makes the source registration step a required, explicit stage with its own fields, and it is
the earliest point in the whole design. It supports decision D: the citation fallback chain is URL,
then local path plus title.

### 4. Arabic costs about four times more tokens per character, and the model is English

Two distinct problems, and the plan must treat them separately.

1. **Retrieval quality.** The embedding model `gte-modernbert-base` is English. The plan must
   compare a multilingual model **in the knowledge namespace only**, using the pilot evaluation set
   as the instrument. The per-namespace vector tables make this a bounded experiment rather than a
   migration.
2. **Token cost and chunk sizing.** A chunk measured in tokens holds roughly a quarter as much
   Arabic text as English text. **Chunk size must be measured per language, not as one global token
   count**, or Arabic chunks will carry a quarter of the context and retrieve badly for reasons that
   have nothing to do with the model. This is a concrete, deterministic pipeline requirement and it
   is cheap to get right at the start and expensive to fix later.

Keyword search is a partial fallback for Arabic. The existing full-text search path is therefore
worth keeping in the hybrid for the knowledge namespace, not only the vector path.

The evaluation set of 20 questions with 4 in Arabic is now the project's measuring instrument. The
plan's evaluation phase uses it to compare: the English model, a multilingual model, and keyword
search alone, on the same questions.

## Version 1 must stay small: which fields retrieval really uses

The parent session requires the plan to show which fields version 1 actually uses, and to defer the
rest. A field that nothing reads is a labeling cost with no return, and the pilot sessions pay that
cost by hand.

Starting position for the plan. The plan may revise it with evidence, but it must state the split
explicitly.

| Field | Version 1 role | Why |
| --- | --- | --- |
| `capability` | **Filter** | The join key to `.ptah/scope-decisions.md`. Without it there is no decision gating at all. |
| `binding` | **Filter** | Selects which items are withheld before a decision. This is the whole vendor mechanism. |
| `classes` | **Filter**, only when `binding` is `class-bound` | `class-bound` is the majority case, so it cannot be deferred. |
| `vendors` | **Display** | Needed to write "this example comes from another vendor, verify it". Not needed to choose candidates. |
| `explanations`, `implementations` | **Display** | The concept card answer shape. Retrieval selects the card, not the parts. |
| `agreement`, `conditions` | **Display** | The agent reads them and tells the user. Nothing filters on them in version 1. |
| `whenNotToUse` | **Display** | Needed to challenge a weak request. Read, never filtered. |
| `sources` | **Display** | Citation. |
| `origin`, `date`, `version` | **Store only** | Captured at ingestion because they are cheap then and expensive later. **No ranking use in version 1.** Trust ordering and conflict resolution by date are a later phase. |
| `capability: unclassified` items | Text search only | They cannot take part in decision filtering, by definition. |

The rule this encodes: **filter on the few fields that gate correctness, display the rest, and store
anything that is cheap now and impossible to recover later.** `origin`, `date` and `version` are in
the third group precisely because the pilot cannot go back and re-derive them once the export is
reorganized.

## Verified: the four context injection points that exist

A subagent of the inventory phase returned this before the inventory deliverable landed. It answers
open question 5. The claims below carry its `file:line` evidence and still need a confirming read.

| Rank | Injection point | Evidence | Fit |
| --- | --- | --- | --- |
| 1 | `SdkQueryOptionsBuilder.buildInitialQueryContext` | `sdk-query-options-builder.ts:2754-2771` | Already performs query, then retrieve, then a `<system-reminder>` block on the first turn. It already composes `memoryPromptInjector` and `codeSymbolPromptInjector`. A `knowledgePromptInjector.buildBlock(query, cwd)` fits at `:2762` with no other change. **Limitation: first turn only.** |
| 2 | `SdkQueryOptionsBuilder.buildSystemPrompt` | `:2689-2699`, `:2716-2727`, `:2742-2751` | The place for a durable per-session knowledge block, beside `sessionStartBlock` and `corpusPrimeBlock`. Needs a mirror edit in `provider-session-start-options.ts:128-133` for non-Claude providers. |
| 3 | `UserPromptSubmitHookHandler` | `user-prompt-submit-hook-handler.ts:102-134` | The only implemented per-turn `additionalContext` channel. It drains a 600-character `NextTurnReminderQueue` today. A retrieval step must be added to `createHooks`, and the 600-character cap raised or bypassed. |
| 4 | `UserPromptExpansionHookHandler` | `user-prompt-expansion-hook-handler.ts:24-80` | Fires with `skillSlug` when a skill or slash command expands. It is **notify-only** today. Making it return `additionalContext` is the natural route for per-skill required knowledge, and it is the only change needed to let a skill declare a corpus. |

**This settles the reliability question.** Host-injected context is not a new mechanism to invent.
Point 1 already does query, retrieve and inject, for memories and code symbols, on the first turn.
A knowledge injector is an addition to a working pattern, not a new subsystem. An instruction in a
skill is therefore the weaker option and the evidence is in the code, not only in the user's
experience.

### What does not exist and must be built

- Any skill-side declaration of required knowledge. Skill frontmatter is `name`, `description` and
  `license` only, across the whole repository. Point 4 above is where a declaration would be read.
- Any document or codebase ingestion.
- Any automatic corpus selection. Priming is entirely user-clicked today.
- Any per-turn retrieval.
- Any knowledge awareness in `buildNewProjectSeedPrompt`. Its `NewProjectPromptContext` carries
  three fields and none of them concerns knowledge. **The first use case therefore needs a change
  here**, and it is small.
- Any memory wiring in the CLI lane path. There is none under `cli-agent-runtime`. A lane gets no
  injected context today, so the first version must either accept that lanes have no knowledge or
  pass it in the lane brief.

## Inventory result: three claims refuted, one decisive finding

The inventory phase landed. `./parity-inventory.md` holds 45 capabilities. Its verdict: a complete
hybrid retrieval stack already exists and must be extended, not rebuilt.

### Refuted

| Claim | Truth |
| --- | --- |
| The local embedding model is `Xenova/bge-small-en-v1.5` at 384 dimensions | It is **already `Alibaba-NLP/gte-modernbert-base` at 768 dimensions**. The migration the parent session described as a proposal has shipped. |
| One vector table per namespace and model is a proposal | **It is shipped.** Per-namespace vector tables exist today. |

Both corrections help. A per-namespace vector table is exactly the mechanism a knowledge base needs
to use a different embedding model from the session memories. The multilingual question therefore no
longer requires a workspace-wide re-embed: a knowledge namespace can carry a multilingual model
beside the existing English one. `gte-modernbert-base` is still an English model, so the Arabic
question stands, but its cost collapses from "re-embed everything" to "choose a model for one new
namespace".

### The decisive finding for the storage decision

**The memory lifecycle hard-deletes an unused `recall` row after 60 days.**

This is the single thing that would quietly destroy ingested documents. It answers open question 1
with evidence rather than judgement. A document chunk that nobody retrieves for two months is not
stale knowledge to be aged out; it is reference material that was simply not needed yet. Storing
documents as ordinary `recall` memories loses them.

The consequence is not automatically "build a separate store". The narrower reading is that
knowledge needs a lifecycle exemption: its own tier or namespace that the retention job skips. The
plan must choose between the exemption and a separate store, and the exemption is now the cheaper
candidate, because the retrieval stack, the per-namespace vector tables and the chunk storage all
already exist.

The near-duplicate merge job of `TASK_2026_577_cbfb` remains a second hazard on the same reasoning.

### Not covered by the inventory phase

Sections 12 and 13 were added to the brief after the pass began, so the inventory agent marked them
NOT COVERED honestly rather than guessing. A separate audit agent delivered both. Its result is in
`./vendor-default-audit.md`.

### Settled: the memory graph cannot carry a concept card

I read `libs/backend/memory-curator/src/lib/memory-graph.ts` directly. The earlier inference was
right in direction and the conclusion is now firm.

Evidence:

- The file exports `resolveMemoryGraphParams` and `buildMemoryGraph` only. There is no edge writer
  and no edge store.
- `buildMemoryGraph(db, o)` at `:372-419` **computes the graph at read time**. Nothing is persisted.
- The edge kinds are fixed and few. `chainEdges(nodes, kind)` at `:219-240` takes
  `kind: 'subject' | 'session'` and links nodes that share a lowercased subject (`:227`) or a
  session id. `semanticEdges` at `:320-370` derives the rest from vector similarity through
  `readNodeVectors`. The header comment at `:3` states it plainly: "nodes, and three kinds of
  undirected edges between them".
- `MemoryGraphEdgeKind` is imported from `@ptah-extension/shared`, so the kind set is a closed wire
  type, not an open vocabulary.
- Every edge is **undirected** (`edge()` at `:141-150` orders the pair by id).

Three properties the concept card needs are therefore all absent: a persisted relation, a directed
relation, and an author-chosen relation type such as "explains" or "implements". The graph is a
derived view over similarity and shared metadata, not a knowledge model.

**Conclusion: the concept card needs its own stored, typed, directed links.** The cheap option of
expressing a card as existing graph edges is closed. This does not force a separate store. The
links can live beside the memory chunks in a knowledge namespace, which keeps the shipped retrieval
stack. The plan must state which.

## Unverified at the start of this run

The parent session supplied these claims from a quick read. The inventory phase must confirm or
refute each one.

- `insertMemoryWithChunks` has production callers only in `memory-curator.service.ts` and
  `memory-writer.adapter.ts`.
- A corpus is a named, workspace-scoped snapshot of existing memory ids selected by a filter, and
  it never ingests files.
- No document ingestion exists anywhere in the workspace.
- Local models are `Xenova/bge-small-en-v1.5` (384 dimensions) and
  `Xenova/ms-marco-MiniLM-L-6-v2`.
- A proposal exists to move to gte-modernbert models with one vector table per namespace and
  model.
- Hosted embedding providers need explicit consent for each workspace.
