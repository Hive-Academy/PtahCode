# P1 logic and security review fixes

Findings 1–6 and the UI backend follow-up are fixed. Finding 7 is recorded for P2. Paths below use RPC for `libs/backend/rpc-handlers/src/lib` and RA for `libs/backend/remote-access/src/lib`.

| Finding | Fix | Regression coverage |
| --- | --- | --- |
| 1 · SEC-12 / R-P1-21 | `RPC/remote-access/permission-fields.ts:42–64,135–138` compares the union of keys using the built-in first permission for an absent lane or permission. Codex normalization uses the shared sandbox default when the legacy value is absent. The remote guard runs before persistence. | `RPC/handlers/remote-yolo-matrix.spec.ts:314–357` exercises Codex row removal from workspace-write-network, Claude permission removal from ask, and replacement of the Claude defaults with an empty map. Remote calls refuse without writes and desktop calls succeed. Clearing an already effective yolo selection succeeds on both. The explicit escalation cases at lines 232–261 now start with lowered permissions. |
| 2 · Root refusal | `RA/service/remote-access.service.ts:275–276,520–530,545–546` skips epoch changes and settings writes on root startup, enable, disable and sign-out. The existing sign-out RPC can only report a failed save. Desktop status carries the specific root cause. | `RA/service/remote-access.service.spec.ts:141,161` checks refusal before detection and verifies both files retain their inodes and contents with enabled settings. |
| 3 · Refusal logs | `RA/log.ts:46–53` preserves a device ID only when it matches the host-issued ID format. Other strings still pass through secret redaction. | `RA/log.spec.ts:20` checks a 12-character device ID and a pairing code supplied in the same field. |
| 4 · Serve ownership | `RA/tailscale/serve-config.ts:330–349,359–376` compares the parsed proxy host with the validated record alongside the existing scheme, path and port checks. A localhost proxy for a recorded IPv4 target is manual. | `RA/tailscale/serve-config.spec.ts:52–62` checks localhost and both accepted root-path forms. |
| 5 · Monitor writes | `RA/service/exposure-monitor.ts:312–330` persists changes to mode or authority and clears obsolete manual settings when needed. Each successful check still renews in-memory trust. | `RA/service/remote-access.service.spec.ts:448` checks four one-minute passes in each mode with the URL still available and no settings update. |
| 6 · Sign-out during exchange | `RA/store/device-store.ts:74,198` distinguishes admission closure from persistence failure. `RA/http/pairing-endpoint.ts:110–113,123,139` returns HTTP 400 rejected. `RA/service/remote-access-status.ts:181` ends the consumed code without reporting a device pairing or disk failure. The generation check protects a newer code. | `RA/store/device-store.spec.ts:168–188` checks the typed error during a manual bump. `RA/http/pairing-endpoint.spec.ts:112` verifies the response and callbacks. The adjacent save failure test retains HTTP 503. |
| 7 · Remote always_allow | `implementation-plan.md:2253` records the P2 choice between mapping to allow and covering rule creation under the remote ceiling. P1 behavior is unchanged. | Inspected section 8. Documentation only. |
| UI review 1 · Failed replacement | `RA/service/remote-access.service.ts:637` cancels the previous code as replaced before queuing checks. This applies the replacement rule in sections 4.8 and 4.12 at request start. `RA/service/remote-access-status.ts:154–162` no longer waits until issuance to cancel. | `RA/service/remote-access.service.spec.ts:472` checks immediate invalidation and canceled status after both check-unknown and not-exclusive. |

## Verification

Ran each command separately through `node scripts/verify.mjs --exec --task p1-logicfix-<check> --`.

- RPC Jest passed 74 tests across 5 suites, including the matrix and all remote-access guard specs.
- Remote-access Jest passed 94 tests across 10 suites, including all changed specs and related status, monitor, mapping, dispatch and HTTP host coverage.
- TypeScript passed with no emit for the Electron app and both backend libraries.
- ESLint passed on all 14 changed TypeScript files. Prettier formatted the changed TypeScript files.
- Jest emitted a Node module-loading warning for each TypeScript config. Both configs loaded and the suites completed.

