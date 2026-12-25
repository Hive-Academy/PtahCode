# Pi harness fix round 1B, 1C and 1F

All findings changed. The evidence below comes from the worktree before edits. Locations refer to the revised files. No Git operations, credentials, live providers or external network calls were used.

## Changed files

- `apps/ptah-electron/src/di/pi/pi-operations.ts`
- `apps/ptah-electron/src/di/pi/pi-operations.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-inference.ts`
- `apps/ptah-electron/src/di/pi/pi-inference.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-consent.ts`
- `apps/ptah-electron/src/di/pi/pi-consent.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts`
- `libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts`

## Findings and focused regression coverage

| Item | Evidence and change | Spec and test |
| --- | --- | --- |
| S1 changed | The raw frame, normalized data, framing and delta checks all used every key. The previous fixture was itself only 15 characters. `pi-consent.ts:68,84,188,214,245,351` passes a scan key only at 16 visible ASCII bytes or more, retaining authentication for shorter local keys. `pi-inference.ts:140` types the pre-send Anthropic refusal. | `pi-consent.spec.ts:360,378,485` “allows short local key %s in normal frames” (x and data), “refuses a short Anthropic key before sending”, “withholds %s deltas that together reflect the key” (every split of a 16-character key on both protocols). |
| M1 changed | The shared 600-second deadline ignored progress. `pi-model-source.ts:26,45` and `pi-consent.ts:309,421` use a clearable two-hour local or 30-minute Anthropic safety limit. Existing first-byte and idle timers stay in force. | `pi-model-source.spec.ts:19` “allows two hours locally and thirty minutes for Anthropic”. `pi-consent.spec.ts:397,426` “keeps a progressing local stream past ten minutes and enforces idle timeout”, “stops a continuously active local response at its safety limit”. |
| M2 changed | Count and total validation threw through the SSE release path. `pi-inference.ts:241–315` marks invalid snapshots unknown for the rest of the request. `pi-consent.ts:287` returns undefined and skips calibration. | `pi-inference.spec.ts:124,140` “marks impossible cache counts as unknown even after a later snapshot”, “keeps malformed Anthropic usage unknown”. `pi-consent.spec.ts:384` “finishes a reply with unknown usage after inconsistent totals”. |
| M3 changed | The recursive filter rejected schema keywords and ordinary field names. `pi-inference.ts:184` rejects only __proto__ before schema parsing, retaining depth and size limits. JSON data is traversed by own entries and serialized without merging paths or following references. | `pi-inference.spec.ts:208` “preserves schema and constructor data without changing prototypes”. |
| M4 changed | Both protocols reused the tool name validator. `pi-inference.ts:9,27,37` accepts nonempty local IDs up to 128 UTF-16 units without Unicode control characters on calls and results. Names and Anthropic IDs retain their strict character set. Installed `@earendil-works/pi-ai/dist/api/anthropic-messages.js:1003,1143–1144` passes a normalizer replacing other characters with underscore and slicing to 64. This is SDK evidence only. | `pi-inference.spec.ts:169,208` “round trips local call ID %s but keeps tool names strict”, “rejects empty, control or oversized local IDs”, and the Anthropic negative case in the schema test. |
| 1B-1 changed | Closing stdin could wait forever for close. `pi-operations.ts:590–640` arms one 5 s fallback, sends SIGKILL to the detached group, settles without waiting for close, destroys pipes, unrefs the stalled child and removes listeners and timers. | `pi-operations.spec.ts:416` “kills a stalled supervisor group five seconds after abort and releases listeners”. |
| 1B-2 changed | Cancellation rejected with no captured output. `pi-operations.ts:642` includes an explicit status line and exit code 124 for timeout or 130 for abort. | `pi-operations.spec.ts:476` “kills the running child and its descendants on %s” verifies partial output for both causes. |
| 1B-3 changed | The single append-only buffer dropped the tail. `pi-operations.ts:501–555` keeps the prefix and a circular suffix, counts omitted source bytes and bounds re-encoded text including status and marker to 64 KiB. | `pi-operations.spec.ts:401` “keeps UTF-8 head and tail with an exact omitted byte count”, plus existing mixed-stream and binary tests. |
| 1B minor changed | The stage went directly from chmod to stat and publication. `pi-operations.ts:401` syncs before the final version check and rename or exclusive link. | `pi-operations.spec.ts:141` “leaves the original file intact if staged fsync fails”. |
| F1 changed | The provider lookup preceded the account-specific catch, which itself rethrows other failures. `chat-session.service.ts:3539` catches lookup failures separately and returns the failed activation result. | `chat-session-provider-profile.spec.ts:648` “returns a failed activation when the stored provider lookup throws”. |
| F2 changed | Both starts proceeded directly from path authorization to Claude account selection. `chat-session.service.ts:1859,1992` refuses each unsupported Pi start after path checks and before the gate. | `chat-session-provider-profile.spec.ts:662` “refuses a Pi %s start before the account gate”. |
| F3 changed | `native-session-restore.ts:89–100` passes a clean ptah-pi ID through. A contradictory native ID with Pi profile can return a repair outcome, previously falling through to Claude. `chat-session.service.ts:1334–1375,2992` detects Pi evidence before that fallback, permits history-only reads and refuses activation with a repair message. Other providers keep the existing fallback. | `chat-session-provider-profile.spec.ts:689,765` “refuses %s for a Pi binding needing repair before the account gate”, “preserves the preparation sequence for %s”, and the existing non-Pi repair history test. |

