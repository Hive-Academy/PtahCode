# Batch B2 implementation report

## Files created

All nine implementation and test files are under `libs/frontend/onboarding/src/lib/proposal/`.

- `stack-skill-table.component.ts`, `stack-skill-table.component.html`, `stack-skill-table.component.spec.ts`
- `stack-skill-row-detail.component.ts`, `stack-skill-row-detail.component.html`, `stack-skill-row-detail.component.spec.ts`
- `skill-build-table.component.ts`, `skill-build-table.component.html`, `skill-build-table.component.spec.ts`
- This report, `b2-report.md`

Existing-file edits: none. B1 adapters and the candidate table required no changes.

## B3 API

Import each standalone component from its own file. Input types below are the values passed to signal inputs. Output types are the emitted payloads. `selectedCandidateIds` takes the case-preserving **selection keys**, and `toggleSkill` emits one of those keys.

### `StackSkillTableComponent` · `ptah-stack-skill-table`

| Input | Value type | Default |
| --- | --- | --- |
| `mode` | `'judged' \| 'unjudged'` | Required |
| `rows` | `readonly StackSkillRowView[]` | Required |
| `selectedCandidateIds` | `ReadonlySet<string>` | Empty |
| `busy` | `boolean` | `false` |
| `openRowIds` | `ReadonlySet<string>` | Empty |
| `pinnedItemId` | `string \| null` | `null` |
| `scopedSearchByItemId` | `ReadonlyMap<string, StackSkillScopedSearch>` | Empty |
| `searchBusy` | `boolean` | `false` |
| `manualDraftBlockedReason` | `string \| null` | `null` |
| `buildReasonsByItemId` | `ReadonlyMap<string, readonly StackSkillBuildReason[]>` | Empty |
| `proposalNames` | `ReadonlyMap<string, string>` | Empty |
| `draftPreview` | `TemplateRef<{ $implicit: StackSkillRowView }> \| null` | `null` |
| `message` | `StackSkillTableMessage \| null` | `null` |
| `messageActions` | `TemplateRef<unknown> \| null` | `null` |

Outputs: `toggleSkill: string`, `rowToggled: StackSkillRowToggle`, `escapeRequested: StackSkillItemAction`, `itemSearchRequested: StackSkillSearchRequest`, `reSearchRequested: StackSkillSearchRequest`, `manualDraftRequested: StackSkillItemAction`, `proposalRequested: StackSkillProposalLink`.

Exports from the table file:

```ts
interface StackSkillRowToggle extends StackSkillItemAction {
  readonly expanded: boolean;
}

interface StackSkillTableMessage {
  readonly kind: 'loading' | 'error' | 'empty';
  readonly text: string;
}
```

Pass a `message` for initial loading, no-analysis, a load error, judged empty or filter no match. Supply the corresponding host actions through `messageActions`. Keep `message` null during a busy re-run to retain rows. The table supplies six skeleton rows for a loading message.

### `StackSkillRowDetailComponent` · `ptah-stack-skill-row-detail`

| Input | Value type | Default |
| --- | --- | --- |
| `row` | `StackSkillRowView` | Required |
| `mode` | `'judged' \| 'unjudged'` | Required |
| `narrow` | `boolean` | `false` |
| `hiddenFacts` | `StackSkillHiddenFacts` | All false |
| `selectedCandidateIds` | `ReadonlySet<string>` | Empty |
| `busy` | `boolean` | `false` |
| `scopedSearch` | `StackSkillScopedSearch \| null` | `null` |
| `searchBusy` | `boolean` | `false` |
| `manualDraftBlockedReason` | `string \| null` | `null` |
| `buildReasons` | `readonly StackSkillBuildReason[]` | Empty |
| `proposalNames` | `ReadonlyMap<string, string>` | Empty |
| `draftPreview` | `TemplateRef<{ $implicit: StackSkillRowView }> \| null` | `null` |

Outputs: `toggleSkill: string`, `itemSearchRequested: StackSkillSearchRequest`, `reSearchRequested: StackSkillSearchRequest`, `manualDraftRequested: StackSkillItemAction`, `proposalRequested: StackSkillProposalLink`. The stack table forwards each of these.

Exports from the row detail file:

```ts
interface StackSkillItemAction {
  readonly itemId: string;
  readonly opener: HTMLButtonElement;
}

interface StackSkillSearchRequest extends StackSkillItemAction {
  readonly query: string;
}

interface StackSkillProposalLink {
  readonly proposalId: string;
  readonly opener: HTMLButtonElement;
}

interface StackSkillScopedSearch {
  readonly query: string;
  readonly results: readonly SkillCandidateView[];
  readonly searching: boolean;
  readonly error: string | null;
}

type StackSkillBuildReason = Extract<SkillJudgeOutcome, { verdict: 'build' }>;

interface StackSkillHiddenFacts {
  readonly source: boolean;
  readonly installs: boolean;
  readonly coverage: boolean;
}
```

`STACK_VERDICTS` and `STACK_COVERAGE` are also exported for the main table. Both are readonly label and badge-tone maps keyed by the corresponding B1 view fields.

