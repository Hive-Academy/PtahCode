# Context — TASK_2026_2565_7d85

## What this task is

Plan and design "live voice" for normal chat sessions in the Ptah Electron app. The product
owner approved the direction on 2026-12-20. **This task is plan and design only**; no product
code is written and no pull request is opened until the product owner releases implementation,
after the 2026-12-21 release.

## Documents

| File | Contents |
|---|---|
| [task-description.md](./task-description.md) | Scope, the 8 approved behaviours, 34 acceptance criteria + 3 regression criteria, constraints, the settled product decisions, dependencies |
| [mockups/voice-input.html](./mockups/voice-input.html) | Self-contained, offline mockup page the product owner decides the look from: the Command Center dock as reference, then off, listening, transcribing, speaking, muted, error and "second session takes over", each in both themes, with invented sample text |
| [design-spec.md](./design-spec.md) | The design: shared library and Nx boundaries, the voice owner and handover, the voice-first stage beside the Command Center dock, every state mocked in both themes, the narration channel and its hiding, dictation paths, failure/a11y/layout, privacy, the coalescing dependency, the test surface |
| [implementation-plan.md](./implementation-plan.md) | Seven PR-sized batches with tests, sequencing, risks, rollback |

## The four findings that shaped the design

1. **One shared library, chosen as a coupling trade-off.** `eslint.config.mjs:394-397` limits
   `type:ui` to `type:ui` + `type:util`. A finer three-library split (ui / data-access / feature)
   would still be legal; the review was right that boundaries do not *force* a single library.
   It is chosen anyway: the voice UI components and the engine share state types closely enough
   that splitting them would mean a util-only type library plus two extra build targets for no
   gain. Hence `libs/frontend/live-voice` (`@ptah-extension/live-voice`), tagged
   `["scope:webview","type:feature","platform:angular"]`. design-spec §1.1 records the trade.

2. **No runtime chat supports accepts a mid-session system prompt.** Verified for `claude-sdk`,
   `codex-app-server`, ACP `provider-session` and Ptah CLI (only `pi` can, per turn). Since the
   toggle is flipped on an already-running session, narration must travel on the **per-turn
   prompt text** — the pattern `withCommandCenterStatus`
   (`message-sender.service.ts:1151-1162`) and `acpInstructionsPrefix` already use.

3. **The composer already has a fold mechanism and 68 kB of specs.** Replacing the card with a
   parallel voice composer is how chat functions get lost. The design keeps one card and swaps its
   middle for a voice-first stage, keeping the toolbar intact, so no function can be lost by
   construction.

4. **`feat/voice-reply-coalescing` rewrites the exact files this task moves** and changes the
   speech-group invalidation primitive the handover depends on. Its **PR 1 merges first**; its
   owner is finishing it for the release. That branch was inspected read-only and not edited.

## Product decisions (2026-12-20) — nothing is open

1. **A reply with no spoken block** falls back to the spoken-text conversion of the written reply.
   The normal supported path, already implemented by `toSpokenText(text, 'reply')`.
2. **Dictation without spoken replies stays possible**, through an always-visible mute control for
   replies *inside the voice input*, remembered for the app run, which also suppresses the
   narration instruction.
3. **The per-turn token cost is a number**, not a question: 130 input tokens on a `full` turn, 33
   on every other turn, 22 once to stop, plus 40–80 output tokens per reply. ~100 tokens per turn
   across a typical session; zero while muted.

## Revision 3 — three product inputs

1. One extra row did not meet "very similar to the Command Center input". The card's middle is now
   a **voice-first stage**: centred orb as the main microphone control, caption line, status line,
   speech controls, live transcript — with the chat toolbar unchanged beneath it, which is still
   what guarantees no chat function is lost. design-spec §3.2 shows it beside the dock.
2. The two answers above are recorded as decisions in `task-description.md` §7.
3. The instruction is hidden with **PR #1953's** two-layer mechanism — the clean-text/backend-text
   split (`displayPrompt: request.prompt`, `session-handoff.service.ts:1072`) plus the
   `<system-reminder>` block with literal tags defused (`:1137-1168`) — covering the bubble,
   reload, titles, previews and queued messages. Narration stops with one explicit `stop` turn,
   because not-appending alone leaves the instruction in the model's earlier context.

## Revision 4 — the product owner's confirmations

All three were confirmed under the user's delegation on 2026-12-20, and are recorded in
`task-description.md` §7:

1. **Remove the dictate button and ship Mute.** With Mute on, the voice input does dictation only
   and sends no narration instruction; Mute is remembered for the app run. **Every help text or
   shortcut that named the old button is updated** — the sweep is closed and listed in design-spec
   §6.3 (one docs sentence and one test; the lane composers keep the component and its labels; no
   shortcut ever named it). AC-29 and batch B3 carry it.
2. **The token cost is acceptable** as stated in design-spec §5.3.
3. **Fall back to the written reply**, and show a one-line notice after three consecutive replies
   with no spoken block. **Voice is never disabled for a provider** (AC-13, design-spec §5.5).

The mockup page was built and published for the look decision. It is offline and self-contained,
renders both themes from the real `tailwind.config.js` tokens, and uses invented sample text only
(workspace `aurora-notes`, branch `feat/reminders`).

## Process notes

- Research was done by four read-only exploration passes over the existing voice stack, the
  composer, the ownership state and the provider/narration path; findings are cited inline in
  the documents as `file:line`.
- An independent document review was commissioned; its findings and their disposition are
  recorded in [document-review.md](./document-review.md).
