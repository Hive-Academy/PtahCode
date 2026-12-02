# B3 implementation report

The Electron Analyze review uses the compact stack, candidate, build, and selected-skill tables. Team Builder uses the shared recommendation and search tables with its existing owner decision and consent flow. The review's Angular inputs and outputs retain their existing names and types.

## Files changed

Paths in this section are relative to `libs/frontend/onboarding/src/lib/` unless stated otherwise.

- `proposal/stack-skill-review.component.{html,ts,css,spec.ts}` composes the tables, binds the exact item filter, and routes selection, search, draft transitions, and focus.
- `proposal/skill-selection-rail.component.{html,css}` renders the bounded selected-skill table and its responsive controls.
- `proposal/skill-verdict-filter.component.ts` renders compact verdict counts and the hidden-candidate reset.
- `proposal/team-builder-skill-review.component.spec.ts`, `proposal/team-builder-start.page.spec.ts`, and `analyze/analyze-skills.page.spec.ts` exercise the changed DOM. `proposal/team-builder-skill-consent.component.spec.ts` uses the existing consent DOM and was included in verification.
- `libs/frontend/ui/src/lib/patterns/table/table.component.ts` adds only the inert `ptah-table-scrollport` class.

Additional files needed to preserve the B1/B2 boundaries and existing behavior:

- `proposal/skill-selection-rail.component.ts` adds optional source and install metadata to the existing selected-item shape and restores focus after Remove. Its spec covers the table and removal focus.
- `proposal/skill-verdict-filter.component.spec.ts` checks the compact labels, hidden count grammar, and reset event.
- `proposal/stack-coverage.ts` and `proposal/stack-coverage.spec.ts` correct the existing hidden-pool helper and its tests. The store already delegates to this helper.
- `proposal/stack-skill-table.component.{ts,html}` switches the sticky rules to the new scrollport hook and forwards created manual-skill status to the detail row.
- `proposal/stack-skill-row-detail.component.{ts,html}` keeps the completed manual opener focusable, names it by stack item, and prevents duplicate creation.
- `proposal/skill-build-table.component.{ts,html}` houses the existing preview-request type and keeps a completed proposal opener focusable while guarding further preview requests.

## Files deleted

Fifteen files under `proposal/`. Repository-wide selector, class, and import searches covered apps, library barrels, and nested test directories. The preview-request type moved to the build table before its former file was removed.

- `skill-pick-card.component.{ts,html,spec.ts}`
- `unmatched-stack-list.component.{ts,html,spec.ts}`
- `stack-coverage-strip.component.{ts,html,spec.ts}`
- `skill-not-judged-row.component.{ts,spec.ts}`
- `skill-method-banner.component.{ts,spec.ts}`
- `skill-build-row.component.{ts,spec.ts}`

## Capability check

Spec names below omit the `.spec.ts` suffix. “Review” refers to `stack-skill-review.component` and “Analyze” refers to `analyze-skills.page`.

