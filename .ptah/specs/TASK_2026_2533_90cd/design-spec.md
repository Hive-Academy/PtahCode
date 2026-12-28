# Design Specification: Benchmark Sources Section (Decision Matrix Settings)

- **Task**: `TASK_2026_2533_90cd` (PR3 — Base knowledge and decision settings, `TASK_2026_2517_aee2`)
- **Surface**: Decision Matrix settings page (`libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.*`) in the Electron app (`apps/ptah-extension-webview`)
- **Deliverable scope**: Visual and interaction specification for `BenchmarkSourcesComponent` (`ptah-benchmark-sources`) and its integration into `DecisionMatrixPageComponent` and `DecisionMatrixDashboardStore`
- **Skills status**: Loaded `ui-ux-designer` (`~/.ptah/plugins/ptah-core/skills/ui-ux-designer/SKILL.md`, `DESIGN-SYSTEM-BUILDER.md`, `DEVELOPER-HANDOFF.md`). `angular-frontend-patterns` was checked via `ptah_harness_search_skills` and is **not installed** in this environment; Angular patterns below are grounded directly in the repository's existing standalone/OnPush/signal components (`decision-matrix-page.component.ts`, `host-routing-setting.component.ts`, `lane-rotation-setting.component.ts`, `performance-routing-setting.component.ts`).

---

## 1. Design System Investigation & Compliance

All visual choices reuse the existing Decision Matrix and Settings design system. No new visual language, raw color literals, or custom utility palettes are introduced.

### Authoritative Sources Inspected

| Source | Path | What it governs |
| --- | --- | --- |
| Design tokens | `libs/frontend/ui/src/lib/tokens/ptah-tokens.css:8-585` | Spacing (`--ptah-space-*`, `--ptah-gap-*`), type roles (`--ptah-text-*`), card/badge/button/control/focus/state tokens |
| Themes | `apps/ptah-extension-webview/tailwind.config.js:316-404` | `ptah-glass` (dark default) and `ptah-glass-light` (light), plus `anubis` / `anubis-light` (`:201-314`), `base-content-muted` (`--bcm`, `:32`) |
| Card surface | `libs/frontend/ui/src/lib/card/ptah-card.css:9-106` | `.ptah-card`, `[data-variant='inset']`, `[data-glass-surface]` |
| Buttons | `libs/frontend/ui/src/lib/button/ptah-button.css:11-120`, `button-host.ts:11-30` | `ptahButton`, `ptahIconButton` (`btn`, `btn-primary`, `btn-secondary`, `btn-ghost`, `btn-error`, `btn-sm`, `btn-xs`, `btn-square`) |
| Badges | `libs/frontend/ui/src/lib/badge/ptah-badge.css:6-64`, `badge.directive.ts:9-26` | `span[ptahBadge]` (`tone`: `neutral` \| `accent` \| `info` \| `ok` \| `warn` \| `err`; `size`: `sm` \| `xs`; `appearance`: `soft` \| `outline`) |
| Form controls | `libs/frontend/ui/src/lib/form-controls/ptah-form-controls.css:18-187`, `input.directive.ts:12-27`, `toggle.directive.ts:11-26` | `input[ptahInput]`, `input[type="checkbox"][ptahToggle]` |
| Alerts & Skeleton | `libs/frontend/ui/src/lib/foundation/alert.component.ts:12-70`, `skeleton.component.ts:11-51` | `ptah-alert` (`tone`, `compact`, `live`, `[alertAction]`), `ptah-skeleton` (`shape="lines"`) |
| Inline confirm | `libs/frontend/ui/src/lib/patterns/inline-confirm/inline-confirm.component.ts:17-100` | `ptah-inline-confirm` (`tone="danger"`, auto-focuses Cancel, Escape cancels & restores focus) |
| Host page | `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.html:1-395`, `.css:1-197` | Page container (`decision-dashboard`), `.ptah-card[data-glass-surface="content"]`, `.section-heading`, `.muted`, `.dot`, `.detail-list` |
| Save/read-back pattern | `libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.ts:37-166,238-333` | `settings:set` → mandatory `settings:get` read-back, `SettingsSaveFeedbackService.saveGeneric` (toast + Undo), `ptahBusyDisabled` |
| Settings design direction | `docs/design-system/settings/settings-design-spec.md:26-40` | Calm control room, one primary action per surface, gold (`primary`) only for primary CTA / focus, status is never a button, sentence case, mono for IDs/numbers |

### Theme & Contrast Rules (Both Themes)

- **Dark (`ptah-glass`)**: `base-100` `#17191d`, `base-200` `#202329`, `base-300` `#2a2e35`, `base-content` `#f2f2f1`, `--bcm` `90.050% 0.0071 268.54`, `primary` `#e4b94a` / `primary-content` `#1b1403`, state inks (`--state-ink-done` `#5fe0a0`, `--state-ink-need` `#ffb066`, `--state-ink-err` `#ff9696`, `--state-ink-run` `#93bdff`).
- **Light (`ptah-glass-light`)**: `base-100` `#f7f3fd`, `base-200` `#eee8f8`, `base-300` `#e2daf1`, `base-content` `#1e1936`, `--bcm` `46.559% 0.0614 293.53`, `primary` `#7c5700` / `primary-content` `#fff8e6`, state inks (`--state-ink-done` `#0f6434`, `--state-ink-need` `#8f5200`, `--state-ink-err` `#a31f26`, `--state-ink-run` `#2449b0`).
- **Mandatory rules**:
  - Never use `text-base-content/NN` alpha opacity utilities (guarded by `no-alpha-base-content.spec.ts`); always use `text-base-content-muted` or `.muted` (`oklch(var(--bcm, var(--bc)))`, verified ≥ 4.5:1).
  - Never hardcode `#d4af37` or hex colors in component CSS; reference `--ptah-*` and DaisyUI `oklch(var(--...))` tokens only.
  - Badge text always carries the meaning in words (`Stale`, `Unmatched: 3`, `Disabled`, `Packaged`); color and glyph are supporting cues only.
  - **One primary action rule**: When idle, `Import JSON` is the single `variant="primary"` button in the section header (drops to `variant="secondary"` when the inline import preview card is open so `Add source` / `Replace source` becomes the sole `variant="primary"` action on the surface).

---

## 2. Placement & Wire Contract

### Placement on `DecisionMatrixPageComponent`

Per `implementation-plan.md:174`, insert `<ptah-benchmark-sources />` inside `decision-matrix-page.component.html` **directly after `<header class="dashboard-toolbar">` (line 17)** and before the KPI/evidence block (line 19). Because `:host` of `DecisionMatrixPageComponent` is `display: grid; gap: var(--ptah-gap-section); container: decision-dashboard / inline-size;` (`decision-matrix-page.component.css:1-7`), placing `<ptah-benchmark-sources />` as a direct child inherits the exact section rhythm and width without extra wrappers.

### Settings Key & Wire Types (`implementation-plan.md:120-140, 171-175`)

- **Settings RPC key**: `'agentOrchestration.benchmarkSources'` (stored as one whole object via `settings:get` / `settings:set`, never split keys).
- **Default value when absent**: `DEFAULT_BENCHMARK_SOURCES` (`libs/shared/src/lib/types/benchmark-source.types.ts:70-73`):
  ```ts
  { version: 1, sources: [{ id: 'ptah', kind: 'packaged', enabled: true, weight: 1 }] }
  ```
