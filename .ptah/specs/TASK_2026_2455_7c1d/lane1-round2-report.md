# Lane 1 round 2

All six requested findings were reproducible in the current code. Finding 7 was excluded by the brief. All paths below are relative to `<worktree>`.

## Changes and regression coverage

Findings 1–5 changed `libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts` and `libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts`. Findings 5–6 also use `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts`. The capture tests are in `libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts`.

1. **Fixed workspace shutdown.** The service observes workspace changes directly because a pending session list can leave the old tab marked. The test holds the refresh open, leaves the page and switches workspaces. It verifies that capture stops and presence clears before the list resolves.
2. **Fixed Status context.** Both node states and ages use one current projection. The test switches to B before the store effect runs and verifies that the outgoing Status context includes B and excludes A.
3. **Fixed provider refresh handling.** A rejected or unsuccessful refresh preserves confirmed readiness while active. Successful results still update readiness. The test exercises both failure paths followed by a confirmed unavailable transcription provider.
4. **Fixed late reply arming.** An accepted command still returns success. Arming requires the original active voice generation and matching tab, workspace and previously bound session ID. Two tests delay acknowledgment across Stop and restart on the same tab and a different tab.
5. **Fixed shutdown reuse.** Before reusing a pending shutdown the service cancels any new start. Completion handlers only clear their own promises. The test holds the old audio close open, restarts, resets the marked tab and verifies no second capture opens.
6. **Fixed cancellation during capture startup.** The loop uses the existing capture factory to retain the stream while the worklet loads and stop tracks synchronously on cancellation. A late permission grant stops its tracks before worklet setup. Two tests run the real PcmCapture startup with controlled media and worklet promises and verify no open notification or spurious error.
7. **Skipped by direction.** Stop stays in the navbar indicator. No page template, dock or projection source changes.

## Focused verification

Run from `<worktree>`. Eight regression cases added. The first Jest run passed 87 of 88 tests because the Status fixture still supplied A's projection after the tab switched. The fixture now switches both inputs. Final results follow.

- Jest passed 2 of 2 suites and 88 of 88 tests, 0 snapshots.
- TypeScript exited 0 with 0 diagnostics.
- ESLint exited 0 for all 4 files with 0 errors and 1 max-lines warning in command-voice-loop.ts (912 counted lines, limit 700).

```sh
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts
```

No hardware or host UI checks ran. No git writes.
