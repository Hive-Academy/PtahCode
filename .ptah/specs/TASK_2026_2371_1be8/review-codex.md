# Code logic review for TASK_2026_2371_1be8

**Verdict: REVISE**  
**Score: 6/10.** The canvas fix addresses the native receiver failure, and the wide and compact table structures agree with their column counts. Two numerical correctness gaps and two smaller display or verification gaps remain. No blocking or serious findings.

## Findings

### Moderate — Rounded usage can exceed its stated lower bound

- **Location** `libs/frontend/chat-ui/src/lib/molecules/session/session-usage-format.ts:70` and `libs/frontend/chat-ui/src/lib/molecules/session/session-budget-format.ts:143`.
- **Evidence** The shared usage detail rounds to nearest while retaining “at least” for lower-bound usage. The inspector test now explicitly accepts the visible lower bound `≥~$17.54` alongside “at least about $17.55” for the reported subtotal of $17.548 (`inspector-session-stats.component.spec.ts:94`). A pure lower bound of $17.548 is spoken as “at least $17.55” in both usage and budget details, although the true cost could be $17.548 if the unreported portion cost nothing. This affects the whole-session and per-lane details that call the shared formatter as well as the inspector budget.
- **Suggested fix** Quantize a lower-bound numerator downward before applying the display formatter, reusing the decimal truncation strategy at `session-usage-format.ts:34`. Keep ordinary rounding for exact or estimated amounts and for the budget limit. Test upward-rounding inputs for both lower-bound states and for a cost-lower-bound budget.

### Moderate — Dashboard allowance can report negative usage

- **Location** `libs/frontend/dashboard/src/lib/components/provider-account-card/plan-accounting.model.ts:88`.
- **Evidence** The Codex usage decoder accepts finite nonnegative allowance percentages without an upper bound (`libs/backend/codex-runtime/src/lib/codex-account-usage-client.ts:158`, `:203`, `:226`). A reported 140% remaining yields “-40% of allowance used” on the dashboard, while the inspector deliberately caps the same value at “100% remaining” (`plan-limit-tiles.ts:180`; fixture at `plan-limit-tile.component.spec.ts:132`). This existing discrepancy remains in the changed formatter. Dashboard's finite check already omits the percentage for invalid numbers.
- **Suggested fix** Apply the same 0–100 clamp to finite remaining values before taking the complement. In the inspector, guard nonfinite inputs before formatting and use an unknown presentation if one reaches the model. Add a dashboard case for the existing 140% inspector fixture.

### Minor — Exact, nonzero costs can be announced as zero

- **Location** `libs/frontend/chat-ui/src/lib/molecules/session/session-usage-format.ts:70`.
- **Evidence** The spec changes the exact $0.00000003 case to expect $0.00 (`session-usage-format.spec.ts:49`). This is shared tooltip and accessible-name text. For that attainable input, the only detailed amount now reads the same as a truly zero cost.
- **Suggested fix** When a positive amount rounds to zero, use a small-value label such as “less than $0.001” at three-decimal precision. Preserve a distinct zero display and keep the wording compatible with the lower-bound case.

### Minor — Placement tests do not exercise the rendered panel

- **Location** `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts:1354`.
- **Evidence** The tests open a system-model trigger with a mocked rectangle, then check the placement input and classes on stub content. They would still pass if the rendered panel scrolled horizontally or its text clipped. Effort and the wider instance-model panel take different sizing paths in `lane-model-effort-cell.component.ts:272`. The calculation runs on click, so resizing an open popover leaves the horizontal preference unchanged while CDK recalculates the overlay position.
- **Suggested fix** Verify actual panel bounds, wrapping and horizontal overflow in Electron for the model and effort triggers, an instance editor and a narrow viewport. Include resizing while open to establish whether the stored placement preference needs to be recalculated.

## Five logic questions

1. **How does it fail silently?** The usage formatter can return a plausible “at least” amount above the known subtotal, or display a nonzero exact charge as zero. See the first and third findings.
2. **Which user actions can expose unexpected behavior?** Focusing or opening the partial-cost detail can read a higher minimum than the adjacent tile shows. Resizing with a model popover open retains its click-time horizontal preference. The panel's rendered behavior at that point is unverified.
3. **Which inputs produce a wrong answer?** An allowance at 140% remaining produces -40% used on the dashboard. A known lower-bound cost of $17.548 can produce a claimed minimum of $17.55.
4. **How are dependency failures handled?** The native frame calls now use wrappers for both scheduling and cancellation (`libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts:115`). Injected schedulers remain supported. Invalid context percentages are guarded in `session-stats-view.ts:121`, and the provider window meter rejects nonfinite or negative percentages in `plan-limit-tiles.ts:525`. The individual-allowance branch still needs the finite guard noted above. Popover placement falls back to start when its document has no view (`lane-model-effort-cell.component.ts:82`).
5. **What did the requirements leave unspecified?** Directional rounding for incomplete accounting, presentation of exact sub-cent charges, and consistency between visible and accessible locale formatting. The provider-window row uses Angular's active locale for visible text and hard-coded en-US for accessible text (`provider-lane-limit-tile.component.ts:88`, `:179`). Default en-US agrees in both paths. One shared locale and display value would keep them aligned for a differently configured host.

## Scope and verification

- Reviewed the uncommitted diff and the untracked dashboard spec. Traced usage details to the inspector, session metrics and lane details, budget details to the session inspector, context cues to the chat and command-center callers, and dashboard accounting to the provider tile model.
- The wide table aligns Model immediately after Status in the colgroup, header and shared lane row. Collapsed layouts render the optional Model column in the matching position or put the triggers in the Lane cell. Loading, partial error, full error, group, expanded-detail and empty rows all use the computed column count (`lanes-table.component.ts:187` and `lanes-table.component.html:51`, `:119`, `:452`, `:663`).
- The renderer unit spec exercises the default scheduling and cancellation hooks with receiver-checking doubles (`command-scene-renderer.spec.ts:1031`). The earlier lane's mount spec checks that creating and replacing a session supplies the canvas with the current provisional root (`command-center-page.component.spec.ts:1573`). The task context records the original Electron reproduction. This review ran the focused Jest checks in jsdom.
- Focused Jest passed 12 suites and 329 tests across chat-ui, command-center, dashboard and chat. Focused ESLint exited 0 with 23 warnings and zero errors. `git diff --check` passed. Angular template type checking and Electron layout verification remain unverified in this lane.
- Ptah tools and skill discovery were unavailable in the exposed tool list. Used native Git, PowerShell, ripgrep, Jest and ESLint.

## Decisions

- Treated the lower-bound marker as a numerical contract and ordinary rounding as appropriate for exact or estimated figures. An alternative is to remove the lower-bound wording where an amount rounds upward, which would discard useful accounting information. The deliberate floor in the compact formatter and the existing “at least” tests support preserving the bound. This is a reversible display decision.