- **Wire types** (`libs/shared/src/lib/types/benchmark-source.types.ts:1-73`, re-exported from `@ptah-extension/shared`):
  - `SourceDocument`: `{ schemaVersion: 1, name: string, rows: readonly Observation[] }`
  - `SourceEntry`: `{ enabled: boolean, weight: number } & ({ id: 'ptah', kind: 'packaged' } | { id: string, kind: 'local', document: SourceDocument })`
  - `SourceRegistry`: `{ version: 1, sources: readonly SourceEntry[] }`
- **Shared Zod validators & constants** (`libs/shared/src/lib/types/benchmark-source.schema.ts:12-185`, exported from `@ptah-extension/shared/schemas`):
  - `MAX_SOURCE_DOCUMENT_BYTES` (`256 * 1024`), `MAX_SOURCE_REGISTRY_BYTES` (`1024 * 1024`), `MAX_SOURCE_ROWS` (`1000`), `MAX_LOCAL_SOURCES` (`8`)
  - `parseSourceDocument(text: string): SourceDocument` — checks raw UTF-8 byte length before `JSON.parse`, validates with `SourceDocumentSchema`, and returns only sanitized schema paths (never parser excerpts, unknown keys, or raw values).
  - `SourceRegistrySchema` — validates the candidate full registry before save (including total serialized byte cap, unique non-reserved IDs, packaged-first invariant, and cross-source `'Conflicting evidence'` for identical `[board, revision, row]` tuples).
- **Optional safe source summaries from `agent:getCapabilityMatrix`** (`libs/shared/src/lib/types/rpc/rpc-capability-matrix.types.ts:59-67`, `implementation-plan.md:174`):
  - Read from `DecisionMatrixDashboardStore.ratings()` (optional injection, same pattern as `LaneRotationSettingComponent:167`).
  - Already present on `AgentGetCapabilityMatrixResult`: `benchmarkSources?: SourceRegistry` and `unmatchedBySource?: Readonly<Record<string, number>>`.
  - Optional safe summary fields from Settings RPC (`capability-matrix-rpc.handlers.ts`): per-source `rowCount`, `boards`, `modelCount`, `asOfRange` (`{ min: string, max: string } | null`), `coverageKinds`, `staleCount`, and top-level `overrideActive?: boolean` (whether `~/.ptah/routing/capability-seed.json` v1 override is active).
  - For local entries whose `document` is in `SourceRegistry`, row count, boards, model count, and `asOf` range are computed client-side from `entry.document.rows` via `computed()`, while `unmatchedBySource`, `staleCount`, `overrideActive`, and packaged Ptah metadata come from the host response.
  - When an older host omits `unmatchedBySource` / source summary fields, the component remains fully operable and displays a muted `Status unavailable` badge for host-only metadata (Ptah coverage/dates and unmatched counts).

### Validation Limits Enforced in Client Preview (Mirroring `benchmark-source.schema.ts`)

| Constraint | Limit | Pre-parse or schema check |
| --- | --- | --- |
| Packaged entry | Exactly 1, first in `sources`, `id === 'ptah'`, `kind === 'packaged'` | Invariant in `SourceRegistrySchema:134-140` (UI never allows removing or reordering Ptah) |
| Local entry count | `≤ MAX_LOCAL_SOURCES` (`8`), unique non-reserved IDs (`ptah`, `__proto__`, `constructor`, `prototype`) | Pre-check before enabling Add (Reimport replaces an existing slot, so allowed at 8/8) |
| Weight | Finite number in `[0.1, 10]` | Input validation before `settings:set` (`SourceEntrySchema:106`) |
| File byte size | `≤ MAX_SOURCE_DOCUMENT_BYTES` (`256 KiB` UTF-8) | Checked via `file.size` **before** `file.text()`, and rechecked inside `parseSourceDocument:171` |
| Total registry size | `≤ MAX_SOURCE_REGISTRY_BYTES` (`1 MiB` UTF-8 serialized JSON) | Checked via `SourceRegistrySchema.safeParse(candidateRegistry)` before confirming Add/Reimport |
| Row count per import | `≤ MAX_SOURCE_ROWS` (`1,000` rows) | Checked inside `SourceDocumentSchema:100` |
| Row & cross-source schema | Strict keys, non-blank trimmed identifiers (`1–128` chars, no control chars), ISO `asOf ≤ fetchedAt ≤ today`, HTTPS `reference` (inert text only, never clickable), allowlisted `effort` / `taskKind` / deduplicated `tags`, finite `rank` in `[1, population]`, integer `population ≥ 2`, no conflicting `[board, revision, row]` across sources | `parseSourceDocument` + `SourceRegistrySchema` from `@ptah-extension/shared/schemas`; report **field name + 1-based row number**, **never** echo raw input values |

---

## 3. Layout Wireframes (ASCII)

### 3.1 Desktop / Wide Layout (`@container decision-dashboard >= 46rem`, e.g. 1024px–1920px)

```text
+======================================================================================+
| <- Context management          [Routing model: On]  Updated 2m ago  [Refresh icon]   |
+======================================================================================+

+--------------------------------------------------------------------------------------+
| Benchmark sources                                             [ ^ Import JSON ]      |
| Offline priors combined with local outcomes. Weights apply across enabled sources.   |
|--------------------------------------------------------------------------------------|
| [!] Override active: capability-seed.json replaces Ptah; local imports fill gaps.    |  <- only when overrideActive
|--------------------------------------------------------------------------------------|
|                                                                                      |
|  +--------------------------------------------------------------------------------+  |
|  | [x]  Ptah  [Packaged] [67% share]                                              |  |
|  |      2 boards · 18 models · 6/6 tasks · As of 2026-09-01 – 2026-11-15          |  |
|  |      [Stale: 2]                               Weight [  1.0  ]                 |  |
|  +--------------------------------------------------------------------------------+  |
|                                                                                      |
|  +--------------------------------------------------------------------------------+  |
|  | [x]  Internal Eval Q4  [Local] [33% share]                                     |  |
|  |      42 rows · 1 board · 11 models · As of 2026-10-12 – 2026-12-01             |  |
|  |      [Unmatched: 2]              Weight [  0.5  ]   [Reimport]   [Remove]      |  |
|  +--------------------------------------------------------------------------------+  |
|                                                                                      |
|  1 of 8 local sources                                                                |
+--------------------------------------------------------------------------------------+
```

> **Row structure**: Each source sits in a clean separated row (bordered divider `border-block-start: var(--ptah-card-border-width) solid var(--ptah-card-border)` matching `.pick-row + .pick-row` in `decision-matrix-page.component.css:92-95` and `.routing-controls` `:81-83`, avoiding card-in-card clutter). Only the inline **Import preview** panel uses an inset sub-card (`.ptah-card[data-variant="inset"][data-glass-surface="tile"]`, matching `aside.matrix-detail` at `decision-matrix-page.component.html:256`).

### 3.2 Populated Row With Inline Remove Confirmation Open

```text
|--------------------------------------------------------------------------------------|
| [x]  Internal Eval Q4  [Local] [33% share]                                           |
|      42 rows · 1 board · 11 models · As of 2026-10-12 – 2026-12-01                   |
|      Weight [  0.5  ]   +--------------------------------------------------------+   |
|                         | Remove Internal Eval Q4?  [ Remove ]  [ Cancel (focus) ]|   |
|                         +--------------------------------------------------------+   |
|--------------------------------------------------------------------------------------|
```

### 3.3 Inline Import Preview Panel (Valid File — Add or Reimport Mode)

Rendered inside the Benchmark sources section directly below the header (above the source list) inside `.ptah-card[data-variant="inset"][data-glass-surface="tile"]`:

