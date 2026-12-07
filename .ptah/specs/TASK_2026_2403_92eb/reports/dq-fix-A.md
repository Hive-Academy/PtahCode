# DQ-01 fix (A): compact Live empty state in the rail

## Files

- MODIFIED `libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.component.ts`.
  The shell injects `SESSION_EMBED_CHROME` (optional, the same way `message-bubble.component.ts` checks
  `=== 'rail'`). With `'rail'` chrome it renders a 20 px lucide `Radio` icon (aria-hidden) and
  `<ptah-state-panel state="empty" body="Start a command to see live agent output.">` in a centered
  `px-3 py-6 gap-3` block (12 px inline and 24 px block padding, per the B3 `rail-panel` contract).
  `'full'`, `'bare'` and no token keep the existing `@defer` hero unchanged.
- MODIFIED `libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.component.spec.ts`.
  This adds a "session embed chrome" block with a rail spec and a full/bare spec (`it.each`).
  - Rail: one empty state panel with the exact sentence and an aria-hidden icon; no defer block, no
    hero view, no `h1`, no "Orchestrator ready" or "Spend 7d", and vitals `bind` is never called.
  - Full and bare: no state panel; the deferred hero renders "Orchestrator ready" and 4 launchers,
    and calls `bind` once.

`chat-empty-state-screen.component.ts` is not changed.

## Shared components used

- `PtahStatePanelComponent` (`ptah-state-panel`) from `@ptah-extension/ui`. Its API is read from
  `libs/frontend/ui/src/lib/foundation/state-panel.component.ts`: `state` (required),
  `title`, `body`, `actionLabel`, `(action)`.
- `LucideAngularModule` + `Radio` from `lucide-angular`.
- `SESSION_EMBED_CHROME` from `libs/frontend/chat/src/lib/tokens/session-embed-chrome.token.ts`.

## Decisions

- **Branch location.** I put the branch in the eager shell, not inside the screen component.
  - Options considered: branch inside `ChatEmptyStateViewComponent`, or branch in the shell.
  - Evidence: the screen provides `ChatVitalsStore` and calls `vitals.bind(...)` in its
    constructor. Branching there would still load the deferred vitals chunk in the rail and fetch
    Plan and Spend data that the rail never shows. Branching in the shell skips both. It also keeps
    `chat-empty-state.lazy-boundary.spec.ts` intact: the `@defer (on immediate) { <ptah-chat-empty-state-view`
    regex still matches, and `ChatEmptyStateViewComponent` still appears exactly twice.
  - Reversible: yes.
- **Equality check instead of `isBareChrome`.** I used `=== 'rail'`. `isBareChrome` is also true
  for `'bare'`, and the brief says to leave `'bare'` unchanged.
- **No launchers in the rail.** I dropped them. The prototype shows one sentence, and DQ-01 says
  to keep them "only if kept".

## Deviations from the prototype

`ptah-state-panel` cannot fully match the prototype:

- It has no icon input, and it does not project content in its empty branch. The icon therefore
  sits above the panel and is not inside it.
- It renders the body at `text-xs` (12 px) inside a `surface-1` card with `py-10`. The prototype and
  rail-design-spec §1 call for a 14 px body sentence with no card.

Fixing either one requires a change in `libs/frontend/ui`, which is outside this scope (see below).

## Checks (focused, all exit 0)

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath
  .../chat-empty-state.component.spec.ts .../chat-empty-state.lazy-boundary.spec.ts`
  Result: 2 suites passed, 11 tests passed.
- `npx eslint` on both changed files: clean.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: no errors.
- Not run (forbidden for this lane): `typecheck-templates`, nx, and the rendered Electron screenshot.
  The template was compiled by jest-preset-angular (JIT) only. A visual re-check in Electron is
  still needed.

## Out-of-scope observations

- **`libs/frontend/ui` state-panel.** B3 asks for a 20 px icon inside the panel, a 14 px body, and
  a lighter block with 24 px padding. That needs an optional `icon` input (or an `[stateIcon]`
  projection slot) and a `size="compact"` or body-role variant. Doing this once would also serve
  DQ-02's Work, Stats and Display empty states.
- **Command Center tabs.** Once the ui panel gains an icon slot, the Work, Stats and Display tabs
  in `libs/frontend/command-center` should use the same pattern.