Supply scoped state only for submitted or retained searches. Search and re-search use the row name as the query. Route both events through the judged search guard; route the unjudged event through the global search. The scoped heading focuses when its state transitions to searching. Resolve a manual draft's original `StackSummaryItem` from the emitted `itemId`.

### `SkillBuildTableComponent` · `ptah-skill-build-table`

| Input | Value type | Default |
| --- | --- | --- |
| `proposals` | `readonly SkillBuildProposal[]` | Required |
| `items` | `readonly SkillJudgeItem[]` | Required |
| `runId` | `string` | Required |
| `createdPaths` | `ReadonlyMap<string, string>` keyed by proposal ID | Empty |
| `disabledReason` | `string \| null` | `null` |
| `openRowIds` | `ReadonlySet<string>` of proposal IDs | Empty |
| `openDraftProposalId` | `string \| null` | `null` |
| `draftPreview` | `TemplateRef<{ $implicit: SkillBuildProposal }> \| null` | `null` |

Outputs: `previewRequested: SkillBuildPreviewRequest` from the existing build row contract (`{ params: WizardGenerateSkillDraftParams, opener: HTMLButtonElement }`), `rowToggled: SkillBuildRowToggle`, `escapeRequested: SkillBuildEscapeRequest`.

```ts
interface SkillBuildRowToggle {
  readonly proposalId: string;
  readonly expanded: boolean;
  readonly opener: HTMLButtonElement;
}

interface SkillBuildEscapeRequest {
  readonly proposalId: string;
  readonly opener: HTMLButtonElement;
}
```

`focusProposal(proposalId: string): boolean` focuses a rendered proposal's expander and returns whether the target was found. Use it for the stack detail's `proposalRequested` or to restore focus when creation disables the original Preview draft button. Derive `createdPaths` from the store's `proposal:${proposalId}` draft keys. The template mounts only in the active proposal detail. It can be the same B3 draft view that renders Retry and Edit by hand.

Stack and build rows are controlled. On each toggle update the corresponding ID set only after the host accepts the request. For Escape, remove the ID and clear the active pin if the guard allows closure. The child restores focus after a synchronous accepted Escape. If a dirty draft opens the discard dialog, use the Escape payload's `opener` to restore focus after the user confirms and the close renders. The stack draft template receives each open row, so gate the preview on the active manual draft's item ID. A completed manual path can use the same row's template context.

## Verification

```bash
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.spec.ts
npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
npx eslint libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.html \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.html \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-row-detail.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.html \
  libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.spec.ts
```

- Jest passed with exit 0. Tail: `Test Suites: 3 passed, 3 total`, `Tests: 12 passed, 12 total`.
- TypeScript passed with exit 0 and no diagnostics.
- ESLint passed with exit 0 and no warnings or errors.
- Scoped `ptah_get_diagnostics` reported `0 in requested files`. It also reported 14 diagnostics in untouched siblings and qualified coverage because it does not check the three HTML templates.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Inclusive verdict relocation uses a container query and retains the declared verdict cell's column position at zero width. | The table uses strict `width < collapseBelow` and computes colspan from declared visible columns. A second observer or a modified shared breakpoint would exceed the write set. The CSS keeps the checkbox and skill name in the same row and gives the name the verdict's space at 640 px and below. | Yes |
| Sticky header styles target the existing `.ptah-table-reflow` wrapper through direct-child selectors. | The approved inert `.ptah-table-scrollport` hook is absent in this worktree. Adding it to the primitive requires an existing-file edit. The current hook is already tied to columns mode. | Yes, replace the selector if the inert hook ships |
| A compact Registry IDs disclosure supplements the approved B1 candidate column profile. | B1 exposes visible IDs in its adaptive metadata when optional columns hide. The disclosure keeps IDs reachable when all columns fit and groups them without repeating full IDs on each collapsed candidate row. Evidence provided by the adapter is rendered in the candidate table, and the stack evidence appears in the row's facts or immediately following them. | Yes |
| Build preview requests reuse the original payload, with proposal and manual drafts mounted from host templates. | The existing store handlers and draft component already own generation, Retry, Edit by hand, creation and dirty guards. The B2 renderers expose the opener and stay controlled. | Yes |
| Build item labels use the original name and evidence. | `StackSummaryItem` exposes free-text evidence and has no structured version or path fields. The build table preserves the evidence as supplied. B1 currently sets stack row versions to null. | Yes |

## Remaining work

- B3 wires the two tables into the review, binds the existing search and draft transitions, and owns asynchronous discard focus, page-level filter and rail behavior.
- Checked the approved `design-spec.md`, review-2 notes and `prototype/index.html` source. The 400 px Jest case exercises the shared breakpoint and two selection controls with the same long prefix. CSS wrapping, sticky layout and the integrated keyboard flow still need rendered Electron verification after B3. The allowed B2 checks do not start an Electron renderer.
- Loaded `angular-frontend-patterns` and `ui-ux-designer`. The host listing did not contain `angular-developer`.