No app, frontend or shared types changed. No Git commands or workspace-wide checks were run.

## Round 2

R2-1 supersedes the Round 1 assumption that every missing lane permission resolves to yolo.

| Finding | Fix | Regression coverage |
| --- | --- | --- |
| R2-1 · Lane permissions | `RPC/remote-access/permission-fields.ts:126–145,152–169` resolves the union of previous and next rows with the same manifest on both sides, including the built-in ptah-cli capabilities. Missing manifests and unsupported pairs fail closed. | `RPC/remote-access/permission-fields.spec.ts:85–103` checks ptah-cli, missing manifests and unsupported pairs. `RPC/handlers/remote-yolo-matrix.spec.ts:265,390,463` checks a network-only escalation, a safe permission clear and refusal before a write. |
| R2-1 · Main Codex chat | `RPC/remote-access/permission-fields.ts:38,46–55,126–132,146–149` compares the sandbox separately from the lane. After legacy or default projection, only a yolo row grants full access to chat. A network-only row gives chat auto-edit. | `RPC/remote-access/permission-fields.spec.ts:48–84` checks row precedence and independent sandbox escalation. `RPC/handlers/remote-yolo-matrix.spec.ts:253–263,288–292` covers both network-only starting states and settings replacement for remote and desktop. |
| R2-1 · Both write paths and D8 parity | `RPC/handlers/agent-rpc.handlers.ts:870–881` passes the adapter lookup through preparation and comparison. `RPC/remote-access/permission-fields.ts:171–202` uses it for agent writes and the existing settings lookup for replacements. | `RPC/handlers/remote-yolo-matrix.spec.ts:241–251,345–409` retains the lowered and clearing cases and restores the empty Codex and Claude initial states. Both callers can explicitly save an already effective yolo permission. |

Round 2 verification ran serially through `node scripts/verify.mjs --exec --task p1-r2fix-<check> --`. Jest passed 216 tests in 6 suites despite the Node config-loading warning. Electron and rpc-handlers both passed TypeScript with no emit. ESLint finished with zero errors and one existing `max-lines` warning in `agent-rpc.handlers.ts`.

## Round 3

R3-1 corrects the Round 2 assumption about main chat. The chat host reads the legacy sandbox setting directly even when a Codex row exists. All runtime readers remain unchanged.

| Finding | Guard fix | Regression coverage |
| --- | --- | --- |
| R3-1 · Independent sandbox values | `RPC/remote-access/permission-fields.ts:128–165` validates the raw legacy value and uses it or the shared default for `codex:sandbox`. Only `danger-full-access` gives chat yolo. The guard separately tracks `codex:rowSandbox` and the manifest-resolved lane. | `RPC/remote-access/permission-fields.spec.ts:50–134` checks legacy fallback, row-only and chat-only escalation, both sandbox values changing together, and an invalid legacy value behind a saved row. |
| R3-1 · Write paths | `RPC/remote-access/permission-fields.ts:190–220` uses the previous and next legacy values for agent writes. Settings writes use the parsed incoming sandbox mode for a legacy update and preserve the legacy value for a defaults replacement. | `RPC/handlers/remote-yolo-matrix.spec.ts:426–460` starts with auto-edit, network allow and workspace-write-network. Both direct legacy escalation and an agent yolo patch are refused remotely before writes and accepted on desktop. Existing full-access parity remains covered. |

Round 3 checks ran serially through `node scripts/verify.mjs --exec --task p1-r3fix-<check> --`. All 224 tests passed across seven suites, including lock order. Jest emitted its Node config-loading warning. Electron and rpc-handlers passed TypeScript with no emit. ESLint passed on all three changed TypeScript files without warnings.
