# B1 implementation report

## Files created

All implementation files are under `libs/frontend/onboarding/src/lib/proposal/`.

- `stack-skill-table.adapters.ts` maps judged rows, unjudged coverage, registry entries and recommendations.
- `stack-skill-table.adapters.spec.ts` tests candidate order, identities, model reasons, coverage and fallback matching.
- `skill-candidate-table.component.ts` defines the responsive candidate renderer and selection contract.
- `skill-candidate-table.component.html` renders native table cells, selection and registry links through the shared primitives.
- `skill-candidate-table.component.spec.ts` tests persistent metadata, selection and external links.
- `skill-review-summary.component.ts` defines the review counts, judge method and stage disclosure.
- `skill-review-summary.component.html` renders the stats and responsive stage table.
- `skill-review-summary.component.spec.ts` tests counts, judge methods, stage details and scoped disclosure IDs.

## Exported API

Import from the individual files in `proposal/`. The library barrel is outside B1.

```ts
interface SkillCandidateView {
  readonly candidateId: string;
  readonly selectionKey: string;
  readonly name: string;
  readonly repo: string;
  readonly skillId: string;
  readonly fullId: string;
  readonly installs: number | null;
  readonly outcome: 'chosen' | 'rejected' | 'manual' | 'recommended' | 'none' | 'not-judged';
  readonly stage: SkillJudgeStageRecord['stage'] | null;
  readonly reason: string | null;
  readonly covers: readonly string[] | null;
  readonly rawEvidence: string | null;
  readonly url: string | null;
  readonly installed: boolean;
  readonly description: string;
  readonly matchedByName: boolean;
}

interface StackSkillRowView {
  readonly itemId: string;
  readonly name: string;
  readonly kind: StackSummaryItem['kind'];
  readonly version: string | null;
  readonly evidence: string;
  readonly verdicts: readonly Exclude<StackCoverageVerdict, 'install-and-build'>[];
  readonly primary: SkillCandidateView | null;
  readonly extraChosen: number;
  readonly coverage: 'covered' | 'available' | 'unmatched' | 'search-failed' | 'build' | 'not-needed';
  readonly registry: SkillJudgeItem['registry'] | null;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly originalSearchFailed: boolean;
  readonly rationale: {
    readonly stage: SkillJudgeStageRecord['stage'];
    readonly text: string;
  } | null;
  readonly candidates: readonly SkillCandidateView[];
  readonly proposalIds: readonly string[];
  readonly searchFailed?: string;
  readonly notJudgedReason?: string;
}

function safeSkillUrl(value: string | null | undefined): string | null;
function toRegistryCandidateView(
  skill: SkillShEntry,
  outcome?: SkillCandidateView['outcome'], // default 'manual'
  selectionKey?: string, // default skillSelectionKey(skill)
): SkillCandidateView;
function toRecommendationCandidateViews(
  recommendations: readonly SkillRecommendation[],
  detectedItems?: readonly Pick<StackSummaryItem, 'name' | 'kind' | 'evidence'>[],
): SkillCandidateView[];
function compareSkillCandidates(a: SkillCandidateView, b: SkillCandidateView): number;
function toJudgedRowViews(
  itemRows: readonly JudgeItemRowView[],
  visibleItemRows: readonly JudgeItemRowView[],
  stackCoverage: readonly StackCoverageItem[],
  selectionKeys?: ReadonlyMap<string, string>,
): StackSkillRowView[];
function toUnjudgedRowViews(
  coverage: readonly StackCoverageItem[],
  recommendations?: readonly SkillRecommendation[],
  failures?: readonly { item: string; reason: string }[],
): StackSkillRowView[];

type SkillCandidateColumn =
  | 'select' | 'skill' | 'source' | 'installs' | 'outcome' | 'reason' | 'covers' | 'link';

// ptah-skill-candidate-table
class SkillCandidateTableComponent {
  readonly entries: InputSignal<readonly SkillCandidateView[]>;
  readonly columns: InputSignal<readonly SkillCandidateColumn[]>;
  readonly label: InputSignal<string>;
  readonly selectedKeys: InputSignal<ReadonlySet<string>>;
  readonly busy: InputSignal<boolean>;
  readonly highlightItem: InputSignal<string | null>;
  readonly toggleSkill: OutputEmitterRef<string>;
}

interface SkillReviewSummaryCounts {
  readonly items: number;
  readonly covered: number;
  readonly build: number;
  readonly noSkill: number;
  readonly pool: number;
}

// ptah-skill-review-summary
class SkillReviewSummaryComponent {
  readonly counts: InputSignal<SkillReviewSummaryCounts>;
  readonly judge: InputSignal<Pick<SkillJudgeResult, 'method' | 'counts' | 'stages'> | null>;
}
```

Candidate table requires `entries`, `columns` and `label`. Each approved profile includes the `skill` column, which contains the checkbox metadata. `selectedKeys` defaults to an empty set, `busy` to `false` and `highlightItem` to `null`. Bind the case-preserving selection keys. `toggleSkill` emits one selection key. Summary requires `counts` and defaults `judge` to `null`.

## Verification

```bash
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts
# Test Suites: 3 passed, 3 total
# Tests:       9 passed, 9 total

npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
# Exit 0. No output.

npx eslint \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.adapters.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.html \
  libs/frontend/onboarding/src/lib/proposal/skill-review-summary.component.html
# Exit 0. No output.
```

`ptah_get_diagnostics` reported zero diagnostics in the three requested production TypeScript files and 14 errors in untouched sibling files, including existing spec and BigInt target errors. The onboarding library type-check passed.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Use canonical ID for rendering, store selection key for toggling, and registry `skill.id` for full identity when present. | The real registry entry has an optional API ID. When absent, the case-preserving `source/skillId` is the full identity. The optional judged key map carries the store boundary key for manual candidates. | Yes |
| Return visible judged rows in store order, with coverage associations built from all judged rows. | `visibleItemRows` defines which rows survive filters and draft pinning. Using all outcomes for Covers keeps evidence from other items available when filtered. Judged candidates only claim coverage when an install outcome supplies the association. | Yes |
| Allow original recommendations and failures as optional inputs to the unjudged mapper. | `StackCoverageItem` retains stack evidence, counts and failure state. The recommendation list supplies the candidates and the failures list supplies reason text. With only coverage the mapper returns coverage facts; pass all three inputs in B3. Team Builder can omit detected items to show raw recommendation evidence. | Yes |
| Use null for the separate version field and preserve the source name verbatim. | Neither `StackSummaryItem` nor `StackCoverageItem` defines a version or path field. Parsing free-text evidence would guess at both. | Yes |
| Use the binding five-stat labels with and without a judge. | The prototype's fallback labels differ from the explicit component contract in design spec sections 3 and 4. Summary keeps registry-order copy and shows stage diagnostics when a judge result with method `none` supplied them. | Yes |

## Remaining work

B2 owns the stack, detail and build tables, including the name-match explanation and the per-item coverage evidence display. B3 owns host wiring and removal of the old components. I inspected the rendered revision 1 prototype at a 400 × 900 browser viewport. Production Electron visual inspection remains pending until the new components are wired into the page. Component tests render the production templates and exercise column visibility through the shared table context.