```text
+--------------------------------------------------------------------------------------+
| Benchmark sources                                            [ ^ Import JSON ] (sec) |
| Offline priors combined with local outcomes. Weights apply across enabled sources.   |
|                                                                                      |
|  +--------------------------------------------------------------------------------+  |
|  | Import preview  [New source] (or [Replaces: Internal Eval Q4])       [ X ]     |  |
|  |                                                                                |  |
|  | Source name        Internal Eval Q4                                            |  |
|  | Rows               42                                                          |  |
|  | Boards             SWE-bench Verified, LiveCodeBench                           |  |
|  | Models             11                                                          |  |
|  | As-of range        2026-10-12 to 2026-12-01                                    |  |
|  | Registry size      18 KiB of 1,024 KiB                                         |  |
|  |                                                                                |  |
|  | Stored locally in settings only. No live file link, cloud sync, export, or     |  |
|  | network fetch. Reimport to update. Confirm you have rights to use this data.   |  |
|  |                                                                                |  |
|  |                                                [ Cancel ]  [ Add source ]      |  |
|  +--------------------------------------------------------------------------------+  |
|                                                                                      |
|  ... source rows ...                                                                 |
+--------------------------------------------------------------------------------------+
```

### 3.4 Inline Import Preview Panel (Validation Error / Oversized File)

```text
|  +--------------------------------------------------------------------------------+  |
|  | [!] Could not import file                                                      |  |
|  |     Fix these issues in the JSON file and try again:                           |  |
|  |     - Row 4, field "rank": must be between 1 and population.                   |  |
|  |     - Row 12, field "asOf": date cannot be after fetchedAt.                    |  |
|  |     - Row 19, field "taskKind": unsupported task kind.                         |  |
|  |     and 2 more errors.                                                         |  |
|  |                                     [ Choose another file ]  [ Dismiss ]       |  |
|  +--------------------------------------------------------------------------------+  |
```

### 3.5 Empty Local Sources State (Default Installation)

```text
+--------------------------------------------------------------------------------------+
| Benchmark sources                                             [ ^ Import JSON ]      |
| Offline priors combined with local outcomes. Weights apply across enabled sources.   |
|--------------------------------------------------------------------------------------|
| [x]  Ptah  [Packaged] [100% share]                                    Weight [ 1.0 ] |
|      0 rows · Neutral priors until local evidence or an import is added              |  <- Fallback C (or board summary if A/B)
|--------------------------------------------------------------------------------------|
| No local sources imported yet. Import a JSON snapshot to combine your own benchmark  |
| data with Ptah's priors.                                            0 of 8 local     |
+--------------------------------------------------------------------------------------+
```

### 3.6 Narrow Width (`@container benchmark-sources <= 32rem`, e.g. 400px Electron / embedded panel) & Large Text (`150%–200%`)

```text
+------------------------------------------+
| Benchmark sources                        |
| Offline priors combined with local       |
| outcomes.                                |
| [ ^ Import JSON ]                        |
|------------------------------------------|
| [x] Ptah                                 |
| [Packaged] [67% share] [Stale: 2]        |
| 2 boards · 18 models · 6/6 tasks         |
| As of 2026-09-01 – 2026-11-15            |
| Weight  [ 1.0 ]                          |
|------------------------------------------|
| [x] Internal Eval Q4                     |
| [Local] [33% share] [Unmatched: 2]       |
| 42 rows · 1 board · 11 models            |
| As of 2026-10-12 – 2026-12-01            |
| Weight  [ 0.5 ]                          |
| [ Reimport ]  [ Remove ]                 |
|------------------------------------------|
| 1 of 8 local sources                     |
+------------------------------------------+
```

All row controls stack cleanly into a vertical/wrapping flow with `min-inline-size: 0` and `overflow-wrap: anywhere` so nothing clips or triggers horizontal scrolling at `400px` viewport or `200%` text scaling.

---

## 4. Component Tree & Signal State Architecture

### 4.1 Component Tree

```text
DecisionMatrixPageComponent (ptah-decision-matrix-page)
├── <header class="dashboard-toolbar">               (existing, lines 1–17)
├── BenchmarkSourcesComponent (ptah-benchmark-sources)   <-- NEW (OnPush, standalone)
│   ├── <section class="ptah-card benchmark-sources" data-glass-surface="content" aria-labelledby="benchmark-sources-heading">
│   │   ├── <header class="section-heading">
│   │   │   ├── <div>
│   │   │   │   ├── <h2 id="benchmark-sources-heading">Benchmark sources</h2>
│   │   │   │   └── <p class="muted">...</p>
│   │   │   └── <div class="header-actions">
│   │   │       ├── <input #fileInput type="file" accept=".json,application/json" class="sr-only" tabindex="-1" aria-hidden="true">
│   │   │       └── <button ptahButton [variant]="preview() ? 'secondary' : 'primary'">Import JSON</button>
│   │   ├── <p class="sr-only" role="status" aria-live="polite"> (preview & local status announcements)
│   │   ├── @if (overrideActive()) -> <ptah-alert tone="warning" [compact]="true"> (override notice)
│   │   ├── @if (unconfirmedNotice()) -> <ptah-alert tone="warning" [compact]="true" live="assertive"> + Reload button
│   │   ├── @if (fileError()) -> <ptah-alert tone="error" [compact]="true" live="assertive"> + Choose another file / Dismiss
│   │   ├── @if (preview()) -> <div class="ptah-card preview-panel" data-variant="inset" data-glass-surface="tile" role="region" aria-labelledby="benchmark-preview-heading">
│   │   │   ├── Preview header + <button ptahIconButton label="Close import preview">
│   │   │   ├── <dl class="detail-list"> (Name, Rows, Boards, Models, As-of range, Registry size)
│   │   │   ├── <p class="muted rights-notice"> (Local-only & rights notice)
│   │   │   └── Action footer: Cancel (ghost) + Add source / Replace source (primary)
│   │   └── @switch (load())
│   │       ├── @case ('loading') -> <ptah-skeleton shape="lines" /> + <p role="status">Loading benchmark sources…</p>
│   │       ├── @case ('error') -> <ptah-alert tone="error" [compact]="true" live="assertive"> + Retry button
│   │       └── @case ('ready') ->
│   │           ├── <ul class="source-list" aria-label="Configured benchmark sources">
│   │           │   └── @for (entry of entries(); track entry.id) -> <li class="source-row" [class.source-disabled]="!entry.enabled">
│   │           │       ├── <div class="source-main">
│   │           │       │   ├── <input type="checkbox" ptahToggle [ptahBusyDisabled]="isBusy()">
│   │           │       │   └── <div class="source-info">
│   │           │       │       ├── Title + badges: <span ptahBadge>Packaged|Local</span>, <span ptahBadge count>NN% share</span>, conditional <span ptahBadge tone="warn">Stale: N</span>, <span ptahBadge tone="warn">Unmatched: N</span>, <span ptahBadge>Disabled</span>, <span ptahBadge>Summary unavailable</span>
│   │           │       │       └── Metadata line: rows, boards, models, task coverage, as-of range (tabular-nums)
│   │           │       └── <div class="source-controls">
│   │           │           ├── Weight field: <label> + <input ptahInput type="number" min="0.1" max="10" step="0.1" tone="mono" size="sm" [invalid]="..." [ptahBusyDisabled]="isBusy()"> + inline validation error <p role="alert">
│   │           │           └── @if (entry.kind === 'local')
│   │           │               ├── @if (confirmRemoveId() === entry.id) -> <ptah-inline-confirm tone="danger">
│   │           │               └── @else -> <button ptahButton variant="ghost">Reimport</button> + <button ptahButton variant="ghost" tone="muted-danger">Remove</button>
│   │           ├── @if (localCount() === 0) -> Empty local sources footer note
│   │           └── <p class="muted source-cap">N of 8 local sources</p>
├── KPI grid, Charts, Routing controls, Current picks, Outcome matrix, Model catalogs, Decision models (existing)
```

