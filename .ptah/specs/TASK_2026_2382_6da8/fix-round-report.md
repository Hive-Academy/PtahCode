# Choose skills compact-table review fixes

## Findings

| Finding | Result |
| --- | --- |
| 1. Hidden pool count | Retained the per-visible-row rule for every verdict filter. The expandable details render the full row candidate list, including rejected candidates and manual results. The count also includes pool-backed Install outcomes resolved by finding 5. See `libs/frontend/onboarding/src/lib/proposal/stack-coverage.ts:639`, `libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.html:95`, and `libs/frontend/onboarding/src/lib/proposal/stack-skill.store.ts:425`. Restored both historical matched-and-rejected fixtures at `libs/frontend/onboarding/src/lib/proposal/stack-coverage.spec.ts:822` and `libs/frontend/onboarding/src/lib/proposal/stack-coverage.spec.ts:900`. Closing the pinned row leaves the shared candidate reachable through the rejection on item A. The manual-search fixture uses a second pool candidate to verify the count increases again after clearing the manual result. |
| 2. Judge fallback wording | A missing judge shows “Showing registry order.” A judge result with method `none` reports “AI review is unavailable” and the not-judged count. See `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.ts:115`. The Analyze and summary specs cover both branches at `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts:2266` and `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts:104`. The shared review spec checks the new wording for registry success and outage at `libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts:436`. |
| 3. Nested-scroll visual check | The coordinator owns the Electron check for a dirty draft. The design reference for this pass was `.ptah/specs/TASK_2026_2382_6da8/design-spec.md`. |
| 4. Summary test ID | Renamed the host ID to `skill-review-summary` at `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.ts:63`. The scoped search in `libs/`, `apps/`, and Electron e2e found the host as the sole original reference. The new ID is asserted at `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts:106`. |
| 5. Pool fallback | The adapter receives the store's canonical candidate map and uses it for Install outcomes missing from the item's candidate list. The chosen skill appears in the primary cell and expandable details. See `libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.ts:362`, `libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.ts:252`, and `libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.spec.ts:159`. |
| 6. Duplicate unjudged IDs | The existing kind-and-name ID behavior is outside this fix round. |
| 7. Stats without a judge | The existing template supplies the nullable judge to the summary at `libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.html:97`. The summary owns stat visibility and omits To build and No skill needed when the judge is null, retaining Stack items, Covered and Skills found. See `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.ts:100` and `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts:2274`. |
| 8. Heading level | Changed the scoped results heading to h3 at `libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.html:181`. The focus test now checks the h3 at `libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.spec.ts:137`. Checked the headings in the new components against the page sections. The pre-existing draft editor has its own heading and focus behavior. |
| 9. Candidate-table regressions | Added dedicated tests for distinct checkbox and description IDs across two tables, plus the reinstall description for installed candidates at `libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts:91` and `libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts:104`. The hint was already rendered at `libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.html:108`. |

## Decisions

- Kept the row-based visibility rule over the former verdict-section rule because the design and the detail template both expose every candidate on an expandable visible row. The count rule is reversible.
- Kept stat visibility in the summary's computed list. The host already passes the judge and the summary owns the stat rendering, so the alternative would add another input for the same state. The rendering choice is reversible.

## Files changed

- `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-coverage.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-coverage.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.html`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.spec.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.ts`
- `libs/frontend/onboarding/src/lib/proposal/stack-skill.store.ts`
- `.ptah/specs/TASK_2026_2382_6da8/fix-round-report.md`

## Verification

### Jest — passed, exit 0

```sh
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-coverage.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.spec.ts
```

```text
Test Suites: 7 passed, 7 total
Tests:       135 passed, 135 total
Snapshots:   0 total
Time:        15.228 s
```

The initial run exposed two stale copy assertions in the shared review spec. The final run includes their updates and the scoped-search heading check.

### Angular template compile — passed, exit 0

```sh
npx ngc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
```

Eight warnings came from files outside this change. The compiler output ended with:

```text
src/lib/proposal/team-builder-start.page.ts:72:5 - warning NG8113:
PtahCheckboxDirective is not used within the template of TeamBuilderStartPage
```

### ESLint — passed, exit 0

```sh
npx eslint \
  libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-coverage.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-coverage.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.html \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill.store.ts
```

```text
stack-skill-review.component.ts:712:1 warning File has too many lines (952). Maximum allowed is 700 max-lines
stack-skill.store.ts:744:1 warning File has too many lines (1099). Maximum allowed is 700 max-lines
✖ 2 problems (0 errors, 2 warnings)
```

Both files already exceeded the line limit before this round.

### Scoped Ptah diagnostics

Ptah reported zero errors in the changed TypeScript files and 12 errors in unchanged sibling files. Four were in sibling onboarding specs and eight involved BigInt literals under Ptah's TypeScript target. Ptah skipped the HTML file, which the Angular template compile checked.

