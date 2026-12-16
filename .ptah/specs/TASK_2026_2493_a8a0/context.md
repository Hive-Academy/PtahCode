# Context: Command Center orchestrator pane double scrollbar

## User report
Release 2.1.3 (Electron). In Command Center, the right rail's orchestrator (Live) pane shows
TWO scrollbars (nested or side by side) when it shows the orchestrator chat messages. The pane
must have exactly one scroll container for the message stream: header, voice dock, composer
stay fixed; only the message list scrolls.

## Coordination constraint
A sibling session edits Command Center VOICE files on branch `fix/cc-voice-status-narration`:
`command-center-voice.service.ts`, `command-voice-loop.ts`, and their specs. DO NOT edit those
files. If the fix needs them, stop and report back instead of editing.

## Investigation so far (static read, not yet confirmed in a running app)

Scroll-container chain for the rail's "live" (orchestrator) tab, outer to inner:

1. `libs/frontend/command-center/src/lib/components/command-center-page.component.html:247`
   `<div #railScroll class="rail-scroll" [class.live]="liveScroll()">` — the rail's single
   designed scroll owner.
2. `command-center-page.component.css:16` `.rail-scroll { ... min-height:0; overflow-y:auto; }`
   and `:18` `.rail-scroll.live { overflow-x:hidden; overflow-y:auto; }` — **overflow-y:auto
   stays active on `.rail-scroll` even in live mode**, intended only as a short-rail fallback
   per the comment at `:17` ("scrolls only when the 8rem transcript floor and the notices do
   not both fit (short rail)").
3. `command-center-page.component.css:25` `.rail-scroll.live > .live-panel { flex: 1 1 auto;
   min-block-size: 8rem; }` and `:26` `.rail-panel > ptah-command-live-panel ... { flex: 1 1
   auto; min-height: 0; }` — meant to let the live panel shrink to the available space (floor
   8rem) so the INNER transcript scroller is the one that activates, not this outer container.
4. `command-center-page.component.html:265-283` — `.rail-panel.live-panel` wraps
   `<ptah-command-live-panel>`.
5. `libs/frontend/command-center/src/lib/components/command-live-panel.component.ts:111-162` —
   host `flex h-full min-h-0 flex-col`; for a `'tab'` binding (the orchestrator's own root
   session — the common case) it renders, via `@for (key of retainedKeys(); ...)`:
   `<div class="live-embed relative min-h-0 flex-1"><ptah-session-embed class="block h-full
   min-h-0" chrome="rail" ... /></div>`. Note `retainedKeys()` can hold more than one key (the
   previous tab embed stays mounted-but-hidden per the class doc comment at `:103-109`), so two
   `<ptah-session-embed>` can coexist; only one is not `[hidden]`.
6. `libs/frontend/chat/src/lib/components/templates/session-embed.component.ts:43-54` — host
   `block h-full min-h-0`; renders `ChatViewComponent` via `NgComponentOutlet`, chrome passed
   through `SESSION_EMBED_CHROME`.
7. `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts` /
   `chat-view.component.html:1-80` — host `:host { display:block; height:100%; }`
   (`chat-view.component.css:1-5`); template: `.cs-shell flex h-full w-full` →
   `.flex-1 flex flex-col min-w-0 min-h-0` → `ptah-chat-session-layout` → `[sessionTranscript]`
   div `flex-1 flex flex-col min-h-0` → `ptah-chat-transcript`.
8. `libs/frontend/chat/src/lib/components/templates/chat-session-layout.component.ts:6` — host
   `flex flex-1 flex-col min-h-0 min-w-0 relative`.
9. `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts:262-268`
   — host `class: 'ptah-motion-panel flex-1 flex flex-col min-h-0 relative'`.
10. `chat-transcript.component.html:1-19` and `chat-transcript.component.css:109-117` — the
    actual designed single scroll owner: `<div class="flex-1 chat-scroll-container"
    #messageContainer data-testid="chat-transcript-scroller">` with `.chat-scroll-container {
    overflow-anchor:auto; flex:1 1 0%; min-height:0; overflow-y:auto; overflow-x:hidden;
    scrollbar-gutter: stable both-edges; }`.

Every link in this chain already carries `min-h-0`/`min-height:0` and participates correctly in
a flex column, and `command-center-page.component.spec.ts:886-936` asserts this exact CSS text
and DOM shape already (test passes against current code). So the regression is NOT visible by
reading the CSS text alone — it must be confirmed empirically (computed styles / actual overflow
in a running Electron window), most likely one of:
- The `.rail-scroll.live` `overflow-y:auto` at `command-center-page.component.css:18` firing
  during NORMAL (non-short-rail) use, not just the intended short-rail fallback — i.e. the
  8rem-floor shrink in step 3 is not actually taking effect at runtime (e.g. a dynamic inline
  style, a ResizeObserver-driven height, or the `.stats-band` absolutely-positioned overlay at
  `:33` stealing height from `.stage`, unrelated to rail — rule out) so `.live-panel`'s natural
  content height keeps exceeding the rail's available height even when the rail is tall.
- `retainedKeys()` (command-live-panel.component.ts) keeping a second `.live-embed` mounted
  un-hidden at the same time as the active one under some binding transition, double-rendering
  flex-1 siblings.
- Something specific to `chrome="rail"` density not fully constraining `ChatViewComponent`'s
  height the same way `chrome="full"` does in the ordinary chat page (the ordinary page is the
  regression-check baseline — it must keep working).

## CONFIRMED root cause (Electron repro, 2026-12-15)

Repro: `apps/ptah-electron-e2e/src/design-preview/command-center-rail-scroll.shot.ts` (40
user/assistant turns streamed into the orchestrator tab, 1600x1062 window). Measured before the
fix (`screenshots/before-scrollers.json`), two active vertical scrollers in the rail:

1. `div.rail-scroll.live` — `overflowY:auto`, scrollHeight 5184 > clientHeight 683
   (`command-center-page.component.css:18`).
2. `div.chat-scroll-container` — `overflowY:auto`, scrollHeight 5196 > clientHeight 651
   (`chat-transcript.component.css:109-117`, the designed owner).

Every level between them was correctly bounded (client 659) — the flex/min-h-0 chain is fine.
But every ancestor's *scrollHeight* was 5172: transcript content leaked past the inner scroller.
The leak is a positioned descendant whose containing block lies OUTSIDE the scroller:
`span.sr-only` (Tailwind `position:absolute`) inside the last `article.cs-turn`, with
`offsetParent = ptah-chat-transcript` (host is `relative`, `chat-transcript.component.ts:262-268`)
at top≈5465px. `.chat-scroll-container` is not positioned, so it is not the containing block
and does not clip that span (CSS overflow clips only descendants whose containing block is the
scroller or inside it). The span's static position — the bottom of the full transcript — becomes
scrollable overflow of every ancestor up to the first scroller that is not the transcript:
`.rail-scroll.live`, which shows the second scrollbar. The ordinary chat page has no outer
scroller in that chain, so the same leak is invisible there.

## Fix
- `chat-transcript.component.css` `.chat-scroll-container`: `position: relative`, so the scroller
  is the containing block of every positioned descendant and clips it (the real fix; also stops
  the invisible overflow on the ordinary chat page).
- `command-center-page.component.css` `.rail-scroll.live`: `overflow: hidden` — while a bound
  view fills the Live region it owns the only scroller (transcript, subagent lane body, lane
  body each scroll themselves; `none` binding drops `.live` and keeps the panel scroller). The
  8rem floor + 45% notices always fit the minimum rail (grid row ≥600px; narrow 28rem), so the
  old short-rail fallback could not fire and only surfaced leaks as a second scrollbar.

Do not edit `command-center-voice.service.ts`, `command-voice-loop.ts`, or their specs
(owned by the sibling session on `fix/cc-voice-status-narration`).
