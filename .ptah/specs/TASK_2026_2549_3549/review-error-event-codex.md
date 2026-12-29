# Pi failed-turn error review

**Verdict — Approve after two Pi-only fixes.** The shared projector and other providers are unchanged.

## Findings

1. **A full queue dropped the reason.** `pi-isolation.ts:179–185` preserves terminal and final usage events but can discard a standalone error at 256 queued events or the byte limit. The original change could therefore reproduce the silent failure for a slow reader. `pi-runtime.ts:1017–1038` now expands the protected terminal when read. The error takes its sequence and identity, then the terminal gets the next sequence and retains the same error. The queue stays bounded.
2. **Final usage could close a partial answer too early.** `flat-stream-projector.ts:215–235` completes an open message on usage. An error then reopens that message at lines 99–114, and the terminal completes it again. The second completion can clear the displayed counts at `accumulator-core.service.ts:549–553`. At `pi-runtime.ts:781–789,842–869`, failed prompts with prior text, reasoning or tool output now carry aggregate usage on the terminal. This keeps one message open through the error. Other turns retain standalone usage. The terminal projection includes token counts at `flat-stream-projector.ts:269–278`.
3. **One error line with or without output.** At `flat-stream-projector.ts:99–114,237–268`, the error calls assistant(), marks the message started and emits one error block. The terminal tests whether the message was unstarted before it adds fallback text. That test is false even when the error was the first output. The length reason comes from `pi-runtime.ts:445–453`.
4. **Chat and accounting.** `provider-session-chat-adapter.ts:623` delegates to `provider-session-turn-stream.ts:269–296,321–336`. The stream projects both events, accepts final usage from either source and records usage once on terminal. Only the terminal settles the turn and triggers broken-session handling.
5. **Cancellation and history.** `pi-runtime.ts:455,803–840,860–875,886–890` maps cancellation to interrupted, drains pending writes and ends the journal before choosing the prompt error. Ordinary interruption has no error. A journal failure overrides the outcome to failed and broken, including during cancellation. `pi-isolation.ts:499–511` gives the fixed history reason precedence over model errors. No extra journal entry is written. Unadmitted prompts and compaction do not emit this pair.
6. **Lanes.** `pi-runtime.ts:1224` admits chat only. The generic `provider-session-lane-handle.ts:355–386,400–401` prints the reason, emits the error segment, skips duplicate error projection and suppresses the empty failed terminal when the reason was already shown. A streamed turn still closes. `cli-segment-projector.ts:78–99,118–135` distinguishes standalone usage telemetry from terminal counts. This change does not route Pi through lanes.

## Verification

`pi-runtime.spec.ts:28–47` checks adjacent events, matching turn, consecutive sequences, failed status and equal errors while retaining the original payload expectations. The regression at `pi-runtime.spec.ts:653–697` fills the queue with text deltas, then checks the exact output-limit reason, reusable terminal and token counts.

`npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-runtime.spec.ts`

Baseline

```text
Test Suites: 1 failed, 1 total
Tests:       25 failed, 88 passed, 113 total
Snapshots:   0 total
Time:        4.721 s, estimated 7 s
```

An intermediate run exposed a misplaced test declaration. I moved it to suite scope and reran the suite.

```text
Test Suites: 1 failed, 1 total
Tests:       2 failed, 111 passed, 113 total
Snapshots:   0 total
Time:        6.443 s
```

Final

```text
Test Suites: 1 passed, 1 total
Tests:       114 passed, 114 total
Snapshots:   0 total
Time:        6.132 s, estimated 7 s
Ran all test suites within paths "apps/ptah-electron/src/di/pi/pi-runtime.spec.ts".
```

- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` exited 0 with no output.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` exited 0 with no output.
- `npx eslint apps/ptah-electron/src/di/pi/pi-runtime.spec.ts apps/ptah-electron/src/di/pi/pi-runtime.ts` exited 0. Three existing non-null assertions in the spec and the runtime file length triggered warnings.

```text
✖ 4 problems (0 errors, 4 warnings)
```

The consumer review used source inspection. No live Electron or end-to-end run was performed.
