# Rail Implementation Plan (P1c)

> Phase: P1c — Command Center right sidebar "rail" redesign (Electron-first, Angular renderer libs).  
> Status: Planning (no source edits). Revision round 1 applied (see `## Revision log`).  
> Depends on: P1/P1b landing first (separate PR, D10). This plan does not re-litigate approved inputs.  
> Approved inputs (do not re-litigate): `rail-design-spec.md` (+ Revision log), `rail-parity-inventory.md`, `rail-design-spec-review.md` (`## Open questions settled`), `decisions.md` D15 (all four removals approved). Context: `context.md` (P1c bullet).

## Architecture

### railBinding signal and its 4 cases
- `CommandCenterPageComponent.liveTarget` (`command-center-page.component.ts:220-250`, today walks up to nearest `child` and falls back to root tab — the #8 defect) is replaced by a single computed `railBinding = computed<CommandRailBinding>(() => ...)` derived from `selectedNode()` (selected id else root, same fallback as today at `:186-193`) + `TabManagerService.tabs()` + `AgentMonitorStore.subagents()` + `AgentMonitorStore.agents()`.
- Four cases (discriminated union, `kind` discriminator):
  - `tab` `{ kind: 'tab'; nodeId: string; tabId: string }` — root or open child tab. Resolution: root node -> `tab` with root tab id when open, else `none/no-session`; `child` node -> `tab` when `node.tabId` is in open tabs, else `none/ended` carrying `node.task` as summary.
  - `subagent` `{ kind: 'subagent'; nodeId: string; record: SubagentRecord }` — `node.kind === 'agent' && node.agentKind === 'sdk'` matched by stable keys (`node.parentSessionId === record.parentSessionId && (record.agentId ?? record.parentToolUseId) === node.agentId`), not by parsing `node.id`. Missing record -> `none/not-started`.
  - `lane` `{ kind: 'lane'; nodeId: string; agent: MonitoredAgent }` — `node.kind === 'agent' && node.agentKind === 'cli'` matched by `agent.agentId === node.agentId`. Missing record -> `none/not-started`.
  - `none` `{ kind: 'none'; nodeId: string | null; reason: 'no-session' | 'not-started' | 'ended'; summary: string | null }` — explicit empty state; never falls back to root transcript.
- Invariants (spec §3): (1) Live never renders a transcript whose owner differs from selected node. (2) Root `SessionEmbedComponent` stays mounted (hidden, `contentVisible=false`) while another node bound so scroll survives; worker views mount on demand keyed by `nodeId` (`@for (id of [nodeId]; track id)`). Surface sync intentionally deferred while root hidden (frozen gated view model catches up on re-selection); artifacts unaffected. (3) Header/Live/Stats/Display scoped to bound node; Work is whole session. (7) Selecting a node keeps active tab. (8) Empty-state Brief card offers secondary ghost "Show orchestrator" -> `store.select(rootId)`.
- `openLane` (`:304-312`) keeps selecting by node id/tab/id-suffix; after selection the new `railBinding` resolves the lane's own view (no code-path change besides binding rename).

### Header model with stable fields
- New `ptah-command-rail-header` (fixed `block-size: 7rem`, flat, no border/tile; separated from tabs by tab bar divider). Replaces the `rail-selected` section (`page.html:203-227`) in the rail only. The page stops rendering `CommandNodeDetailComponent` and its fields move to the header, but the component and its spec stay in the lib: `command-overlay` still imports and renders it (`command-overlay.component.ts:36,38,51,207`). No batch deletes it; only the page usage goes away (revision round 1, finding 1).
- Stable 4-row contract (spec §2), every row rendered for every node; missing value = muted `—` + `<span class="sr-only">not available</span>`. No wrapping, one line + ellipsis + `title`/accessible name.
  - Row 1 (caption, muted): left = kind label (`Orchestrator` | `Child session` | `Subagent` | `CLI lane`, from `node.kind`+`agentKind`); right = `Updated <relative>` (`command-relative-time.ts relativeTime`).
  - Row 2: left = node label (section-title 1rem/1.5rem 600, truncate) as `h2`; right = state icon + sentence-case word in `stateColor`. Icon spins only for running/starting and only when not reduced motion (existing pattern).
  - Row 3: left = `Provider` mark + name (`PROVIDER_BRAND_SLUGS`/`PROVIDER_MARKS`, monogram fallback) or `—`; right = `Elapsed` = running/starting -> live `formatDuration(now - startedAt)`; terminal -> `Ran <duration>` (`updatedAt-startedAt`); no `startedAt` -> `—`.
  - Row 4: left = `Task`/`Work`. Root: `"N delegated, M running"` where N = `delegatedNodes().length` (`projection().nodes.filter(n => n.kind !== 'root')`, reused by `stageCounts()` to avoid double walk), M = running count; 0 delegated -> `"None delegated"`. Non-root: first line of `node.task` trimmed (160 char cap) else `—` (subagent task already mapped by projection). No middle dot (comma).
- State words (sentence case): Running, Starting, Waiting for input, Queued, Completed, Failed, Cancelled, Idle, Unknown. Source: new `stateLabel(state)` in `command-state-icon.ts`.
- `stateBorder(state)` **stays exported** in `command-state-icon.ts`: `command-overlay` imports it and binds it (`command-overlay.component.ts:39,65,256`). D15 approves removing only the Work-row state color edge, so B7 removes the work-list usage only (revision round 1, finding 2).
- Empty header (no projection yet): row 2 "No agent selected" muted body; rows 1/3/4 `—`; same 7rem height.
- Accessibility: `<header aria-label="Selected work">` (kept, spec §6 / review settled) containing a `<dl>`; kind+state in `aria-describedby` of the h2. No live region (Work announcer already reports state changes).

### Per-tab containers + single scroll region
- Layout (spec §1): `aside.rail` flex column overflow hidden -> fixed `.rail-header` (7rem) -> sticky `nav.rail-tabs` (2.5rem, 1px bottom divider `base-300`, outside scroll) -> `.rail-scroll` (`flex:1; min-height:0`) which is THE ONLY scroll region for Work/Stats/Display (`overflow-y:auto; overscroll-behavior:contain`).
- Live exception: `.rail-scroll.live` = `display:flex; flex-direction:column; overflow:hidden`; exactly one Live scroller fills remaining height (`flex:1 1 auto; min-height:0; overflow-y:auto`):
  - `tab` binding: `SessionEmbedComponent` own transcript scroller (unchanged).
  - `subagent` binding: `ptah-subagent-lane` `#laneBody` (already `min-h-0 flex-1 overflow-y-auto`, `subagent-lane.component.ts:121-125`).
  - `lane` binding: `command-live-panel` wraps `ptah-agent-card` in `div.lane-scroll` (`display:flex; flex-direction:column; flex:1 1 auto; min-height:0; overflow-y:auto; overscroll-behavior:contain`) because flat agent-card has no scroller (`agent-card.component.ts:63-67,131`); `CliAgentOutputComponent` finds scrolling ancestor (`cli-agent-output.component.ts:286-297`) so wrapper must be scrollable.
  - `none`: normal scroller (no `live` class), holds empty state + Brief card.
- Panels: Live panel stays mounted hidden when not active (existing) to keep root embed mounted; Work/Stats/Display render on active tab as today (`@switch`) but inside `.rail-scroll` (no per-panel own scroll except Live's internal scroller). Each panel `role="tabpanel"` `aria-labelledby` its tab; `tabindex="0"` only when panel has no focusable content (spec §6 / §7 change).
- Stacked layout (`@container (max-width: 720px)`, `page.css:33`): `.rail-header`/`.rail-tabs` unchanged (`flex:none`). `.rail-scroll` `flex:none; max-block-size:32rem; overflow-y:auto` for Work/Stats/Display. `.rail-scroll.live` `flex:none; block-size:28rem; overflow:hidden` with Live scroller filling it. Work list loses own scroller (`.work-list-region` removed). `.pending-cue` outside rail unchanged.
- Spacing/type/density per spec §1: rail inline padding 12px everywhere; only scale values 4/8/12/16/24; type roles section-title/group-title/body/label/caption; no uppercase tracked eyebrows in rail; max one bordered container nesting; transcript rendered at rail density via `SESSION_EMBED_CHROME='rail'`; long assistant message >20rem clamped with "Show more" (per message, survives tab switches); tool output in rail starts collapsed; rows 2 lines max.

### Pending-input slot
- `div.rail-notices` is the first child of `.rail-scroll` on every tab (renders only when a notice exists). Contains session-pointer write warning and `ptah-command-pending-input` card (moved out of fixed header, `page.html:189-202` today).
- Styles: `flex:0 0 auto; max-block-size:45%; overflow-y:auto; overscroll-behavior:contain; display:flex; flex-direction:column; gap:8px`. Replaces `.rail-head { max-height:60%; overflow-y:auto }` (`page.css:13`).
- Live scroller keeps `min-block-size:8rem`. Short-rail fallback: when region < ~15rem, notice slot shrinks first, then `.rail-scroll.live` falls back to `overflow-y:auto` so nothing clipped.
- Nested-scroll exception (only): while pending card open on Live, notice slot and Live scroller are stacked siblings (each own scrollbar, each `overscroll-behavior:contain`), not nested. On Work/Stats/Display the bounded slot sits inside scrolling `.rail-scroll`.
- `jumpToPendingCard` / `scrollToNewPendingCard` (`page.ts:509-519`) scroll `.rail-notices` (and `.rail-scroll` to top on non-Live tabs) so a new card is visible. `.pending-cue` (outside rail, `page.html:76-84`) still targets the card.

### Per-tab unseen display counts + sticky dock id
- Two ids (spec §3 invariants 4-6):
  - `railDockTabId = computed(() => railBinding().kind === 'tab' ? railBinding().tabId : null)` — drives Display tab list and Display badge count.
  - `windowDockTabId` — last non-null `railDockTabId` via `linkedSignal`/effect that ignores `null`, initially root tab id. `displayWindow.bindSource({ tabId: windowDockTabId })` and `isUserDisplayOpen` effect read it, so selecting a worker never unbinds/blanks a detached Display window showing orchestrator displays.
- `wireDisplayDock` (`page.ts:462-476`) replaced: the single `seenDisplays {tabId,total}` becomes per-tab seen **keys** so both badge count and the per-card "New" chip share one deterministic source:
  - `private readonly seenKeysByTab = new Map<string, Set<string>>();` and a `seenKeys` signal map (or recomputed `unseenByTab`) updated when the dock/artifacts change.
  - Key list comes from one exported pure helper owned by B8, `railDisplayKeys(dockTab, artifacts): string[]`, so the page and the card component never disagree on identity.
  - **Baseline rule:** on the first sighting of a tab, seed `seenKeysByTab[tabId]` with every current key and report unseen 0. Keys seen later that are absent from the set are unseen; `isNew = !seenKeys.has(card.key)`.
  - Reset rule: a tab's keys are merged into the seen set and its unseen count goes to 0 only when `activeTab() === 'display'` **and** `railDockTabId() === tabId`. Changing `railDockTabId` never resets counts or the set.
  - Badge shows `unseenDisplays().get(railDockTabId()) ?? 0` (hidden for worker because `railDockTabId` is null). Closed tabs drop map entries in the existing `forgetTab` effect (`:477-489`). On reselecting the orchestrator, deferred-sync surfaces appear and the badge reflects them.
  - `isUserDisplayOpen` effect (`:441-455`): keeps running on every host but flips `activeTab` to `'display'` **only when `railDockTabId() !== null`**. While a worker is bound the flip is suppressed, so an externally opened window cannot force the worker's empty Display state into view. The `windowDockTabId` target is unchanged.
- Electron auto-open removal (D15 approved, spec §3 inv 6 / parity row 100): the effect at `page.ts:456-461` that calls `dock.open(tabId)` on Display-tab switch is gated with the existing `this.isElectron` signal (`page.ts:201`): `if (this.isElectron) return;`. On Electron the window opens only from a card click or the "Open Display window" button. Non-Electron keeps the effect (inline panel).

### Display card model and ordering rule
- Data sources (unchanged): dock `surfaces`/`files` (`DisplayDockTabState`) + `ArtifactStore.panelArtifacts` (per tab). No agent/source identity exists on surfaces/artifacts/files (settled question a) => worker bindings always show worker empty state; cards have no source segment.
- Card model (pure view model, computed in `command-rail-display`): `{ key: string; kind: 'surface'|'artifact'|'file'; icon; title: string; meta: string; isNew: boolean; selection: DisplayDockSelection }`.
  - Title: surface `surface.title ?? 'Display'`; artifact `artifact.title`; file `file.title`.
  - Meta: kind label sentence case. Surface -> `Display` (generic). Artifact -> `Artifact` or `Artifact, <relativeTime(Date.parse(createdAt), now)>` (unparsable/no time -> `Artifact`). File by `DisplayFileKind`: markdown-file -> `Markdown file`, image-file -> `Image`, pdf-file -> `PDF`, html-file -> `HTML file`, video/audio/text/other -> `File`.
  - Icon follows kind (generic display / artifact / file-by-kind) using existing lucide icons.
  - "New" chip: `isNew = !seenKeys.has(entryKey)`. `seenKeys` is a per-tab `ReadonlySet<string>` input supplied by the page (same keys as `railDisplayKeys`); the component never infers "new" from position or count. Baseline and reset rules live in the page (see "Per-tab unseen display counts"). Test: render with `seenKeys = {a,c}` over cards `a,b,c` -> only `b` shows the chip; empty set -> none after the page's baseline (revision round 1, finding 5).
- Ordering (stable, pure function of the three lists, spec §4): three groups in fixed order, not interleaved (seq vs wall-clock incomparable). (1) Surfaces by `updatedSeq` desc, tie `createdSeq` desc. (2) Artifacts by `Date.parse(createdAt)` desc, tie `revision` desc then `id`; unparsable dates sort last. (3) Files in reverse insertion order of `dock.files` (last added first). No group headings.
- Activation: whole card is a button; selects in dock (`dock.select(tabId, selection)`) and opens/focuses window (`dock.open(tabId)` / `DisplayWindowSync.focus()`). Selected item gets 2px bar like Work list. "Open Display window" is the tab's only primary-tone button. On Electron card list shown; non-Electron keeps inline `ptah-display-panel` below list (unchanged).
- States: empty "Nothing displayed yet..." + direction; detached status "The Display window is open." (cards stay); window/store/link errors as `role="alert"` row at top; worker empty state "This agent has not shown anything. Displays from the orchestrator are under the Orchestrator." + "Show orchestrator" ghost button.

### Read-only subagent lane option
- `ptah-subagent-lane` (`subagent-lane.component.ts`) gains `readonly readOnly = input(false)` (default preserves all current callers). When `true`: do not render `ptah-subagent-lane-composer` (template guard around the composer block at `:207-216`) and let `#laneBody` take the freed height (it already is `flex-1 min-h-0 overflow-y-auto`). `onStop`/`onBackground` handlers remain but unreachable; no behavior change when false.
- Command Center Live tab passes `[readOnly]="true"` for `subagent` bindings and provides no steer/stop actions. Reason (spec §3/D15 context): one composer per page (dock); rail never showed subagent composer; steering stays in chat view lane.
- `ptah-agent-card` is already read-only in `presentation="flat"` (continue input and permission cards hidden, `agent-card.component.ts:147-200`) — no change, only wrapped in scroll container by live panel.

### Work node optional fields agentId/parentSessionId
- `CommandWorkNode` (`command-center.store.ts:26-38`) gains two optional fields for `kind: 'agent'` only:
  - `readonly agentId?: string;` // sdk: `agent.agentId ?? agent.parentToolUseId`; cli: `agent.agentId`
  - `readonly parentSessionId?: string;` // sdk only
- Populated in `projectOwnedWork` (`work-projection.ts:187-202`) from `OwnedAgent` (add fields to `OwnedAgent`/mapping as needed) and in `CommandCenterProjectionSource.input()` (`command-center-projection.source.ts:135-149`) where values already exist. `node.id` format unchanged, preserving selection ids/canvas keys/persisted selection.
- `railBinding` subagent match uses these fields (no id parsing).

## Contracts

```ts
// libs/frontend/command-center/src/lib/model/command-center.store.ts (add fields; keep existing fields)
export interface CommandWorkNode {
  readonly id: string;
  readonly kind: 'root' | 'child' | 'agent';
  readonly agentKind?: 'cli' | 'sdk';
  readonly parentId: string | null;
  readonly label: string;
  readonly providerId: string | null;
  readonly state: CommandWorkState;
  readonly startedAt?: number;
  readonly updatedAt?: number;
  readonly task?: string;
  readonly tabId?: string;
  readonly agentId?: string;         // agent nodes only; sdk: agentId ?? parentToolUseId; cli: agentId
  readonly parentSessionId?: string; // sdk agent nodes only
}

// libs/frontend/command-center/src/lib/model/work-projection.ts (extend OwnedAgent)
export interface OwnedAgent {
  readonly agentId: string;
  readonly kind: 'cli' | 'sdk';
  readonly parentSessionId: string;
  readonly state: CommandWorkState;
  readonly providerId?: string;
  readonly displayName?: string;
  readonly task?: string;
  readonly startedAt?: number;
  readonly updatedAt?: number;
}
// projectOwnedWork returns nodes including agentId/parentSessionId for agent kind:
// { ..., agentId: agent.agentId, parentSessionId: agent.kind === 'sdk' ? agent.parentSessionId : undefined }

// libs/frontend/command-center/src/lib/components/command-center-page.component.ts (new types)
// CommandRailBinding has ONE home: command-live-panel.component.ts (defined further below).
// The page and command-rail-display import it type-only from that module. Rationale: the union
// names MonitoredAgent/SubagentRecord already imported by the live panel, and the alternative
// (page-owned union imported by the panel) is the circular direction. No duplicate export.
import type { CommandRailBinding } from './command-live-panel.component';

// New/changed computeds on CommandCenterPageComponent:
// readonly delegatedNodes = computed(() => this.page.projection().nodes.filter(n => n.kind !== 'root'));
// readonly stageCounts = computed(() => { let running=0, waiting=0; for (const n of this.delegatedNodes()) { ... } return {running, waiting}; });
// readonly selectedNode = computed(...) // unchanged
// readonly railBinding = computed<CommandRailBinding>(() => { /* resolve per spec §3 */ });
// readonly railDockTabId = computed<string | null>(() => { const b = this.railBinding(); return b.kind === 'tab' ? b.tabId : null; });
// readonly windowDockTabId: Signal<string | null>  // linked/last-non-null of railDockTabId, initial root tab id
// readonly displayCount = computed(() => this.unseenDisplays().get(this.railDockTabId() ?? '') ?? 0);
// readonly displayDockVisible = computed(() => this.railDockTabId() !== null);

// wireDisplayDock state:
// private readonly seenKeysByTab = new Map<string, Set<string>>();
// private readonly seenKeys = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
// private readonly unseenDisplays = signal<ReadonlyMap<string, number>>(new Map());
// Baseline: first sighting of a tab seeds its key set from railDisplayKeys(...) and unseen 0.
// Reset: keys merged + unseen 0 only when activeTab()==='display' && railDockTabId()===tabId.
// isUserDisplayOpen flip: only when railDockTabId() !== null.

// libs/frontend/command-center/src/lib/components/command-rail-header.component.ts (new)
export interface CommandRailHeaderNode {
  readonly node: CommandWorkNode | null;          // null => empty header
  readonly delegatedCount: number;                 // root row 4
  readonly runningCount: number;                   // root row 4
}

@Component({ selector: 'ptah-command-rail-header', ... })
export class CommandRailHeaderComponent {
  readonly node = input<CommandWorkNode | null>(null);
  readonly delegatedCount = input(0);
  readonly runningCount = input(0);
  readonly now = input.required<number>();
  readonly reducedMotion = input(false);
  // template renders fixed 7rem header, 4 rows, dl semantics, aria-label="Selected work"
}

// libs/frontend/command-center/src/lib/components/command-state-icon.ts (extend)
export function stateLabel(state: CommandWorkState): string;
// mapping: idle->'Idle', unknown->'Unknown', queued->'Queued', starting->'Starting',
// running->'Running', 'awaiting input'->'Waiting for input', completed->'Completed',
// failed->'Failed', cancelled->'Cancelled'
export function stateBorder(state: CommandWorkState): string; // KEPT - command-overlay consumes it
// D15 approves removing the Work-row state color edge only. B5 adds stateLabel and leaves
// stateBorder untouched; B7 removes the work-list import/usage. The export survives.

// libs/frontend/command-center/src/lib/components/command-live-panel.component.ts (replace input)
// SINGLE HOME of CommandRailBinding. Imports MonitoredAgent, SubagentRecord from
// '@ptah-extension/chat-streaming' and exports the union; page + rail-display import it.
export interface CommandRailBindingTab { kind: 'tab'; nodeId: string; tabId: string; }
export interface CommandRailBindingSubagent { kind: 'subagent'; nodeId: string; record: SubagentRecord; }
export interface CommandRailBindingLane { kind: 'lane'; nodeId: string; agent: MonitoredAgent; }
export interface CommandRailBindingNone { kind: 'none'; nodeId: string | null; reason: 'no-session' | 'not-started' | 'ended'; summary: string | null; }
export type CommandRailBinding = CommandRailBindingTab | CommandRailBindingSubagent | CommandRailBindingLane | CommandRailBindingNone;

@Component({ selector: 'ptah-command-live-panel', ... })
export class CommandLivePanelComponent {
  readonly binding = input.required<CommandRailBinding>();
  readonly visible = input(true);
  readonly focused = input(true);
  readonly hasSession = input(false);
  readonly reducedMotion = input(false);
  readonly displayDock = input<DisplayDockState | null>(null);
  readonly showOrchestrator = output<void>(); // "Show orchestrator" ghost action
  readonly openLane = output<string>();
  readonly openSession = output<void>();
  // renders: tab -> SessionEmbedComponent (kept mounted) with chrome='rail' provider at host;
  // subagent -> ptah-subagent-lane [record] presentation="flat" [showStats]="false" [readOnly]="true" [sessionId];
  // lane -> div.lane-scroll wrapping ptah-agent-card [agent] presentation="flat" [showStats]="false";
  // none -> Brief card (summary/task) + empty sentence + ghost "Show orchestrator" button.
}

// libs/frontend/command-center/src/lib/components/command-node-stats.component.ts (new)
export interface CommandNodeStatsVm {
  readonly kind: 'session' | 'subagent' | 'lane' | 'child' | 'empty';
  readonly rows: readonly { label: string; value: string; provisional?: boolean }[]; // missing values omitted
}
@Component({ selector: 'ptah-command-node-stats', ... })
export class CommandNodeStatsComponent {
  readonly vm = input.required<CommandNodeStatsVm>();
}

// libs/frontend/command-center/src/lib/components/command-rail-display.component.ts (reworked)
export type RailDisplayItemKind = 'surface' | 'artifact' | 'file';
export type RailBindingKind = 'tab' | 'subagent' | 'lane' | 'none'; // structurally == CommandRailBinding['kind']
export interface RailDisplayCardVm {
  readonly key: string;
  readonly kind: RailDisplayItemKind;
  readonly title: string;
  readonly meta: string;
  readonly icon: 'display' | 'artifact' | 'markdown' | 'image' | 'pdf' | 'html' | 'file';
  readonly isNew: boolean;
  readonly selection: DisplayDockSelection;
}
@Component({ selector: 'ptah-command-rail-display', ... })
export class CommandRailDisplayComponent {
  readonly tabId = input<string | null>(null);        // railDockTabId
  readonly dock = input<DisplayDockState | null>(null);
  readonly bindingKind = input<RailBindingKind>('none');
  readonly seenKeys = input<ReadonlySet<string>>(new Set()); // per-tab; drives the "New" chip
  readonly now = input.required<number>();
  readonly showOrchestrator = output<void>();
  // computes cards per spec ordering; renders card list + Open Display window button (primary tone)
  // worker binding (subagent/lane) or none-with-worker => worker empty state
  // Electron: card list only (no inline panel). Non-Electron: card list + inline ptah-display-panel below list.
}

// Same module, exported pure helpers shared with the page (B9) so identity cannot drift:
export function railDisplayKeys(dock: DisplayDockTabState, artifacts: readonly ArtifactRecord[]): string[];
export function railDisplayCards(dock: DisplayDockTabState, artifacts: readonly ArtifactRecord[], now: number): readonly RailDisplayCardVm[];

// libs/frontend/command-center/src/lib/components/command-rail-display-card.component.ts (new)
@Component({ selector: 'ptah-command-rail-display-card', ... })
export class CommandRailDisplayCardComponent {
  readonly card = input.required<RailDisplayCardVm>();
  readonly selected = input(false);
  readonly activate = output<void>();
  // whole-card button, 12px padding, 8px gap, 14px radius, 1px base-300 border, no nested border
  // selected: 2px base-content inline-start bar + aria-current="true"
  // shows "New" chip via ptahBadge when isNew

// libs/frontend/chat/src/lib/tokens/session-embed-chrome.token.ts
export type SessionEmbedChrome = 'full' | 'bare' | 'rail';
export const SESSION_EMBED_CHROME = new InjectionToken<SessionEmbedChrome>('SESSION_EMBED_CHROME');
export function isBareChrome(chrome: SessionEmbedChrome): boolean { return chrome !== 'full'; }

// libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.ts (add)
readonly readOnly = input(false);
// template: @if (!readOnly()) { <ptah-subagent-lane-composer .../> }

// libs/frontend/chat message-bubble/execution-node rail behavior (contractual)
// - message-bubble: inject SESSION_EMBED_CHROME optional default 'full'.
//   when 'rail', assistant prose taller than 20rem (320px) clamped with fade + "Show more"/"Show less"
//   text button (aria-expanded), per-message expand state in a signal map keyed by message id.
// - execution-node: inject SESSION_EMBED_CHROME optional default 'full'.
//   when 'rail', nodes at depth > 1 drop border/background and render 2px base-300 left rule;
//   tool output starts collapsed. depth-1 rule lives in execution-node (it knows depth).
```

## Batches

> Global rules (project-rule): file-disjoint batches; each write set <=6 files and <=2 Nx projects. No `npm run verify` / `nx`. Never commit/push. Focused checks only. Use `npx` jest/tsc/eslint as specified below. P1c is after P1/P1b lands (D10) — batches touching P1/P1b-ed files say so explicitly.

### B1 — Chat chrome contract (`rail` variant)
- **Depends on:** none (chat lib not listed as P1/P1b-ed). Can land after P1/P1b PR but no code conflict.
- **Nx projects (1):** `frontend-chat`.
- **Write set (3 files):**
  - `libs/frontend/chat/src/lib/tokens/session-embed-chrome.token.ts`
  - `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts`
  - `libs/frontend/chat/src/lib/components/templates/session-embed.component.ts`
- **Read set (line ranges):**
  - `libs/frontend/chat/src/lib/tokens/session-embed-chrome.token.ts:1-12` (current type/token).
  - `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:99-100,549-562` (`_embedChrome` inject, `showInstallMigrationNotice` uses `!== 'bare'`).
  - `libs/frontend/chat/src/lib/components/templates/session-embed.component.ts:18-20,64-105` (chrome input + provider).
  - `libs/frontend/chat/src/index.ts:109-113` (export surface; no change needed).
- **Contract excerpts:** `SessionEmbedChrome = 'full' | 'bare' | 'rail'`; `isBareChrome(c) => c !== 'full'`; session-embed accepts `'rail'`.
- **Changes:** add `'rail'` + `isBareChrome`; in chat-view replace `this._embedChrome !== 'bare'` with `!isBareChrome(this._embedChrome ?? 'full')` (and same for any other bare checks) so `'rail'` hides session header/"This session" inspector/install migration notice exactly like `'bare'`. Keep session-embed provider forwarding.
- **Acceptance:** spec §1 "Transcript in the rail" / §7 token row / inventory N/A (enabling contract). `'rail'` behaves as `'bare'` for existing chat-view chrome gates. Default/full unchanged.
- **Required Skills:** angular-frontend-patterns
- **Focused verify commands:**
  - `npx eslint libs/frontend/chat/src/lib/tokens/session-embed-chrome.token.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.ts libs/frontend/chat/src/lib/components/templates/session-embed.component.ts`
  - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
  - `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts libs/frontend/chat/src/lib/components/templates/session-embed.component.spec.ts`

### B2 — Subagent lane read-only mode
- **Depends on:** none (chat lib). Can land after P1/P1b PR but no conflict.
- **Nx projects (1):** `frontend-chat`.
- **Write set (2 files):**
  - `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.ts`
  - `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts` (exists)
  - `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane-composer.component.spec.ts` (exists; regression run, not edited)
- **Read set:**
  - `subagent-lane.component.ts:66-217` (template: composer at 207-216, laneBody at 121-126), `:220-244` (inputs), `:413-431` (handlers).
- **Contract excerpt:** `readonly readOnly = input(false);` when true composer not rendered.
- **Changes:** add `readOnly` input; wrap composer block in `@if (!readOnly()) { ... }`; keep handlers unchanged. Default false preserves existing callers.
- **Acceptance:** spec §3 "Worker Live views are read-only..." / §7 subagent-lane row / inventory §4 row "SDK subagent own transcript" (readOnly). New spec: `readOnly=true` hides composer and leaves lane body scrollable.
- **Required Skills:** angular-frontend-patterns
- **Focused verify commands:**
  - `npx eslint libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.ts libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
  - `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts`

### B3 — Rail transcript density (message clamp + execution depth rule)
- **Depends on:** B1 (uses `SESSION_EMBED_CHROME` / `isBareChrome` / `'rail'`).
- **Nx projects (1):** `frontend-chat`.
- **Write set (6 files):**
  - `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.ts`
  - `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.html`
  - `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.css` (clamp/fade)
  - `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.spec.ts` (exists; extend for rail clamp + unchanged default)
  - `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts`
  - `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts` (**new**; folder has no `execution-node.component.spec.ts`)
- **Read set:**
  - `message-bubble.component.ts:1-220,360-420` (inputs, ptahUiContext, host class), template around assistant prose/content block.
  - `execution/execution-node.component.ts:1-220,503-560,740-773` (inputs, rendering branches, sdkCardKind; node depth is implicit via recursive structure).
  - `session-embed-chrome.token.ts` (post-B1).
- **Contract excerpts:** message-bubble injects `SESSION_EMBED_CHROME` optional default `'full'`; rail clamps assistant prose >20rem with fade + Show more/less (`aria-expanded`), per-message expand state keyed by message id in component signal map. execution-node injects token; when rail and depth > 1 drops border/background and renders 2px `base-300` left rule; tool output starts collapsed.
- **Changes:** implement rail chrome behavior locally in these components (no CSS piercing). Execution-node receives/derives depth (add `depth = input(0)` propagated to children as `depth+1` for nested tool/agent/message children) so the depth-1 rule lives where depth is known. "Tool output starts collapsed" applies to tool output sections in rail mode (initial collapsed state; preserve existing non-rail behavior).
- **Depth scope (revision round 1, finding 8):** only recursion inside `execution-node` gets propagated depth. The other `ptah-execution-node` render sites — `agent-execution.component.ts`, `inline-agent-bubble.component.ts`, `message-bubble.component.html`, `single-chat-subagent-view` — sit outside B3's write set, so nested subtrees reached through them restart at depth 0 in rail mode. Accepted limitation for P1c (no visual regression; at worst one extra bordered level); listed in Risks and not a hidden requirement. The new rail spec covers nested agent cards that stay inside `execution-node` recursion.
- **Acceptance:** spec §1 "Transcript in the rail" / §7 message-bubble & execution-node rows. Visual/behavioral: rail mode clamps long assistant message, expand toggles; nested tool cards lose border/bg past depth 1 and show left rule; defaults unchanged for full/bare. New spec `execution-node.rail-chrome.spec.ts`: rail clamps/clamps-not at 20rem, expand toggles `aria-expanded`, nested execution node at depth 2 has the left rule and no border, tool output starts collapsed, `chrome='full'` renders today's markup.
- **Required Skills:** angular-frontend-patterns
- **Focused verify commands:**
  - `npx eslint libs/frontend/chat/src/lib/components/organisms/message-bubble.component.ts libs/frontend/chat/src/lib/components/organisms/message-bubble.component.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
  - `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.lane-result.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.ptah-ui.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.render-throttle.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.send-message.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts libs/frontend/chat/src/lib/components/organisms/message-bubble.component.spec.ts`

### B4 — Command work node identity keys (model/projection)
- **Depends on:** **after P1/P1b lands** (P1/P1b is editing `command-center.store.ts`; this batch touches it). Also before B6/B9.
- **Nx projects (1):** `frontend-command-center`.
- **Write set (5 files):**
  - `libs/frontend/command-center/src/lib/model/command-center.store.ts`
  - `libs/frontend/command-center/src/lib/model/work-projection.ts`
  - `libs/frontend/command-center/src/lib/model/work-projection.spec.ts`
  - `libs/frontend/command-center/src/lib/components/command-center-projection.source.ts`
  - `libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts` (exists)
- **Read set:**
  - `command-center.store.ts:26-38` (`CommandWorkNode`).
  - `work-projection.ts:17-29,185-203` (`OwnedAgent`, agent node construction).
  - `command-center-projection.source.ts:119-167` (cli/sdk mapping).
- **Contract excerpt:** add `agentId?`, `parentSessionId?` on `CommandWorkNode`; set for agent nodes only; `node.id` unchanged.
- **Changes:** extend interfaces/mappers; SDK node sets `agentId = agent.agentId ?? agent.parentToolUseId`, `parentSessionId = agent.parentSessionId`; CLI sets `agentId = agent.agentId`. No id format change.
- **Acceptance:** spec §3 "Worker lookup keys" / §7 model row / inventory §2 row 28 (model) & §3 contract support. Projection specs assert new fields present for agent nodes and absent/undefined for root/child.
- **Required Skills:** angular-frontend-patterns
- **Focused verify commands:**
  - `npx eslint libs/frontend/command-center/src/lib/model/command-center.store.ts libs/frontend/command-center/src/lib/model/work-projection.ts libs/frontend/command-center/src/lib/model/work-projection.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
  - `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/work-projection.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts`

### B5 — Rail header, node stats grid, state label (presentational)
- **Depends on:** B4 (types) preferred; no P1/P1b-ed file touched (do NOT touch `command-session-stats.component.ts`).
- **Nx projects (1):** `frontend-command-center`.
- **Write set (6 files):**
  - `libs/frontend/command-center/src/lib/components/command-rail-header.component.ts` (new)
  - `libs/frontend/command-center/src/lib/components/command-rail-header.component.spec.ts` (new)
  - `libs/frontend/command-center/src/lib/components/command-node-stats.component.ts` (new)
  - `libs/frontend/command-center/src/lib/components/command-node-stats.component.spec.ts` (new)
  - `libs/frontend/command-center/src/lib/components/command-state-icon.ts`
  - `libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts` (**new**; folder has no spec for this file)
- **Read set:**
  - `command-node-detail.component.ts:31-191` (fields to move: label, provider, task, elapsed, updated, child stats).
  - `command-state-icon.ts:1-57` (add `stateLabel`; leave `stateBorder` exported for `command-overlay`).
  - `command-relative-time.ts:1-7`.
  - Design spec §2, §4 Stats "This node".
- **Contract excerpts:** `stateLabel(state)` mapping; `CommandRailHeaderComponent` inputs; `CommandNodeStatsComponent` vm.
- **Changes:** create fixed 7rem header component with 4-row contract and `—` placeholders; create node-stats grid component (2-col label/value, provisional `~` + sr-only "estimated", missing omitted). Add `stateLabel`; keep `stateBorder` exactly as is. The page stops rendering `command-node-detail` in B9, but that component and its spec are not deleted (overlay still uses them).
- **Disjointness note (project-rule):** B5 owns `command-state-icon.ts` and only **adds** `stateLabel`; `stateBorder` remains exported. B7 owns `command-work-list.*` and removes only that file's `stateBorder` import/usage/public field. `command-overlay` is untouched and keeps using the export, so no batch removes an unapproved capability and B5 does not break typecheck waiting for B7 (revision round 1, finding 2).
- **Acceptance:** spec §2 header contract, §5 status indicator, §6 header a11y, §4 Stats "This node" / inventory §2 rows 30-42 (moved to header/stats), §4 row 59 (Live status line moves to header). Header spec: kind/agentKind label, empty state same height, provider known/unknown/null, task truncation, running/finished/no-start elapsed, updated `—`.
- **Required Skills:** angular-frontend-patterns, frontend-design
- **Focused verify commands:**
  - `npx eslint libs/frontend/command-center/src/lib/components/command-rail-header.component.ts libs/frontend/command-center/src/lib/components/command-rail-header.component.spec.ts libs/frontend/command-center/src/lib/components/command-node-stats.component.ts libs/frontend/command-center/src/lib/components/command-node-stats.component.spec.ts libs/frontend/command-center/src/lib/components/command-state-icon.ts libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
  - `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-rail-header.component.spec.ts libs/frontend/command-center/src/lib/components/command-node-stats.component.spec.ts libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts`

### B6 — Live panel rebinding (tab/subagent/lane/none)
- **Depends on:** B1 (rail chrome), B2 (subagent readOnly), B4 (node keys/types). Can start after B1/B2/B4 land; touches only live-panel files. Header/status ownership is B5's, but this batch does not import it.
- **Nx projects (2):** `frontend-command-center` (writes) reads chat contracts.
- **Write set (2 files):**
  - `libs/frontend/command-center/src/lib/components/command-live-panel.component.ts`
  - `libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts`
- **Read set:**
  - `command-live-panel.component.ts:1-163` (current `CommandLiveTarget`).
  - `subagent-lane.component.ts:220-228` (inputs) post-B2.
  - `agent-card.component.ts:45-90,147-210` (flat mode no composer, no own scroller).
  - `libs/frontend/chat/src/index.ts:54,67,110,138` exports (`SubagentLaneComponent`, `AgentCardComponent`, `DisplayDockState`, `SESSION_EMBED_CHROME`) and `SessionEmbedComponent`.
  - Design spec §1 Live scroller rules, §3 binding table.
- **Contract excerpt:** `binding` input (`CommandRailBinding` union, single home here). For `tab`: keep the root embed mounted and switch the embed's own attribute from `chrome="bare"` to `chrome="rail"` at `command-live-panel.component.ts:78` (the embed provides the token itself at `session-embed.component.ts:65,97`; no host provider needed). Keep `[retainRailTranscript]="true"`, already present at `:86`: it is the keep-mounted switch, the same semantics canvas uses (`canvas-detail-transcript.component.ts:29`) — here it preserves orchestrator scroll while a worker is bound (invariant 2), not a new canvas-only path. For `subagent`: `ptah-subagent-lane` flat, readOnly, showStats false. For `lane`: `div.lane-scroll` wrapper around `ptah-agent-card` flat showStats false. For `none`: Brief card + reason message + "Show orchestrator" ghost button.
- **Changes:** remove status line (`data-testid=live-status`) per spec §5; replace `target` with `binding`; set `chrome="rail"`; add lane-scroll wrapper; add subagent branch; add brief/empty states per reason. Keep `startGuard`/`stopHandler`/`cardActions`.
- **Acceptance:** spec §3 invariants 1,2,8, §4 Live, §5 / inventory §4 rows 57-66. Tests: tab binding renders embed with `chrome="rail"` (the switch from `"bare"` is asserted here, revision round 1 finding 4) and `retainRailTranscript`; subagent binding renders subagent lane (no root embed) and passes readOnly; lane binding renders agent-card inside `.lane-scroll`; none/not-started renders empty + Show orchestrator.
- **Required Skills:** angular-frontend-patterns, angular-developer
- **Focused verify commands:**
  - `npx eslint libs/frontend/command-center/src/lib/components/command-live-panel.component.ts libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
  - `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts`

### B7 — Work list flatten + approved removals
- **Depends on:** B5 (`stateLabel` available). B7 does **not** touch `command-state-icon.ts`: `stateBorder` stays exported for `command-overlay`, and D15 approves only the Work-row edge. B7 removes the work-list's own import (`:25`), `[class]` binding (`:51`) and public field (`:179`). No typecheck gap, because the export never disappears.
- **Nx projects (1):** `frontend-command-center`.
- **Write set (2 files):**
  - `libs/frontend/command-center/src/lib/components/command-work-list.component.ts`
  - `libs/frontend/command-center/src/lib/components/command-work-list.component.spec.ts`
- **Read set:**
  - `command-work-list.component.ts:1-294` (current double frame, fade cue, state border, rows).
  - Design spec §4 Work, §7 work list row.
- **Contract excerpt:** work list no longer imports `stateBorder` (the export itself stays in `command-state-icon.ts` for the overlay); no fade/scroll cue; no `.work-list-region`/inner bordered section frame; single flat list (one bordered container max = none inside panel; list itself no outer card frame inside panel), 2-line rows, min-height 44px, padding 8px 12px, indent 12px per depth cap 3. Selected: 2px `base-content` inline-start bar + hover tint + `aria-current="true"`. Line 1 mark+label+state icon right; line 2 provider · stateLabel · updated.
- **Changes:** remove `stateBorder` import/use and `border-l-4` state color classes; remove fade `isClipped/atEnd/updateClipping/updateScrollPosition/ResizeObserver` and cue markup; remove outer `section` border/bg frame (keep semantics `aria-label`/heading/list) and keep announcer; change indent to 12px; use `stateLabel()`; adjust selected styling.
- **Acceptance:** spec §4 Work / inventory §5 rows 71,73-83. D15 approved removals: state-colored left border removed, fade + "Scroll list ↓" cue removed. Tests: no bordered ancestor frame inside panel, selected row aria-current + bar class, no fade cue elements, keyboard/selection unchanged.
- **Required Skills:** angular-frontend-patterns, frontend-design
- **Focused verify commands:**
  - `npx eslint libs/frontend/command-center/src/lib/components/command-work-list.component.ts libs/frontend/command-center/src/lib/components/command-work-list.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
  - `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-work-list.component.spec.ts`

### B8 — Display card index (rail display + card)
- **Depends on:** none for build. It consumes inputs only (`tabId`, `dock`, `bindingKind`, `seenKeys`, `now`) and declares its own `RailBindingKind` string union, so it is independent of B4 and B1-B3 and can run in parallel with B5-B7. B6 uses the same structural union; B9 passes `binding().kind`. Structural typing means no import cycle and no ordering requirement. Integrated in B9.
- **Nx projects (1):** `frontend-command-center`.
- **Write set (4 files):**
  - `libs/frontend/command-center/src/lib/components/command-rail-display.component.ts`
  - `libs/frontend/command-center/src/lib/components/command-rail-display.component.spec.ts`
  - `libs/frontend/command-center/src/lib/components/command-rail-display-card.component.ts` (new)
  - `libs/frontend/command-center/src/lib/components/command-rail-display-card.component.spec.ts` (new)
- **Read set:**
  - `command-rail-display.component.ts:1-253` (current behavior).
  - `command-rail-display-cue.ts:1-39` (`isUserDisplayOpen` stays).
  - `libs/frontend/chat/src/lib/services/display-dock/display-dock.state.ts:25-106,143-235` (selection/tab state/files/surfaces).
  - `libs/frontend/chat-ui/src/lib/organisms/display-panel/display-surfaces.ts:38-56` (surface title/updatedSeq/createdSeq).
  - `libs/frontend/chat-ui/src/lib/organisms/display-panel/display-file-item.ts:1-29` (file kind/title).
  - `command-relative-time.ts:1-7`.
- **Contract excerpt:** `RailDisplayCardVm` / `RailDisplayItemKind` / card component inputs/outputs as above. Ordering: surfaces by updatedSeq desc tie createdSeq desc; artifacts by Date.parse(createdAt) desc tie revision desc then id (NaN last); files reverse insertion order.
- **Changes:** build card index from dock tab state + `ArtifactStore.panelArtifacts`; render status/error row then cards then "Open Display window" primary action. Card activation selects + opens/focuses window. Worker/none-worker shows worker empty state with "Show orchestrator". Electron shows cards (no inline panel); non-Electron shows cards plus existing `ptah-display-panel` below list. Keep link/store error handling.
- **Acceptance:** spec §4 Display, settled questions (a),(b) / inventory §7 rows 97,99,102,103-110. Tests: meta strings and ordering (surfaces/artifacts/files), worker empty state for subagent/lane/none-worker binding, no source segment, artifact time only when parseable, "Open Display window" present, Electron path has no inline panel, "New" chip exactly on keys missing from `seenKeys`, and `railDisplayKeys` returns the same identity list the cards use.
- **Required Skills:** angular-frontend-patterns, frontend-design
- **Focused verify commands:**
  - `npx eslint libs/frontend/command-center/src/lib/components/command-rail-display.component.ts libs/frontend/command-center/src/lib/components/command-rail-display.component.spec.ts libs/frontend/command-center/src/lib/components/command-rail-display-card.component.ts libs/frontend/command-center/src/lib/components/command-rail-display-card.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
  - `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-rail-display.component.spec.ts libs/frontend/command-center/src/lib/components/command-rail-display-card.component.spec.ts`

### B9 — Page rail layout integration (binding, counts, structure)
- **Depends on:** **after P1/P1b lands** (P1/P1b edits `command-center-page.controller.ts` and dock/caption/header-adjacent areas; this batch touches page component/html/css/spec and may conflict with P1/P1b layout/markup changes). Also depends on B4,B5,B6,B7,B8.
- **Nx projects (1):** `frontend-command-center`.
- **Write set (4 files):**
  - `libs/frontend/command-center/src/lib/components/command-center-page.component.ts`
  - `libs/frontend/command-center/src/lib/components/command-center-page.component.html`
  - `libs/frontend/command-center/src/lib/components/command-center-page.component.css`
  - `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`
  - **Not in the write set:** `command-node-detail.component.ts/.spec.ts` stay. `command-overlay` imports and renders `CommandNodeDetailComponent` (`command-overlay.component.ts:36,38,51,207`), so deleting it would break overlay typecheck/lint. B9 only stops the page from rendering it (revision round 1, finding 1, option a).
- **Read set:**
  - `command-center-page.component.ts:103-552` (liveTarget, wireDisplayDock, selectedNode, stageCounts, openLane).
  - `command-center-page.component.ts:200-211` (`isElectron` field and host-gated dock/window).
  - `command-center-page.component.ts:440-490` (the three display effects and `forgetTab`).
  - `command-center-page.component.html:182-344` (rail markup).
  - `command-center-page.component.css:9-34` (rail/head/body/panel/work-list-region/stacked rules).
  - `command-rail-tabs.component.ts:1-147` (aria-controls rule remains; no behavior change).
  - `command-overlay.component.ts:36,39,51,65,207` (why node-detail and `stateBorder` must survive).
  - Spec cases touching `liveTarget`, `data-testid="live-status"`, unconditional panel tabindex, display dock open behavior.
- **Contract excerpts:** `railBinding`/`railDockTabId`/`windowDockTabId`/`delegatedNodes`; `seenKeysByTab` baseline/reset and `seenKeys` per-tab input passed to `command-rail-display`; `railDisplayKeys` shared helper; Electron gate `if (this.isElectron) return;` on the auto-open effect; `activeTab` unchanged. `SESSION_EMBED_CHROME='rail'` is B6's concern only (the embed token is provided by `SessionEmbedComponent`), not repeated here.
- **Changes:** restructure rail per spec §1 (fixed header, sticky tabs, `.rail-scroll` + `.rail-notices`, live class). Move pending card + write warning into notices. Replace `liveTarget` with `railBinding` and wire `command-live-panel` inputs/outputs. Bind `command-rail-header`. Add `command-node-stats` in Stats panel (This node) above `ptah-session-stats-summary` for tab bindings; worker/lane/subagent/child no-session states per spec §4 Stats. Wire `command-rail-display` with `railDockTabId`, `bindingKind`, `seenKeys`, `now`, and `showOrchestrator`. Stop rendering `CommandNodeDetailComponent` from the page but do not delete it (overlay keeps it). Implement per-tab seen-key baseline/reset and sticky `windowDockTabId`; gate the Electron Display-tab auto-open with `this.isElectron` and keep the non-Electron effect; keep `isUserDisplayOpen` on every host but flip `activeTab` only when `railDockTabId() !== null`. Update panel tabindex to conditional (no tabindex when focusable content present). Remove `.work-list-region` wrapper from Work panel. Update CSS for fixed header/tabs/notices/scroll/live/stacked rules and drop rail-head max-height/rail-panel old behavior as specified.
- **Child-tab note:** a `tab` binding for a child session still needs a mounted embed keyed by that child `tabId`; the `@for (id of [tabId])` pattern in the live panel must use the binding's `tabId`, not only the root tab. Covered by the "select child tab keeps its transcript" page test.
- **Acceptance:** spec §1, §2, §3 invariants 1-8, §4 all tabs, §5, §6 focus/tabindex rules / inventory §1 rows 15-25, §2 rows 26-29/33, §3 rows 45-52, §4 row 57, §6 row 71/81, §7 rows 99-101, §8 rows 115-118. D15 removals: Display-tab auto-open removed on Electron. Tests:
  - select `sdk:*` node shows subagent view/no root transcript; select `cli:*` shows lane/no root transcript; select a child `tab` node mounts that child's embed transcript.
  - selecting a node keeps the active tab; worker->orchestrator deferred display appears and badge shows 1; round-trip orchestrator->worker->orchestrator keeps the count; first sighting of a tab reports 0 and seeds seen keys.
  - detached window stays bound to root while a worker is selected (sticky `windowDockTabId`); `isUserDisplayOpen` does not flip to Display while a worker is bound.
  - Electron: Display-tab switch does not call `dock.open`; non-Electron: it still does (both hosts asserted with the `isElectron` stub).
  - pending card visible on Work tab and Live keeps transcript min height (layout assertion where feasible).
  - `command-overlay.component.spec.ts` still renders `CommandNodeDetailComponent` (regression proves the retained component was not orphaned).
- **Required Skills:** angular-frontend-patterns, angular-developer, frontend-design
- **Focused verify commands:**
  - `npx eslint libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
  - `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/components/command-rail-header.component.spec.ts libs/frontend/command-center/src/lib/components/command-node-stats.component.spec.ts libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts libs/frontend/command-center/src/lib/components/command-node-detail.component.spec.ts libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts libs/frontend/command-center/src/lib/components/command-work-list.component.spec.ts libs/frontend/command-center/src/lib/components/command-rail-display.component.spec.ts`

## Parity coverage

| Parity row (inventory) | Decision | Batch | Test that proves it |
|---|---|---|---|
| §1.15 Rail landmark `aside[aria-label="Command Center rail"]` | keep | B9 | `command-center-page.component.spec.ts` (rail landmark query) |
| §1.16 Rail resize handle | keep | B9 | existing ui resize spec; page spec header height constant at 300/540 px |
| §1.18 Rail head scrolls / max-height 60% | move | B9 | page spec: `.rail-header` no overflow and fixed block size; notices slot bounded |
| §1.19 Panel scroll / one scroll region | move | B6,B9 | page spec: one `overflow-y:auto` per active tab+binding (+ `.rail-notices` while pending); live-panel spec lane renders inside scrolling `.lane-scroll` |
| §1.20 Stacked layout caps (720px) | move | B9 | page spec at 700px container width: bounded `.rail-scroll` heights (32rem / 28rem live) |
| §1.21 `.pending-cue` jumps to pending card | keep | B9 | existing page spec for cue; case: cue scrolls `.rail-notices` |
| §1.22 Panel enter animation 120ms | keep | B9 | page spec reduced-motion class / opacity-only animation |
| §1.23 Session-pointer write warning | move | B9 | existing page spec for warning text, rendered in `.rail-notices` |
| §1.24 Pending input card bounded slot | move | B9 | `command-pending-input.component.spec.ts`; page spec: card visible on Work tab; tall card on Live leaves transcript >=8rem |
| §2.28 Selected-node section tile | move | B5,B9 | `command-rail-header.component.spec.ts` flat no tile |
| §2.29 Eyebrow "SELECTED · ..." | move | B5 | header spec label per kind/agentKind sentence case |
| §2.32 Fallback node = root | keep | B9 | page spec (selectedNode/railBinding fallback) |
| §2.33 Empty header "No node selected..." | keep | B5 | header spec empty state height equals populated |
| §2.34 Node label h2 truncate | move | B5 | header spec (label, title, truncation) |
| §2.35 Subtitle "Ptah agent child session / Delegated engineering work" | **remove-proposed (D15 approved)** | B9 (stop rendering node-detail from page; component kept for overlay) | header spec asserts kind label only; no subtitle rendered |
| §2.36 State pill | move | B5 | header spec state text/icon per state; reduced motion stops spin |
| §2.37 Provider mark/name | move | B5 | header spec known/unknown/null provider |
| §2.38 Task preview / root Work row | move | B5,B9 | header spec task row always rendered; root "N delegated, M running" / "None delegated" |
| §2.39 "Running for X" | move | B5 | header spec running/finished/no start time |
| §2.40 "Updated X ago" | move | B5 | `command-relative-time.spec.ts`; header spec |
| §2.41 Child stats line in header | move | B5,B9 | new cases in `command-node-stats.component.spec.ts` / Stats tab spec; `command-node-detail.component.spec.ts` stays as overlay regression |
| §3.45 Tablist Live/Work/Stats/Display roving | keep | B9 (no tab component change) | `command-rail-tabs.component.spec.ts` |
| §3.46 aria-controls only for mounted panels | keep | B9 | `command-rail-tabs.component.spec.ts` |
| §3.47 Display badge | keep | B9 | `command-rail-tabs.component.spec.ts`; page spec unseen count; round-trip orchestrator->worker->orchestrator keeps count |
| §3.50 Auto switch to Display on user open | keep | B9 | cue spec + page spec (uses windowDockTabId) |
| §3.51 Overlay "Show in list" jumps to Work/focus | keep | B9 | `command-center-page.component.spec.ts` |
| §4.57 liveTarget walks to child else root (defect #8) | move/fix | B4,B6,B9 | page spec: select `sdk:*` node -> no root embed, subagent/empty shown; same for `cli:*` |
| §4.58 Read-only session embed | keep | B6,B9 | `command-live-panel.component.spec.ts` |
| §4.59 Status line "Streaming..." | move (remove from panel) | B6,B5 | live-panel spec: no `[data-testid=live-status]`; header spec covers states |
| §4.60 Missing session "No session data for this agent" | keep | B6 | live-panel spec (`live-missing`) |
| §4.61 No session yet | keep | B6 | live-panel spec (`live-empty`) |
| §4.62 Card actions openLane/openSession | keep | B6,B9 | page spec `openLane` |
| §4.63 Embed swap fade 120ms | keep | B6 | live-panel spec |
| §4.64 SDK subagent own transcript | new (uses existing component) | B2,B6 | page spec + live-panel spec; subagent-lane spec readOnly hides composer |
| §4.65 CLI lane own output | new (uses existing component) | B6 | page spec + live-panel spec lane-scroll wrapper |
| §5.71 Double frame work list | move | B7,B9 | work-list spec: no bordered ancestor/frame inside panel |
| §5.72 Heading "Delegated work · N" | keep | B7 | work-list spec |
| §5.73 Polite announcer | keep | B7 | work-list spec |
| §5.74 Tree rows depth indent 12px cap 3 | keep (tweak) | B7 | work-list spec (tree order, indent) |
| §5.75 Row content | keep | B7 | work-list spec |
| §5.76 Selected row single treatment | move | B7 | work-list spec selected row aria-current + bar |
| §5.77 State left border colour per row | **remove-proposed (D15 approved)** | B7 (usage only; export kept for overlay) | work-list spec asserts icon+text, no state border class |
| §5.78 Keyboard Up/Down/Enter | keep | B7 | work-list spec |
| §5.79 Click row selects node | keep | B7 | work-list spec |
| §5.80 Empty "No delegated work yet..." | keep | B7 | work-list spec |
| §5.81 Fade + "Scroll list ↓" cue | **remove-proposed (D15 approved)** | B7 | work-list spec: no fade/cue elements |
| §5.82 Off-canvas overflow | keep | B7 | work-list spec |
| §6.86 Session stats summary | keep | B9 | page spec stats panel |
| §6.87 "Stats appear after the first turn" | keep | B9 | page spec |
| §6.88 "No session data for this agent" stats | move | B9 | page spec `stats-missing` for no-tab worker binding |
| §6.89 Child stats moved to Stats tab | move | B5,B9 | `command-node-stats.component.spec.ts` |
| §6.90 SDK subagent stats | new | B5,B9 | node-stats spec (subagent row mapping) |
| §6.91 Stage stats band | keep (out of scope) | none | `command-session-stats.component.spec.ts` unchanged |
| §7.97 Electron pointer text -> card index | move | B8,B9 | `command-rail-display.component.spec.ts` card list present |
| §7.98 Display-tab switch auto-opens dock on Electron | **remove-proposed (D15 approved)** | B9 | page spec: Electron Display-tab switch does not call `dock.open`; non-Electron still does |
| §7.99 Detached Display window follows live target | keep (adjust) | B9 | page spec: worker selection keeps window bound to root tab (`windowDockTabId`) |
| §7.100 Display card meta and order | new | B8 | rail-display spec meta strings and order |
| §7.101 Display window error | keep | B8 | rail-display spec |
| §7.102 Inline display panel (non-Electron) | keep | B8 | rail-display spec |
| §7.103 Content source surfaces/artifacts/files | keep | B8 | rail-display spec card count = surfaces + artifacts + files |
| §7.104 Empty "Nothing displayed yet." | keep | B8 | rail-display spec `rail-display-empty` |
| §7.105 Detached status | keep | B8 | rail-display spec |
| §7.106 Link error auto-clear 5s | keep | B8 | rail-display spec |
| §7.107 Artifact store error | keep | B8 | rail-display spec |
| §7.108 Lazy panel load placeholder/error+Retry | keep | B8 | rail-display spec |
| §8.115 Select from canvas/overlay/work row/transcript card | keep | B9 (unchanged entry point) | page spec |
| §8.116 Stage caption "Selected..." | keep | B9 unchanged | page spec |
| §8.117 Selecting keeps current tab | keep | B9 | page spec: select worker while on Stats stays on Stats |

**Approved removals (D15) → batch mapping:**
- Node subtitle (inventory §2.35) → B9 stops rendering `command-node-detail` in the page and B5's header provides kind label only. The component and spec stay because `command-overlay` still renders them.
- Work row state color edge (inventory §5.77) → B7 removes the work-list `stateBorder` import/binding/public field. The `stateBorder` export stays in `command-state-icon.ts` for `command-overlay`.
- Work-list fade + "Scroll list ↓" cue (inventory §5.81) → B7 removes observer/cue markup.
- Electron Display-tab auto-open (inventory §7.98) → B9 gates the auto-open effect with `this.isElectron` and keeps non-Electron.

## Risks

- **P1/P1b merge conflict (high):** `command-center.store.ts` and `command-center-page.component.ts/html/css/spec` are in P1/P1b blast radius (store and page controller listed as edited by P1/P1b; page component likely touched by P1b layout). Mitigation: B4 and B9 explicitly sequenced "after P1/P1b lands"; B9 is last. (project-rule / D10)
- **Chat lib cross-project ripple (medium):** B1/B2/B3 touch `libs/frontend/chat` (shared). `SESSION_EMBED_CHROME='rail'` and `subagent-lane readOnly` are additive defaults but message-bubble/execution-node behavior changes require careful defaulting. Mitigation: default `'full'`/`false`, gate all new behavior on `rail`/`true`, run chat specs named in batches. (lane-proposed)
- **Execution-node depth propagation (medium):** within `execution-node` the new `depth` input is propagated to recursive children; the other render sites (`agent-execution`, `inline-agent-bubble`, `message-bubble`, `single-chat-subagent-view`) are outside B3 and restart at depth 0 in rail mode. Accepted limitation: at worst an extra bordered level below those boundaries; no functional regression. Mitigation: document at the `depth` input, cover nested cards inside `execution-node` with the rail spec, track the boundary sites as follow-up. (lane-proposed)
- **Display "New" chip determinism (resolved):** the page owns per-tab seen key sets with a first-sighting baseline of 0 and a reset only on Display activation for that tab; the component receives `seenKeys` and renders the chip as `!seenKeys.has(key)`. No position-based inference. (lane-proposed)
- **Deferred surface sync while root hidden (known, accepted):** selecting worker defers orchestrator surface updates until reselect (spec §3 inv 2). Badge/count catch-up on reselect is required and tested. (spec-approved)
- **Non-Electron inline panel + card index coexistence (low):** non-Electron keeps inline panel below card list; ensure selection/open handlers don't double-open confusingly. (lane-proposed)
- **Large page spec churn (medium):** B9 rewrites many assertions (tabindex, live-target, display dock). Mitigation: update specs in same batch as behavior; keep focused jest run. (project-rule)

## Decisions

| # | Decision | Tag | Rationale |
|---|---|---|---|
| D1 | P1c built after P1/P1b lands, separate PR; B4/B9 sequenced after P1/P1b. | user-requested / D10 | User asked for PR2 after P1+P1b; P1/P1b is editing store/page files now. |
| D2 | All four removals approved and planned: node subtitle, Work-row state color edge, Work-list fade+scroll cue, Electron Display-tab auto-open. | user-requested / D15 | Explicit approval recorded in D15. |
| D3 | `railBinding` discriminated union replaces `liveTarget`; no fallback to root transcript for agent nodes. | user-requested (trial #8) / spec | Fixes defect #8; invariant 1. |
| D4 | `CommandWorkNode` gets optional `agentId`/`parentSessionId`; `node.id` unchanged. | lane-proposed (spec §3) | Avoid brittle parsing of colon-delimited ids; preserves selection/canvas keys. |
| D5 | `ptah-subagent-lane` gains `readOnly` default false. | lane-proposed (spec §3/§7) | One composer per page; no capability loss. |
| D6 | `SESSION_EMBED_CHROME` gains `'rail'` and `isBareChrome` helper. | lane-proposed (spec §7) | Rail density without CSS piercing; `'rail'` superset of `'bare'`. |
| D7 | Per-tab seen key sets + sticky `windowDockTabId`; Electron Display-tab auto-open removed. | user-requested (D15 removal) / spec §3 | Prevent badge reset on round-trip; one deterministic source for badge and per-card "New". |
| D8 | Display cards show no source segment; artifact-only time; grouped stable ordering. | spec-settled (review questions a,b) | No owner identity on items; only ArtifactRecord has createdAt. |
| D9 | Do not touch `command-session-stats.component.ts` or other P1/P1b-listed files. | project-rule | P1/P1b is editing them now; avoid conflict. |
| D10 | `stateBorder` stays exported for `command-overlay`; B7 removes only the work-list usage. | project-rule / D15 | D15 approves only the Work-row edge; deleting the export breaks overlay typecheck and removes an unapproved capability. |
| D11 | Focused jest/tsc/eslint only; no `npm run verify`/`nx`/build/serve. | project-rule | Repo CLAUDE.md / task lane rules. |
| D12 | `CommandNodeDetailComponent` and its spec are retained; only the page stops rendering them. | project-rule (review finding 1) | `command-overlay` imports and renders the component, so deletion breaks overlay; the approved removal is the rail subtitle. |
| D13 | `CommandRailBinding` has one home in `command-live-panel.component.ts`; page and rail-display import it type-only. | lane-proposed (review finding 6) | Avoids duplicate exports and the page<->panel import direction; the panel already holds the `chat-streaming` types. |
| D14 | Per-card "New" is `!seenKeys.has(key)` with a page-owned per-tab seen set; first sighting seeds the set and counts 0. | lane-proposed (review finding 5) | Deterministic and testable; no position/count inference. |

## Revision log

Round 1 (reviewer verdict REVISE). Only this file changed; no source edits.

| # | Finding (severity) | Change made |
|---|---|---|
| 1 | Serious: B9 deleted `command-node-detail` while `command-overlay` imports/renders it | Adopted option (a): B9 write set is 4 page files; `command-node-detail.component.ts/.spec.ts` are retained explicitly and the page only stops rendering them. B9 jest now includes `command-overlay.component.spec.ts` and `command-node-detail.component.spec.ts` as regressions. Architecture, parity rows §2.35/§2.41, removal mapping updated. New decision D12. |
| 2 | Serious: `stateBorder` removal contradicted D15 and broke overlay | One rule: `stateBorder` stays exported in `command-state-icon.ts` for `command-overlay`; B5 adds only `stateLabel`; B7 removes only the work-list import/binding/public field. Deleted the B5/B7 thinking-aloud text and the "delete export" contract line; rewrote D10 and parity row §5.77. |
| 3 | Serious: B3/B5 verify named non-existent specs | Verified with file search: `execution-node` has only `.lane-result/.ptah-ui/.render-throttle/.send-message/.streaming-dom` specs, and no `command-state-icon.spec.ts` exists. B3 now creates `execution-node.rail-chrome.spec.ts` (new), adds `message-bubble.component.css`, and adds the existing `message-bubble.component.spec.ts` to the write set; its jest runs the new spec plus all five existing execution-node specs plus the message-bubble spec. B5 creates `command-state-icon.spec.ts` (new) and includes it in eslint/jest. B1 also runs the existing `session-embed.component.spec.ts`. |
| 4 | Moderate: nobody owned `chrome="bare"` -> `"rail"` | B6 now sets `chrome="rail"` at `command-live-panel.component.ts:78` (embed provides the token), asserts it in the live-panel spec, and the duplicate B9 contract mention is gone. Stated the `retainRailTranscript` reason. |
| 5 | Moderate: "New" chip rule undefined | Rule: page-owned per-tab `seenKeys` set, first sighting seeds it and counts 0, reset only on Display activation for that tab; component input `seenKeys` and `isNew = !seenKeys.has(key)`. Added `railDisplayKeys`/`railDisplayCards` shared helpers, contract input, B8 test, D14. |
| 6 | Moderate: `CommandRailBinding` defined twice | Single home in `command-live-panel.component.ts`; page and rail-display import it type-only; removed the duplicate union from the page contract. D13. |
| 7 | Moderate: B9 display-dock details unspecified | Named the Electron gate (`if (this.isElectron) return;`, field at `page.ts:201`), stated the first-sighting baseline, and suppressed the `isUserDisplayOpen` `activeTab` flip while `railDockTabId()` is null. Added a test for each in B9. |
| 8 | Moderate: execution-node depth propagation incomplete | Stated scope: depth propagates only inside `execution-node`; the other four render sites start at 0 in rail mode and this is an accepted, documented limitation. Added a nested-agent-card rail test and rewrote the risk. |
| 9 | Minor | B9 jest now includes header/stats/state-icon/overlay specs; B4 states `command-center-projection.source.spec.ts` exists; B6 names `SubagentLaneComponent`/`AgentCardComponent`; B8 is declared independent of B4/B1-B3 and can run in parallel with B5-B7; B9 notes that a child `tab` binding needs a mounted embed keyed by `tabId`. |

No new batch was added: the overlay migration was avoided by retention, so the count stays at 9 (B1-B9).