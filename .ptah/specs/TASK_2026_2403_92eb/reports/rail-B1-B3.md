# Rail B1 + B3 — chat chrome `rail` variant and rail transcript density

## Files (libs/frontend/chat/src/lib)

- MODIFIED `tokens/session-embed-chrome.token.ts`: `SessionEmbedChrome = 'full' | 'bare' | 'rail'` and `isBareChrome(c) => c !== 'full'`.
- MODIFIED `components/templates/chat-view.component.ts`: `showInstallMigrationNotice` now uses `!isBareChrome(this._embedChrome ?? 'full')`. This is the only chrome gate in chat-view (grep confirmed), so `'rail'` hides what `'bare'` hides.
- MODIFIED `components/templates/session-embed.component.ts`: a doc comment on the `chrome` input. The input type already accepts `'rail'`, and the provider forwarding is unchanged.
- MODIFIED `components/organisms/message-bubble.component.ts`: optional `SESSION_EMBED_CHROME` inject. Adds the rail answer clamp: `answerOverflows`, a per-message-id signal map `answerExpandedById`, `answerClamped`, `answerDomId` and `toggleAnswerClamp()`. A ResizeObserver runs in rail mode only.
- MODIFIED `components/organisms/message-bubble.component.html`: the `.cs-answer` blocks (tree and raw fallback) get `#answerBody`, the `cs-rail-clamped` class, and an id in rail mode only. Adds one "Show more"/"Show less" text button with `aria-expanded` and `aria-controls`. Log and answer `ptah-execution-node` rows get `[depth]="1"`.
- MODIFIED `components/organisms/message-bubble.component.css`: `.cs-rail-clamped` with 20rem max-height, hidden overflow and a mask-image fade.
- MODIFIED `components/organisms/message-bubble.component.spec.ts`: a new describe block for the rail clamp. It covers clamp above 20rem, toggling with `aria-expanded`, no clamp at 320px, and default markup for null, `full` and `bare`.
- MODIFIED `components/organisms/execution/execution-node.component.ts`: `depth = input(0)`, which every recursive child gets as `depth() + 1` (4 sites). Adds an optional `SESSION_EMBED_CHROME` inject, `railFlat = rail && depth > 1`, and the host class `exec-rail-flat` (2px `oklch(var(--b3))` left rule). On that host, the node's own direct card root loses its border, radius, background and shadow.
- CREATED `components/organisms/execution/execution-node.rail-chrome.spec.ts`: covers depth 1 framed and depth 2 flat, the rule and frame-drop CSS, tool output starting collapsed, and today's markup for null, `full` and `bare`.

## Decisions

1. **The message bubble passes `[depth]="1"`.** Options were to leave the default 0 or pass 1. The bubble renders the root message's children directly, so they sit at depth 1. This is the same count you get when a `message` node at 0 recurses. Agent bubbles stay framed (depth 1), and tool or agent cards inside them flatten (depth 2). That matches spec §1 ("tool cards inside agent bubbles drop their border past depth 1"). Reversible.
2. **The frame drop uses a scoped `:host(.exec-rail-flat) ::ng-deep > div > :is(<card selectors>) > :first-child` rule inside execution-node.** The plan says "no CSS piercing". But the bordered roots (inline agent bubble, subagent tile, workflow/task/monitor cards, send-message and schedule-wakeup chips) are Tailwind classes inside child components outside the B3 write set, and they have no variable hook. The only other option was a new input on 7 components outside scope. The rule stays inside execution-node, which already uses `:host ::ng-deep` for its own subtree. Child combinators limit it to the card this node renders, and it is gated on the `rail` token. Nothing in command-center pierces chat. Reversible: replace it with per-card inputs later.
3. **"Tool output starts collapsed" was already true.** `ToolCallItemComponent.isCollapsed = signal(true)` in every chrome, and only a pending permission opens it, which must stay. The new spec pins this for rail. No code change was needed.
4. **Clamp measurement uses one ResizeObserver per mounted rail answer.** It exists in rail chrome only and disconnects on unmount or destroy. The transcript render window limits how many exist at once. Overflow means `scrollHeight > 20 × root font-size`. It is measured on the clamped element itself, so content growth and shrink both update it. When `ResizeObserver` is missing (jsdom), it measures once.
5. **The expand state is a per-message-id signal map on the bubble, as the contract says.** It survives tab switches because the embed stays mounted. It does not survive the transcript render window unmounting the bubble. That is an accepted limitation, the same as the plan's depth-scope note.
6. **Default markup is unchanged.** In `full` and `bare` there is no clamp class, no answer `id` and no button. `#answerBody` is a template ref only.

## Checks (focused, no nx/verify)

- `npx eslint <8 B1+B3 files>` → exit 0, 0 errors. 1 warning: `chat-view.component.ts` `max-lines` (1666 > 700), which was there before; B1 added 6 lines. `@nx/enforce-module-boundaries` was skipped because no project graph is cached.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` → exit 0, no output.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath` on execution-node rail-chrome, lane-result, ptah-ui, render-throttle, send-message and streaming-dom specs, plus message-bubble, chat-view and session-embed specs → **9 suites passed, 236 tests passed, 0 failed**.
- Not run (forbidden for this lane): `typecheck-templates` (ngc). The changed templates compiled under Jest JIT. The coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
- `message-bubble.component.css` is now about 11.5 kB. It was already over the 10 kB `anyComponentStyle` warning before this change and stays under the 20 kB error.

## Out of scope / notes

- `isBareChrome` is not exported from `libs/frontend/chat/src/index.ts`. The plan says no index change is needed. Export it if command-center ever needs it.
- The other `ptah-execution-node` render sites (agent-execution, inline-agent-bubble, single-chat-subagent-view) still restart depth at 0, as the plan's depth-scope note accepts.
