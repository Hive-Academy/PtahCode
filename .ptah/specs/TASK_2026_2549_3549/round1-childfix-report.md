# Round 1 child-fix

All seven items completed. File locations below are relative to libs/backend/<library>/src/lib.

## Changes and evidence

1. In cli-agent-runtime, cli-agents/pi-call-context.ts:1–5 owns the single async call store. cli-agents/agent-spawn-environment.service.ts:40,111,134,169–174 and claude/claude-sdk-lane-runner.ts:1,267 use it. The runner no longer imports CLI detection through the spawn environment. All 17 registry suites loaded and passed. Reviewed added runtime imports in cli-agent-runtime, vscode-lm-tools and agent-sdk. No other new cycle found in that review.
2. In remote-access, policy/remote-rpc-gate.spec.ts:231 expects 166 host-only methods. The registry diff against main added only provider:piSettings at remote-capability-registry.ts:145.
3. In vscode-lm-tools, code-execution/namespace-builders/agent-namespace.builder.spec.ts:848–922 checks target and ID mismatches before listing, spawning or attaching, and a successful configured spawn.
4. In cli-agent-runtime, session-children/session-child.registry.ts:160–172,297,384 keeps generations by tab ID for the lifetime of the child. Removing a pending or registered child retires its generation. Record copies, SDK binding, pause, settle, recap and promotion keep it. session-children/session-spawner.service.ts:1915,1984,2204 uses the registry for control and send.
   session-children/session-spawner.service.spec.ts:1978–2050 covers stop, close and send after update, refusal after ID reuse and pending-to-live stop. All four cases failed against the previous implementation and passed after the change.
5. In rpc-handlers, chat/session/chat-session-provider-profile.spec.ts:699–741 exercises Pi source metadata and the real prepared and native checks in chat-session.service.ts:2317–2348. Both claude-cli and openai-codex match active auth and the respective profile or seed. Switching provider before dispatch refuses. No normalization needed.
6. session-spawner.service.spec.ts:2086–2114 now checks the exact reservation released, empty pending state and capacity after a late receipt failure. session-spawner.service.ts:1545–1552 rolls back and :1172–1182 releases in finally.
7. chat-session-provider-profile.spec.ts:819–859 covers Claude and Codex handoff and inactive child restore. chat-session.service.ts:2090–2124 carries source lineage and expected runtime. Lines 4489–4547 and 4616–4621 retain child status and refresh the tool profile. Existing spawner restart coverage at session-spawner.service.spec.ts:1690 checks reconciliation without replay.
   child-chat-session-host.adapter.ts:157–193 defers publication for guarded starts. Existing adapter specs at :194,203 cover refusal before and after admission. In agent-sdk, codex-app-server/codex-chat-adapter.spec.ts:818–870 checks driver release, no live mapping or turn, and successful same-tab retry after refusal.

## Checks

- Sequential npx jest with each library's jest.config.ts, --runInBand --coverage=false --changedSince=main, all exit 0.
- cli-agent-runtime passed 71 suites and 3,781 tests.
- vscode-lm-tools passed 54 suites and 2,492 tests with 8 skipped.
- remote-access passed 10 suites and 447 tests.
- With --runTestsByPath, rpc-handlers provider profile and child host adapter passed 129 tests across 2 suites. The agent-sdk Codex adapter passed 158 tests. Both commands exited 0.
- Ptah compiler diagnostics on all 10 files completed cleanly. Sequential npx tsc --noEmit --project passed for cli-agent-runtime tsconfig.lib.json and all five libraries' tsconfig.spec.json with no output.
- npx eslint on all 10 files exited 0 with 0 errors and 7 existing warnings. Three file lengths, two non-null assertions, one caught error without cause and one unused fixture binding.
- Jest emitted configuration module warnings and the spawner fixture emitted a fake timer warning.

## Joins

None. No outstanding implementation items.

## Limits

Provider and SDK boundaries used fixtures. No live model, credential, app, build or UI check. The import review was targeted, not an exhaustive dependency graph proof. The accepted default-model and other previously documented limits remain unchanged.
