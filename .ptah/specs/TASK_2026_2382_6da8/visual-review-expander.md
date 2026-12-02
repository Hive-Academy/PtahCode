# Visual review: stack table row expander button (post ptahIconButton swap)

Scope: ONE element — the "expand details" chevron button in
`libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.html`
(`.stack-expander`, commit `3f23e2dcc4` swapped it from `ptahButton variant="ghost"
class="btn-square"` to `ptahIconButton [label]="..."`). Not a full-page review.

## Environment

- Electron build: `nx build-dev ptah-electron` + `nx copy-renderer-dev ptah-electron`
  (both exit 0), run under `node scripts/verify.mjs --exec --task ...` per this
  repo's memory-safe rules. Build matches HEAD `3f23e2dcc4`.
- Route: `/onboarding/analyze/skills`, reached by seeding a completed `analysis`
  run in `localStorage['ptah.setup-runs.v1']` and clicking Home's real
  "Review skills" button (same navigation approach the earlier full-page
  subagents resolved).
- Fixture data: `SKILL_JUDGE_RESULT` from
  `libs/frontend/webview-e2e-harness/.../onboarding-analyze.fixtures.ts`
  (3 stack items: NestJS, Domain modules, Guardrails), mocked over the
  `wizard:get-setup-model` / `wizard:get-skill-review` /
  `wizard:recommend-analysis-skills` RPCs.
- Capture: an ephemeral Playwright shot script (deleted after this run — see
  Cleanup below) drove the NestJS row's expander through 5 states. All
  Playwright assertions passed (toggle, focus, and detail-row visibility).

## Source-level pixel-equivalence (confirms this is a mechanical fix, not a redesign)

- `button.directive.ts:33` (`ptahButton`, old) and `icon-button.directive.ts:48`
  (`ptahIconButton`, new) both default `size: 'sm'`; `icon-button.directive.ts:46`
  defaults `variant: 'ghost'` — identical to the old explicit `variant="ghost"`.
- `PtahIconButtonDirective` applies `btn-square` itself via a `[class.btn-square]`
  host binding (`icon-button.directive.ts:31`), so the square footprint is
  unchanged.
- `aria-controls`, `aria-expanded`, and the click handler in the template are
  untouched by the commit; only the class/attribute source changed.
- The chevron's `[class.rotate-90]="open"` binding (component.html:~233) is
  unchanged.

## Per-state result

| State | Screenshot | Result |
| --- | --- | --- |
| Collapsed | `expander-01-collapsed.png` | Pass. Page renders correctly, button is a normal small square ghost icon button with a right-pointing chevron, same footprint as other icon buttons in the header. No layout breakage or overflow. |
| Keyboard focus | `expander-02-focus.png` | No visible focus ring in this specific screenshot. This is a Playwright artifact, not a defect: this screenshot follows a programmatic `.focus()` call with no preceding keyboard event, and Chromium's `:focus-visible` heuristic does not always paint a ring for a bare synthetic focus. The focus-ring CSS itself is shared, unmodified `button-host`/`ptah-button.css` styling used by both the old and new directive, and a visible ring *does* render in every subsequent screenshot (03-05) once a real key (`Enter`, `Space`) was pressed — confirming the ring mechanism works correctly for actual keyboard interaction. |
| Expanded (Enter) | `expander-03-expanded.png` | Pass. Chevron rotated to point down, a clean circular focus ring renders around the button, not clipped by the table cell or scrollport. The Playwright assertion that the detail row became visible held; the detail content itself sits just below the visible viewport edge in this screenshot (unrelated pre-existing page layout, not caused by this commit — the row-detail component was not touched). |
| Hover tooltip | `expander-04-hover-tooltip.png` | Pass. The new `PtahTooltipDirective` tooltip ("Details for NestJS") renders cleanly above the button, fully legible, not clipped by the window edge, and does not overlap other rows. Directly addresses the Codex review's concern about the tooltip's visual behavior — it is well-positioned and unobtrusive. |
| Re-collapsed (Space) | `expander-05-collapsed-again.png` | Pass. Chevron returns to pointing right, matching the `-01-` collapsed visual; `aria-expanded="false"` assertion held. Focus ring and tooltip both still show since focus is retained (`tooltipOnFocus` behavior), which is expected. |

## Verdict

**PASS.** All 5 states render correctly with no layout regression, no clipping,
and no accessibility defect attributable to the `ptahIconButton` swap. The one
screenshot without a visible ring (02) is a synthetic-focus capture artifact,
not a rendering defect — real keyboard interaction (confirmed in 03-05) shows
the ring correctly. The new hover/focus tooltip renders well in this table
context and does not create a layout problem.

## Cleanup

- Ephemeral shot script `apps/ptah-electron-e2e/src/design-preview/onboarding-skills-expander.shot.ts`
  deleted; confirmed absent from `git status --porcelain`.
- No leftover Electron process (`tasklist` showed none).
