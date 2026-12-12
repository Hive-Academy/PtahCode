# Lane 1 voice review fixes

## Decisions

- **1 — Microphone privacy.** The store's captureOpen signal follows the loop's capture assignment and release. The service publishes that signal as micOpen. Tap and push-to-talk tests hold transcription pending during sending, confirm the indicator stays on, then confirm it turns off when capture stops.
- **2 — Pending push-to-talk.** Page destruction cancels a held draft. Otherwise releasePtt invalidates pending startup while preserving the draft. The regression destroys the fixture before startup resolves and verifies capture never starts.
- **4 — Toast lifetime.** pageEntered clears stale toasts only when inactive. The regression covers both retained active feedback and cleared inactive feedback.
- **5 — Session mute.** The shared exit path clears playback before toggling mute off if needed. This keeps the queue and store in sync. The loop spec now expects silent output on exit. A service test stops twice, restarts and plays a reply.

Defect 3 remains excluded. No chat, chat-state or projection files changed in this round.

## Changed files

- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/model/command-center.store.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-voice-loop.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-page.component.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts

## Verification

- Jest passed 258 of 258 tests in seven suites. The first run had one failure from the previous mute persistence expectation. The updated loop assertion passed on rerun.
- Library TypeScript passed. ESLint passed with zero errors and one max-lines warning in command-voice-loop.ts.
- ptah_get_diagnostics reported zero issues in the six changed files and 15 errors in sibling files outside this round.
- Capture and playback were tested with fakes. Live Electron hardware was not exercised.

```sh
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/model/command-center.store.spec.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/model/command-center.store.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts
```