## Interfaces and integration

- `PiInferenceFailure` gains `key-too-short` for the typed Anthropic refusal, including its re-export through pi-consent. I notified the parent about the exhaustive failure map. A subsequent read confirmed the other lane added the auth-required mapping at `pi-isolation.ts:241`. I did not edit it.
- `PI_MODEL_SOURCES` records and the inferred binding record gain readonly `totalMs`. No exported names removed or function signatures changed. No new ports.
- `sendWithConsent` retains `Promise<PiTokenCounts | undefined>`. Undefined means unknown usage. The history adapter must preserve that state as null for settlement, never zero.
- Bash keeps the existing result shape. Timeout and abort now resolve with explicit text, captured output and nonzero status.

## Verification

The final focused runs passed 170 tests in five suites. The auth and RPC Jest runs emitted Node warnings loading their TypeScript config as ESM and completed successfully. Prettier ran on all ten files, limited to edited ranges in the two large RPC files to avoid unrelated reformatting.

- `node scripts/verify.mjs --exec --task pi-fix-0 -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-operations.spec.ts apps/ptah-electron/src/di/pi/pi-inference.spec.ts apps/ptah-electron/src/di/pi/pi-consent.spec.ts` — exit 0 twice, 89 tests initially and 91 after the additional fsync and total deadline tests
- `node scripts/verify.mjs --exec --task pi-fix-1 -- npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts` — exit 0, 20 tests
- `node scripts/verify.mjs --exec --task pi-fix-2 -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts` — exit 0 twice, 59 tests before and after formatting
- `node scripts/verify.mjs --exec --task pi-fix-lint -- npx eslint apps/ptah-electron/src/di/pi/pi-operations.ts apps/ptah-electron/src/di/pi/pi-operations.spec.ts apps/ptah-electron/src/di/pi/pi-inference.ts apps/ptah-electron/src/di/pi/pi-inference.spec.ts apps/ptah-electron/src/di/pi/pi-consent.ts apps/ptah-electron/src/di/pi/pi-consent.spec.ts libs/backend/auth-providers/src/lib/auth/pi-model-source.ts libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts` — exit 0, no errors, max-lines warnings at pi-operations.ts:744 and chat-session.service.ts:960
- `npx prettier --write apps/ptah-electron/src/di/pi/pi-operations.ts apps/ptah-electron/src/di/pi/pi-operations.spec.ts apps/ptah-electron/src/di/pi/pi-inference.ts apps/ptah-electron/src/di/pi/pi-inference.spec.ts apps/ptah-electron/src/di/pi/pi-consent.ts apps/ptah-electron/src/di/pi/pi-consent.spec.ts libs/backend/auth-providers/src/lib/auth/pi-model-source.ts libs/backend/auth-providers/src/lib/auth/pi-model-source.spec.ts` — exit 0
- `npx prettier --write --range-start 138692 --range-end 139326 libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — exit 0
- `npx prettier --write --range-start 117173 --range-end 117340 libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — exit 0
- `npx prettier --write --range-start 77227 --range-end 77417 libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — exit 0
- `npx prettier --write --range-start 71974 --range-end 72168 libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — exit 0
- `npx prettier --write --range-start 52732 --range-end 54092 libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — exit 0
- `npx prettier --write --range-start 22635 --range-end 24643 libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts` — exit 0

`ptah_get_diagnostics({files: <ten absolute paths above>, severity: "error"})` exceeded the 45-second wait twice. The third call reported no diagnostics in the ten requested files. It reported 16,070 sibling errors, including missing Thenable types and the then-missing exhaustive mapping at pi-isolation.ts:271,293. This was not a clean project type-check.

`ptah_get_diagnostics({files: <six Electron paths above>, severity: "error"})` after the sibling mapping appeared exceeded the 45-second wait on three attempts. The tool said the job was still running. The new mapping was confirmed by source inspection only.

The scoped Ptah read of the ignored SDK failed because node_modules is a symlink outside the worktree. A native `rg -n 'normalizeTool|toolCallId|sanitizeTool|a-zA-Z0-9' node_modules/@earendil-works/pi-ai/dist/providers/anthropic.js` returned no hits (exit 1). `rg -n 'normalizeTool|toolCallId|sanitizeTool|a-zA-Z0-9|transformMessages' node_modules/@earendil-works/pi-ai/dist -g '*anthropic*.js' | head -30` returned the SDK evidence above (exit 0).

## Limits

Only scripted responses, fake keys and the spec-owned loopback listener were used. No live API, full Electron turn, packaging, cross-platform run, spend-limit integration, broad suite or CI verification. Linux child cleanup was exercised with real processes. The unresponsive supervisor and group signal were simulated with a test double and fake clock. This does not prove termination of tasks in uninterruptible kernel I/O or detached descendants if the supervisors themselves fail. No directory durability or OS sandbox claim.

