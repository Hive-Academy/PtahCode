# Inventory: what an agent can send in a Ptah message today

Source: read-only code sweep of this worktree (main at 65f77be9f5). Paths are relative to the worktree root.

## 1. Elements, containers, limits

- Block body: max 8,192 bytes and 200 lines; 2 spaces per level; tree depth 8; 200 components; 50 children per container; grid 1-4 columns (`libs/shared/src/mcp-apps-contracts/ptah-ui-parser.ts:56-124,735`, `surface-catalog.ts:180-181`).
- Containers: `row`, `col`, `grid N`, `card [title]`, `section title`, `accordion title` (collapsed).
- Elements: `stats` (1-8 lines: label | value | trend | spark), `table` (literal or `$source` + `cols`), `list`, `chart line|bar` (one series), `note` (info/ok/warn/error), `badge`, `progress` (0-100 + tone), `avatar`, `leaderboard` (8 groups, 50 entries), `meter` (12 segments).
- No per-element cap on table rows, list items or chart points; only the 200-line / 8 KiB limits apply.
- Every block converts to `dashboard-catalog/4` (`ptah-ui-converter.ts:64,97-220`): stack, grid, card, section, accordion, stat, table, list, line-chart, bar-chart, alert, badge, progress, avatar, leaderboard, meter.
- In the catalog but NOT reachable from text (`surface-catalog.ts:36-85`): inputs `text`, `select`, `radio-group`, `checkbox`; `radial-progress`, `divider`, `text-block`; stack gap/direction; table column `align`/`numeric`/`selectable`; chart `xLabel`/`yLabel`; multi-series charts; every action (`dashboard.*`, `surface.submit`).

## 2. Invalid block

- `compilePtahUiBlock` never throws; returns `{code, reason}` with a line number (`ptah-ui-pipeline.ts:49-74`, `ptah-ui-lexical.ts:112-135`).
- User sees the raw fence as a code block plus a muted `Not rendered: {reason}` line (`libs/frontend/chat-ui/src/lib/organisms/ptah-ui/ptah-ui-block.component.ts:226-239`).
- The agent learns nothing: no path reports a failure back. A failed `display` block leaves the panel unchanged (`display-surfaces.ts:246`).
- Strict recognition: opener at column 0 only; an indented fence, `~~~`, or another info string is a plain code block with no reason line (`ptah-ui-fence.ts:89-104`).

## 3. Hosts

| Host | Result |
| --- | --- |
| Electron desktop | Renders (`message-bubble.component.ts:530-541`) |
| While streaming | Raw fence until the turn ends (`execution-node.component.ts:750-753`) |
| VS Code webview | Raw fence (`message-bubble.component.ts:524-528`) |
| Remote / phone browser client | Renders, at phone width (`vscode.service.ts:37-41`) |
| Bots (Telegram, Slack, Discord) | Raw text (`grammy.adapter.ts:279-283`, `gateway-turn-text.ts:53-66`) |
| CLI / headless | Raw text |
| Codex chat | Gets `PTAH_UI_HINT_CODEX`; renders in Electron |

## 4. Phone width

- Renderer root is a size container (`declarative-dashboard/.../surface-renderer.component.ts:131`). Grid uses `auto-fit minmax(min(100%, max(128px,…)))` from 360 px; stat grids cap at 2-3 columns from 700 px (`surface-layout.component.ts:50-73`).
- Tables scroll horizontally; more than 10 rows cap at `max-h-96` and page (`dashboard-table.component.ts:21,83`).
- Chart SVG uses a fixed viewBox; category labels at font size 15 can crowd at 390 px (inference; no label thinning found).

## 5. Reload and history

- `$diff`, `$tests`, `$usage` rebuild from the transcript (`turn-sources.utils.ts:118-149`). `$usage` is `unavailable` when the message has no tokens/cost/duration.
- `$agents` reads the live `AgentMonitorStore`; after reload it is `unavailable` when not re-hydrated.
- `$limits` is live only: an old message shows today's limits (`ptah-ui-lane-limits.source.ts:43-131`).
- Only the newest 8 blocks stay live; older blocks freeze into an inert snapshot (`ptah-ui-live-window.ts:13`).
- Display panel rebuilds from transcript fences; max 8 surfaces per routing id with LRU eviction (`surface-catalog.ts:218`).