| # | Capability | Where now | Verification |
| --- | --- | --- | --- |
| 1 | Optional skills, heading level, Back and analysis slug | Review header and Analyze navigation | Analyze Back cases for an analysis query, absent query, and entry via run ID |
| 2 | Completed analysis, workspace wait, saved or in-flight review, restored selection and stale response protection | Analyze host and store feeding the tables | Analyze saved-run, in-flight attach, workspace wait and workspace change cases, `stack-skill.store` saved-selection cases |
| 3 | Initial finding, separate stack loading and missing summary, retained results during rerun | Stack table message and skeleton rows, Team Builder recommendation loading | `stack-skill-table.component` loading/skeleton/error colspan, `team-builder-skill-review.component` six initial skeletons and retained results, Analyze previous judged results during rerun. Missing-summary text checked in review source. |
| 4 | Setup model readiness, settings, sign-in, Back, Skip and Retry | Analyze host recovery and projected header actions | Analyze blocked initial load, blocked rerun, Choose/Sign-in/Retry, and Skip navigation error |
| 5 | No analysis, load recovery, action error, degraded and per-item failures | Host recovery, stack table message cell, and alerts with reason disclosure | Analyze no-analysis, safe load failures and degraded/both-failed cases, `team-builder-skill-review.component` action vs load error and failure reasons |
| 6 | Empty judged and fallback states, no-match reset, focus search | Main table empty message, recommendation empty panel and fallback Show all | Review blank draft in empty state, fallback filter and reset focus, `team-builder-skill-review.component` empty action focuses search |
| 7 | Rerun, preserve prior results on failure, reset selection and dismiss notice | Projected rerun action and selection-reset alert | Analyze Review again failure/success, reset announcement, and unmatched search/reset dismissal |
| 8 | Dirty rerun and async apply guards, busy reasons and independent dismissal | Analyze host alerts and store transitions | Analyze dirty rerun confirmation, busy Create/preview, and non-ok apply/final confirmation |
| 9 | AI method variants, stage counts, unavailable fallback | Review summary method line | `skill-review-summary.component` partial AI/counts and registry fallback, Review no-judge registry/outage |
| 10 | Judge details, stage status, model identities, item count and failure detail | Review summary Details with responsive inner stage table | `skill-review-summary.component` provider/model column collapse, retained stage facts and diagnostics |
| 11 | Coverage count and legend, item evidence, selected count, dual verdict and registry coverage state | Summary, stack columns and expanded facts | `stack-skill-table.component` judged and unjudged columns and counts, `stack-skill-table.adapters` row facts and coverage, `team-builder-skill-review.component` coverage update including original search failure |
| 12 | Exact item select, clearing filter, distinct IDs and access to all items | Stack item select, Show all, bounded scrollport | Review both-filter reset, distinct item ID search, and fallback Show all focus, `team-builder-skill-review.component` select and reset. Physical scrolling needs Electron verification. |
| 13 | Verdict filter options and counts, dual verdict, hidden pool and pinned rows | Verdict toolbar and store helper | `skill-verdict-filter.component` active state/count/reset, `stack-coverage` Build, dual, pinned, residual and manual pool cases, Review reset of both filters |
| 14 | Selected recommendation identity, install ordering, dedupe, Installed status and reinstall hint | Stack Skill column, nested and recommendation tables, selection rail | Review item order and candidate/rail installs ordering, `skill-candidate-table.component` exact counts and descriptors, `stack-skill-table.adapters` identity and installed fixtures |
| 15 | Full covers and raw evidence | Candidate reason and Covers column, also in narrow skill metadata | `stack-skill-table.adapters` exact and name-matched evidence, `team-builder-skill-review.component` raw evidence |
| 16 | Per-model rationale, rejection and No verdict detail | Stack row detail and candidate Outcome/Reason columns | Review shared skill with Install and rejection, and rejected alternatives, `stack-skill-row-detail.component` reason and evidence |
| 17 | View on skills.sh | Valid HTTPS anchors in candidate tables | `skill-candidate-table.component` valid and invalid URL handling |
| 18 | Accessible native selection, canonical identity and valid defaults | Main and candidate checkboxes tied to the same selection boundary | `skill-candidate-table.component` persistent description, key and busy guard, Review rejected selection, Analyze valid default verdicts and retained selection |
| 19 | Build, no-skill, unmatched and search-failed cases | Stack rows and details | Review Build and No-skill failures and no-judge outage, `stack-skill-table.component` unjudged coverage |
| 20 | Per-item rejections and selectable not-judged registry candidates | Stack expanded candidate table | Review shared candidate reasons and no-judge registry/outage, `stack-skill-row-detail.component` full registry identity |
| 21 | Other candidates disclosure, residual count, reasons and selection | Other candidates compact table | Review rejected candidates, per-item rejection reasons, and filter-gated residual section |
| 22 | Item search, duplicate names, scoped results and dirty guard | Stack detail Search for item and scoped result table, fallback global search | Review duplicate names, dirty item search and hidden-pool transitions, Analyze unmatched-item registry search |
| 23 | Global search form, submitted query, Clear and stale result protection | Find more skills section and results heading | `team-builder-skill-review.component` submit and Clear, Analyze pending search invalidation and compact disclosure across Clear |
| 24 | Busy and empty announcements, errors, dedupe, sorting and retained metadata | Search results status and compact table | `team-builder-skill-review.component` dedupe and empty announcement, Review install order, Analyze failed search and retained selections |
| 25 | Build count, proposal details, linked items and build rationale | Project skills to build table with row details | `skill-build-table.component` linked items, status and preview payload, Review Build/No-skill failures |
| 26 | Draft generation, progress, safe errors, Retry/Edit and stale result guard | Build detail draft preview | Analyze draft preview revision/sequence and safe errors, Review generated draft action and bytes |
| 27 | Per-item or blank manual draft | Item detail and Find more skills | Review manual draft for each verdict and repeatable blank draft after Create |
| 28 | Draft Edit/Preview, fields, duplicate slug, path and Create | Shared draft preview mounted in the relevant detail | Review used slugs, exact submitted bytes, completed path and opener state, Analyze create and error cases |
| 29 | Draft exclusivity, pinned row, rerender, discard and focus | Store transition guard and controlled table expanders | Review pinned filters, dirty Escape/expander with textarea editing, busy refusal and supplied-expander restoration |
| 30 | Consent and draft mutual exclusion, visible blockers, skip build creation | Draft buttons, rail reason and host actions | Review F29 blockers and approval invalidation, Analyze both blocker directions and guidance with zero builds |
| 31 | Pool math, coverage, selected details, Remove and focus | Sticky selection bar or Team Builder rail, compact selected table | `skill-selection-rail.component` disclosure, native table rows and removal focus, Review empty/error count and install ordering, Analyze retained selection disclosure |
| 32 | Install/Continue and Skip with next-step and script helper | Rail actions and helper | `skill-selection-rail.component` action labels/outputs, busy cases and all script helper branches, Analyze preparation and script-count reset |
| 33 | Preflight, preparing display, valid preview and retry without selection loss | Rail primary action and inline error | Analyze preparation, preview failure recovery, current-selection approvals and preflight protection |
| 34 | Consent modal, exact hash, scripts/files disclosures and hook reminder | Existing consent dialog | `team-builder-skill-consent.component` content hash, scripts, files and hooks |
| 35 | Per-skill approval, Back/Escape, busy and focus | Consent dialog and host focus return | `team-builder-skill-consent.component` required approval and Escape while installing, Analyze consent approval and installation |
| 36 | Installing, partial results, cancellation and installed indicators | Host/modal messages and Installed indicators in candidate rows | Analyze failure/cancel results, foreign workspace protection and teardown, `stack-skill-table.adapters` installed metadata |
| 37 | Guidance navigation, no duplicate navigation, and install recovery | Rail actions and Analyze recovery view | Analyze starts guidance once, successful install, no-selection guidance, and rejected/false navigation cases |
| 38 | Unjudged recommendations and evidence, global results first, retained selection in preview/loading | Recommendation and search candidate tables | `team-builder-skill-review.component` search ordering, evidence, and preview/rerun retention, Review fallback filter and reset |
| 39 | Team Builder guidance and owner decision | Existing guidance and decision fields below shared tables | `team-builder-skill-review.component` guidance and decision inputs, `team-builder-start.page` owner gating and launch |
| 40 | Team Builder consent, inert review and interrupted or recovery continuation | Team Builder host and consent dialog | `team-builder-start.page` install, cancel, inertness, and recovery, `team-builder-skill-consent.component` busy and approval cases |
| 41 | Standalone evidence-seeded draft, edit retention, exact Markdown and Create | Project evidence draft wrapper | `project-skill-draft.component` evidence-draft and create cases |

