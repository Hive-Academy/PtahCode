# Code Logic Review — `TASK_2026_2493_a8a0`

## Summary

| Metric              | Value     |
| ------------------- | --------- |
| Overall score       | 8/10      |
| Assessment          | APPROVED  |
| Blocking issues     | 0         |
| Serious issues      | 0         |
| Moderate issues     | 2         |
| Failure modes found | 0 new (1 pre-existing, now closed) |

## Five logic questions

### 1. How does this fail silently?

Before the fix, the double scrollbar itself was a silent failure in the sense that nothing
threw — the layout math (`min-height:0` chain, 8rem floor, 45% notices cap) all computed
correctly, yet a `position:absolute` descendant with no local positioned ancestor (e.g. a bare
`sr-only` span from `agent-action-notice-chip.component.ts:92-93` or `lane-event-row.component.html:52,141`
rendered inside a message bubble) resolved its containing block all the way up to
`ptah-chat-transcript`'s host (`chat-transcript.component.ts:268`, already `relative`), escaping
`.chat-scroll-container`'s clip and inflating every ancestor's `scrollHeight`
(`.ptah/specs/TASK_2026_2493_a8a0/screenshots/before-scrollers.json`: `escapers` lists exactly
this span, `top≈5465`, `h=1`). No test caught it because every unit spec that pinned the CSS
text and DOM shape of this chain still passed — the bug was only visible as *measured* overflow
in a real layout engine, which is exactly what the Electron shot script added here checks
empirically before/after.

With the fix in place, I did not find a new silent-failure path. The one place I'd flag as a
latent one (not introduced by this change, not blocking) is `command-live-panel.component.ts`'s
`'none'` case (`:200-248`): it deliberately does **not** get the `.live` class
(`command-center-page.component.ts:393-395`, `railBinding().kind !== 'none'`), so it keeps using
the base `.rail-scroll` fallback scroller instead of relying on `.chat-scroll-container`-style
self-scrolling. That's correct given this diff; see "What is missing" below for the one gap it
leaves.

### 2. What user action produces unexpected behaviour?

None found. Switching rail tabs (Live/Work/Stats/Display), switching the Live binding between
`tab`/`subagent`/`lane`/`none`, resizing the rail, and narrowing the window below 720px
(`command-center-page.component.css:41`, fixed `block-size: 28rem` on `.rail-scroll.live`) all
keep exactly one active scroller per the Electron measurement
(`.ptah/specs/TASK_2026_2493_a8a0/screenshots/after-scrollers.json`).

### 3. What input data produces a wrong answer?

I looked specifically for a `CommandRailBinding` kind whose rendered content lacks its own
internal scroller, which would make `overflow:hidden` on `.rail-scroll.live` silently clip real
content instead of showing (or scrolling) it:

- `'tab'` → `ptah-session-embed` → ... → `.chat-scroll-container` (`overflow-y:auto`, now fixed). OK.
- `'subagent'` → `ptah-subagent-lane` (`subagent-lane.component.ts:65` host `flex min-h-0
  flex-col`, consumer adds `flex-1` at `command-live-panel.component.ts:163`) → its own
  `#laneBody` div, `relative min-h-0 flex-1 overflow-y-auto` (`subagent-lane.component.ts:121-124`).
  OK, self-scrolling.
- `'lane'` → wrapped in `.lane-scroll` (`command-live-panel.component.ts` styles: `flex-direction:
  column; flex:1 1 auto; min-height:0; overflow-y:auto`). OK, self-scrolling.
- `'none'` → its own `div.overflow-y-auto` (`command-live-panel.component.ts:200-201`), and does
  not even carry the `.live` class per `liveScroll()` (`command-center-page.component.ts:393-395`),
  so it still gets the pre-existing `.rail-scroll` fallback scroller, unaffected by this diff.

So every reachable binding kind has a real, independently-scrolling owner; `overflow:hidden` on
`.rail-scroll.live` cannot orphan content for any of the four kinds as currently implemented.

I also re-derived the arithmetic the task's own `context.md` relies on
(`command-center-page.component.css:1-2,17-18,25,41`): the grid row that hosts `.rail` is
`minmax(600px, 1fr)` for *one* of the two rows `.rail` spans (`grid-template-areas: 'stage rail'
'dock rail'`), so the rail's real floor is `600px + row-gap(10px) + dock-row-auto-height`, which
is *more* generous than the "≥600px" the context doc states — not a bug, just a note that the
real margin is larger than documented. Inside that, `.rail-header` (7.5rem) + `.rail-tabs`
(2.5rem) leave `.rail-scroll` ≥ ~430px even at the stated floor; `.rail-notices` is hard-capped at
`max-block-size:45%` with its own `overflow-y:auto` (so it cannot exceed that regardless of
content); `.live-panel`'s `min-block-size:8rem` (128px) plus that 45% cap never exceeds the
available height in either the grid layout or the narrow `28rem` (448px) override
(`:41`). The Electron measurement confirms this empirically (`after-scrollers.json`:
`.rail-scroll.live` `scroll=683` `client=683`, i.e. no overflow at all with 40 seeded turns).