### 4.2 Files Owned by This Feature (`implementation-plan.md:337`)

| File | Role |
| --- | --- |
| `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts` | Standalone OnPush component, signals, computed preview/weights, RPC read-back & `SettingsSaveFeedbackService.saveGeneric` integration |
| `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.html` | Semantic HTML template using `@ptah-extension/ui` directives/components |
| `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.css` | Container queries (`@container benchmark-sources`), grid/flex layout, `--ptah-*` tokens only |
| `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.ts` | Import `BenchmarkSourcesComponent` in `imports: [...]` |
| `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.html` | Mount `<ptah-benchmark-sources />` after `<header class="dashboard-toolbar">` |
| `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-dashboard.store.ts` | Expose typed source summaries (or pass through `ratings()`) and ensure `refresh()` reloads both evidence and ratings cleanly |

### 4.3 Signal State & Derived Computeds

```ts
// Core persistence state
readonly load = signal<'loading' | 'ready' | 'error'>('loading');
readonly registry = signal<SourceRegistry | null>(null);
readonly saving = signal(false);
readonly unconfirmed = signal(false); // true when last write's read-back failed / could not confirm

// Weight editing state (keyed by source id)
readonly weightDrafts = signal<Readonly<Record<string, string>>>({});
readonly weightErrors = signal<Readonly<Record<string, string>>>({});

// Import preview & error state
readonly reimportTargetId = signal<string | null>(null); // null = add new; string = replace existing local entry
readonly preview = signal<{
  mode: 'add' | 'reimport';
  targetId: string;
  document: SourceDocument;
  estimatedRegistryBytes: number;
} | null>(null);
readonly fileError = signal<{
  summary: string;
  issues: readonly string[]; // sanitized: "Row N, field \"x\": reason" — never raw values
  moreCount: number;
} | null>(null);

// Remove inline confirmation
readonly confirmRemoveId = signal<string | null>(null);

// Local polite announcement (preview opened/dismissed, weight validation cleared)
readonly liveStatus = signal('');

// Derived computeds
readonly entries = computed(() => this.registry()?.sources ?? []);
readonly localCount = computed(() => this.entries().filter((s) => s.kind === 'local').length);
readonly atLocalCap = computed(() => this.localCount() >= 8);
readonly isBusy = computed(() => this.saving() || this.feedback.saving());
readonly totalEnabledWeight = computed(() =>
  this.entries().reduce((sum, s) => sum + (s.enabled ? s.weight : 0), 0),
);
readonly shareById = computed(() => { /* Math.round((entry.weight / totalEnabledWeight) * 100) for enabled entries; null when disabled */ });
readonly previewSummary = computed(() => { /* derived from preview(): name, rowCount, distinct boards[], distinct modelCount, minAsOf, maxAsOf */ });
readonly hostSummaries = computed(() => { /* read safely from optional DecisionMatrixDashboardStore.ratings() */ });
readonly overrideActive = computed(() => this.hostSummaries()?.overrideActive === true);
readonly summariesUnavailable = computed(() => { /* true when ratings loaded without benchmarkSources summary field */ });
```

---

## 5. Interaction Flows & State Matrix

### 5.1 Save, Read-Back, Matrix Refresh & Undo Contract

Follow `HostRoutingSettingComponent` (`host-routing-setting.component.ts:264-333`) and `SettingsSaveFeedbackService.saveGeneric` (`settings-save-feedback.service.ts:44-80, 200-207`) strictly:

1. **Before writing**: guard `load() === 'ready' && registry() !== null && !isBusy()`. Capture `previous = registry()`. Build immutable `next: SourceRegistry`.
2. **Write**: call `settings:set` with `{ key: 'agentOrchestration.benchmarkSources', value: next }` (timeout `5_000 ms`). Classify answer:
   - `'acknowledged'` only on `response.isSuccess() && response.data.success === true`.
   - `'refused'` on any other response (capture sanitized error code/reason if provided; never display raw payload).
   - `'unknown'` if RPC throws or times out.
3. **Mandatory read-back**: **always** call `settings:get` for `'agentOrchestration.benchmarkSources'` immediately afterward, regardless of `settings:set` result. Validate the returned value with the shared `SourceRegistry` schema (`null` on failure or invalid shape).
4. **Outcome matrix**:

