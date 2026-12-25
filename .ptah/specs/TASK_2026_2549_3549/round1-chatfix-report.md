# Round 1 chat-fix

## Changed files and behavior

Electron paths are under apps/ptah-electron/src/di/pi. SDK paths are under libs/backend/agent-sdk/src/lib/provider-session.

1. MA1 — pi-consent.ts:124 follows the ordered Anthropic stream across block boundaries so stale field prefixes cannot stall output. pi-consent.spec.ts:515 covers two text blocks, mixed reasoning, signature, text and tool input with block stops, and 200 KiB streamed before the missing terminator.
2. MA2 and minor 7 — pi-images.ts:45 names the four-image, 384 KiB each and 512 KiB combined limits. pi-runtime.ts:1033 checks prompt and steer before dispatch or journal admission. pi-history.ts:1295 counts retained image data. pi-isolation.ts:299 also handles exact serialized overflow with advice to compact or start another chat.
   SDK provider-session-chat-adapter.ts:351,419 waits for Pi admission. provider-session-turn-stream.ts:222,666 preserves user refusals without application error logging. provider-session-follow-up-queue.ts:114,181 removes refused steers without retry.
3. Minor 1 — libs/frontend/chat/src/lib/components/molecules/chat-input/effort-selector.component.ts:60 hides Pi effort until matching session stats confirm support. The picker writes tab overrides. SDK provider-session-turn-stream.ts:515 supplies the live capability.
   SDK provider-session-session-controls.ts:351 rejects unavailable effort. libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts:1077 propagates that refusal without saving, error logging or exception reporting. Other providers retain their preferences.
4. Minor 3 — pi-connection.ts:717 writes the journal before committing the saved model. pi-history.ts:835,1162 recovers an unused final revision only when the preceding binding matches the saved choice. Tests cover crashes before, between and after writes and subsequent use.
5. Minors 4 and 5 — pi-composition.ts:686 remembers a failed switch and explains fallback for the next send. pi-connection.ts:878 and pi-runtime.ts:1060 clear the refusal after successful compaction. Failed compaction preserves it.
6. Minor 6 — pi-fetch.ts:45,83,105 checks all addresses before preferring IPv4, explains unsupported charset or invalid UTF-8, and marks truncation at a complete character within the existing 64,000-byte budget.
7. M2 — pi-command.ts:38 explains the word prefix for literal slash text. The command spec exercises that path. Minor 2 remains as accepted.

Other changed Electron tests are pi-runtime.spec.ts, pi-history.spec.ts, pi-connection.spec.ts, pi-composition.spec.ts, pi-fetch.spec.ts and pi-command.spec.ts.
Changed tests alongside the SDK, RPC and renderer files are provider-session-chat-adapter.spec.ts, config-rpc.handlers.spec.ts and effort-selector.component.spec.ts.

## Verification

- Focused Jest in band without coverage passed all 19 Pi suites, 568 tests. After adding explicit block stops the consent rerun passed all 31.
- Adapter passed 78, config RPC passed 76 with 1 skipped, selector passed 8. Node warned about loading the two backend Jest configs as ES modules. The config suite also warned about missing fixture pricing.
- Electron tsconfig.app.json and tsconfig.spec.json both passed tsc --noEmit. Ptah diagnostics timed out and supplied no result.
- ESLint on 25 changed files exited 0 with 0 errors and 10 warnings, six max-lines and four non-null assertions.

## Joins and limits

- Inherited effort on a live Pi continuation can still produce a warning when unsupported. No error-level log is emitted. Outside the write set, libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.ts:42 could skip the warning in applyOne(logger, what, context, call) for effort RpcUserError with PROVIDER_SESSION_UNSUPPORTED_OPTION. Called at line 85 from applyLiveTurnSettings via chat-session.service.ts:2940. Keep explicit config refusals visible.
- The selector defaults to hidden before Pi live stats arrive. Renderer behavior was component-tested. No app, real model, live credentials or end-to-end UI were exercised. Crash points were simulated.