### 4. What happens when a dependency fails?

Not exercised by this change — no new RPC, IPC, or async boundary was touched. `position:
relative` and `overflow: hidden` are pure layout changes with no runtime failure mode of their
own (they cannot throw, cannot reject a promise, cannot leave a dangling subscription).

### 5. What is missing that the requirements never mentioned?

- No automated (CI-gated) test exercises real layout for this fix. The two new/updated unit
  specs (`chat-transcript.scroll-containment.spec.ts`, `command-center-page.component.spec.ts:913-915`)
  pin CSS *text*, not rendered geometry — jsdom cannot lay out flexbox or resolve containing
  blocks, so neither spec would catch a regression that kept the CSS text identical but changed
  the DOM structure in a way that broke it (e.g. a future binding kind added to
  `CommandRailBinding` without its own scroller, or `.rail-notices`'s cap changed from 45% to
  60%). The only thing that actually proves the fix is the opt-in Electron shot script
  (`command-center-rail-scroll.shot.ts`), which is not part of the default `verify`/CI target set
  per this repo's own convention (`apps/ptah-electron-e2e/src/design-preview/*.shot.ts` is manual,
  "full e2e suite still needs the user's request"). This is an acceptable, honestly-disclosed
  trade-off (the new spec's own docstring says so explicitly), not a defect, but it is a real gap
  in regression protection — see Moderate issues.
- The task's coordination constraint ("do not edit voice files") is respected — neither
  `command-center-voice.service.ts` nor `command-voice-loop.ts` appears in the diff.

## Failure modes

I did not find a failure mode that this diff introduces. The one failure mode the diff *fixes*
(documented for completeness, not as an open issue):

### Positioned descendant escapes the transcript scroller's clip

- Trigger: any `position:absolute` element inside a message bubble (or any `.chat-scroll-content`
  descendant) with no closer positioned ancestor of its own — concretely, Tailwind's `sr-only`
  utility, used unwrapped in several molecules (`agent-action-notice-chip.component.ts:92-93`,
  `lane-event-row.component.html:52,141`, `workflow-badge.component.ts:30,40`, etc.).
- Symptom: a second scrollbar appears on any ancestor between the transcript and the first real
  scroller above it — in the Command Center rail, that ancestor is `.rail-scroll.live`.
- Evidence: `.ptah/specs/TASK_2026_2493_a8a0/screenshots/before-scrollers.json` (`escapers`
  array, `railScrollers` length 2).
- Former handling: none — `.chat-scroll-container` had no `position` declared, so it was not the
  containing block for such descendants and did not clip them.
- Fix applied: `position: relative` on `.chat-scroll-container`
  (`chat-transcript.component.css:113-114`), making it the containing block; verified fixed by
  the same measurement script (`after-scrollers.json`: `escapers: []`, one scroller).

## Blocking issues

None.

## Serious issues

None.

## Moderate and minor issues

- Moderate — No CI-gated layout test protects this fix going forward. The jsdom specs pin CSS
  text only; the one check that actually renders and measures (`command-center-rail-scroll.shot.ts`)
  is opt-in and not run automatically. A future edit that changes `.rail-notices`'s cap, the
  header heights, or adds a new `CommandRailBinding` kind without giving it its own
  `overflow-y:auto` scroller would reintroduce silent clipping and nothing in the default
  `npm run verify` / CI pipeline would catch it. Recommendation (non-blocking): consider wiring
  the shot script's "after" assertions (`owners.length === 1`, `escapers === []`) into a
  lightweight CI-run Playwright job, or at minimum note the manual-rerun obligation in the PR
  description so a future reviewer knows to re-run it when touching this chain.
- Minor — `context.md`'s stated rail floor ("grid row ≥600px") undersells the actual minimum
  (`.rail`'s grid area spans both grid rows, so the true floor is `600px + row-gap + dock row
  height`); this makes the documented margin look tighter than it is. Not a code defect, just a
  doc-accuracy nit in the task record, not in source comments.
- Minor — `chat-transcript.component.css:109-112`'s new comment is accurate and specific (good);
  `command-center-page.component.css:17` ("The 8rem floor plus the 45% notices fit the smallest
  rail") is a correctness claim with no inline justification of the arithmetic — a reader can't
  verify it from the comment alone and has to redo the grid/flex math by hand (as I did here).
  Consider pointing the comment at `context.md`'s math or the shot script's measured numbers.

## Data flow

1. Rail renders `.rail-scroll` with `.live` class iff `activeTab()==='live' && binding.kind !==
   'none'` (`command-center-page.component.ts:393-395`). OK — correctly excludes the one binding
   kind that still needs the generic fallback scroller.
2. `.rail-scroll.live` is now `overflow:hidden` (`command-center-page.component.css:18`) instead
   of `overflow-y:auto`. OK given every live-rendered binding kind below it owns a real scroller
   (verified for all four kinds above).
3. `.rail-notices` (siblings of `.live-panel`) stay independently capped at 45% with their own
   scroller (`:21`), unaffected by this diff. OK.
4. `.live-panel` → `ptah-command-live-panel` → (per binding kind) → the kind's own scroller. OK,
   traced each branch above; each one preserves `min-height:0` down the chain.
5. Inside the `'tab'` branch, `ptah-chat-transcript` → `.chat-scroll-container` is now
   `position:relative` (`chat-transcript.component.css:114`). This makes it the containing block
   for previously-escaping `position:absolute` descendants (the `sr-only` spans). OK — confirmed
   it does not change the containing block for the two legitimate `position:absolute` overlays in
   this same component (`chat-transcript.component.html:194-201,209-216`), because both are
   **siblings** of `.chat-scroll-container`, not descendants of it — they still resolve against
   `:host`, which was already `relative` before this change.
6. `.chat-scroll-container` has no explicit `z-index`, so `position:relative` does not create a
   new stacking context (CSS requires `z-index` other than `auto` for a `relative` box to become a
   stacking context root) — so paint order of descendants (e.g. `lane-usage-flash`'s own local
   `absolute inset-0`, which is already wrapped in its own `relative` span at
   `cli-lane-usage-summary.component.ts:84-85`) and of the sibling overlays is unaffected. OK.
7. Scroll-to-bottom / anchoring logic (`chat-transcript.component.ts:1311-1384`) reads
   `scrollTop`/`scrollHeight`/`clientHeight` on the scroller element itself — these are intrinsic
   scroll-box metrics, not affected by the element's own `position` value (no offsets were added).
   `transcript-motion.directive.ts:79,86` uses `getBoundingClientRect()`, which is viewport-relative
   and also unaffected by an ancestor's/own `position:relative` with no explicit inset. OK — no
   regression risk for auto-scroll, scroll restore, or scroll anchoring.

## Requirements fulfilment

| Requirement | Status | Gap |
| ----------- | ------ | --- |
| Exactly one scroll container for the Live pane's message stream | COMPLETE | Verified statically (containing-block analysis, all 4 binding kinds) and empirically (`after-scrollers.json`: 1 scroller, 0 escapers) |
| Header, voice dock, composer stay fixed | COMPLETE | Unchanged by this diff; `.rail-header`/`.rail-tabs` stay `flex:none` outside `.rail-scroll` |
| No regression on the ordinary (non-rail) chat page | COMPLETE | `chatPageScrollers` identical before/after in the measurement JSON (one scroller, same scrollHeight/clientHeight) |
| Do not edit voice files owned by the sibling session | COMPLETE | Not present in the diff |

Implicit requirements not addressed: a CI-enforced (vs. manual opt-in) regression guard for the
rendered-layout behaviour — see Moderate issues.

## Edge cases

| Case | Handled | How | Concern |
| ---- | ------- | --- | ------- |
| Both write-failure and pending-input notices showing at once (max notice height) | YES | `.rail-notices` capped at 45% with its own scroller | None — verified by arithmetic |
| Narrow layout (`@container max-width:720px`), fixed 28rem rail height | YES | Same 8rem/45% budget re-verified against 448px | None |
| `'none'` binding with an expanded ("Show more") long brief | YES | Single flex item with default `flex-shrink:1` and automatic min-height 0 (overflow non-visible) shrinks to the host's `h-full`; div's own `overflow-y-auto` takes the rest | None, but untested by any spec — flagged under CI-gate gap above |
| `'subagent'`/`'lane'` binding with very long transcript/output | YES | Each has its own `min-h-0 flex-1 overflow-y-auto` region (`subagent-lane.component.ts:121-124`, `.lane-scroll`) | None |
| Retained hidden tab embed (`retainedKeys()` can hold >1 key) while a worker/empty state is bound | YES | `[hidden]` collapses to `display:none` (no custom CSS override found), so it does not consume layout space or create a second visible scroller | None |
| Ordinary chat page reusing `.chat-scroll-container` | YES | `position:relative` has no visual effect without an offset; verified both statically and via the shot script's `chatPageScrollers` baseline | None |
| `sr-only` and similar unwrapped `position:absolute` descendants elsewhere in the transcript (not just the one caught in the repro) | YES | `.chat-scroll-container` is now the containing block for *all* such unwrapped descendants under it, not just the one in the repro | None — the fix is structural, not a one-off patch for the specific span measured |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the only regression protection that actually exercises rendered layout
  (`command-center-rail-scroll.shot.ts`) is a manual, opt-in script; nothing in the default
  verify/CI path would catch a future reintroduction of this exact class of bug.
- What a robust implementation would add: a CI-run (or at least `serve`/visual-review-gated)
  assertion that `.rail-scroll.live` never becomes an active scroller and that
  `.chat-scroll-container` has zero "escaper" descendants, so the next change to this chain gets
  caught automatically rather than depending on someone remembering to rerun the shot script.
