# Guided new-project setup — independent re-review

**Revision required.** The generated procedure now numbers correctly. The remaining blockers concern timed choices, incompatible discovery and sourcing instructions, and inconsistent entry points into Stage A.

I read `v1-code-review.md` first, inspected the uncommitted status and diff on `feat/new-project-guided-setup` (38 tracked files), and read the untracked validator. I checked branch behavior by tracing source, and test sensitivity by reasoning through deletions and moves without editing fixtures or code. The mirror check covered the paired local copies of the plugin documents cited below.

## Original findings

### 1. Serious — FIXED — procedure numbering

In `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:230–417,441–459`, Round 2 points to “the sourcing pass below”. No emitted step refers to another procedure step by number. The “step 4” at line 34 is a source comment. Round labels, inline sourcing items (1)–(7) and page progress labels are separate from procedure ordinals. The seven commitments at lines 30–58 use bullets, as does the environment block. Only the final map numbers the procedure.

I checked the gates against `libs/shared/src/lib/constants/stack-profiles.ts:55–65,116–126,182–192`. Initializer, domain and architect availability change wording only. Surface availability changes no step. Design adds one step, and only .NET asks about Nx. The null profile ignores preset initializer and architect names and checks the fallback domain and design IDs. This covers independent presence and absence of each skill in the builder.

| Platform | Without designer | With designer | Domain / topology / sourcing ordinals |
|---|---:|---:|---|
| node-ts | 11 | 12 | 4 / 5 / 6 |
| dotnet | 12 | 13 | 5 / 6 / 7 |
| python | 11 | 12 | 4 / 5 / 6 |
| other | 11 | 12 | 4 / 5 / 6 |

### 2. Serious — PARTLY FIXED — timed choices and sourcing order

In `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:24–48`, customer, monetization, frontend, API and billing now all defer first. Lines 110–113 distinguish comparing named products at item 4 from reading setup guidance at item 7. Two conditional lists still start with commitments despite line 18 promising otherwise. **Compliance** starts with GDPR (49) and **deployment target** starts with Docker/K8s (51). If these are examples for free text, label them explicitly. Inbound integrations is an open question. The billing follow-up names usage-based, seat-based and hybrid without a deferral if copied as a second card. The customer card has five choices despite the 2–4 limit at line 5.

In `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:36–69`, Round 1 delegates to the shared questions. **All six Round 2 lists** violate line 44. Target framework starts with net8.0 (50), app shape with Web API (52), data access with EF Core (57), auth with Built-in JWT (61), test framework with xUnit (62), and Nx with Yes (65). App shape already has five choices. Copying those lists makes an unanswered reply indistinguishable from an intentional first choice. Put an explicit wait option first, split oversized cards and keep actual choices reachable. I excluded explanatory examples, sourcing taxonomies and scaffold mappings from the card count.

### 3. Serious — FIXED — mirror traversal and stale entries

`scripts/validate-skill-mirrors.mjs:19–49,61–85,88–119` checks root links with lstat, rejects symlink entries before traversal, inventories unpaired skill trees too, includes directory markers in the paired union and compares flat Markdown commands by filename. Lines 51–59 and 117 fail on matching or never-visited exceptions. The live check compared 20 skills and 7 commands, including both copies of `init-saas.md`. The earlier byte mismatch is gone. I verified the failure branches by inspection, without planting files.

**Minor residual limitation.** Lines 6–10 and 53–55 still allow any subsequent byte differences at the three known paths. Pin both baseline hashes if new drift there should fail. Entire unpaired top-level skills and commands remain informational by design. Nested command directories are outside the flat command check.

### 4. Serious — PARTLY FIXED — conflicting handoffs

- `plugins/ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md:10–11` now correctly orders delivery discovery, classification, topology, sourcing and layout.
- `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:71–102` gives a real reconciliation rule. For generic identity versus built-in JWT it requires asking again, respecting the answer and recording a reason for an override. **No explicit mismatch branch authorizes silently imposing generic adoption over the user's choice.** The class can remain generic with a recorded override. But the seed at `harness-constants.ts:287–293,352–368` forbids those early questions and requires sourcing even for a named preference. The skill still asks them, lets an agreeing class go straight to recording, and passes Round 2 data access to layout without specifying the revised answer. For example, generic identity plus “External provider” can skip comparison and provider selection entirely. “None yet” has no explicit open-decision branch. Move these decisions after classification or specify a shared .NET exception, run sourcing before layout, and pass the final recorded outcomes.
- `plugins/ptah-core/skills/orchestration/references/strategies.md:298–309,345–373,398` removes mandatory provider selection from the plan brief, but the diagram still sends discovery directly to a plan containing tenant model and integration patterns. The brief expressly excludes those and requires boundaries and topology from an unscheduled Step a2. Batch 1 still relies on Phase 0 for tenant/auth/DB scope. Schedule a2 before planning, align the diagram with the four required sections and use recorded sourcing outcomes for foundation scope.

