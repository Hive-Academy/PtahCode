# Visual Review - TASK_2027_045_7c1e

## Summary

| Metric            | Value                                         |
| ----------------- | --------------------------------------------- |
| Overall score     | 7/10                                          |
| Assessment        | NEEDS_REVISION (one pre-existing contrast defect) |
| Visual breaking   | 0                                             |
| Serious           | 1                                             |
| Moderate          | 1                                             |
| Viewports tested  | 3                                             |
| Screenshots taken | 23                                            |
| Components tested | 2 (session row badge, startup card Dismiss)   |

The new badge and Dismiss button show no defect. The serious finding is on an unchanged line of the same card.

## Environment

- `typecheck-templates -p ptah-extension-webview`: pass, exit 0 (`.ptah/tmp/tt045.log`).
- Build: `ptah-electron:build-dev` and `copy-renderer-dev` of HEAD fc76b00956, under the verify lock (`.ptah/tmp/build045.log`).
- Scenario: untracked `.ptah/tmp/shots045/` (Playwright-Electron, mocked `session:list` and `chat:agent-sessions`). No existing scenario covered this dialog.
- Viewports: 1280x800, 800x600 (the app minimum), 400x800 (minimum size lifted, as a zoom/reflow stand-in). This is an audit selection.
- Themes: `anubis` and `anubis-light`, asserted in the scenario.

## Findings by severity

### Serious

#### 1. "Reconciliation required" text fails contrast in the light theme

- File: `libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.html` (`<div class="text-warning">Reconciliation required`)
- Viewports affected: all, light theme
- Screenshot: `dialog-1280-light.png`
- Problem: 2.46:1 at 12px; WCAG AA needs 4.5:1. Dark is 6.61:1.
- Impact: the line that explains why the card needs action is hard to read.
- Fix: use `text-base-content` with a `text-warning` icon, the pattern of the open-error banner in the same template.
- Origin: this line is not changed by this branch.

### Moderate and minor

- Codex subscription and API rows show the same mark, and so do Antigravity subscription and API (`session-list-row.component.ts`, badge block). Sighted users get the difference only from the hover title; keyboard users do not get it. Screenshot `rows-crop-light.png`. Acceptable if provider, not connection, is the intent.

## Prototype fidelity

- Approved prototype: None
- Fidelity assessment: NOT APPLICABLE
- Before/after comparison (no prototype): NOT DONE. Only the fixed state was captured. No base-commit build was in scope, so `context.md` "before and after" is still open and regressions against the base were not compared.

## Viewport results

| Viewport | Checked | Status | Screenshots |
| --- | --- | --- | --- |
| 1280x800 | dialog 720px, no horizontal overflow, badges, card | pass except finding 1 | `dialog-1280-{dark,light}.png` |
| 800x600 | same, scrolled | pass except finding 1 | `dialog-800-{dark,light}[-scrolled].png` |
| 400x800 | full-screen sheet 390px, path wraps, title truncates, meta not clipped, Dismiss 44px high | pass except finding 1 | `dialog-400-{dark,light}[-scrolled].png` |

## Component and interaction results

| Component | States | Status | Screenshots |
| --- | --- | --- | --- |
| Provider badge | 6 connections, unknown provider (no badge), hover title | pass; 14x14, same vertical centre as the time text | `rows-crop-*.png`, `badge-hover-*.png` |
| Dismiss (reconciliation) | default, keyboard focus, activated with Enter | pass; 2px ring, reached in 3 Tabs; after Enter focus moves to search and the status line announces the result | `dismiss-focus-*.png`, `card-focus-crop-*.png`, `after-dismiss-400-light.png` |

`card-focus-crop-*`, `badge-hover-*` and `rows-crop-*` were regenerated in the final run with the themes applied.

## Design system compliance

Dismiss uses `ptahButton variant="ghost"`, the same as the Failed card. The badge uses `ProviderMarkComponent` in `currentColor`. No violation seen.

## Accessibility audit

| Pair | Dark | Light |
| --- | --- | --- |
| Provider mark | 14.86 | 15.92 |
| Row meta text | 6.05 | 6.04 |
| Dismiss label | 14.86 | 15.92 |
| Reconciliation line | 6.61 | 2.46 |
| Failed line | 6.70 | 6.94 |

Dismiss is 70x32 (70x44 at 400px). The badge has sr-only text with the connection name.

## Visual performance

Not measured beyond static captures. Data was mocked.

## Not covered

- Organization-enabled rows (live-phase column, 92px action padding).
- Dismiss hover and pressed states.
- Screen reader output.

## Decisions

- Severity of finding 1: filed as Serious although it predates the branch, because it is on the reviewed card. The coordinator can defer it. Reversible.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for the captured states
- Key concern: light-theme contrast of the "Reconciliation required" line.