## Decisions

| Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- |
| Count the hidden pool against every visible row's registry and manual candidates plus eligible Other candidates. | Build-only correction, shared visibility calculation | Review 2 describes a distinct pool intersection. The table makes a rejected candidate reachable from any visible row, including dual-verdict and pinned rows. The store calls the helper already. | Yes |
| Preserve case-sensitive boundary keys for all emitted toggles. | Canonical IDs as events, canonical IDs for dedupe and boundary keys for events | B1 adapter contract and store case-preserving key map. Consent and retained selection use those same keys. | Yes |
| Keep item and build expansion controlled by the review. | Close directly in the child, close after the existing transition succeeds | The B2 outputs supply the expander. A dirty transition can complete after a dialog response, while busy refuses immediately. Regression tests exercise both paths. | Yes |
| Keep the original opener focusable after creation and guard repeat actions. | Disable the opener natively, mark it unavailable and keep it focusable | Existing manual and proposal tests assert focus restoration and repeat-create protection. | Yes |
| Label the exact select with the available item name, evidence and kind. | Derive version/path by parsing free text, use supplied evidence with the stable ID | `StackSummaryItem` exposes free-text evidence and has no structured version or path. Equal labels can still carry distinct judged IDs. | Yes |
| Put source and installs on the selected-item shape as optional fields. | Reconstruct metadata from strings in the template, pass known registry values | The review already resolves selected and retained skill metadata. The rail tests and its legacy key/name callers still work. | Yes |

## Verification

```bash
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/onboarding/src/lib/proposal/{stack-skill-review,team-builder-skill-review,team-builder-skill-consent,skill-selection-rail,skill-verdict-filter,stack-skill-table,stack-skill-row-detail,skill-build-table,skill-candidate-table,skill-review-summary}.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/{stack-skill.store,stack-coverage,stack-skill-table.adapters}.spec.ts \
  libs/frontend/onboarding/src/lib/analyze/{analyze-skills.page,project-skill-draft.component}.spec.ts
# Exit 0. Test Suites: 16 passed, 16 total. Tests: 247 passed, 247 total.

npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/ui/src/lib/patterns/table/table.component.spec.ts
# Exit 0. Test Suites: 1 passed, 1 total. Tests: 5 passed, 5 total.

npx ngc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
# Exit 0. Angular compiled the templates. Warnings were reported in untouched dependencies.

npx eslint \
  libs/frontend/onboarding/src/lib/proposal/{stack-skill-review.component.{ts,html,spec.ts},skill-selection-rail.component.{ts,html,spec.ts},skill-verdict-filter.component.{ts,spec.ts},skill-build-table.component.{ts,html},stack-skill-table.component.{ts,html},stack-skill-row-detail.component.{ts,html},stack-coverage{,.spec}.ts,team-builder-skill-review.component.spec.ts,team-builder-start.page.spec.ts} \
  libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts \
  libs/frontend/ui/src/lib/patterns/table/table.component.ts
# Exit 0. 0 errors, 1 warning. StackSkillReviewComponent exceeds the 700-line max-lines threshold.
```

Ptah diagnostics found no errors in the changed files after correcting two test fixture types. The TypeScript checks also reported pre-existing errors in untouched sibling files.

## Remaining verification

Compared the composition with the approved design spec and the rendered revision 1 prototype at 1180 px. The integrated Electron layout, narrow wrapping, and sticky scroll behavior remain visually unverified. The requested verification was limited to the scoped Jest, Angular compiler, and ESLint commands. The item selector uses the source evidence where structured version and path fields are unavailable.