## 6. Copy

- Message copy puts the raw fence on the clipboard, with unresolved `$diff.files` tokens (`atoms/message-text.ts:14-35`). No per-block copy; `dashboard.copy` is not reachable from text.

## 7. Voice

- Narration speaks a `<!-- spoken: … -->` block when present; otherwise every fence is deleted and the first prose paragraph is spoken (`live-voice/src/lib/engine/spoken-text.ts:191-281`). Block content is never spoken.

## 8. Screen reader

- Present: real `<table>` with `th scope`, `aria-sort`; charts are `svg role="img"` with a data-table view and caption; meter `role="img"`; leaderboard `<ol>`; accordion `aria-expanded`; frozen blocks have an `sr-only` text alternative.
- Missing: no announcement when a fence turns into a rendered block; a failed block reads as code + reason.

## 9. Charts

- `line` and `bar` only, one series, category x axis, no axis titles (data table headers fall back to "X"/"Y"), no color control; sparklines only in stats.

## 10. Interaction

- ptah-ui blocks are display only (`submitDisabled: true`, `ptah-ui-block.component.ts:115-128`).
- Catalog inputs and `surface.submit` / `dashboard.select` work only through the Apps tool path `ptah_surface_update` (`surface-tools.ts:39`); a submit starts one new agent turn (`surface-submit-turn.service.ts`), refused while the session is busy.
- A decision card from text is not possible today.

## Host sources

| Source | Fields | Persisted |
| --- | --- | --- |
| `$diff` | files, additions, deletions; rows path, status, additions, deletions | yes (change-set store) |
| `$tests` | total, passed, failed, unknown; rows command, outcome | yes (execution tree) |
| `$usage` | input, output, cost, duration | if stored on the message |
| `$agents` (+ `session`) | total, running, completed, failed, tokens, cost; rows name, status, tokens, cost, duration, context | live store |
| `$limits` | lanes, atLimit, nearLimit, unknown; rows lane, window, used, state, reset | live only |

No sources exist for sessions, tasks, pull requests, CI, git branch, or cost over time. Source names are a closed set (`ptah-ui.types.ts:165`).

## HTML artifacts

- `ptah_artifact_publish`: title 1-120 chars, `html` or `path`, max 2 MiB, network blocked, sandboxed iframe, height 160-1600 px, desktop only, each publish is a new artifact (no update in place).

## Prompt text and output styles (read by the coordinator)

- `ptah-ui-hint.ts:12` says "Blocks alone never suffice for reports" and the `UserPromptSubmit` hook adds "Do not answer with ptah-ui blocks alone" for report-like prompts. This contradicts a style that prefers inline dashboards for status answers.
- Built-in styles (`built-in-output-styles.ts`) mirror the four names inside the Claude binary and carry no body. A new Ptah style needs its own body: Claude sessions would take the `inject` path (appended system prompt), Codex chat and provider sessions take `outputStyleBody` as instructions (`codex-chat-host-ports.ts:631`, `provider-session-start-options.ts:152`). A built-in name with `injectIntoSystemPrompt` today becomes only "Follow the X output style. <description>" (`output-style-session-activation.service.ts:196-201`).

## Biggest gaps

1. The agent never learns that a block failed.
2. Rendering is Electron and remote client only; VS Code, bots, CLI, copy and streaming show the raw fence.
3. No decision or input path from text, though the catalog and submit path exist.
4. Voice drops blocks.
5. No sources for sessions, tasks, pull requests, CI, git; `$limits` is not historical.
6. Charts: single series, no axis titles, no phone label thinning.
7. Unreachable kinds: divider, text-block, radial-progress, links, column alignment.
8. No announcement on render; copied text is raw.
