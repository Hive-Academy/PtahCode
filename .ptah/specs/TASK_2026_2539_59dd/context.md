# TASK_2026_2539_59dd — Context

## Origin

Found during the investigation of TASK_2026_2537_175d (segmented plan-limit bar option). That task
adds a new view and must not change the dials, so these defects are tracked here instead.

## Defects in `InspectorLimitsDialsComponent`

File: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts`

1. **`aria-controls` points at an element that is not in the page.** The disclosure button sets
   `[attr.aria-controls]="panelIdOf(provider.id)"` (line 108). The detail panel is inside
   `@if (open)` (line 133). When the panel is closed, the element with that ID does not exist.
2. **Escape does not close the provider detail.** The component has no key handler for the
   disclosure or the panel. Enter and Space work only through the native buttons.
3. Related (noted in the PR #1865 review as non-blocking): the window and extra-meter buttons set
   `aria-expanded` (lines 53, 87) and call the same `toggle(provider.id)`, but they do not set
   `aria-controls`. One panel has more than one disclosure control.

Line numbers are from `main` at `52816ec6a2`.

## Suggested fix

- Keep the panel in the DOM with `[id]` and `[hidden]="!open"`, not `@if (open)`.
- Add Escape on the disclosure and in the open panel: close, then return the focus to the
  disclosure. Pattern: `libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.ts:94–100,134–139`.
- Decide whether the window buttons stay disclosure controls. If yes, give them `aria-controls`.
  If no, make them non-interactive and keep one disclosure control for each panel.
- Tests: `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts`
  renders the dials. The dials have no spec of their own.
- Visual check in Electron, both themes, plan-limits scenario only.

## Scope note

This change alters an existing view. The user asked that TASK_2026_2537_175d change nothing in
the dials, so this task needs its own approval.
