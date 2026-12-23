# Status — TASK_2026_2565_7d85

**Update of 2026-12-22:** batches B1a to B7 are implemented and reviewed in pull request #1979. The
"As built" notes in `design-spec.md` record each difference from the design. The text below is the
status of the design phase.

Written on 2026-12-21 because the report to the parent session was refused with
`unattributed-caller`. CLAUDE.md requires the same text here.

Plan and design are complete. Nothing is pushed and no pull request exists.

- Worktree: `.claude-worktrees/feat-chat-live-voice-c88028dde3fb`
- Branch: `feat/chat-live-voice`
- Local commits: `4c7734863b`, `f7b9f8df20`, `fc5868dce5`

## Deliverables

| File | Contents |
|---|---|
| `task-description.md` | 34 acceptance criteria and 3 regression criteria |
| `design-spec.md` | Shared library, voice owner and handover, the voice-first stage, each state in both themes, the narration channel and how it stays hidden, dictation paths, failures, accessibility, layout, privacy, the coalescing dependency, the test surface |
| `implementation-plan.md` | 8 batches (B1a, B1b, B2 to B7), tests, sequencing, risks, rollback |
| `document-review.md` | An independent review, 28 findings, each with its disposition |
| `mockups/voice-input.html` | Published as artifact `95889f5e-7b3b-451d-aa8a-ac7ee3c41290` |

## The design

When live voice is on, the composer card itself changes. The textarea position becomes a voice
stage: a caption line while Ptah speaks, one centred orb as the main microphone control, one
status line, and the Pause, Skip and Mute group. The transcript is below it as an editable draft.
The chat toolbar below that does not change, so no chat function is lost. When live voice is off,
the card is the composer of today without the dictate button.

## Work in the last batch

1. Published the mockup page and verified each state in both themes.
2. Closed the help-text sweep for the removed dictate button (design-spec §6.3, AC-29, batch B3).
   The sweep set is small: one sentence in
   `apps/ptah-docs/src/content/docs/settings/search-and-voice.md:19`, and one test in
   `chat-input.streaming-fold.spec.ts:573`. The labels of `composer-voice-button.component.ts`
   stay, because the lane composers still use that component. No shortcut, menu accelerator or
   command-palette entry named the button.
3. Recorded the three confirmations in `task-description.md` §7, and added the three-replies
   notice to AC-13.
4. Corrected two stale statements in `context.md`: the library is `@ptah-extension/live-voice`,
   and one library is a coupling trade-off, not an Nx constraint.

## Checks

No build and no wide test ran, as instructed. Documents only: all section references resolve,
code fences are balanced, and no private data is present.

## Blocker for implementation

`feat/voice-reply-coalescing` (TASK_2026_2553_03d0) PR 1 must merge first. That branch was read
only and was not edited. The task carrier is `status: blocked` with
`dependsOn: ["TASK_2026_2553_03d0"]`.

Nothing is open for the product owner. This session is idle.