| `settings:set` answer | `settings:get` read-back | UI displayed registry | Matrix refresh (`store.refresh()`)? | Toast & Undo | Inline state |
| --- | --- | --- | --- | --- | --- |
| `'acknowledged'` or `'unknown'` | Valid & deep-equal to `next` | Update to read-back (`next`) | **YES** (confirmed change) | Polite `status`: `"Saved benchmark sources."` (or specific action copy below) **with Undo** | Clear `unconfirmed`, clear preview/confirm |
| `'refused'` | Valid & matches `previous` | Keep `previous` (from read-back) | **NO** | Alert: `"Could not save benchmark sources. The saved sources are unchanged."` (no Undo) | Preserve preview/draft so user can fix or retry |
| `'refused'` | Valid & equals `next` (external race) | Update to read-back | **NO** (not this user's confirmed save) | Alert: `"Could not save benchmark sources. Showing the saved sources."` (no Undo) | — |
| `'acknowledged'` | Valid & differs from `next` | Update to read-back | **NO** | Alert: `"Could not save benchmark sources. Showing the saved sources."` (no Undo) | — |
| `'unknown'` | Valid & differs from `next` | Keep read-back | **NO** | Alert: `"Could not save benchmark sources. The saved sources are unchanged."` (no Undo) | — |
| Any (`acknowledged`, `refused`, `unknown`) | Failed / `null` / malformed | **Keep previous display** (do not wipe visible list to blank) | **NO** | Alert: `"Could not confirm whether benchmark sources were saved."` (no Undo) | Show inline `ptah-alert tone="warning"` with **"Reload sources"** button (`unconfirmed.set(true)`) |

- **Undo**: Runs `write(previous)` through the exact same read-back path. If Undo is confirmed by read-back, `store.refresh()` is called again so the Decision Matrix matches the restored registry.
- **No-op guard**: If a weight edit normalizes to the same numeric value as the stored weight (e.g., `1` → `1.0`), do not issue an RPC write or refresh the matrix; simply normalize the displayed text.

### 5.2 Complete UI State Matrix

| State | Trigger | Visual appearance | Interactive behavior |
| --- | --- | --- | --- |
| **1. Initial Loading** | `ngOnInit` reading `settings:get` | `<ptah-skeleton shape="lines" />` + `<p class="text-xs text-base-content-muted" role="status">Loading benchmark sources…</p>` | `Import JSON` button natively `[disabled]="load() !== 'ready'"` |
| **2. Load Error** | `settings:get` fails or returns malformed registry | `<ptah-alert tone="error" [compact]="true" live="assertive">Benchmark sources could not be read.</ptah-alert>` + `<button ptahButton>Retry</button>` | No writes allowed until Retry succeeds; Retry sets `[busy]` while reloading |
| **3. Empty (No local sources)** | Ready with only `ptah` packaged entry | Ptah row rendered first (always non-removable, toggle + weight editable). Below it, muted empty hint: `"No local sources imported yet. Import a JSON snapshot to combine your own benchmark data with Ptah's priors."` + `"0 of 8 local sources"`. | `Import JSON` is `variant="primary"`. If Ptah has 0 packaged rows (Gate 2 Fallback C), Ptah metadata reads `"0 rows · Neutral priors until local evidence or an import is added"`. |
| **4. Populated (Ptah + 1–8 locals)** | Ready with Ptah + local entries | Ptah row pinned first (`Packaged` badge, no Remove/Reimport). Local rows follow in stored order (`Local` badge, `Reimport` + `Remove` buttons). Each row displays: toggle, name, kind badge, share badge (`NN% share` if enabled; `Disabled` badge if off), metadata line (rows, boards, models, coverage, as-of range), optional warning badges (`Stale: N`, `Unmatched: N`), and weight input (`0.1–10`). | Toggling any source (including Ptah) saves immediately with read-back. Editing weight commits on `Enter` or `blur` (reverts on `Escape`). |
| **5. All Sources Disabled** | Every source (Ptah + all locals) toggled off | All rows render muted (`source-disabled`, badges read `Disabled`, share badges omitted). Compact info note below list: `"All sources are disabled. Routing uses neutral priors and measured local outcomes."` | User can re-enable any row at any time. |
| **6. Local Source Cap (8 of 8)** | `localCount() === 8` | Header `Import JSON` button disabled with `aria-describedby="benchmark-cap-note"`. Counter reads `"8 of 8 local sources (limit reached)"`. | Existing rows' `Reimport`, `Remove`, toggle, and weight controls remain fully enabled. |
| **7. Override Active** | `overrideActive() === true` from host summary | `<ptah-alert tone="warning" [compact]="true">` below header: `"A local capability-seed.json override is active. It replaces Ptah's packaged priors; imported sources only fill gaps."` | Controls remain editable so users can still configure sources for gap-filling or future removal of the override. |
| **8. Older Host / Summary Unavailable** | `ratings()` loaded without source summary payload | Rows still render all settings fields + client-derived local document counts. Ptah row (and unmatched badge slot) shows `<span ptahBadge size="xs">Status unavailable</span>` with muted hint `"Host did not report source coverage."` | All local CRUD, toggles, and weights still work normally. |
| **9. Import Preview (Valid — Add)** | User picks valid JSON via `Import JSON` | Inset card (`.ptah-card[data-variant="inset"][data-glass-surface="tile"]`) opens above list. Shows badge `New source`, `<dl class="detail-list">` with Source name, Rows, Boards, Models, As-of range, Registry size (`X KiB of 1,024 KiB`). Shows plain-English local-only & rights notice. Primary button: `Add source`; Ghost button: `Cancel`; Close `X` icon button. | `Add source` saves via read-back flow; `Cancel` / `Esc` closes preview and restores focus to `Import JSON`. |
| **10. Import Preview (Valid — Reimport)** | User picks valid JSON via row's `Reimport` | Same inset preview card, badge reads `Replaces: <existing name>`, shows updated counts/dates/boards and notes `"Keeps current enabled state and weight."` Primary button: `Replace source`. | `Replace source` replaces `entry.document` in place (preserving `id`, `enabled`, `weight`) via read-back flow. |
| **11. Import Error (Invalid / Oversized)** | File > 256 KiB, invalid JSON, total registry > 1 MiB, > 1,000 rows, or schema violation | `<ptah-alert tone="error" [compact]="true" live="assertive">` above list with concise heading + bulleted field/row error list (max 5 visible + `"and N more errors"`). **Zero raw file values** ever printed. Actions: `Choose another file` (ghost) and `Dismiss` (ghost). | Previous registry and display are untouched; no RPC write occurs. |
| **12. Weight Validation Error** | User enters empty, non-numeric, `< 0.1`, or `> 10` in weight input | Input gets `[invalid]="true"` (`aria-invalid="true"`, error border from `ptah-form-controls.css:112-114`) + inline error `<p class="weight-error" role="alert">` `"Enter a weight from 0.1 to 10."` | Invalid value is never sent to RPC. Pressing `Escape` restores stored weight and clears error. |
| **13. Inline Remove Confirm** | User clicks `Remove` on a local row | Replaces that row's `Reimport` + `Remove` buttons with `<ptah-inline-confirm tone="danger" message="Remove <name>?" confirmLabel="Remove" cancelLabel="Cancel" buttonSize="sm">` (`inline-confirm.component.ts:17-42`). | Only one row can be in confirm state at a time. `Cancel` auto-focuses. `Esc` cancels and restores focus to `Remove`. Confirm saves via read-back flow (with Undo!). |
| **14. Saving / Busy** | Any RPC write + read-back in flight | Active trigger button shows `[busy]="true"` (`opacity-60 cursor-wait`, `aria-busy="true"`). All other toggles, weight inputs, and buttons inside the section use `[ptahBusyDisabled]="isBusy()"` (`aria-disabled="true"`, focus preserved). Section root carries `[attr.aria-busy]="isBusy() ? 'true' : null"`. | Prevents concurrent writes without dropping keyboard focus. |
| **15. Unconfirmed Save** | `settings:get` read-back fails after a write | Displays `<ptah-alert tone="warning" [compact]="true" live="assertive">` below header: `"Could not confirm whether benchmark sources were saved. The list below may be out of date."` with `[alertAction]` ghost button `Reload sources`. | Previous display stays visible (never wiped); matrix is NOT refreshed; clicking `Reload sources` re-runs `settings:get` and clears the banner on success. |

---

## 6. Exact DaisyUI, Tailwind & `@ptah-extension/ui` Classes per Element

Every class and directive below is verified against existing files in the repository.

| UI Element | Tag / Directive | Exact Classes & Attributes | Reference (`file:line`) |
| --- | --- | --- | --- |
| Section root | `<section>` | `class="ptah-card benchmark-sources" data-glass-surface="content" aria-labelledby="benchmark-sources-heading" data-testid="benchmark-sources"` | `decision-matrix-page.component.html:65,173`; `ptah-card.css:9-28` |
| Section header | `<header>` | `class="section-heading"` | `decision-matrix-page.component.html:66,174`; `.css:14-20` |
| Section title | `<h2>` | `id="benchmark-sources-heading"` (inherits `font-size: inherit; font-weight: 650; margin: 0` from page/component CSS) | `decision-matrix-page.component.html:67,176`; `.css:9-10` |
| Section subtitle / hints / metadata | `<p>`, `<span>` | `class="muted"` (`color: oklch(var(--bcm, var(--bc))); font-size: .8125rem;`) or `class="text-xs text-base-content-muted"` | `decision-matrix-page.component.css:11`; `host-routing-setting.component.ts:113`; `tailwind.config.js:32` |
| Header actions cluster | `<div>` | `class="header-actions"` (`display: flex; flex-wrap: wrap; align-items: center; gap: var(--ptah-gap-controls);`) | `decision-matrix-page.component.css:14-19` |
| Primary CTA (`Import JSON` idle, `Add source` / `Replace source` in preview) | `<button ptahButton>` | `ptahButton [variant]="preview() ? 'secondary' : 'primary'" size="sm" type="button"` (emits `btn btn-primary btn-sm` / `btn btn-secondary btn-sm`, `data-ptah-button`) | `button.directive.ts:19-40`; `button-host.ts:11-29`; `ptah-button.css:11-67` |
| Secondary / Ghost row actions (`Reimport`, `Cancel`, `Retry`, `Reload sources`) | `<button ptahButton>` | `ptahButton variant="ghost" size="sm" type="button"` (emits `btn btn-ghost btn-sm`) | `decision-matrix-page.component.html:2,46,198`; `button-host.ts:18` |
| Destructive ghost trigger (`Remove`) | `<button ptahButton>` | `ptahButton variant="ghost" tone="muted-danger" size="sm" type="button"` (emits `btn btn-ghost btn-sm` + `data-tone="muted-danger"`) | `button.types.ts:5`; `button-host.ts:25` |
| Preview close icon button | `<button ptahIconButton>` | `ptahIconButton variant="ghost" size="sm" type="button" label="Close import preview"` (emits `btn btn-ghost btn-sm btn-square`, auto `aria-label` + tooltip) | `decision-matrix-page.component.html:13`; `icon-button.directive.ts:26-44` |
| Icons inside buttons | `<lucide-angular>` | `class="size-[var(--ptah-icon-sm)]" aria-hidden="true"` (`Upload`, `RefreshCw`, `Trash2`, `X`) | `advanced-settings.component.ts:170`; `decision-matrix-page.component.html:3,14` |
| Hidden browser file input | `<input>` | `type="file" accept=".json,application/json" class="sr-only" tabindex="-1" aria-hidden="true"` | `decision-matrix-page.component.html:185` (`sr-only`); no Node fs access |
| Override / Unconfirmed / Error alerts | `<ptah-alert>` | `tone="warning"` or `tone="error"`, `[compact]="true"`, `live="assertive"` (for errors/unconfirmed) or `live="off"` (for persistent override banner); emits `alert alert-warning` / `alert alert-error rounded-[var(--ptah-card-radius)] p-2 text-xs` | `alert.component.ts:12-69`; `decision-matrix-page.component.html:44,196`; `host-routing-setting.component.ts:123,143` |
| Alert inline action button | `<button alertAction>` | `alertAction ptahButton variant="ghost" size="sm" type="button"` (add `tone="warning"` on warning alerts) | `host-routing-setting.component.ts:150-159`; `decision-matrix-page.component.html:46,198` |
| Loading skeleton | `<ptah-skeleton>` | `<ptah-skeleton shape="lines" />` (emits DaisyUI `.skeleton` bars, `aria-hidden="true"`) | `decision-matrix-page.component.html:41,193`; `skeleton.component.ts:11-39` |
| Import preview inset container | `<div>` | `class="ptah-card preview-panel" data-variant="inset" data-glass-surface="tile" role="region" aria-labelledby="benchmark-preview-heading"` | `decision-matrix-page.component.html:256`; `ptah-card.css:32-35` |
| Preview key/value summary | `<dl>` | `class="detail-list"` (`font-size: .8125rem; > div { display: flex; justify-content: space-between; gap: var(--ptah-space-2); } dd { text-align: end; font-variant-numeric: tabular-nums; }`) | `decision-matrix-page.component.html:279,327`; `.css:172-174` |
| Source list & row dividers | `<ul>`, `<li>` | `class="source-list"` (`list-style: none; margin: 0; padding: 0; display: grid; gap: var(--ptah-space-2);`); `.source-row + .source-row { border-block-start: var(--ptah-card-border-width) solid var(--ptah-card-border); padding-block-start: var(--ptah-space-3); }` | `decision-matrix-page.component.css:81-83,92-95`; `ptah-tokens.css:422,428` |
| Enable/disable toggle | `<input ptahToggle>` | `type="checkbox" ptahToggle size="sm" [ptahBusyDisabled]="isBusy()"` (emits `toggle toggle-primary toggle-sm`, `role="switch"`, `data-ptah-control="toggle"`) | `host-routing-setting.component.ts:88-99`; `toggle.directive.ts:11-26`; `ptah-form-controls.css:160-187` |
| Weight numeric input | `<input ptahInput>` | `type="number" ptahInput size="sm" tone="mono" min="0.1" max="10" step="0.1" inputmode="decimal" class="weight-input" [invalid]="!!weightError(entry.id)" [ptahBusyDisabled]="isBusy()"` (emits `input input-bordered input-sm`, `data-ptah-tone="mono"`, `aria-invalid="true"` when invalid) | `input.directive.ts:12-27`; `text-control.base.ts:21-38`; `ptah-form-controls.css:18-158` |
| Source kind badge (`Packaged`, `Local`) | `<span ptahBadge>` | `ptahBadge size="xs" [tone]="entry.kind === 'packaged' ? 'accent' : 'neutral'"` | `badge.directive.ts:9-26`; `ptah-badge.css:6-63` |
| Relative share badge (`67% share`) | `<span ptahBadge>` | `ptahBadge size="xs" tone="neutral" count` (tabular figures) | `badge.directive.ts:24-25`; `ptah-badge.css:48-56` |
| Disabled / Unavailable badges | `<span ptahBadge>` | `ptahBadge size="xs" appearance="outline" tone="neutral"` | `badge.directive.ts:21-23`; `ptah-badge.css:43-46` |
| Warning badges (`Stale: N`, `Unmatched: N`) | `<span ptahBadge>` | `ptahBadge size="xs" tone="warn"` (matches `Outside current catalog` badge on same page) | `decision-matrix-page.component.html:261`; `ptah-badge.css:62` |
| Remove inline confirmation | `<ptah-inline-confirm>` | `tone="danger" buttonSize="sm" [busy]="isBusy()" [message]="'Remove ' + entry.document.name + '?'" confirmLabel="Remove" cancelLabel="Cancel"` | `inline-confirm.component.ts:17-57`; `advanced-settings.component.ts:144-155` |
| Inline weight error text | `<p>` | `class="text-xs text-state-err" role="alert"` | `tailwind.config.js:35`; `ptah-tokens.css:278` |

### Scoped CSS Layout Rules (`benchmark-sources.component.css`)

```css
:host {
  display: block;
  min-inline-size: 0;
  container: benchmark-sources / inline-size;
}
.benchmark-sources {
  min-inline-size: 0;
  display: grid;
  align-content: start;
  gap: var(--ptah-gap-controls);
}
.source-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--ptah-space-2);
  align-items: start;
  min-inline-size: 0;
}
.source-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--ptah-space-3);
  align-items: start;
  min-inline-size: 0;
}
.source-title-row,
.source-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ptah-gap-controls);
  min-inline-size: 0;
}
.source-info,
.source-meta,
.preview-panel {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.source-meta {
  font-variant-numeric: tabular-nums;
}
.source-disabled .source-info {
  opacity: var(--ptah-card-disabled-opacity);
}
.weight-field {
  display: inline-flex;
  align-items: center;
  gap: var(--ptah-space-1);
}
.weight-input {
  inline-size: 5rem;
  text-align: end;
  font-variant-numeric: tabular-nums;
}
@container benchmark-sources (min-width: 40rem) {
  .source-row {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
  }
  .source-controls {
    justify-content: flex-end;
  }
}
@media (prefers-reduced-motion: reduce) {
  :host * {
    transition: none;
  }
}
```

> Note: Keep disabled dimming strictly on `.source-info` via `--ptah-card-disabled-opacity` (`0.6`, `ptah-tokens.css:458`) only for visual muting—or better, keep text at `--bcm` (`text-base-content-muted`) without opacity stacking so disabled text still clears WCAG AA 4.5:1 on both themes! **Decision**: Do **not** apply `opacity: 0.6` to text; instead swap the source name to `text-base-content-muted` and show the explicit `Disabled` badge so contrast stays ≥ 4.5:1 in both themes.

---

## 7. Copy Deck (Short, Plain English)

All copy uses sentence case, avoids raw setting keys (`agentOrchestration.benchmarkSources`), and never echoes raw untrusted file content.

### Headings, Labels & Buttons

| Element | Copy |
| --- | --- |
| Section heading | `Benchmark sources` |
| Section subtitle | `Offline priors combined with local outcomes. Weights apply across enabled sources.` |
| Header CTA | `Import JSON` |
| Packaged source display name | `Ptah` |
| Packaged source badge | `Packaged` |
| Local source badge | `Local` |
| Share badge (when enabled) | `{{ share }}% share` |
| Disabled badge (when disabled) | `Disabled` |
| Stale badge (when `staleCount > 0`) | `Stale: {{ staleCount }}` |
| Unmatched badge (when `unmatchedCount > 0`) | `Unmatched: {{ unmatchedCount }}` |
| Older-host fallback badge | `Status unavailable` |
| Weight label | `Weight` (visible label per row; accessible name `"Weight for {{ name }}"`) |
| Reimport button | `Reimport` (accessible name `"Reimport {{ name }}"`) |
| Remove button | `Remove` (accessible name `"Remove {{ name }}"`) |
| Inline confirm prompt | `Remove {{ name }}?` |
| Inline confirm primary / cancel | `Remove` / `Cancel` |
| Local count footer | `{{ localCount }} of 8 local sources` (at cap: `8 of 8 local sources (limit reached)`) |
| Empty local sources note | `No local sources imported yet. Import a JSON snapshot to combine your own benchmark data with Ptah's priors.` |
| Zero-row Ptah fallback (Gate 2 C) | `0 rows · Neutral priors until local evidence or an import is added` |
| All sources disabled note | `All sources are disabled. Routing uses neutral priors and measured local outcomes.` |
| Override active alert | `A local capability-seed.json override is active. It replaces Ptah's packaged priors; imported sources only fill gaps.` |
| Older-host fallback note | `Host did not report source coverage.` |

### Import Preview Copy

| Element | Copy |
| --- | --- |
| Preview heading | `Import preview` |
| Preview badge (add) | `New source` |
| Preview badge (reimport) | `Replaces: {{ targetName }}` |
| Preview rows | `Source name`, `Rows`, `Boards`, `Models`, `As-of range`, `Registry size` |
| As-of range format | `{{ minAsOf }} to {{ maxAsOf }}` (or single date `{{ minAsOf }}` if equal; `None` if 0 rows) |
| Registry size format | `{{ usedKiB }} KiB of 1,024 KiB` |
| Reimport preservation note | `Keeps this source's current enabled state and weight.` |
| Provenance & rights notice (required before import) | `Stored locally in settings only. No live file link, cloud sync, export, or network fetch. Reimport to update. Confirm you have rights to use this data.` |
| Confirm button (add / reimport) | `Add source` / `Replace source` |
| Cancel button | `Cancel` |

### Error, Validation & Save Feedback Copy

| Scenario | Channel | Copy |
| --- | --- | --- |
| Loading | Inline `role="status"` | `Loading benchmark sources…` |
| Load read failed | Inline `ptah-alert tone="error" live="assertive"` | `Benchmark sources could not be read.` + `Retry` |
| File > 256 KiB | Inline `ptah-alert tone="error" live="assertive"` | `File is too large. Choose a JSON file up to 256 KiB.` |
| Total registry > 1 MiB | Inline `ptah-alert tone="error" live="assertive"` | `Adding this file would exceed the 1 MiB total limit for benchmark sources. Remove or shrink a source and try again.` |
| Too many rows (> 1,000) | Inline `ptah-alert tone="error" live="assertive"` | `File has too many rows. Each import can contain up to 1,000 rows.` |
| Malformed JSON / non-UTF-8 / unreadable | Inline `ptah-alert tone="error" live="assertive"` | `Could not read this file as valid JSON.` |
| Local cap reached (8/8) | Button `aria-describedby` + footer | `Remove a local source or reimport an existing one.` |
| Schema validation error (header) | Inline `ptah-alert tone="error" live="assertive"` | `Could not import file. Fix these issues and try again:` |
| Schema validation item (no raw values!) | List item inside alert | `Row {{ row }}, field "{{ field }}": {{ reason }}` (or top-level: `Field "{{ field }}": {{ reason }}`). Cap at 5 items + `and {{ extra }} more errors.` |
| Conflicting row across sources (`SourceRegistrySchema:155-160`) | List item inside alert | `Row {{ row }} conflicts with another imported source for the same board, revision, and row ID.` |
| Invalid weight input | Inline `<p role="alert">` | `Enter a weight from 0.1 to 10.` |
| Confirmed save (toggle / weight / add / reimport / remove) | `SettingsSaveFeedbackService` (`role="status"` + Undo) | `Saved benchmark sources.` (or action-specific via `SettingsGenericWriteResult.message`: `Added benchmark source.`, `Updated benchmark source.`, `Removed benchmark source.`) |
| Host refused write (read-back matches previous) | `SettingsSaveFeedbackService` (`role="alert"`, no Undo) | `Could not save benchmark sources. The saved sources are unchanged.` |
| Acknowledged / refused mismatch with read-back | `SettingsSaveFeedbackService` (`role="alert"`, no Undo) | `Could not save benchmark sources. Showing the saved sources.` |
| Unconfirmed save (read-back failed) | `SettingsSaveFeedbackService` (`role="alert"`, no Undo) + inline warning alert | Toast: `Could not confirm whether benchmark sources were saved.` Inline alert: `Could not confirm whether benchmark sources were saved. The list below may be out of date.` + `Reload sources` |
| Concurrent save refused | `SettingsSaveFeedbackService` (`role="alert"`) | `Another change is still saving.` (`SAVE_REFUSED_MESSAGE`, `settings-save-feedback.service.ts:78`) |

---

## 8. Accessibility, Keyboard Order & Responsive Behavior

### 8.1 Keyboard Tab Order

1. `Import JSON` button in section header (disabled when `load() !== 'ready'` or `localCount() === 8`).
   - Hidden `<input type="file">` has `tabindex="-1" aria-hidden="true"` so keyboard users never tab to a visually hidden element; activating `Import JSON` or any row's `Reimport` triggers `fileInput.click()` programmatically.
2. If Override / Unconfirmed / File Error alert is visible with actions: alert action buttons (`Reload sources`, `Choose another file`, `Dismiss`).
3. If Import Preview inset card is open: `Close import preview` (`ptahIconButton`) → `Cancel` → `Add source` / `Replace source`.
4. Source list rows (in DOM order, Ptah first, then local entries):
   - Source enable/disable switch (`input[type="checkbox"][ptahToggle]`, `aria-label="Enable {{ name }} benchmark source"`, `aria-describedby` pointing to the row's metadata summary ID).
   - Weight numeric input (`input[type="number"][ptahInput]`, linked via `<label [for]="'benchmark-weight-' + entry.id">` with `aria-label="Weight for {{ name }}"`, `aria-describedby` linking error ID when invalid).
   - Local rows only: `Reimport` button → `Remove` button (or when confirming removal, `ptah-inline-confirm` `Remove` and `Cancel` buttons).

### 8.2 Keyboard Interactions & Focus Management

- **Toggle switch**: `Space` toggles; `input.checked` stays pinned to stored value until read-back confirms (exact pattern from `host-routing-setting.component.ts:242`).
- **Weight input**:
  - `Enter` commits the weight immediately (validates `[0.1, 10]`, normalizes, writes if changed).
  - `blur` commits if valid and changed; if invalid, keeps inline error visible without sending RPC.
  - `Escape` reverts the draft text back to the last confirmed weight and clears any inline error.
- **Import preview**:
  - Opening preview moves focus to the preview heading (`tabindex="-1"`) or `Add source` / `Replace source` — **Decision**: focus the preview container's `Close import preview` or heading (`#previewHeading` with `tabindex="-1"`) so screen readers read `"Import preview"` and the user tabs straight through the summary to `Cancel` / `Add source`.
  - Pressing `Escape` inside the preview closes it and returns focus to the button that opened it (`Import JSON` for add, or that row's `Reimport` button for reimport).
  - After a confirmed `Add source` / `Replace source`, close the preview and move focus to the newly added/updated row's toggle switch.
- **Inline Remove confirmation**:
  - Handled automatically by `PtahInlineConfirmComponent` (`inline-confirm.component.ts:64-99`): focuses `Cancel` on open, `Escape` cancels and restores focus to `Remove`.
  - After a confirmed removal, move focus to the next remaining row's toggle switch (or the previous row's toggle if the last local row was removed — never letting focus drop to `document.body`).
- **Busy state**:
  - Use `[ptahBusyDisabled]="isBusy()"` (`busy-disabled.directive.ts:32-73`) instead of native `[disabled]` during writes so keyboard focus never jumps to `document.body` while saving.

### 8.3 Screen Reader Announcements (No Double-Announcements)

- **Save / Refusal / Unconfirmed / Undo outcomes**: Announced exclusively by the page-level `SettingsToastComponent` (`settings-toast.component.ts:73-77`) via `SettingsSaveFeedbackService.saveGeneric`:
  - Confirmed save → polite `role="status"` live region.
  - Host refusal / unconfirmed save / busy refusal → assertive `role="alert"` live region.
- **Import preview ready / cleared**: Announced via a component-local `<p class="sr-only" role="status" aria-live="polite">{{ liveStatus() }}</p>` (e.g., `"Import preview ready: Internal Eval Q4, 42 rows across 11 models."`).
- **File validation errors & load errors**: Rendered inside `<ptah-alert tone="error" [compact]="true" live="assertive">` (which sets `role="alert"`, `alert.component.ts:64-69`).
- **Unconfirmed save inline banner**: Do **not** duplicate the toast's `role="alert"` simultaneously—set `live="off"` on the persistent inline warning banner because `SettingsToastComponent` already announces `"Could not confirm whether benchmark sources were saved."` in `role="alert"`.
- **Metadata readability**: Avoid relying on visual middle-dot separators alone when needed; plain phrases (`42 rows · 1 board · 11 models · As of 2026-10-12 to 2026-12-01`) read cleanly in screen readers.

### 8.4 Narrow Width & Large Text Behavior

- **Container queries**: `:host { container: benchmark-sources / inline-size; }` switches `.source-row` from single-column stacked controls (`< 40rem`) to two-column split (`>= 40rem`, info left / controls right).
- **Header wrapping**: `.section-heading` uses `display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--ptah-gap-controls);` (`decision-matrix-page.component.css:14-20`), so `Import JSON` wraps cleanly onto a second line at `400px` or `200%` text size without overflowing.
- **Long source names / board lists**: `.source-info` and `.preview-panel` use `min-inline-size: 0; overflow-wrap: anywhere;`. In the preview `<dl class="detail-list">`, if > 5 boards are present, display the first 5 comma-separated plus `and N more` so the preview stays compact at narrow widths and large text.
- **Touch/hit targets**: All buttons and inputs use `size="sm"` (`--ptah-control-h-sm: 2rem` = `32px`), matching the existing Decision Matrix toolbar and controls; toggles use `size="sm"` (`20×32px`).

---

## 9. Electron Visual-Check Scenarios

Run visual verification in Electron only (`CLAUDE.md:72-87`, `docs/design-system/settings/visual-gate.md`) under the verify lock (`node scripts/verify.mjs --exec --task <name> -- ...`). Capture screenshots in **both themes** (`ptah-glass` dark and `ptah-glass-light` light) with fixture data (no real user paths, emails, or keys).

| # | Scenario | Themes | Viewport / Text Scale | Key Visual & Functional Assertions |
| --- | --- | --- | --- | --- |
| 1 | **Empty local sources (default + Fallback C)** | `ptah-glass`, `ptah-glass-light` | `1440px` (and `1024px` dark) | Section renders directly under toolbar; Ptah row is first with `Packaged` + `100% share` badges and no Remove/Reimport buttons; empty local note and `0 of 8 local sources` visible; `Import JSON` is the sole gold primary button. |
| 2 | **Populated list (Ptah + 3 local sources)** | `ptah-glass`, `ptah-glass-light` | `1024px`, `1440px`, `1920px` | Relative share percentages sum coherently across enabled sources; disabled source shows `Disabled` badge and muted text (≥ 4.5:1 contrast); `Stale: N` and `Unmatched: N` warning badges use `tone="warn"` and stay legible in both themes; weight inputs align cleanly on right column. |
| 3 | **Narrow width** | `ptah-glass`, `ptah-glass-light` | `400px` (and `784px`) | Zero horizontal overflow (`scrollWidth <= clientWidth`); header wraps `Import JSON` cleanly; each row stacks toggle/info above weight + `Reimport`/`Remove`; long source names wrap without clipping. |
| 4 | **Large text scaling** | `ptah-glass`, `ptah-glass-light` | `1440px` & `784px` at `150%` and `200%` text size | Badges, weight input, and `ptah-inline-confirm` wrap without overlapping or truncating labels; focus ring remains fully visible around every control. |
| 5 | **Valid import preview (Add & Reimport)** | `ptah-glass`, `ptah-glass-light` | `1440px` & `400px` | Inset card (`data-variant="inset"`) displays name, rows, boards, models, as-of range, registry size budget, and local-only rights notice; header `Import JSON` drops to secondary while `Add source` / `Replace source` is the sole primary CTA. |
| 6 | **Error states (invalid schema, oversized >256 KiB, load error)** | `ptah-glass`, `ptah-glass-light` | `1440px` & `400px` | Error alert uses `ptah-alert tone="error"`; lists field + row numbers with **no raw values**; existing list remains intact below the alert; Load error hides list and shows `Retry`. |
| 7 | **Override active & older-host unavailable** | `ptah-glass`, `ptah-glass-light` | `1440px` | Warning banner explains `capability-seed.json` override; older-host fixture renders `Status unavailable` badge without broken controls or error banners. |
| 8 | **Inline remove confirm + focus rings** | `ptah-glass`, `ptah-glass-light` | `1440px` & `400px` | Clicking `Remove` opens `ptah-inline-confirm tone="danger"` in place with focus ring on `Cancel`; keyboard focus outline visible on toggle, weight input (including `aria-invalid="true"` state), and buttons. |
| 9 | **Post-save feedback: confirmed vs refused vs unconfirmed** | `ptah-glass` | `1440px` | Confirmed save shows polite toast + Undo and triggers matrix refresh; host refusal shows alert toast without Undo, keeps previous display, and does **not** refresh matrix; unconfirmed read-back failure shows distinct unconfirmed toast + inline warning banner with `Reload sources` and does **not** refresh matrix. |
| 10 | **Loading state** | `ptah-glass`, `ptah-glass-light` | `1440px` | Skeleton lines and muted `Loading benchmark sources…` status render cleanly with `Import JSON` disabled. |
