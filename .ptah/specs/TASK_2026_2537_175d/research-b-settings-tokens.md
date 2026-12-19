# Chat stats sidebar · settings and tokens

Evidence is worktree-relative. Paths starting with `chat/`, `chat-ui/`, `core/`, `ui/`, `canvas/`, `notification-center/` or `declarative-dashboard/` expand to `libs/frontend/<name>/src/lib/`. Short references below use these files.

- **Dock** = `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`
- **I/** = `libs/frontend/chat/src/lib/services/session-inspector/`
- **Limits/** = `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/`
- **Theme** = `libs/frontend/core/src/lib/services/theme.service.ts`
- **TW** = `apps/ptah-extension-webview/tailwind.config.js`
- **CSS** = `apps/ptah-extension-webview/src/styles.css`
- **Tokens** = `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`
- **P** = `/home/abdo/projects/PtahCode/.ptah/tmp/intern-replay-2026-12-19/a5/prototypes/parts-v4/03-css-new.html`

## Display preferences

**1. Compact rail ↔ expanded session inspector.** The rail expand button and limits shortcut emit `expandRequested`. The expanded inspector emits `closeRequested` (chat/components/organisms/session-inspector/session-inspector.component.html:13,36,62,143). Dock:136,185,201,436–460,479–481 wires those events and Escape to expand/close. In single view, `setDockExpanded` updates the dock signal and calls `InspectorOpenStateService.setDocked(tabId, viewMode, open)` (Dock:436–441).

- Root service, in-memory signal of a map keyed by tab ID. Each entry holds mode and open flag. Tab close forgets it. No durable key. A mode mismatch uses `initialOpen ?? (mode === 'full')` (I/inspector-open-state.service.ts:11–30,34–52).
- Canvas supplies `width >= 1200` as the initial value. Split starts closed and skips the single-view write. Below 400 px the sheet has separate state (Dock:60–83,436–441,455–460,487–493).
- Another compact control lives directly in the stats summary. `isStatsCollapsed = signal(true)` selects the compact branch. Expand sets false and collapse sets true (chat-ui/molecules/session/session-stats-summary.component.ts:173–174 and session-stats-summary.component.html:13,209,246).

**2. Saved inspector width.** The “Resize session details” grip previews, commits, cancels or resets (Dock:156–168). `InspectorDockController` reads draft then store preference, clamps it, commits changed widths and resets on double-click (I/inspector-dock.controller.ts:48–53,75–101). Root `InspectorDockWidthStore` exposes a read-only signal initialized from `localStorage`. Key `ptah.inspector-dock-width.v1` holds an integer string per storage scope. Reset removes it. A storage listener handles other documents (I/inspector-dock-width.store.ts:8–9,35–40,42–57,63–87,100–106). Missing preference is null. Available width selects 336, 400 or 448 px before clamping (I/inspector-dock-width.ts:16–25,58–73).

**3. App-wide appearance toggle.** Electron shell mounts the theme picker (chat/components/templates/electron-shell.component.ts:436). Its “Glass effects” checkbox reads `glassEffects()` and forwards changes to `ThemeService.setGlassEffects` (chat-ui/atoms/theme-toggle.component.ts:313–315,385–388). The signal defaults on. Restore reads host state first, then the local mirror. Only `off` disables it. Changes write `on` or `off` under `ptah-glass-effects` to both stores and update root `data-glass-effects` (Theme:80,219,232–233,267–269,284,307–311).

- Electron path through the shared `VSCodeService` façade uses cached Electron state and merges keyed writes (core/services/vscode.service.ts:90–92,289–312,337–349). Preload sends synchronous `get-state` and asynchronous `set-state` (apps/ptah-electron/src/preload.ts:24–29). Main reads and updates `webview-state` via `IStateStorage` (apps/ptah-electron/src/ipc/ipc-bridge.ts:175,221,752,775). App-wide describes visual reach. **UNCERTAIN** whether this value follows the user across all workspaces.
- Scoped provider configuration separately uses RPCs such as `config:getScopes` and `config:clearScopeOverride` (core/services/providers-settings-state.service.ts:1003–1015,1344–1356). The appearance toggle above uses host state.

**Recommendation.** For a remembered sidebar-only choice, follow example 2 with a dedicated renderer signal and a proposed key `ptah.inspector-limit-view.v1` holding `dials` (default) or `segments`. Keep it independent of per-tab expansion. For a temporary per-tab choice follow example 1. **UNCERTAIN** which lifetime is desired. The current dial styling is in Limits/inspector-limits-dials.component.ts:318–341.

## Token audit

CSS:3,16 imports the shared tokens into the DaisyUI v4 / Tailwind renderer. The table covers all 15 distinct prototype variables plus spacing steps 4–6. Light and dark columns use Ptah Glass Light and Ptah Glass (Theme:107–111,191,225). Parentheses give Anubis Light and Anubis where different. TW:171,240,316,361 identify the four blocks. `mix(n%)` means `color-mix(in oklch, oklch(var(--bc)) n%, transparent)` (CSS:251–255).

| Property | Status | Light | Dark | Definition or replacement evidence | Prototype |
|---|---|---|---|---|---|
| `--state-ink-done` | EXISTS | #0f6434 (#13713a) | #5fe0a0 (#16a34a) | TW:383,283,338,205 | P:29 |
| `--state-ink-need` | EXISTS | #8f5200 (#8f5200) | #ffb066 (#f97316) | TW:381,281,336,203 | P:31 |
| `--state-ink-err` | EXISTS | #a31f26 (#b4232a) | #ff9696 (#ef4444) | TW:382,282,337,204 | P:33 |
| `--state-ink-idle` | EXISTS | #5f5878 (#6b6570) | #dcdee3 (#9ca3af) | TW:384,284,339,206 | P:35 |
| `--surface-border` | EXISTS | `oklch(var(--bc) / 0.08)` (mix(14%)) | `rgb(255 255 255 / 0.06)` (mix(14%)) | CSS:251,3791–3797,3805–3818 | P:25,53,55 |
| `--ptah-space-1` | EXISTS | 0.25rem | 0.25rem | Tokens:11 | P:55 |
| `--ptah-space-2` | EXISTS | 0.5rem | 0.5rem | Tokens:12 | P:3 |
| `--ptah-space-3` | EXISTS | 0.75rem | 0.75rem | Tokens:13 | P:3 |
| `--ptah-space-4` | EXISTS | 1rem | 1rem | Tokens:14 | — |
| `--ptah-space-5` | INVENTED | use `--ptah-space-4` or `--ptah-space-6` | same | Tokens:14–15 skip 5 | — |
| `--ptah-space-6` | EXISTS | 1.5rem | 1.5rem | Tokens:15 | — |
| `--base-content` | INVENTED | use `oklch(var(--bc))` | same | TW:333,378 and Limits/inspector-limits-dials.component.ts:215 | P:5,7,9,13 |
| `--base-content-muted` | INVENTED | use `oklch(var(--bcm, var(--bc)))` | same | TW:32,334,379 and Limits/inspector-limits-dials.component.ts:194 | P:17,37,41,43 |
| `--surface-block-fill-hover` | EXISTS | mix(7%) | mix(3.5%) | CSS:255,268–271 | P:11,45,61 |
| `--surface-block-fill` | EXISTS | mix(3.5%) | mix(2%) | CSS:254,268–270 | P:53 |
| `--rounded-btn` | EXISTS | 9999px (2rem) | 9999px (0.375rem) | TW:395,305,350,231 | P:43 |
| `--ptah-duration-fast` | EXISTS | 120ms | 120ms | Tokens:269,569–572 gives 0.01ms under reduced motion | P:49 |
| `--ptah-ease-standard` | EXISTS | `cubic-bezier(0.4, 0, 0.2, 1)` | same | Tokens:272 via `--ptah-ease-gentle-in` at CSS:51 | P:49 |

- INVENTED means no declaration found in renderer or frontend sources. The two text names appear as optional overrides with channel fallbacks in the existing dials (Limits/inspector-limits-dials.component.ts:194,215,311). Use the fallback expressions directly or the corresponding Tailwind utilities (TW:27–32, Limits/plan-limit-tile.component.ts:62,177).
- Glass with reduced transparency or increased contrast uses `--glass-line` for the border, base-content alpha 0.35 or 0.6 respectively (CSS:3865–3867,3882,3886–3890). Other spacing steps include 8 and 12 (Tokens:16–17).

## Theme and color use

The picker calls `setTheme` (chat-ui/atoms/theme-toggle.component.ts:474). Theme:170,206,347–349,491,570–574 reads/writes host key `theme-v2`, mirrors `ptah-theme-v2` in localStorage and applies the selection. An effect sets `data-theme` and `data-theme-mode` on the document root. Glass themes also receive `data-glass` and `data-glass-mode` (Theme:271–291). Stock themes load separately (TW:405–416).

Stock `light` uses done/need/err #007d50/#8d6700/#d0273b. Persisted `dark` maps to `dracula`, with #50fa7b/#f1fa8c/#ff5555 (Theme:349,459 and CSS:436,455). Stock blocks omit idle (CSS:433–434). Preserve the dial's `var(--state-ink-idle, var(--dial-muted))` fallback for unconfirmed values. Healthy, warning and at-limit already consume done, need and err (Limits/inspector-limits-dials.component.ts:194,318–341). Shared aliases `--ptah-state-ok/warn/err` fall back to DaisyUI `--su/--wa/--er` channels (Tokens:276–278, TW:33–37).

The dashboard progress convention explicitly excludes hard-coded colors (declarative-dashboard/components/dashboard-progress.component.ts:10 and dashboard-radial-progress.component.ts:12). CSS:431–434 documents state ink contrast checks. **UNCERTAIN** whether a blanket lint rule enforces this across the renderer.

## Disclosure and meter semantics

- **Complete keyboard example.** notification-center/components/attention-permission-actions.component.ts:17,27–31 uses a native “More permission actions” button, click, `aria-expanded`, `aria-controls`, a matching instance-specific ID and `[hidden]`. Enter/Space activate the native button (also documented at Limits/plan-limit-tile.component.spec.ts:166). Escape is bound on the trigger group and panel. Opening focuses the first enabled extra action. Closing clears the signal and restores trigger focus (attention-permission-actions.component.ts:94–100,134–139).
- **Local precedent.** Limits/plan-limit-tile.component.ts:60–75 uses the same native disclosure structure. The parent receives `toggled` and keys expansion by session and tile (chat-ui/molecules/session/session-stats-summary.component.html:452,481 and session-stats-summary.component.ts:291–295). The separate subtotal disclosure explicitly handles Escape (Limits/lane-subtotal-tile.component.ts:51–54,138).
- **Meter.** ui/charts/meter.component.ts:41–45,93–95,111,116 binds a single named role with range and value attributes, hides segment artwork from assistive technology, defaults to `meter` for valid determinate data and uses `progressbar` for indeterminate data. Missing data gets no role. chat-ui/molecules/compact-session/compact-session-activity.component.ts:841,856 explicitly requests `progressbar`. Recommendation for ten segments is one meter exposing the actual usage value with decorative segments.
