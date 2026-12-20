# Context — TASK_2026_2565_7d85

## What this task is

Plan and design "live voice" for normal chat sessions in the Ptah Electron app. The product
owner approved the direction on 2026-12-20. **This task is plan and design only**; no product
code is written and no pull request is opened until the product owner releases implementation,
after the 2026-12-21 release.

## Documents

| File | Contents |
|---|---|
| [task-description.md](./task-description.md) | Scope, the 8 approved behaviours, 27 acceptance criteria + 3 regression criteria, constraints, dependencies, open questions |
| [design-spec.md](./design-spec.md) | The design: shared library and Nx boundaries, the voice owner and handover, the voice bar, 8 states mocked in both themes, the narration channel, dictation paths, failure/a11y/layout, privacy, the coalescing dependency, the test surface |
| [implementation-plan.md](./implementation-plan.md) | Seven PR-sized batches with tests, sequencing, risks, rollback |

## The four findings that shaped the design

1. **Nx boundaries force one library, not two.** `eslint.config.mjs:394-397` limits `type:ui` to
   `type:ui` + `type:util`, and `type:core` cannot be reached from `type:ui`. Since the voice UI
   components consume the engine's state types and the engine needs `@ptah-extension/core`, only
   a single `type:feature` library satisfies every edge. Hence `libs/frontend/voice`
   (`@ptah-extension/voice`), tagged `["scope:webview","type:feature","platform:angular"]`.

2. **No runtime chat supports accepts a mid-session system prompt.** Verified for `claude-sdk`,
   `codex-app-server`, ACP `provider-session` and Ptah CLI (only `pi` can, per turn). Since the
   toggle is flipped on an already-running session, narration must travel on the **per-turn
   prompt text** — the pattern `withCommandCenterStatus`
   (`message-sender.service.ts:1151-1162`) and `acpInstructionsPrefix` already use.

3. **The composer already has a fold mechanism and 68 kB of specs.** Replacing the card with a
   parallel voice composer is how chat functions get lost. The design adds one row to the same
   card instead, so no function can be lost by construction.

4. **`feat/voice-reply-coalescing` rewrites the exact files this task moves** and changes the
   speech-group invalidation primitive the handover depends on. It must merge to `main` first.
   That branch was inspected read-only and not edited.

## Open questions for the product owner

1. Removing the dictate button removes today's only text-only dictation path in main chat.
   Assumed answer: ship Mute, remembered for the app run, as the "dictate, don't speak" mode.
2. Confirm the per-turn narration token cost (two-phase: ~130 tokens, then ~15).
3. Confirm the fallback for a model that ignores the spoken-block instruction (read the written
   reply, show a notice) rather than disabling voice for it.

## Process notes

- Research was done by four read-only exploration passes over the existing voice stack, the
  composer, the ownership state and the provider/narration path; findings are cited inline in
  the documents as `file:line`.
- An independent document review was commissioned; its findings and their disposition are
  recorded in [document-review.md](./document-review.md).
