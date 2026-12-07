# Rail B6 — Live panel rebinding (tab / subagent / lane / none)

## Files

- MODIFIED `libs/frontend/command-center/src/lib/components/command-live-panel.component.ts`
- MODIFIED `libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts`

## Binding type (single home: `command-live-panel.component.ts`)

```ts
export interface CommandRailBindingTab { kind: 'tab'; nodeId: string; tabId: string }
export interface CommandRailBindingSubagent { kind: 'subagent'; nodeId: string; record: SubagentRecord }
export interface CommandRailBindingLane { kind: 'lane'; nodeId: string; agent: MonitoredAgent }
export interface CommandRailBindingNone {
  kind: 'none'; nodeId: string | null;
  reason: 'no-session' | 'not-started' | 'ended';
  summary: string | null;
  label?: string | null; // optional addition, see Deviations
}
export type CommandRailBinding = Tab | Subagent | Lane | None;
```

All fields are `readonly`. The kinds match B8's `RailBindingKind`.

## Inputs and outputs B9 must wire on `ptah-command-live-panel`

- `[binding]="railBinding()"` (required; replaces `[target]`)
- `[visible]`, `[focused]`, `[hasSession]`, `[reducedMotion]`, `[displayDock]`: unchanged
- `(showOrchestrator)` (new): `store.select(rootId)`, then move focus to the Live tab (spec §6)
- `(openLane)`, `(openSession)`: unchanged
- Pass `label: node.label` in `none` bindings for the "<label> has no conversation yet." sentence
- Delete the transitional `CommandLiveTarget` export, and switch `command-rail.testing.ts`
  `LivePanelStubComponent` to `binding = input.required<CommandRailBinding>()` and a
  `showOrchestrator` output. That file is in no batch's write set, so B9 should take it.

## Behaviour

- `tab`: `ptah-session-embed chrome="rail"`, readOnly, `retainRailTranscript=true`, with the
  same startGuard, stopHandler and cardActions. It is keyed by tab id.
- Invariant 2: a `linkedSignal` keeps the last bound tab's embed mounted. It is hidden
  (`[hidden]`, `contentVisible=false`, `focused=false`) while a subagent, lane or `none` is
  bound. It is dropped only on `none/no-session`.
- `subagent`: `ptah-subagent-lane` with flat presentation, `readOnly=true`,
  `showStats=false` and `sessionId=record.parentSessionId`. It is keyed by `nodeId`.
- `lane`: `div.lane-scroll` (flex column, `flex:1 1 auto`, `min-height:0`,
  `overflow-y:auto`, `overscroll-behavior:contain`) wraps a flat `ptah-agent-card` with
  `showStats=false`. It is keyed by `nodeId`.
- `none`: a Brief card ("Task", 3-line clamp with a Show more/Show less toggle that sets
  `aria-expanded`) and the reason sentence:
  - no-session: "Start a command to see live agent output."
  - ended: "No transcript in this window." followed by "This session is not open here."
  - not-started: "<label|This agent> has no conversation yet." followed by "It appears
    here when the agent sends its first message."

  A ghost "Show orchestrator" button appears for every reason except `no-session`.
- The status line (`data-testid=live-status`) is removed (spec §5). The panel has no live
  region.

## Checks (worktree root)

- `npx eslint <live-panel .ts and .spec.ts>`: exit 0
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts`:
  1 suite and 15 tests pass. The tab-change remount test logs a dev-mode NG0956 warning. That
  warning comes from the intended keyed remount (`@for (id of [x]; track id)`, the pattern the
  plan prescribes).
- Not run, by rule: Angular template typecheck (`typecheck-templates`). Until B9 lands, the
  page template still binds `[target]`, which this panel no longer declares, so a template
  compile fails in that window. The page spec uses `command-rail.testing.ts`'s stub, so it is
  unaffected.

## Deviations

1. A transitional `CommandLiveTarget` interface is still exported and marked `@deprecated`.
   It keeps `command-center-page.component.ts` and `command-rail.testing.ts` compiling under
   `tsc`. B9 deletes it.
2. `CommandRailBindingNone` gains an optional `label`. The contract carries no node label,
   but spec §3/§4 words the not-started sentence with the agent's name ("Explore has no
   conversation yet."). Without it, the panel falls back to "This agent". The change is
   additive and backward compatible.
3. The root embed is retained as "the last bound tab". There is no extra `rootTabId` input,
   because the contract has none. Root → worker → root keeps scroll, which is invariant 2.
   Root → child → worker → root remounts the root, the same as today's tab switch.
4. "Show more" appears when the brief is over 160 characters or more than 3 lines. It is a
   heuristic, not an overflow measurement, so it needs no observer.