### 5. Moderate — PARTLY FIXED — regression coverage

`libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts:29–35,211–238,380–403,474–500` extracts ordinal numbers and discards step identities. The final AI-team assertion now checks the last numbered line. The preceding check derives the last number from actual output and looks for its successor, so an automatically renumbered deletion passes. The comment says ten, while the base now has eleven. The design and Nx deltas catch isolated removal of those steps, and Nx must precede DDD. Python compares against another generated prompt. The continuity loop omits Python and checks only nonempty consecutive numbers.

Deleting the shared decision-recording step or swapping topology and sourcing preserves all those ordinal assertions, including the relative counts. Assert an independently specified ordered sequence of step markers for each branch, with explicit optional insertions.

In `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts:1844–1897`, **the two new tests cannot both pass if the design step is deleted**. The success case checks the five IDs and two strings unique to that step. The failed-write case alone still passes after deletion, as expected. It checks absent names but would miss an unnamed design instruction. Surface is proved present in the success payload only. Its absence from prompt text proves little because the builder never prints that slug in either case. Check the design instruction itself on failure too.

### 6. Minor — FIXED — fallback grammar and gate documentation

`harness-constants.ts:218–224,318–324,379–383` documents the four prompt gates and renders “derive the library layout from them, using the conventions of the platform we settled on” with no extra suffix. The surface slug is collected separately for the allowlist. Minor cleanup remains at lines 318–321, where the comment about neither branch taking a trailing “from them” is confusing given the installed branch ends with those words.

### 7. Minor — PARTLY FIXED — workflow trigger and setup guard

`.github/workflows/content-manifest.yml:20–24,43–61` includes both local mirror trees. The mirror step still uses only `!cancelled()`. It can run after checkout or Node setup fails as well as after a manifest failure. Give setup an ID and require its successful outcome alongside the cancellation check. I inspected the YAML without executing CI.

## Additional findings

### Serious — Step a2 has two incompatible definitions

`stage-a-workflow.md:61,67,95,122–126` defines a2.1 domain, a2.2 topology, a2.3 sourcing and a2.4 layout. The seed follows that order by name. Both `plugins/ptah-nx-saas/commands/init-saas.md:21` and `.claude/commands/init-saas.md:21` still specify three parts, omit topology and assign sourcing and layout to a2.2 and a2.3. The workflow itself points the sourcing-rule table (137) and scaffold selection (171) to topology, and line 126 still counts three outputs. `plugins/ptah-core/skills/ddd-architecture/SKILL.md:65` also sends sourcing to a2.2. Update all references and include topology in the roadmap inputs. Byte-identical mirrors reproduce the same error.

### Moderate — fixed page progress conflicts with optional design

`harness-constants.ts:38–46,325–401` names six publishing stages. I counted domain, topology, sourcing, layout, design and roadmap. Only five remain when the designer is missing or the product has no screens. The higher-priority identity still demands design and “Stage N of 6”. Sourcing also says both “each sourcing decision” and “one page”, leaving page numbering ambiguous for multiple capabilities. Define a single sourcing stage with one combined page or shared stage number, and derive the denominator from applicable stages or mark design explicitly skipped. The seventh commitment gives actionable first-use definitions and examples. Its absolute “never use a word” rule would recursively require defining ordinary language too. Limit it to domain and technical terms.

### Moderate — a deliberate design skip looks like a timeout

`harness-constants.ts:281–284,391–395` treats any first-only answer as unanswered but requires Skip first and promises a one-reply skip. A user choosing Skip cannot complete that interaction under both instructions. Distinguish waiting from an explicit skip and record only the latter.

### Minor — topology guidance overpromises extraction

`stage-a-workflow.md:71–89` and `harness-constants.ts:336–349` give a clear modular default, concrete split criteria and an override path. The workflow promises extraction is just a deployment change while advertising transactions across modules. Splitting a transaction across processes can require new consistency and failure handling. Qualify the claim and align the seed's multiple-team trigger with the workflow's requirement that shared releases actually block teams.

## Focused verification

- Both requested Jest specs passed in band with coverage disabled, 152 tests across two suites.
- `npm run validate-skill-mirrors` passed with three known differences, 20 skill pairs and seven command pairs.
- `npm run manifest:check` passed for 222 files and warned that `libs/backend/agent-generation/templates/agents` is absent.
- No source files changed. No live timeout, CI run or mutation test was performed.

VERDICT: REVISE
