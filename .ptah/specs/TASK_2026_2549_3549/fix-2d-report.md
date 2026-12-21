# Batch 2D fix report

Paths beginning with P refer to `apps/ptah-electron/src/di/pi`. The provider composition is one directory above P. The pool is under `libs/backend/rpc-handlers/src/lib/chat/provider-session-host` and the effective list under `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core`.

| Item | Result and evidence | Focused test names |
| --- | --- | --- |
| 1 · H-S1 | Fixed in P/pi-composition.ts:174–204,407,699–706 and P/pi-runtime.ts:820–839. Stop failures warn and settle. Open and shutdown waits are bounded at 10 s. The old grant, lease, tool call and inference remain refused after a replacement opens the same chat. A late exit cannot close the new journal. | recovers after unconfirmed shutdown without restoring old authority · bounds stop waits on open and disposal and honors cancellation · reserves the run during describe and releases it on %s |
| 2 · H-S2 | Fixed in P/pi-connection.ts:130–141,718 and P/pi-composition.ts:424,539. Consent and history share the resolved userData base. The pi directory and history retain strict link checks. | accepts a linked userData parent for consent and history · refuses a linked pi directory |
| 3 · W-S1, W-M6 | Fixed shared validation in P/pi-protocol.ts:95–165, P/pi-tools.ts:141–154 and P/pi-worker.ts:472–482. Host skips use the host logger at P/pi-composition.ts:490. Refuted the claim that disabled hosts send tools. The bridge was already absent at line 266 and the initial catalog empty at line 481. Disabled workers now return before inspecting unused entries. | opens the complete <profile> production catalog with %s prompts · sends an empty catalog without listing disabled tools · declares no tools when disabled · logs skipped tools through the host · skips schemas with undeclared required keys, invalid types or boolean nodes |
| 4 · H-M1 | Fixed in P/pi-composition.ts:319–357,374–380 and P/pi-gate.ts:142–190. Each turn shares one replay set and 4096-call cap. Cancellation and approval context remain per call. The test invokes the gate port directly because the runtime also catches replays. | rejects a replay at the gate even across mode changes · revokes an approval across a mode round trip · interrupts pending approval and suppresses a late reply |
| 5 · H-M2 | Fixed in P/pi-composition.ts:381–385,620–634. A failed retry releases the attempt while retaining the previous chat and lease for the same active owner and generation. First failure still releases ownership. | keeps a lease through failed idle reopen after describe · refuses cancellation in the owning window before a worker starts |
| 6 · W-M1 | Fixed in P/pi-worker.ts:92,585,681, P/pi-runtime.ts:411. Repeated IDs in one assistant message fail the turn before arguments can be mixed. Journal acknowledgements still drain. | fails duplicate Anthropic tool ids before forwarding mixed arguments · explains a repeated model tool call ID |
| 7 · W-M2 | Fixed in P/pi-runtime.ts:179–226,265–274 and P/pi-composition.ts:411,580–586. The 30 s timer starts after consent. Timeout aborts setup, frees the slot and reports a safe retry reason. | reserves the run during describe and releases it on %s · keeps consent time outside the tool setup deadline |
| 8 · W-M3 | Fixed in P/pi-runtime.ts:820–839. A throwing kill or missed exit deadline emits one full close so leases end, even if exit arrives later. | reports one full close on unconfirmed idle kill (throws %s) |
| 9 · W-M4 | Fixed in P/pi-runtime.ts:43,150–153,336 and P/pi-isolation.ts:471–475. The named turn limit reports oversized history and advises starting a new chat. | explains the turn traffic limit · stops a byte flood below the frame ceiling |
| 10 · W-M5 | Fixed in P/pi-protocol.ts:187–198. The open message caps output at the effective context window. | clamps output and context together on the open channel |
| 11a · Missing properties | Fixed in effective-tool-list.ts:320. Missing message properties default to an empty object. | accepts message tools without properties |
| 11b · History admission | Fixed test coverage in provider-session-pool.spec.ts:854–866. A cold Pi history request with load disabled returns history-unavailable without opening. | refuses Pi history before opening a cold session without load support |
| 11c · Permission change | Fixed in provider-session-composition.ts:822. Forward the validated applied mode without rereading it. No extra lookup occurs for other chats either. | adds Pi only while the injected chat runtime is enabled and disposes it once (provider-session-composition.spec.ts:1098–1111) |

## Evidence and limits

- **Closing before spawn.** P/pi-runtime.ts:878–882 aborts the opening signal and returns the close promise. The abort listener at lines 179–209 wins the race even if the descriptor never resolves. Open catches the failure at lines 264–273, retires the slot, notifies close and resolves that promise. The close and dispose cases await settlement without a child. The timeout case advances 30 seconds and opens again. Consent waited over 30 seconds independently.
- **Catalog.** P/pi-worker.spec.ts:415–477 enumerates coding, apps and disabled with small and full prompts. Enabled profiles use the real native bridge with IDE capabilities and a skill fixture. The test compares all names in order, requires zero skips and opens the real worker with the SDK declarability check. The apps run exposed recursive references in `ptah_surface_update`. The shared rule permits local references to existing draft-7 definitions and rejects missing or external targets.
- **Turn budget.** The host counts inbound serialized record payload bytes. 16 × 16 MiB = 268,435,456 bytes. A maximum inference body takes 4,194,304 bytes. Exactly 64 bodies would consume every byte before any JSON envelopes. At most 63 maximum requests fit, hence 62 maximum continuations after a maximum initial request, or 63 after a small initial request if all remaining records fit in the spare 4 MiB. Tool traffic, journal entries and other records can reduce this. The independent 32 MiB/s ceiling still applies. The boundary test seeds the counter and crosses it with another record.
- **SDK.** In the installed pi-ai distribution, `api/simple-options.js:13–24,36` computes the simple request limit and clamps it against context, accounting for input and headroom with a floor of one. `api/anthropic-messages.js:1032` falls back to the model limit when no option is provided. `api/openai-completions.js:534–540` writes the option to the compatible token field. The channel now bounds the model default by the smaller of its window and 262,144 tokens. The host estimate is unchanged.
- **Scope.** H-M3 and the 16-character redaction threshold remain unchanged as requested. No live provider, real credentials, packaged Electron process, platform matrix, full traffic soak, build, end-to-end or workspace-wide checks. Worker shutdown failure uses a simulated child. Network fixtures use loopback.

## Focused checks

Jest used each project's `jest.config.ts` with `--runInBand --coverage=false --runTestsByPath`. Regression cases ran before fixes. Early failures included duplicate dispatch, missing output clamping and the apps catalog. One failing development run needed stopping after tests because of pending timers.

| Check | Result |
| --- | --- |
| rpc-handlers · provider-session-pool | 53 passed |
| vscode-lm-tools · effective-tool-list and native-tool-bridge | 36 passed, 4 snapshots passed |
| Electron · all 13 Pi specs plus provider-session-composition | 450 passed across 14 suites |
| `npx tsc --noEmit --project` for apps/ptah-electron/tsconfig.app.json and tsconfig.pi-worker.json | Both passed. Ptah diagnostics timed out twice and supplied no coverage. |
| `npx eslint` on the 16 edited TypeScript files | Passed with five max-lines warnings in Pi composition, connection, runtime, worker and provider session composition. |
| Prettier | Applied to edited Pi files and changed ranges in shared files. |
