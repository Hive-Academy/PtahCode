# Decisions - TASK_2026_2617_3e1b

| # | Decision | Evidence | Source | Reversible |
| --- | --- | --- | --- | --- |
| 1 | Type FEATURE, depth Full, program with child tasks per batch | Many surfaces, new navigation pattern, more than 5 files | orchestration pre-flight rules | Yes |
| 2 | Approval mode `user` for Gates 1.7 and 2 | Parent brief: "The user reviews the design first" | parent instruction | Yes |
| 3 | Breakpoints `compact` (< 640, or short height < 500 below 1024), `medium` (640-1023), `expanded` (>= 1024) | Tailwind `sm`/`lg`; shell hides tab labels below 1024 (`electron-shell.component.ts:215`); Electron `minWidth: 800` (`main-window.ts:52`) | code evidence | Yes |
| 4 | Recommend P1 (top app bar + one navigation drawer) for the phone | Comparison table, design-spec section 3; transcript height and keyboard; one place for navigation | design analysis; user confirms (question 1) | Yes |
| 5 | Reuse `ptah-native-drawer` (CDK Dialog) for drawers | It already gives focus trap, Escape, backdrop, focus return (`libs/frontend/ui/src/lib/native/drawer/native-drawer.component.ts`); used by 9 surfaces | code evidence | Yes |
| 6 | Layout in CSS media/container queries; `matchMedia` service only for behavior | Parent brief prefers queries over JS width checks; modal semantics need JS | parent instruction + code | Yes |
| 7 | Container-query variants through `addVariant`, no new dependency | Existing `row-split` variant (`tailwind.config.js:165`); Tailwind 3.4 has no built-in container queries | code evidence | Yes |
| 8 | Phone/narrow drawer state is memory only; compact UI never calls desktop layout toggles | Desktop layout saved by `setState(LAYOUT_STATE_KEY)` (`electron-layout.service.ts:1297`); remote bridge keeps its own `localStorage` (`bridge.js:209-232`); canvas board state per device (`canvas-layout-persistence.service.ts:233,385`); narrow Electron window shares desktop keys | code evidence | Yes |
| 9 | No edge-swipe and no history binding for the drawer in the first version | Conflicts with iOS back swipe and the router; Escape, close button and backdrop cover all inputs | design judgment | Yes |
| 10 | No clickable prototype in phase 1; ASCII wireframes in the spec | Parent limits usage; user reviews written design first; B2 screenshots act as the first visual proof | parent limits | Yes - a prototype can follow if the user asks |
| 11 | The overflow guard is an opt-in Electron e2e scenario, run per batch, not in PR CI | PR CI has no e2e (`.github/workflows/ci.yml` per CLAUDE.md); jsdom has no layout | CLAUDE.md + tool limits | Yes |
| 13 | No cross-side lane review of the phase 1 documents before the user gate | Parent: all sessions share one usage limit, work alone, user reviews the design first; the gate states that the review was not cross-side. A cross-side review runs at Gate 2 if the user wants it | parent limits | Yes |
| 14 | Permission and question card fixes move into B5 (chat) | Audit A6: the command is cut to one line, so phone approval is blind; approval is the main remote phone task | audit evidence | Yes |
| 12 | Session list in the drawer through a CDK `TemplatePortal` from the canvas (architect confirms in B3) | `CanvasStore` is scoped to `OrchestraCanvasComponent`; a second store would split state | code evidence | Yes |
