# PR #1624 review fixes

All three CodeRabbit findings were valid in the assigned worktree. Source and spec references below are relative to `libs/frontend/onboarding/src/lib/`.

## 1. Build proposal registry status

**Valid.** The detail row used to render “No registry skill fits” whenever there was no linked Install outcome, independently of whether a covered item’s search failed. The detail now uses that message only when every covered item completed its search and no Install outcome is linked. The existing failure explanation still renders when any covered item’s search failed. The status spec covers failed, completed without a match, and unsearched cases. See `proposal/skill-build-table.component.html:123`, `proposal/skill-build-table.component.ts:138`, and `proposal/skill-build-table.component.spec.ts:104`.

**PR thread reply**

The proposal detail now shows the search-failure explanation when a covered item’s registry search fails. “No registry skill fits” appears only after a completed search with no linked Install outcome. The focused spec checks failed, completed, and unsearched states.

## 2. Focus after removing a selected skill

**Valid.** The rendered disclosure can still be in the DOM after the last removal, while the wide responsive CSS hides it (`proposal/skill-selection-rail.component.css:119`). Focus restoration now looks for an eligible control in the existing order of neighboring remove button, disclosure, then primary. It skips disconnected, disabled, hidden, and boxless controls. The specs exercise eligible neighbor and disclosure targets as well as fallback to the primary when the disclosure is hidden. See `proposal/skill-selection-rail.component.ts:143` and `proposal/skill-selection-rail.component.spec.ts:79`.

**PR thread reply**

Focus restoration now checks each target before focusing it. Removing the last skill in the wide rail focuses the enabled primary when the disclosure is hidden. The existing neighbor and disclosure behavior still applies when those controls are eligible.

## 3. Continue after load error or an empty candidate result

**Valid on both hosts.** The shared rail hid the selection on a load error, but both primary handlers still branched on the retained IDs. Analyze now uses its existing `loadError` signal to go directly to Project guidance and preserves that state if navigation fails. Team Builder uses its existing `loadError` signal to launch chat through the no-skills path. Both paths bypass consent preview and installation. When no candidate records are available, the rail shows zero selected and uses its existing Skip output if there are retained IDs. See `analyze/analyze-skills.page.ts:1195`, `analyze/analyze-skills.page.ts:1383`, `proposal/team-builder-start.page.ts:666`, `proposal/stack-skill-review.component.ts:533`, and `proposal/stack-skill-review.component.html:604`.

The Analyze spec drives a failed rerun of a populated review. The Team Builder spec covers a failed refresh and a successful refresh returning no candidates. Both exercise the visible primary action, assert the no-skills destination, and check that no preview or install RPC was sent. The shared review spec covers a judged empty result with retained IDs. See `analyze/analyze-skills.page.spec.ts:760`, `proposal/team-builder-start.page.spec.ts:3021`, and `proposal/stack-skill-review.component.spec.ts:780`.

**PR thread reply**

Analyze and Team Builder now honor “Continue without skills” after a load error by opening Project guidance or launching chat without previewing or installing the retained selection. An empty candidate result also shows zero selected and takes the no-skills path. The IDs remain available for a retry, and the existing review inputs and outputs support both cases.

## Decisions

| Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- |
| Gate preview using each host’s existing load-error signal and use the shared review’s existing Skip output for the empty pool with retained IDs. | Route through the existing no-skills actions, or clear the selection when loading fails or returns empty. | Both hosts bind `loadError`. Team Builder supports a selection-preserving retry, and Analyze manages rerun and saved-selection behavior in the review loader. The rail already has a no-skills action in each host. | Yes. The change leaves stored selection, rerun behavior, and public inputs and outputs intact. |
| Require a completed search for the no-fit copy. | Treat every nonfailure as a completed search, or check for `matched` and `no-match`. | The registry status type also includes `not-searched`. | Yes. The copy is controlled by the proposal row’s derived state. |

## Verification

### Focused Jest — passed, exit 0

```sh
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.spec.ts libs/frontend/onboarding/src/lib/proposal/skill-selection-rail.component.spec.ts libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.spec.ts
```

```text
Test Suites: 5 passed, 5 total
Tests:       168 passed, 168 total
Snapshots:   0 total
Time:        18.44 s, estimated 22 s
```

### Angular compiler — passed, exit 0

```sh
npx ngc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
```

The compiler emitted eight warnings from existing template and import code, including the final warning below.

```text
src/lib/proposal/team-builder-start.page.ts:72:5 - warning NG8113:
PtahCheckboxDirective is not used within the template of TeamBuilderStartPage
```

### Changed-file ESLint — passed, exit 0

```sh
npx eslint libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.html libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.ts libs/frontend/onboarding/src/lib/proposal/skill-selection-rail.component.ts libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.html libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.ts libs/frontend/onboarding/src/lib/proposal/skill-build-table.component.spec.ts libs/frontend/onboarding/src/lib/proposal/skill-selection-rail.component.spec.ts libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts libs/frontend/onboarding/src/lib/proposal/team-builder-start.page.spec.ts
```

```text
✖ 3 problems (0 errors, 3 warnings)
```

The three warnings are `max-lines` on the Analyze, shared review, and Team Builder classes, which already exceeded the limit.

### Ptah diagnostics and visual verification

`ptah_get_diagnostics` reported zero errors in the changed TypeScript files and 12 in untouched sibling or dependency files. The errors cover types in `analyze-workspace.page.spec.ts`, `onboarding-ready-host.guard.spec.ts`, and `onboarding-workspace.store.spec.ts`, plus BigInt literals compiled below ES2020 in shared and worker-protocol dependencies. Ptah did not recognize the two HTML templates. The requested Angular compiler check covered those templates.

The task’s `design-spec.md` specifies “Continue without skills” for the empty and load-error states. The behavior was checked in rendered Jest components, with client rects mocked for the focus test. A live Electron screenshot was outside the requested verification commands.
