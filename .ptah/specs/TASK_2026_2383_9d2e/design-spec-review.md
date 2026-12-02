# Metadata

Gate 1.7 document review, revision 0, revise rounds 0. Author: claude subagent, in-process. Reviewer: codex, CLI lane; replaces kimi after two kimi lane failures. Design reference: project @ptah-extension/ui and theme tokens. Electron is the priority host. Screenshots were not inspected; prototype is reviewed as text only. No builds or tests run.

# Trace table

| Requirement | Spec location | Assessment |
| --- | --- | --- |
| 1 Summary stats | §§3.1, 4, 7 | Tiles, unknowns, coverage, outcome chart and run counts specified. |
| 2 Failure causes | §§3.1, 5.1–5.3 | Cause labels, resets, notes and summary specified; depends on backend derivation. |
| 3 Per-lane detail | §§3.1, 4, 5, 7, 10 | Cards, model substitutions, durations, earlier tries and family details mapped. |
| 4 Status sync | §§3.1, 5.4 | States and absent-row behavior specified; contract remains architect-dependent. |
| 5 Responsive pane | §3.2 | Explicit widths and repository fallback; see below. |
| 6 Parity and accessibility | §§6, 8, 10 | Parity mapping and accessibility rules present; visual contrast not independently verified. |
| 7 Data / scope | §§11–13 | Contract assumptions identified; omission of live limit state needs reconciliation with original request (finding 2). |

# Citation checks

Paths below are relative to the workspace. Checks establish the named selector or input, not every input in the spec.

| Claim | Source | Correct? |
| --- | --- | --- |
| ptah-status selector | libs/frontend/ui/src/lib/badge/status.component.ts:24 | Yes |
| ptah-alert selector | libs/frontend/ui/src/lib/foundation/alert.component.ts:13 | Yes |
| alert headingLevel input | libs/frontend/ui/src/lib/foundation/alert.component.ts:55 | Exists; example binding incorrect, finding 1 |
| ptah-stat selector | libs/frontend/ui/src/lib/charts/stat.component.ts:63 | Yes |
| stat accessibleValue | libs/frontend/ui/src/lib/charts/stat.component.ts:183 | Yes |
| ptah-ring centerOnly | libs/frontend/ui/src/lib/charts/ring.component.ts:141 | Yes |
| ptah-donut selector | libs/frontend/ui/src/lib/charts/donut.component.ts:6 | Yes |
| ptah-meter valueText | libs/frontend/ui/src/lib/charts/meter.component.ts:92 | Yes |
| ptah-countdown deadline | libs/frontend/ui/src/lib/time/countdown.component.ts:69 | Yes |
| state ink token reference | libs/frontend/ui/src/lib/tokens/ptah-tokens.css:276 | Yes, referenced as CSS variable fallback |
| Current layout widths/cap | libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts:51,110 | Yes; list width at :111 |
| Existing layout thresholds | libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts:38 | Yes; list threshold :47 |

# Parity deltas

Spec §10 enumerates inventory rows 1–52, grouping adjacent rows; every number has a stated destination and no explicit removal is proposed. Locations include cards, charts, header, unchanged findings and page wiring. Repository capability is moved to a list-header select below 1800 px, not hidden (design-spec.md:66). At 768/1024/1280/1600/1920 the stated outer detail widths are 440/660/896/1216/1312 px respectively, versus 364/620/620/940/940 today; 768 uses proposed 16 px page padding. The 1800 threshold uses hasLeading while the shared layout itself still gates leading at 1200. Figures are design arithmetic, not rendered measurements. Prototype and screenshots were not visually inspected; the text-only prototype review is not evidence of visual fidelity.

# Proposed constraints

The 1800 px repository threshold, 1920 px cap, intrinsic grids and live limit omission are design decisions, not existing project rules (design-spec.md:315–320). Existing request authorizes a larger responsive pane but does not require these exact thresholds. Contrast rules in §8 specify text alternatives, focus, 4.5:1 text and 3:1 non-text, and provide measured theme pairs; the translucent glass approximation still requires Electron visual checking. The stated ratios were not independently recalculated.

# Findings

1. **Medium — numeric heading inputs are written as string attributes.** design-spec.md:127–128 specifies `headingLevel="3"` for alert and stat; both inputs are numeric (libs/frontend/ui/src/lib/foundation/alert.component.ts:55; libs/frontend/ui/src/lib/charts/stat.component.ts:207). The handoff should use `[headingLevel]="3"`. Copying the examples can fail template type checking or prevent the numeric switch from selecting the intended heading.

2. **Medium — quota/model-pool state is excluded without resolving the user's request.** design-spec.md:14,320 excludes model-pool state and the available live lane limit state. Context.md:7–11 explicitly asks for quota/model-pool state using persisted/emitted data; task-description.md:162 identifies live `limitState` via an existing RPC, distinguishable as current rather than historical. Per-run pool data depends on unmerged PR #1614 (context.md:20–21), so it must not be invented. Clarify the approved scope and specify a clearly labelled current state if it satisfies the request, or document an explicit accepted deferral; otherwise operators lose the available quota signal. This is a scope ambiguity, not a claim that historical pool data exists on main.

# Verdict

Revise the numeric bindings and resolve the current quota-state scope before implementation. Visual fidelity and contrast in Electron remain for visual review.

Verdict: REVISE
