# Implementation plan — TASK_2026_2456_0f92

Source of truth: `design-spec.md` (Gate 1.7 approved, round 3). Batches follow spec section 11. Lanes: Codex, file-disjoint, focused checks only.

## Batches
| Batch | Spec items | Files (write set) | Depends on |
|---|---|---|---|
| A | 7, 8 | `scene/scene-layout.ts`, `scene/scene-layout.spec.ts`, `scene/scene-label.ts` (new), `scene/scene-label.spec.ts` (new) | none |
| B | 1, 3, 6 | `scene/node-look.ts` (new) + spec, `scene/sprite-cache.ts` + spec, `scene/command-scene-status.ts` + `command-scene-status.spec.ts` | none |
| C | 4, 5 | `scene/command-scene-renderer.ts` + spec, `scene/command-scene.component.ts` + spec | A, B |
| D | 2, 9 | `components/command-state-icon.ts` + spec, `components/command-overlay.component.ts/.css` + spec, `components/command-center-page.component.ts/.html` (wiring only) + spec | A, C contract |
| E | AC-C1 | `apps/ptah-extension-webview/src/app/scene-contrast.spec.ts` (new), spec text fixes | B |
| F (own batch) | 0 | `components/command-center-projection.source.ts` + spec: providerId fallback | PR #1776 merged (same function) — if #1776 is not merged when the rest is ready, F moves to the host-outcome follow-up PR |

Scene component contract (C and D agree): `ptah-command-scene` signal inputs `plateHoverId: string|null`, `focusedId: string|null`, `pinnedId: string|null`; `ptah-command-overlay` outputs `plateHover: string|null`, `plateFocus: string|null`, and existing `focusWorkListRow`; the page template binds them.

## Round-3 review items as named tests / plan items
| Round-3 item | Where | Named test / action |
|---|---|---|
| Moderate 1: attribution cites a nonexistent "revision brief §5" | batch E | Fix the row in `design-spec.md` "Lane-introduced constraints": cite `context.md` (user request) for reduced motion and performance; keep the safeguards. |
| Moderate 2: priority plates hidden at 640x400 without a work-list check | batches A and D | `scene-layout.spec.ts` "640x400, 25 projected: every priority node without a plate slot has `labelRect === null`"; `command-overlay.component.spec.ts` "a hidden priority plate emits focusWorkListRow with its id, with and without a pin" and "unrelated focus emits nothing". |
| Minor 3: homoglyph / compatibility look-alikes not detected | batch A | `scene-label.spec.ts` "fullwidth `Ｃodex CLI` vs `Codex CLI` get a chip" using an NFKC comparison key (keep NFC for display); Cyrillic/Latin `а` is a documented limit with a test that asserts the documented behavior. |
| Minor 4: contrast headroom thin and sampling-dependent | batch E | `scene-contrast.spec.ts` samples every unrounded angular position for status, silver and elapsed rings at the worst boost 1.65; asserts >= 3:1 in both themes. |
| Minor 5: compact priority plate never exercised | batches A and D | `scene-layout.spec.ts` "12 failed delegates at 640x400: priority plates compact (44 px) or labelRect null; zero compact ordinary plates"; overlay spec renders the compact plate and asserts its accessible name ends with the state and voice word. |
| Minor 6: cite `scene-layout.ts:113-116` should be `:149` for the cap | batch E | Spec text fix. |

## Evidence
Electron before/after screenshots (dark and light), compared to `prototype/dark.png` and `light.png`, shown to the user before the PR is ready (coordinator). The e2e harness has no Command Center scenario with child sessions; the lane that adds a screenshot fixture is batch G (below) if feasible.
| G | evidence | `apps/ptah-electron-e2e/src/docs-screenshots/*` (new Command Center fixture) | A-E | 
