# TASK_2026_2492_b6ba — Plan Limits and Task

## Files

- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts` renders the responsive provider grid, window gauges, family groups, provider foot and detail disclosure.
- `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts` keeps the single existing heading and provider count and adds a small information glyph with a legend.
- `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` covers paired window labels and values, independent states, SVG geometry, families, reasons, usage-only summaries, account names and unknown readings.
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts` was restored by the coordinator. My edits are limited to stats and disclosure sizing and layout.
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` was restored by the coordinator and left unchanged.
- `.ptah/specs/TASK_2026_2492_b6ba/lane-report-v2-dials.md` records the implementation and checks.

The coordinator confirmed both checkouts matched origin/main, neither compact helper existed and no imports needed removal. I ran no Git commands. The presentation model and barrel are unchanged.

## Decisions

- Paired 30px dials make the 5h and 7d numbers directly comparable. Concentric rings would require matching a legend to two arcs. Each dial has its own visible short label, tooltip, accessible state and color. Only reported windows are drawn. A real zero has a 0 and no arc. A round stroke cap would otherwise leave a false usage dot.
- The grid uses auto-fill with a 90px minimum and a space-2 gap. Tiles stretch to equal row height. Model families occupy a full row with a label and gauges per family. Each rendering iterates the family partition once. Usage-only digests and expanded detail panels also take the full width. The disclosure sits at the foot so it cannot cover the second dial or limit dot. These are reversible layout choices in the component.
- Each provider keeps its name and account in the footer tooltip and accessible name. Reasons remain visible under the grid. Detail lines retain percentages, reset and source facts, usage rows or digest, owner details and extra readings.
- The existing Task layout stacks its stats well above Documents and optional Folders. Reducing the stats breakpoint to 319px keeps that structure intact at 360px. The narrower two-by-two fallback remains available.

## States

| Model state | Rendering |
| --- | --- |
| healthy | Green done ink |
| warning | Amber need ink |
| at-limit | Red error ink and a top-right dot on the provider |
| unconfirmed | Neutral arc and dashed track for a reported reading |
| muted | Plain gray track with — for unknown window usage. A null window key uses a dashed gray track with n/a. |

Unknown percentages have no arc. The provider state determines color independently of the number. The surface fill inherits the app's 3.5% light and 2% dark theme tokens.

## Task at 360px

1. Decisions, Pending you, Questions and Entries use columns of 1fr, 1.25fr, 1fr and 0.8fr. The well uses px-1 py-0.5. Cells have 1px vertical and 4px horizontal padding with zero leading padding on the first cell. Labels use 10px type on 13px lines, counts 12px on 15px lines, with zero gap. The pending icon sits beside the count. The cells measured 30px high.
2. Documents and optional Folders share the next row. The control uses a 30px minimum height, 4px top padding on the grid, zero row gap and the same label and count sizes. The count sits alongside the label and chevron, with review or file metadata below. The loaded-card selectors keep the absence card unchanged.

## Focused checks

All five final commands exited 0. They ran sequentially.

- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` — Passed twice.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Passed twice.
- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` — 20/20 passed on both reruns. Initially 19/20 passed because the new healthy fixture omitted reset evidence and produced unconfirmed. Adding its reset timestamp and source fixed the fixture.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` — 78/78 passed twice. Angular emitted NG0956 tracking warnings.
- `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` — Zero errors. First run had three warnings. After removing two non-null assertions the final run had only the existing max-lines warning on the restored Task component.

## Additional evidence and limits

- `ptah_get_diagnostics` on the five TypeScript files twice reported 405 errors including sibling files. Its requested-files section flagged only the restored Task spec at line 260 (readonly array passed to a mutable parameter) and line 574 (defaultBranch absent from TaskMergedEvidence). I preserved the required origin/main spec. The requested library type checks exclude specs.
- `ptah_get_dependents` continued to report a building index. Scoped Ptah searches identified the host and test references.
- `ptah_browser_navigate` opened the supplied V2.1 prototype. With `ptah_browser_evaluate` and `ptah_browser_screenshot` I compared the reference with an in-memory HTML fixture using the component CSS, representative markup and prototype tokens. At 360px it showed three roughly 107px columns and 82px ordinary tiles. At 264px it showed two columns and at 460px four. Both light and dark previews showed the paired gauges, family grouping, missing states and two compact task rows. The fixture used sample marks and data. It did not run Angular or Electron. I closed the browser session.
- The coordinator owns the rendered application check and gate. No build, serve, Nx, e2e or verify target was run.
