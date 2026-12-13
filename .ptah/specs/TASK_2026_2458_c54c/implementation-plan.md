# Implementation Plan - TASK_2026_2458_c54c - Phase P1

Remote browser access over Tailscale, phase P1: transport, WebSocket host, pairing and device tokens.

| Item | Value |
| --- | --- |
| Revision | 3 (Gate 2 revise round 2 of 2, final). Revision 2 got REVISE in `implementation-plan-review.md` round 2 (7 resolved, 7 partial, 8 required revisions). All 8 required revisions are accepted; none is rejected. Revision 1 got REVISE in round 1 (4 blocking, 8 serious, 2 moderate; all 14 accepted) |
| Scope | P1 only: R-P1-01 to R-P1-34, the SEC items that apply to P1 (SEC-01 to SEC-24, except the P2/P3 parts named in section 10), NFR-01 to NFR-10 for P1, R-PG-01 to R-PG-04 |
| Inputs | `task-description.md` revision 3 (Gate 1 APPROVED), `task-description-review.md` round 3 (architecture notes are binding), `design-spec.md` revision 3 (Gate 1.7 APPROVED, section 7 host data needs), `implementation-plan-review.md` (Gate 2 rounds 1 and 2), `research-report.md`, `context.md`, `decisions.md` D1-D21 |
| Worktree | `/home/abdo/projects/PtahCode/.claude-worktrees/remote-access-p1`, branch `feat/remote-access-p1-transport`, PR base `feat/remote-browser-access` |
| UI | U1-U5 visuals come from `design-spec.md` revision 3. This plan fixes the data and behavior contracts for those surfaces (4.12) |
| Author | software-architect (CLI lanes; revisions 2 and 3 by fresh lanes). No source code was changed. No build, test or Tailscale command ran. Tailscale is not installed on this machine (`command -v tailscale` returned nothing, `decisions.md` D19) |

Reading guide: the "Revision 3 changes" table maps each Gate 2 round-2 required revision to its
change; the "Revision 2 changes" table maps the round-1 findings. Section 1
closes the open items, section 2 answers the round-3 notes, section 3 is the component map,
section 4 holds the contracts, section 5 the test strategy, section 6 the batches, section 7
risks and rollback, section 8 the P2-P4 forward constraints, section 9 the decisions, section 10
the traceability matrix.

## Revision 4: coordinator resolutions (binding overrides)

Gate 2 round 3 (`implementation-plan-review.md`) returned REVISE with four findings. Both lane
revise rounds were used, so the coordinator writes the required changes here (`decisions.md`
D22). **Where any later section conflicts with R4-1 to R4-4, these rules win.** Batch briefs
quote the matching rule verbatim.

**R4-1 A confirmed Funnel stop survives a concurrent sign-out** (review finding 1; R-P1-28,
SEC-14).
- The exposure monitor result carries the `listenerInstanceId`, local port and tailnet port that
  it checked. A positive Funnel finding that targets the still-current listener (same instance id
  and ports) is applied **before** the admission-generation staleness check, and it is never
  discarded as stale. Applying it: stop the tailnet path, close every remote socket, set status
  `blocked` with the Funnel cause, and set `funnelStopLatched = true` on that listener instance.
- Restoration of an unchanged manual or managed authority after a sign-out save (4.10) first
  reads `funnelStopLatched`. When it is set, no authority is restored. The latch clears only with
  a new bind whose preflight found no Funnel.
- Stale results stay discarded for every other outcome (pass, unknown, non-Funnel conflict),
  as in 4.10.
- Tests (`exposure-monitor.spec.ts`, `remote-access.service.spec.ts`): a delayed positive read
  that crosses (a) a pending manual bump and (b) a completed manual bump still stops the
  listener; a restoration after the bump is refused while latched; a result for an older
  listener instance is ignored.

**R4-2 Proven conflicts take precedence** (review finding 2; R-P1-28, R-P1-29, R-P1-34).
- `evaluateExposure` returns `provenConflicts[]` and `unverifiable[]` as separate lists, in
  addition to the global Funnel part. A proven conflict is a readable entry that shows a foreign
  handler or TCP forwarder on the configured tailnet port, or a foreign path or handler on the
  confirmed manual origin. A missing DNS name or an unreadable entry goes only to
  `unverifiable[]`. It never removes a proven conflict from the report.
- Evaluation order for every use (startup, monitor, CLI recovery, issuance, confirmation):
  1. Global Funnel finding: `blocked` (R4-1).
  2. Any proven conflict, whatever the selected authority and whatever else is unknown:
     trust-loss revocation (epoch bump, sign out all devices, close the tailnet path, status
     `local-only` with the conflict reason, design S10C). A passing manual origin on 443 does
     not override a foreign forwarder on the configured port.
  3. Unknown only: temporary suspension of new connections (no bump), as in note 3 of section 2.
- Two outcomes stay distinct. (a) A conflict on the configured port gives `local-only` with
  reason `port-conflict`. (b) A proven conflict on the confirmed manual origin also withdraws the
  manual confirmation and persists the withdrawal (`manualTrust = null`, with the time and
  reason). A later start, also one without the CLI, does not readmit that origin until the
  desktop confirms it again (U1 manual setup).
- Tests (`exposure-evaluator.spec.ts`, `remote-access.service.spec.ts`): the review's combination
  (manual origin passes on 443 + foreign forwarder on 47812) gives sign-out and no admission;
  an unrecognized Funnel target + a proven foreign path at the manual origin gives withdrawal;
  a missing DNS name + a proven port conflict still acts on the conflict. Each case runs at
  startup and live. A restart after a manual-trust loss without the CLI does not readmit.

**R4-3 ID validation is separate from log redaction** (review finding 3; R-P1-11, R-P1-32,
SEC-16).
- Protocol ID validation (`isSafeRemoteId`) is structural only: a string of 1 to 128 characters
  from `[A-Za-z0-9_.:-]`. It never calls a redaction pattern. A valid UUID is always valid, also
  one with an 8-digit run such as `12345678-abcd-4abc-8abc-abcdefabcdef`. No RPC socket closes
  with 4400 and no prompt answer is discarded only because an ID looks like a code.
- Host correlation IDs are kept unchanged in the protocol.
- Redaction applies only at logging boundaries, and the ID stays unchanged for dispatch and
  prompt matching. At every logging boundary, a **client-supplied** ID (any ID that arrives in a
  request, frame or prompt answer) is never written raw. The log holds a host-generated
  reference instead: `cid#` + the first 8 hex characters of SHA-256 over a per-process random
  salt and the ID. The same ID gives the same reference within one process, so log lines still
  correlate. IDs that the host generated itself (host correlation IDs, prompt IDs created by the
  SDK in the host) can be logged unchanged. Free text still goes through the pairing-code and
  token patterns, so whole codes and device tokens stay redacted everywhere.
- The raw ID log at `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1307-1316`
  logs the client-supplied ID through the same reference function.
- Tests (dispatch spec, push-sink spec, redaction spec): deterministic UUIDs with numeric runs
  pass through dispatch and prompt answers, including `abcdefab-1234-4567-8abc-abcdefabcdef`,
  which embeds the complete code shape `1234-4567`. The answer reaches the handler, and the log
  output holds only the `cid#` reference: neither the UUID nor `1234-4567` appears. The same
  specs keep the secret fixtures (dummy code and token) and assert that they are redacted.

**R4-4 Request handling has no side effects; confirmed withdrawal revokes** (review finding 4;
R-P1-09, SEC-02, SEC-03, R-P1-34).
- Every HTTP request and upgrade runs the classifier in the order of revision 3 finding 6: Host
  (403), raw target (404), path (404), method (405), Origin (403). Nothing runs before the Host
  check.
- Request observation of forwarded headers is diagnostic only. It can write one rate-limited log
  line. It never cancels a pairing code, never changes the allowlist, settings or suppression
  state, and never persists anything. GET and HEAD never change state.
- The release constant `SERVE_HOST_HEADER` (S0/E1, revision 3 finding 7) stays. It is the only
  source of Host-rewrite suppression.
- Dynamic authority withdrawal happens only in the service, after independent confirmation by
  the exposure monitor (R4-2). A confirmed withdrawal always runs trust-loss revocation: epoch
  bump, close authenticated sockets, refuse old tokens, persist suppression. The only no-bump
  path is the temporary freshness suspension (section 2 note 3), which pauses new connections
  and keeps the authority.
- Tests (`route-table.spec.ts`, `remote-access-host.integration.spec.ts`): a loopback GET and
  HEAD with forwarded headers that match an allowed authority leave settings, the active code
  and the allowlist unchanged; a confirmed withdrawal closes open sockets and refuses the old
  token over HTTP and WSS.

## Revision 3 changes

Numbers are the "Findings requiring revision" of `implementation-plan-review.md` round 2. Every
cited file:line was read again for this revision. No finding is rejected. The round-2
implementation notes go into section 6 as one-line brief notes.

| Round-2 finding | Change | Plan sections / tests |
| --- | --- | --- |
| 1 Stop preflight if clearing the marker fails | A failed marker clear (or fresh-file write) after a saved sign-out is an explicit stop: no bind, no `serve` call, no URL, no allowlist or mapping change, `startupCause`/`storeError` `settings-unreadable` with the path. The next enable or start repeats the harmless bump and retries the clear. `atomic-file.ts` reports the failure stage: before the rename the old file stays; after the rename (failed directory sync) the result is uncertain, the new content can be visible, and the caller keeps the restrictive in-memory state (deny-all for a bump, a revoked record for a create) and never assumes the old file remains | 4.7 durable write, 4.10 step 1, DA-41; 5.1 atomic-file, device-store, settings-store, service specs (failed clear on the first attempt, then the successful retry) |
| 2 Global Funnel check independent of authority selection | `evaluateExposure` returns a report with three independent parts: a global Funnel finding (every readable entry with Funnel on the configured tailnet port or the manual port, any hostname, and every Funnel entry that forwards to the local port with any host name, path or port), the configured-port verdict, and the manual verdict. A missing `Self.DNSName` makes only the managed verdict `unknown`. The exact root predicate stays for ownership. One order at startup, monitor, CLI recovery, confirmation and issuance | 4.9.3, 4.10 steps 4 and 6, monitor, DA-42; 5.1 serve-config spec (missing DNS with readable Serve, manual port 443 with a Funnel on 47812, non-root proxy target path), exposure-monitor and service specs |
| 3 Declared verdicts at issuance, manual trust loss before admission | One exhaustive decision table per use (startup, monitor and CLI recovery, issuance, confirmation). Managed issuance needs `owned`; `free` with an applied record (removed mapping), `manual` and `conflict` are confirmed losses; `unknown` refuses. Manual issuance needs the `manual`/`owned` shape when the status is readable and the confirmation alone when it is unreadable (approved exception). A confirmed manual loss in any use suspends, revokes and persists the withdrawn confirmation, so a later unreadable start cannot readmit it. A new confirmation with a readable status runs the check first. A Funnel at any use stops the listener | 4.8 code creation, 4.9.3 decision table, 4.10 step 6, monitor, manual origin, 4.12 `setManualOrigin` result, DA-43; 5.1 service and exposure-monitor specs (removal between a tick and issuance, confirmation against a readable conflict, then restart with CLI absent) |
| 4 Pending revocation at compare and response | `AdmissionControl.pending` counts unsettled bumps and stays true until all settle; a failed bump sets a process-life `denyAll`. The exchange rechecks admission after the body is parsed, in the same synchronous step as the compare, and refuses on pending, deny-all or an invalid listener; step 5 and the reply check deny-all and listener validity too. Disable starts its invalidation (generation, sockets, code, allowlist, listener stops accepting) synchronously before it waits for the listener to close. A saved manual sign-out restores the unchanged authorities (the confirmed manual one with no CLI call), so unused codes stay usable | 4.5 `AllowedAuthorities`, 4.8 exchange, 4.8.1, 4.10 disable, DA-44; 5.1 pairing-endpoint, admission-control, service specs (delayed body with saved and failed manual revocation, overlapping revocations, delayed listener close, code use after a manual sign-out with no CLI) |
| 5 Prompt answers in replay, IDs in downstream logs | `agent:permissionResponse` is replay-excluded at both `IpcBridge` taps and in `ReplayRecorder`. New `isSafeRemoteId` = `SAFE_ID_PATTERN` and no token, `ptr1.` or pairing-code shape. The gate refuses a remote `agent:permissionResponse` whose `requestId` fails it; remote dispatch drops a fire-and-forget answer whose prompt id fails it; the dispatcher gives the nested agent-monitor RPC a host correlation id | 3.3, 4.1, 4.2.2, 4.2.4, 4.11.1, 4.14, 4.15, DA-17, DA-45; 5.1 `ipc-bridge.replay-exclusion.spec.ts` (two distinct desktop answers flushed), replay-recorder, gate, dispatcher, `remote-secrets-sinks.spec.ts` (dummy secrets in ids) |
| 6 Host refusal first | Classifier order for HTTP and upgrade: Host (403) → raw target (404) → path (404) → method (405) → Origin (403). Host-owned routes match only their raw spelling, and a `%XX` that encodes an unreserved character is refused, so `/%70air` is 404 | 4.4, DA-32, DA-46; 5.1 request-target and route-table specs (invalid Host with an invalid target → 403, HTTP and upgrade), H2 |
| 7 Measured Host rewrite across starts | New release constant `SERVE_HOST_HEADER` (`preserved`, `rewritten`, `unmeasured`), set by the coordinator from S0/E1. `rewritten` suppresses every tailnet admission, `serve` add, tailnet URL and tailnet code from startup, with the exact message, independent of forwarded headers. `unmeasured` offers the tailnet path only in a dev instance and blocks the merge. A runtime observation covers the managed and the manual authority and is persisted with the Tailscale and app versions, so a restart keeps it. The host-observation spec asserts the canonical authority with port | O1, 4.1, 4.5, 4.5.1, 4.7, 4.10 step 2, 5.4 S0 and E1, B10, DA-34, DA-47; 5.1 host-observation and service specs (restart, missing forwarded headers) |
| 8 B4 test placement | `remote-yolo-matrix.spec.ts` (B4) covers R-P1-21 cases 1-9 with desktop parity. Cases 10-11 run only in B7 `remote-dispatch.integration.spec.ts` with dialog, read and write spies; the B2 gate spec stays independent | 5.1 matrix row, 6 B4 row, 10 R-P1-21 |

## Revision 2 changes

Finding numbers are the numbers in `implementation-plan-review.md` round 1. "N-x" rows are its
non-blocking notes that this revision applies.

| Finding | Change | Plan sections / tests |
| --- | --- | --- |
| F1 Blocking: desktop replay captures the pairing code | `IpcBridge` skips every replay tap for `remoteAccess:*` methods before `recordRpcCall` (no correlation bookkeeping, no result) and drops `remoteAccess:*` pushes, alone and inside a batch copy. `ReplayRecorder` repeats the same filter as a second line of defense. The persistent Electron log redactor learns the device token shape. A spec creates a code through the real desktop IPC path with recording on, flushes the recording, and inspects it and the diagnostics sinks (persistent log, hang log, Sentry) for the dummy code and token. The only diagnostics export in the code, the renderer `LoggingService.exportLogs()`, is checked by the store spec (B9). All Electron changes and tests are in B7 | 3.3 Electron, 4.2.4 (new), 4.15, DA-17; 5.1 `ipc-bridge.replay-exclusion.spec.ts`, `remote-secrets-sinks.spec.ts`, store spec; B7, B9 |
| F2 Blocking: preflight can forget a pending revocation | Settings load is classified (new profile, ok, unreadable, missing with surviving devices, authority history lost). Lost or unreadable trust metadata with surviving devices is an implicit pending sign-out that blocks bind, publication and `serve` changes until a saved sign-out. The DNS name is compared whenever `status --json` gives it, independent of `serve status`, and before the persisted authority is replaced. Every actual transition from on to off revokes (also an automatic start that fails without a record, and Funnel). Atomic writes flush the file before the rename and sync the directory | 4.7, 4.7.1 (new), 4.10, DA-22, DA-29, DA-30; 5.1 settings-store, service and atomic-file specs; H13 |
| F3 Blocking: exposure check misses mappings, no issuance step | The serve status becomes a list of entries (every authority, path and forwarder in the top-level and every foreground config, no merged map). Funnel blocks on any hostname at the tailnet port and on any web proxy or TCP forward to the local listener. Five branches: free, verified owned (reuse without add), manual, conflict, unknown. One `evaluateExposure` runs at start, live, at CLI recovery and right before each code creation. Unknown denies issuance; confirmed loss suspends admission and revokes before recovery. The manual authority (also a non-default port) is checked before admission whenever the status is readable | 4.9.3, 4.9.4, 4.10, 4.8 code creation step 3, DA-36; 5.1 `serve-config.spec.ts`, `exposure-monitor.spec.ts`, service spec |
| F4 Blocking: pairing and revocation lack an ordering point | New `AdmissionControl` with a synchronous admission generation. Sign-out, trust loss and disable increment it at the request, suspend admission and close sockets before any `await`. An exchange captures it at the code compare and rechecks it before the reply. Pairing waits for a pending revocation to settle before the compare. Durable revocations run in the one store queue. Stale monitor and apply results check the generation and cannot republish access. Unused codes survive only a manual sign-out. A code is bound to the scope (loopback or one tailnet authority) it was created for | 4.6, 4.8, 4.8.1 (new), 4.10, DA-27, DA-28; 5.1 `admission-control.spec.ts`, pairing and service specs |
| F5 Serious: caller identity and lock lifetimes | `rpc-caller-context.ts` holds an explicit source (`desktop` or `remote`) set at both entry points for both message forms. The source is valid only while its dispatch is active. Guarded handlers capture it at entry and pass it on explicitly through deferred writes. The guard has no implicit reentry: a nested `serialize` inside an active transaction throws. One lock order: `setConfigQueue` → guard → native change queue → persistence queue | 4.11.3, 4.11.4, DA-03, DA-37; 5.1 `rpc-caller-context.spec.ts`, guard spec, `permission-lock-order.spec.ts`, `remote-dispatch.integration.spec.ts` (through the real gateway) |
| F6 Serious: permission contract assumes validation | Remote writes of the four permission keys and the toggle params are validated strictly before the guard check (boolean `enabled`, level enum, sandbox enum, lane schema). Raw reads use the absence sentinel. `resolveSavedCodexPermissionLevel` gets a fail-closed `invalidSettings` callback. The after-state is the actual stored, effective, live and per-lane result, with legacy-first merge and paired writes. Cases 10 and 11 run through the gate with dialog, read and write spies | 4.11.4, DA-38; 5.1 `remote-yolo-matrix.spec.ts`, `remote-dispatch.integration.spec.ts` |
| F7 Serious: prompt winner and log contracts | A permission answer through `agent:permissionResponse` (direct RPC or monitor message) is applied only when the RPC succeeded and the inner result is `{ success: true }`. Decision fields and decision words leave the resolver chain logs. Remote methods are checked against `RPC_METHOD_NAMES` before dispatch, remote correlation ids are replaced by host ids, prompt ids must match a safe pattern, and `RpcHandler.handleMessage` gets a redacted diagnostics option. The remote logger redacts before it truncates | 4.2.2, 4.11.1, 4.14, 4.15, DA-25, DA-31; 5.1 dispatcher and `rpc-handler.spec.ts` |
| F8 Serious: socket limits | A `PreAuthGate` duplex stream sits between the raw socket and `ws`: it counts every byte once (the head is fed through it) and passes nothing past the budget, so no auth success or dispatch follows an overflow. Each ping arms a pong deadline (10 s). The auth frame `v` is optional; 4400 is post-auth only | 4.3.1, 4.3.3, 4.3.4, DA-24, DA-26; 5.1 `pre-auth-gate.spec.ts`, `ws-host.spec.ts` (real upgrades), hub spec |
| F9 Serious: desktop status cannot express outcomes | Typed status view per design section 7: pairing save failure with path, double-save blocking state, removal reasons, persistent startup cause, `ports`, nullable loopback URL until bound, create reply with `kind` and refusal reasons. Manual removal uses a recheck RPC (`match`, `unreadable`, `changed`) and a confirmation bound to port, target and status revision. Status pushes use a leading and trailing throttle with a 250 ms maximum wait. The U5 toast store is a root message handler, so the toast shows with Settings closed | 4.12, DA-33, DA-35; 5.1 status, handlers and chat specs |
| F10 Serious: dispatcher order and lost remote events | The dispatcher does not flush; the caller keeps the order (child observation, then flush, then reply). With no window and a live remote client, the stream queue keeps draining to the sink. The hub filters a copy of `payload.events`. The `sendToRenderer` assertions move to B7; H3 tests the hub input in B6 | 4.2.1, 4.2.3, DA-07; 5.1 `ipc-bridge.remote-sink.spec.ts`; H3 |
| F11 Serious: raw path checks | New `http/request-target.ts` checks the raw request target before any URL parsing: absolute form, backslash, encoded separators, dot segments (also encoded), malformed percent encoding and control bytes → 404. Then per-segment decode, containment and `realpath` | 4.4 path rules, DA-32; 5.1 `request-target.spec.ts`; H2 raw requests |
| F12 Serious: real Serve result has no failure branch | E1 (measured canonical authority with port) and E2 (real WSS auth) are prerequisites for "tailnet usable"; SEC-24 needs E8 and E9 too. A runtime host-observation check withdraws the tailnet path with the required message when Serve rewrites `Host`. The spike S0 belongs to the coordinator or user, checks a free port and ownership before cleanup, and gates the merge, not B3 | O1, O6, 4.5.1 (new), 5.4, DA-34, DA-40 |
| F13 Moderate: batch ownership and commands | Batches own disjoint files; the one sequential handoff (H-1, the remote-access barrel) is named. B8a and B8b merge into B8. One lane per project at a time, so no check runs while another lane edits that project. `RemoteFireAndForgetType` moves to B1 `ports.ts`. B4 owns the `rpc-handlers` public barrel. The shared types are exported next to `rpc.types.ts:196`. The `cli-engine` command uses `jest.config.cjs`. Each lane runs its checks after its edits are complete, one heavy check at a time under the machine-wide lock. B10 and `typecheck-templates` (after B9) stay with the coordinator. The lane ban on git, `npm run verify` and `nx` stays | 5 intro, 6, DA-39 |
| F14 Moderate: traceability assertions | Section 10 and 5.1/5.2 add the named assertions: bind within 2 s, IPv4-only listen, no CLI beyond detection, root refusal before bind, forged identity headers, the manual pairing sequence, test 9 recovery with the same token, renderer-visible host-only refusal with desktop parity, and B10 delivery evidence including negative cases | 5.1, 5.2 (H10-H14), 6 B10, 7.2, 10 |
| N-1 One gate name | `checkRemoteRpc` everywhere (the free function in 4.11.1) | 4.2.2, 4.11.1 |
| N-2 Typed `originKind` | `createDevice` input types `originKind: 'tailnet' \| 'loopback'` | 4.6 |
| N-3 DA-09 binding | DA-09 states that a token is bound to an origin kind, not to one authority, and that an authority change bumps the epoch. A test proves an old-epoch token fails at a new tailnet authority | DA-09, 4.10; 5.1 service spec |
| N-4 Method count | The host-only list has 22 methods: the requirement's 16 (the MCP directory navigation is `mcpDirectory:connectOAuth`) plus 6 found in code | O10, 4.11.2 |
| N-5 Worker capabilities | `worker-capabilities.ts:36-44` maps the capability list dynamically, so B1 does not change it | 3.3, 6 B1 |

---

## 1. Open items: resolution

| # | Item | Resolution | Status | Evidence |
| --- | --- | --- | --- | --- |
| O1 | `Host` value that `tailscale serve` forwards (SEC-02) | `serve` keeps the client `Host` for TCP/HTTP backends: `r.Out.Host = r.In.Host` inside the `httputil.ReverseProxy` `Rewrite` func (Unix-socket backends get `localhost`, Ptah does not use them). It also sets `X-Forwarded-Host`, `X-Forwarded-Proto` (TLS only) and `X-Forwarded-For`. Source inspection alone does not establish the forwarded value (Gate 2 F12). P1 offers the tailnet path with the exact canonical Host check, and two measured results are prerequisites for "usable on the tailnet": E1 records the canonical authority with port that the listener received through Serve, and E2 records a real WSS authentication (5.4). Enforceable failure branches (Gate 2 round 2, finding 7): the release constant `SERVE_HOST_HEADER` (4.1), set from S0/E1, suppresses every tailnet path from startup when it is `rewritten`; the runtime host-observation check (4.5.1) withdraws every tailnet authority, persists the result across restarts and sets `local-only` with the reason "Tailnet path unavailable: Tailscale changes the Host header" when a request proves that Serve rewrote `Host`. Fail-safe: forwarded headers are never read for authorization (SEC-02); they can only withdraw access. A request with `Host: 127.0.0.1:<localPort>` and a tailnet `Origin` gets 403 on RT-03/RT-05 (test). If S0 or E1 shows a rewritten `Host`, the coordinator sets `SERVE_HOST_HEADER = 'rewritten'` and the requirement returns to requirements review (task-description SEC-02) | Verified (source); measured result required (E1, E2); fail-safe branch in code | `https://raw.githubusercontent.com/tailscale/tailscale/main/ipn/ipnlocal/serve.go`, `Rewrite` func and `addProxyForwardedHeaders`, read 2026-12-13 |
| O2 | `serve status --json` fields for the exclusivity check (R-P1-34) | `ServeConfig { TCP map[uint16]*TCPPortHandler; Web map[HostPort]*WebServerConfig; AllowFunnel map[HostPort]bool; Services map[ServiceName]*ServiceConfig; Foreground map[string]*ServeConfig }`. `TCPPortHandler { HTTPS, HTTP bool; TCPForward, TerminateTLS string }`. `WebServerConfig { Handlers map[string]*HTTPHandler }` (key = mount path). `HTTPHandler { Path, Proxy, Text, Redirect string; AcceptAppCaps }`. `HostPort` = `"<sni-name>:<port>"`, always with a colon. Mapping rules are in section 4.9. The check merges the top-level config and every `Foreground[*]` config, because a foreground `serve` session can add handlers on the same port | Verified (source) | `https://raw.githubusercontent.com/tailscale/tailscale/main/ipn/serve.go`, read 2026-12-13 |
| O3 | Minimum CLI version (R-P1-06) | 1.52.0. Ptah uses only the 1.52+ syntax (`serve --bg --https=<port> <target>`). `tailscale version` first line is parsed as `major.minor[.patch]`; anything below 1.52 or unparseable is `version-too-old` / `unknown` | Verified (doc) | KB 1242: "The CLI commands for both Tailscale Funnel and Tailscale Serve have changed in the 1.52 version of the Tailscale client" (`https://tailscale.com/kb/1242/tailscale-serve`, validated 2026-01-26) |
| O4 | `serve` off form | `off` is the add command plus `off`; "all original flags are required", the target is optional. Ptah stores the exact add argv in the ownership record and runs `[...argv, 'off']` | Verified (doc) | KB 1242 `[off]` section |
| O5 | `serve status` permission per OS (K13) | No OS matrix can be run here. Classification is fail-safe: a non-zero exit whose output matches the permission patterns (`access denied`, `permission denied`, `Access is denied`, `must be root`, `sudo`, `operator`) is `permission-denied`; any other failure or a timeout is `unknown`. Both keep the host at `local-only`, apply nothing, remove nothing, and show the manual steps. Ptah never elevates. The manual checklist records the OS and whether `serve status --json` needed elevation | Assumed + fail-safe | `research-report.md` section 8 (S3, S5) |
| O6 | WebSocket upgrade through `serve` (K14) | `serve` proxies with Go `httputil.ReverseProxy`, which handles `101 Switching Protocols` in the standard library; the read part of `serve.go` shows `EnableFullDuplex()` but no explicit upgrade code. Fail-safe: the bridge stops after 5 failed upgrades with a 200 session check (R-P1-24); P1 exit requires recorded WSS evidence (E2); the spike S0 runs on a Tailscale host, owned by the coordinator or the user, not by a lane (section 5.4, DA-40) | Assumed + fail-safe; measured by S0/E2 | `https://go.dev/src/net/http/httputil/reverseproxy.go` (`handleUpgradeResponse`), research S7/S8 |
| O7 | HTTPS certificates off | `tailscale status --json` `CertDomains` empty or absent, or a `serve` output that contains a `login.tailscale.com/f/` consent URL or "not enabled", gives `https-disabled`. The desktop shows the consent URL that the CLI printed (desktop-only path) | Assumed + fail-safe (missing field = `https-disabled`) | ipnstate `Status.CertDomains` (research S6 family) |
| O8 | Largest legal inbound payload vs 32 MiB (SEC-19) | One image is at most 5 MiB decoded (`MAX_IMAGE_SIZE_BYTES`, `libs/shared/src/lib/utils/image-media-type.ts:26`), 6.67 MiB in base64. A lane turn takes at most 8 images (`LANE_TURN_MAX_IMAGES`, `libs/shared/src/lib/types/agent-messaging.types.ts:124`), about 53.4 MiB of base64. The main chat composer has no image count limit on the RPC side (`composer-attachments.service.ts:97-107` checks size only; the picker cap of 10 in `file-rpc.handlers.ts:37` is host-only in P1). Decision DA-11: keep 32 MiB (about 4 full-size images per message) for host memory safety (8 sockets x 32 MiB worst case). The bridge checks the serialized size before `send` and fails that RPC locally with "Message too large for a remote connection. Send fewer images.", so the socket is not closed. The host still closes over-limit messages with 1009. P2 upload (R-P2-05) moves attachments off WebSocket frames | Verified (code) + decision | file:line in this row |
| O9 | `agentOrchestration.codexAutoApprove` effect (R-P1-21, SEC-12, round-3 note 4) | Static reader audit (full-repository `ptah_grep codexAutoApprove`): code readers are `agent-rpc.handlers.ts:445` (returned by `agent:getConfig`), `agent-rpc.handlers.ts:1888` (settings migration copies it), `settings-export.types.ts:84` (export/import key list). No Codex lane, adapter or approval code reads it. `apps/ptah-docs/src/content/docs/providers/codex.md:66` still says it controls approvals (stale doc, P4 item). Decision DA-13: P1 keeps the refusal unchanged (remote `settings:set` of the key and remote `agent:setConfig` with the field are refused whole with `REMOTE_FORBIDDEN`). The audit is recorded, but the refusal is not lifted, per round-3 note 4 | Verified (static audit); refusal kept | grep output above |
| O10 | Full host-only method list (R-P1-22) | Section 4.11.2 lists 22 methods (revision 1 said 25 by mistake): the requirement's 16 (its "MCP directory external navigation" is `mcpDirectory:connectOAuth`) plus 6 found here (`auth:codexLogin`, `agent:openCliSignIn`, `provider:startAccountSignIn`, `editor:openFile`, `editor:openWorkspace`, `editor:openMerge`). A revision 2 grep of native-effect calls (`openExternal`, `showOpenDialog`, `showSaveDialog`, `openFiles`, `openOAuthUrl`, `openTerminal`, `reloadWindow`, `relaunch`) in `libs/backend` and `apps/ptah-electron/src` found no other RPC-reachable site: the rpc-handlers sites are `file-rpc`, `workspace-rpc` (`workspace:addFolder`), `settings-rpc`, `persistence-rpc` (`db:openBindingFolder`), `mcp-directory-rpc`, `artifact-rpc` and `auth/interactive-login-methods.ts:51` (`auth:codexLogin`); `setup-wizard.service.ts:107` reloads on the `SETUP_WIZARD_COMPLETE` message type, which the remote fire-and-forget allowlist excludes | Verified (code) for the listed methods; the list stays a lower bound until the P2 registry | `mcp-directory-rpc.handlers.ts:165,251`, `codex-login.service.ts:325`, `auth-rpc.handlers.ts:84`, `cli-setup-rpc.handlers.ts:7,89`, `provider-account-rpc` `startAccountSignIn` (`ElectronUserInteraction.openOAuthUrl`), `rpc.types.ts:3932-3934` |
| O11 | CSP `connect-src 'self'` and `wss:` | CSP Level 3 matches same-origin `ws:`/`wss:` with `'self'`, but older WebKit did not. Decision DA-14: the host always serves the browser variant of the meta policy with the exact `wss://<canonical host>` (or `ws://` on loopback) added to `connect-src`. The Electron file stays unchanged | Assumed + fail-safe | R-P1-33 allows this variant |
| O12 | Visual review in Electron for `/pair` and the overlay (R-P1-27) | Use the existing Ptah Electron browser capability (`ElectronBrowserCapabilities`, a `BrowserWindow`) with its `allowLocalhost` session option (`apps/ptah-electron/src/services/electron-browser-capabilities.ts:76-82`) to load `http://127.0.0.1:<devLocalPort>/pair` and take screenshots (`ptah_browser_navigate`, `ptah_browser_screenshot`). No new code | Verified (code) | file:line in this row |

---

## 2. Round-3 architecture notes (binding)

| Note | How the plan answers it | Where |
| --- | --- | --- |
| 1. P3 stream resumption | Out of P1. Carried as a forward constraint with the exact test cases | Section 8 |
| 2. Loopback credentials bound to the listener instance (R-P1-34, T5) | Each bind of the listener creates a random 128-bit `listenerInstanceId` (memory only). A loopback-paired record stores the id of the instance that issued it. Token check: a loopback record is valid only when `record.listenerInstanceId === current.listenerInstanceId`. After a crash and a restart, every old loopback token is refused (`revoked`) before the first request, with no store write needed. Tailnet records carry no instance id and stay valid subject to epoch, expiry and preflight. Preflight step 1 also marks stale loopback records revoked in the store queue (cleanup only; correctness does not depend on it). Tests: abrupt termination (no shutdown hook), restart with the port free, old loopback token refused over HTTP and WSS, eligible tailnet token accepted | 4.6, 5.1 (`device-store.spec.ts`, `remote-access-host.integration.spec.ts` case H9) |
| 3. 180 s freshness = temporary suspension; persist last verified authority | The allowlist computes freshness on demand: the managed authority is allowed only while `now - lastPassedCheckAt <= 180_000`. An older pass makes new requests and upgrades at that authority get 403; open sockets stay; no epoch bump; the next pass restores it. Only a confirmed origin change or a confirmed foreign handler bumps the epoch. `lastVerifiedAuthority` (authority, mode, time) is persisted in the settings store on every passed check and is never cleared by quit or mapping removal. Whenever `status --json` gives `Self.DNSName` (also when `serve status` is unreadable), Ptah compares `Self.DNSName:tailnetPort` with it before it writes a new value; a difference while live device records exist is a loss of trust (epoch bump), and the new authority is persisted only after the bump is saved. A lost or unreadable history while tailnet devices survive is an implicit pending sign-out (4.7.1). Tests: freshness expiry (test 9, recovery with the same token), DNS change between starts after the mapping was removed at quit, DNS change with an unreadable `serve status`, CLI recovery from manual mode, manual-to-managed with equal authority (no bump) and with a different authority (bump), lost history with surviving devices | 4.7, 4.7.1, 4.10, 5.1 (`exposure-monitor.spec.ts`, `remote-access.service.spec.ts`) |
| 4. Keep the `codexAutoApprove` refusal | Kept. Audit recorded in O9. Not lifted in P1 | 4.11 |
| 5. P1 exit evidence | Section 5.4 is the checklist. A loopback-only run cannot satisfy it. E1 (measured `Host` authority with port) and E2 (real WSS authentication through Serve) are prerequisites; E1-E7 prove the exit criteria; SEC-24 also needs E8 and E9. Missing evidence = "unverified on the tailnet", and the coordinator asks the user to run it before the P1 phase PR merges | 5.4 |

---

## 3. Component map

### 3.1 Dependency direction

```
apps/ptah-extension-webview (renderer, unchanged build)        apps/ptah-electron/src/assets/remote-access/*.js
   └─ libs/frontend/chat (U1/U2 section)                          (browser bridge + /pair page, plain JS,
        └─ libs/frontend/core (VSCodeService.isRemoteClient)        served by the host, no imports)
             └─ libs/shared (types, RPC names, push types)

apps/ptah-electron (scope:electron, type:app)  ── composes ──►  libs/backend/remote-access (NEW, scope:electron, type:feature)
   │  ipc/renderer-message-dispatcher.ts (extracted)                 │  http/ws host, pairing, device store, tailscale,
   │  ipc/ipc-bridge.ts (push sink tap)                              │  service, RemoteAccessRpcHandlers, remote RPC gate
   │  remote-access/* (Electron ports, wiring)                       ├──► libs/backend/vscode-core   (RpcHandler, Logger, TOKENS)
   │                                                                 ├──► libs/backend/rpc-handlers (RemotePermissionRefusal type only)
   ├──► libs/backend/rpc-handlers (caller context, permission guard, manifest)
   │        ├──► libs/backend/vscode-core
   │        └──► libs/shared, libs/backend/platform-core
   └──► libs/shared, libs/worker-protocol (pairing-code format)  ◄── also used by remote-access
```

Rules:

- `remote-access` never imports `electron`. Electron facts (paths, `powerMonitor`, uid, logger)
  arrive through the `RemoteAccessPlatform` port (4.2). The lib runs in plain Jest.
- `rpc-handlers` never imports `remote-access` (scope:extension cannot depend on scope:electron,
  `eslint.config.mjs:293-296`). The manifest refers to the method names in `libs/shared` only;
  the handler class arrives through the Electron host profile (`host.remoteAccess`), the same as
  `host.remoteMachines` (`manifest.ts:643-646`, `rpc-host-profile.ts:57,64`).
- No circular dependency: `remote-access` → `rpc-handlers` → `vscode-core` → `shared`;
  `apps/ptah-electron` → all of them.
- Type constraints hold: `type:app` → `type:feature`/`type:util`; `type:feature` →
  `type:feature`/`type:util` (`eslint.config.mjs:370-390`). `worker-protocol` is
  `scope:shared, type:util` (`libs/worker-protocol/project.json:6`).
- `ws` is already a dependency (`package.json:149`, `apps/ptah-electron/package.json:56`), and
  `build-main` keeps npm packages external (`thirdParty: false`, `apps/ptah-electron/project.json:35`).
  No new dependency.

### 3.2 New Nx project `@ptah-extension/remote-access`

Scaffold copied from `libs/backend/remote-machines` (`project.json`, `tsconfig.json`,
`tsconfig.lib.json`, `tsconfig.spec.json`, `jest.config.ts`, `eslint.config.mjs`,
`package.json`, `src/index.ts`). Tags `["scope:electron", "type:feature"]`. Path alias in
`tsconfig.base.json`: `"@ptah-extension/remote-access": ["./libs/backend/remote-access/src/index.ts"]`.
`typecheck` target: `tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json`.

Why a lib and the tag: decision DA-01.

### 3.3 Files

Legend: N = new, C = changed. Owning project in brackets.

#### Shared contracts [`@ptah-extension/shared`]

| File | N/C | Responsibility | IDs |
| --- | --- | --- | --- |
| `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts` | N | `REMOTE_ACCESS_RPC_PREFIX = 'remoteAccess:'`, `REMOTE_ACCESS_RPC_METHOD_NAMES`, `RemoteAccessRpcMethodRegistry`, zod param schemas (strict), status view model, create/enable/sign-out/recheck result unions, push payload types (4.12) | R-P1-05, R-P1-20, R-P1-26, R-P1-31 |
| `libs/shared/src/lib/types/rpc.types.ts` | C | `export * from './rpc/rpc-remote-access.types';` next to the machines export (`rpc.types.ts:194-196`); merge `RemoteAccessRpcMethodRegistry` into `RpcMethodRegistry` and add the names to `RPC_METHOD_NAMES` (`rpc.types.ts:4436`), the same way as `rpc-machines.types.ts` | R-P1-05 |
| `libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts` | C | Add `HOST_ONLY`, `REMOTE_FORBIDDEN`, `REMOTE_YOLO_FORBIDDEN` to `RPC_USER_ERROR_CODES` (DA-02) | R-P1-05, R-P1-21, R-P1-22 |
| `libs/shared/src/lib/types/messages/message-constants.ts` | C | `REMOTE_ACCESS_STATUS_CHANGED`, `REMOTE_ACCESS_DEVICE_PAIRED`, `REMOTE_ACCESS_PAIRING_CODE_ENDED` in `MESSAGE_TYPES` (values `remoteAccess:statusChanged`, `remoteAccess:devicePaired`, `remoteAccess:pairingCodeEnded`); `REMOTE_ACCESS_PUSH_PREFIX = 'remoteAccess:'`; `isRemoteAccessMessageType(type)` (prefix test, used by the hub filter and the replay exclusion) | R-P1-20, R-P1-31, SEC-16 |
| `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts` [`agent-sdk`, B7] | C | `handleQuestionResponse` returns the `registry.resolve` boolean (DA-18). The unknown-request warning (`:287-289`) keeps the id only | R-P1-32 |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` [`agent-sdk`, B7] | C | `handleQuestionResponse` returns that boolean. Decision disclosure removed from logs (4.14): the `Permission response received` record (`:1560-1578`) loses `route`, `interrupt` and `decision`; the approved, denied-with-message and hard-denied lines (`:1598-1601`, `:1610-1617`, `:1651-1658`) become one neutral line `Permission request <id> resolved for tool <name>` with no `decision` field. The host-closure line (`:1626-1634`) keeps `origin` (host state, not answer content) and drops `decision`. Behavior and return values do not change | R-P1-32, SEC-16 |
| `libs/shared/src/lib/types/permission.types.ts` (`ISdkPermissionHandler`, `:138`, method at `:162`) [`shared`, B7] | C | Signature `handleQuestionResponse(response): boolean`. Only `SdkPermissionHandler` implements it (`sdk-permission-handler.ts:230`). Callers that ignore the result (`cli-fire-and-forget-handler.ts:69`, `webview-message-handler.service.ts:368`) and `jest.fn()` fakes stay valid, so no other file changes | R-P1-32 |
| `libs/backend/vscode-lm-tools/src/lib/permission/permission-prompt.service.ts` [`vscode-lm-tools`, B7] | C | `resolveRequest` log (`:203-206`) drops `decision`; the rule log (`:196-199`) reads `Permission rule saved` with id and tool name | R-P1-32, SEC-16 |

#### RPC surface registration [`vscode-core`, `rpc-handlers`, `cli-engine`, `worker-runtime`]

| File | N/C | Responsibility | IDs |
| --- | --- | --- | --- |
| `libs/backend/vscode-core/src/messaging/rpc-handler.ts` | C | Add `'remoteAccess:'` to `ALLOWED_METHOD_PREFIXES` (`rpc-handler.ts:52-107`). Add an optional second parameter `handleMessage(message, options?: { diagnostics?: 'default' \| 'redacted' })`. `redacted` (remote calls only, 4.15): the debug lines, the user-error warning (`:266-276`) and the failure log (`:291`) hold the method and the host correlation id only, never `error.message`; the Sentry report gets a sanitized copy (message `Remote RPC handler failed: <method>`, original `name`, stack frames without the message line); the slow-handler breadcrumb is unchanged (method, duration, host id). `default` keeps today's behavior byte for byte | R-P1-05, SEC-16 |
| `libs/backend/rpc-handlers/src/lib/host-profile/capabilities.ts` | C | Add capability `'remoteAccess'` | NFR-06 |
| `libs/backend/rpc-handlers/src/lib/host-profile/host-profile.ts` | C | Default `remoteAccess: false` | NFR-06 |
| `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` | C | Host-owned entry `{ key: 'host.remoteAccess', methods: REMOTE_ACCESS_RPC_METHOD_NAMES, requires: ['remoteAccess'] }` | R-P1-05 |
| `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts` | C | Add `'remoteAccess'` with the reason "desktop-only remote browser host" | NFR-06 |
| `libs/backend/worker-runtime/src/lib/capabilities/worker-capabilities.ts` | No change | `worker-capabilities.ts:36-44` maps the capability list dynamically (Gate 2 note) | NFR-06 |

#### Permission ceiling seam [`@ptah-extension/rpc-handlers`]

| File | N/C | Responsibility | IDs |
| --- | --- | --- | --- |
| `libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.ts` | N | Source scope (4.11.3): `runWithRpcSource`, `currentRpcSource`, `runDetached`; the source is valid only while its dispatch is active (precedent `mcp-request-context.ts:64-80`) | R-P1-21 |
| `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.ts` | N | Raw reads with the absence sentinel, strict remote validators, normalizers: `savedPermissionFields`, `laneFields`, `introducesYolo` (4.11.4) | R-P1-21, SEC-12 |
| `libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.ts` | N | One FIFO for all permission-bearing writes, explicit transaction handle, no implicit reentry; remote-only check; `RemotePermissionRefusal` | R-P1-21, K17 |
| `libs/backend/rpc-handlers/src/lib/remote-access/index.ts` | N | Barrel | - |
| `libs/backend/rpc-handlers/src/index.ts` | C | Public barrel: re-export the remote-access barrel (B4 owns this file) | - |
| `libs/backend/rpc-handlers/src/lib/di/register.ts` | C | Register `PermissionTransitionGuard` as a singleton | - |
| `libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts` | C | Extract `normalizeCliLaneDefaults(rawDefaults, rawLegacy)` from `readCliLaneDefaults` (`:43-52`) and `nextCliLaneDefaultsWrite(rawDefaults, rawLegacy, patch, legacyMode, capabilities)` from `saveCliLaneDefaults` (`:118-125`, returns the exact `writes` list); both old functions call them, so the legacy-first merge and the paired writes stay one implementation. Export `readRaw` as `readRawLaneSetting` for the guard | R-P1-21 |
| `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts` | C | `config:autopilot-toggle`: capture the source at entry, body inside `guard.serialize(source, ...)`; remote params validated strictly (4.11.4); check before any write; rethrow `RemotePermissionRefusal` before the error log and Sentry capture (`:462-471`) | R-P1-21 cases 1, 9 |
| `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts` | C | `settings:set` of a permission key: capture the source at entry, inside `guard.serialize(source, ...)` with validation and the check; rethrow `RemotePermissionRefusal` (`:242-246`); desktop `settings:import` apply inside `guard.serialize` (serialization only) | R-P1-21 cases 2, 3, 7 |
| `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts` | C | `agent:setConfig`: capture the source at handler entry (`:816`, before `setConfigQueue.then`) and pass it to `applySetConfig(params, source)`; when `codexSandboxMode` or `cliLaneDefaults` is present, `applySetConfig` runs inside `guard.serialize(source, ...)`; check right after `validateCliLaneDefaultsPatch` (`:922-936`) and before the first write (`:971`); rethrow `RemotePermissionRefusal`. `agent:permissionResponse` debug log (`:1311-1314`) drops `decision` | R-P1-21 cases 4-6, 8; R-P1-32 |
| `libs/backend/rpc-handlers/src/lib/chat/codex-host/native-session-controls.ts` | No change | Its only RPC-reachable caller is `config:autopilot-toggle` (`config-rpc.handlers.ts:390,413` are the only production `.setPermission(` calls in `rpc-handlers`; `session-runtime-router.ts:47-48` routes them), which runs inside the guard. The lock order of 4.11.4 holds without a change; B4 proves it with `permission-lock-order.spec.ts` | R-P1-21, K17 |

#### Remote host [`@ptah-extension/remote-access`, NEW]

All paths under `libs/backend/remote-access/src/lib/`.

| File | Responsibility | IDs |
| --- | --- | --- |
| `remote-access.constants.ts` | The one security constants module: ports, lifetimes, limits, close codes, timings, storage file names (4.1) | NFR-10, R-P1-04, R-P1-11 |
| `ports.ts` | `RemoteAccessPlatform`, `RemoteRendererGateway`, `RemotePushSink`, `DesktopNotifier`, `Clock`, `REMOTE_FIRE_AND_FORGET_TYPES` and `RemoteFireAndForgetType` (4.2) | R-P1-11, R-P1-12, R-P1-31 |
| `log.ts` | `[remote-access]` structured logger with a field allowlist; redaction before truncation (4.15) | NFR-05, SEC-16 |
| `atomic-file.ts` | Owner-only durable atomic write: 0600 temp `wx`, write, `fsync` of the file, close, rename, `fsync` of the directory on POSIX; the result names the failure stage (`before-rename` or `after-rename`, 4.7). Adapted from `worker-runtime/src/lib/atomic-file.ts:10-27`, which has no flush (DA-01 explains the copy) | R-P1-30, SEC-07 |
| `http/origin-policy.ts` | Canonical authority and origin parsing; `AllowedAuthorities` with freshness (4.5) | SEC-02, SEC-03, R-P1-29 |
| `http/host-observation.ts` | Host-rewrite detection that can only withdraw the managed authority (4.5.1) | SEC-02, O1 |
| `http/request-target.ts` | Raw request target check before any URL parsing; segment decode (4.4) | SEC-18, R-P1-09 |
| `http/route-table.ts` | RT-01..RT-07 rows and the ordered classifier (4.4) | R-P1-09, SEC-04 |
| `http/static-files.ts` | Root containment of decoded segments, `realpath` check, MIME map, cache class | SEC-17, SEC-18 |
| `http/renderer-html.ts` | Browser variant of `renderer/index.html` (bridge injection, deferred module scripts, explicit `ws(s)` connect-src) (4.13.1) | R-P1-10, R-P1-33 |
| `http/security-headers.ts` | Headers per response class | SEC-17, R-P1-33 |
| `http/http-host.ts` | `node:http` server bound to the literal `127.0.0.1`; request and upgrade entry; timeouts | SEC-01, R-P1-09 |
| `http/pairing-endpoint.ts` | RT-03 body limits, content type, exchange orchestration with the admission generation, responses (4.8) | R-P1-16, R-P1-30, SEC-06 |
| `http/session-endpoint.ts` | RT-04 bearer check | R-P1-24, R-P1-18 |
| `ws/frames.ts` | Client frame schemas and host frame types (4.3) | R-P1-11, NFR-10 |
| `ws/pre-auth-gate.ts` | Duplex stream between the raw socket and `ws`: counts each byte once until `auth:ok`, passes nothing past the budget (4.3.4, DA-24) | SEC-19 |
| `ws/remote-client.ts` | One socket: auth state, device, deadline, backlog-aware send, close | R-P1-11, R-P1-12, R-P1-18 |
| `ws/remote-client-hub.ts` | Socket registry, limits, heartbeat with pong deadline, deadline timer, push fan-out (implements `RemotePushSink`), close-all | R-P1-12, R-P1-25, R-P1-31 |
| `ws/ws-host.ts` | Upgrade handling through the gate, auth timeout, auth handshake, frame routing | R-P1-11, SEC-19 |
| `ws/remote-rpc-dispatch.ts` | Steps 2-5 of 4.2.2 for one authenticated frame: deadline, `checkRemoteRpc`, host correlation id, gateway call, reply. Exported so the Electron integration spec runs the real path | R-P1-11, R-P1-21, R-P1-22, SEC-16 |
| `policy/remote-rpc-gate.ts` | P1 interim dispatch gate `checkRemoteRpc`: known method, admin prefix, host-only list, `codexAutoApprove` rule, prompt-answer id rule; `isRemoteFireAndForget`; secret-safe id rule `isSafeRemoteId` (4.11) | R-P1-05, R-P1-11, R-P1-21, R-P1-22 |
| `pairing/pairing-code-manager.ts` | One active code bound to its scope, salted hash, timing-safe compare, attempts, global pause (4.8) | R-P1-15, SEC-05, SEC-06 |
| `service/admission-control.ts` | Synchronous admission generation, unsettled-bump counter, process-life deny-all and suspension for sign-out, trust loss and disable (4.8.1) | R-P1-19, R-P1-30, R-P1-34 |
| `store/device-tokens.ts` | Token mint, parse, hash, timing-safe verify | SEC-07 |
| `store/device-store.ts` | Device records, credential epoch, serialized queue, fail closed | R-P1-17, R-P1-19, R-P1-30, R-P1-34 |
| `store/remote-access-settings-store.ts` | Enabled flag, ownership record, manual origin, pending sign-out marker, last verified authority, host observation; load classification (4.7.1) | R-P1-03, R-P1-05, R-P1-07, R-P1-29 |
| `tailscale/tailscale-cli.ts` | CLI location per OS, argv-only runner (5 s timeout, 1 MiB output cap), argument builder | R-P1-06, SEC-14, SEC-15 |
| `tailscale/tailscale-state.ts` | State classification from `version`, `status --json`, `serve status --json` | R-P1-06, R-P1-08 |
| `tailscale/serve-config.ts` | Defensive parse of `serve status --json` into an entry list; `evaluateExposure` (Funnel, free, owned, manual, conflict, unknown) for the managed and the manual authority (4.9.3) | R-P1-28, R-P1-34, SEC-14 |
| `tailscale/serve-mapping.ts` | Apply, reuse, verify, verified removal, manual recheck, generation (4.9.4) | R-P1-07, SEC-11 |
| `service/exposure-monitor.ts` | 60 s single-flight check loop, freshness, loss-of-trust detection, CLI recovery | R-P1-28, R-P1-34, NFR-03, NFR-04 |
| `service/remote-access.service.ts` | Orchestrator state machine: enable, start, preflight, disable, shutdown, sign-out, epoch bump, pairing code issue with a fresh check, desktop notifications | R-P1-01..08, R-P1-15, R-P1-19, R-P1-20, R-P1-28..30, R-P1-34 |
| `service/remote-access-status.ts` | Status view model builder (desktop-only data, 4.12) and the status revision counter | R-P1-20, R-P1-26 |
| `service/status-publisher.ts` | Leading and trailing throttle (250 ms maximum wait) for `remoteAccess:statusChanged` | R-P1-20 |
| `remote-access-rpc.handlers.ts` | `RemoteAccessRpcHandlers` (host-owned manifest entry) | R-P1-05 |
| `remote-access.tokens.ts` | DI token `REMOTE_ACCESS_SERVICE` | - |
| `src/index.ts` | Public API. B1 creates it with constants and ports; B6 adds service, handlers, tokens, `createRemoteAccessService` and `dispatchRemoteRpc` (handoff H-1, section 6) | - |

#### Electron integration [`ptah-electron`]

| File | N/C | Responsibility | IDs |
| --- | --- | --- | --- |
| `apps/ptah-electron/src/ipc/renderer-message-dispatcher.ts` | N | Extracted from `IpcBridge`: `dispatchRpc(call, options)` (the `RpcHandler.handleMessage` call and the prompt-answer log for `agent:permissionResponse`; no flush, no reply envelope) and `dispatchFireAndForget(type, msg, source)` (the switch of `ipc-bridge.ts:688-893`, same schemas) plus prompt-answer logging (4.14). The agent monitor answer calls `agent:permissionResponse` with a host correlation id `m-<counter>`, never `payload.requestId` (today `ipc-bridge.ts:845-849`) | R-P1-11, R-P1-32, NFR-10, SEC-16 |
| `apps/ptah-electron/src/ipc/ipc-bridge.ts` | C | Delegate to the dispatcher inside `runWithRpcSource({ kind: 'desktop' })` for both message forms (sender checks, child-window refusals, child observation, flush order, reply build, replay taps and `SETUP_WIZARD_COMPLETE` stay here). Replay exclusion before capture (4.2.4). Add `setRemotePushSink(sink: RemotePushSink \| null)` and `flushPendingPushes()` (public alias of `flushStreamQueue` for the gateway); call `sink.deliver(message)` in `sendDirectMessage` and in `flushStreamQueue` (single and batch) before the window lookup; with no window and `sink.hasLiveClients()`, keep draining the stream queue to the sink (4.2.3). Desktop return values and batching do not change | R-P1-12, R-P1-23, SEC-16 |
| `apps/ptah-electron/src/replay/replay-recorder.ts` | C | Exports `isReplayExcludedRpc(method)` (`remoteAccess:*` and `agent:permissionResponse`, 4.2.4). Second line of defense: `recordRpcCall` and `recordRpcResult` ignore replay-excluded methods and delete any pending entry for them; `recordPush` drops `remoteAccess:*` pushes and filters them out of a batch copy | SEC-16, R-P1-32 |
| `apps/ptah-electron/src/services/diagnostics/log-redaction.ts` | C | Add the device token shape `ptr1\.[0-9A-HJKMNP-TV-Z]{12}\.[A-Za-z0-9_-]{43}` and the bare `ptr1.` prefix to `SECRET_TEXT_PATTERNS` (persistent Electron log, hang log and replay sanitizer use this module). The pairing code shape is not added here: it would redact unrelated ids; the code never reaches a log by construction (4.15) | SEC-16 |
| `apps/ptah-electron/src/remote-access/electron-remote-platform.ts` | N | `RemoteAccessPlatform` from Electron: `userData`, `__dirname`-based renderer and asset dirs, `isDevInstance` (`startup-config-ipc.ts:63-65`), `process.getuid`, `powerMonitor` resume | R-P1-04, SEC-21, R-P1-18 |
| `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts` | N | `RemoteRendererGateway`: `runWithRpcSource(remote, ...)` around both message forms; `dispatchRpc` = dispatcher call with `{ diagnostics: 'redacted' }`, then `ipcBridge.flushPendingPushes()`, then the reply envelope (caller-owned flush, 4.2.1); fire-and-forget through the dispatcher; `readStartupConfig` (`startup-config-ipc.ts:115`) mapped to `RemoteStartupConfig` | R-P1-11, R-P1-14 |
| `apps/ptah-electron/src/remote-access/remote-access-composition.ts` | N | DI registration (`REMOTE_ACCESS_SERVICE`, `RemoteAccessRpcHandlers`), `wireRemoteAccess(container, ipcBridge, coordinator)` (attach gateway, sink, desktop notifier, start when enabled after boot) | R-P1-01, R-P1-03 |
| `apps/ptah-electron/src/di/phase-4-handlers.ts` | C | Call the composition registration next to `MachinesService` (`:282`) | - |
| `apps/ptah-electron/src/activation/bootstrap.ts` | C | After `ipcBridge.initialize()` (`:541-557`): construct the dispatcher, pass it to `IpcBridge`, call `wireRemoteAccess` | R-P1-12 |
| `apps/ptah-electron/src/activation/wire-runtime.ts` | C | Start remote access (off-state cleanup or automatic start) in the post-window phase, next to `reconnectRemoteMachines` (`:397`) | R-P1-01, R-P1-03, R-P1-07 |
| `apps/ptah-electron/src/activation/boot-coordinator.ts` | C | `refs.remoteAccess: RemoteAccessShutdown \| null` (`:121,269` precedent) | SEC-11 |
| `apps/ptah-electron/src/activation/shutdown.ts` | C | `requiresDeferredDisposal` true when `refs.remoteAccess?.hasShutdownWork()`; deferred path awaits `shutdown({ budgetMs: 5000 })`; synchronous path calls `closeNow()` (sockets 4410 `quit`, listener stop, record kept) | R-P1-07, SEC-11 |
| `apps/ptah-electron/src/rpc-host-profile.ts` | C | `remoteAccess: true`; `'host.remoteAccess': RemoteAccessRpcHandlers` | R-P1-05 |

#### Browser assets [`ptah-electron`, shipped by the existing `build-main` assets glob]

The `build-main` target copies `apps/ptah-electron/src/assets/**` to `assets/`
(`project.json:95-99`). Plain JavaScript, no bundler, same precedent as
`assets/preparing-workspace.js`. Specs live outside `assets/` because every file there ships
(`activation/preparing-workspace-shell.spec.ts:4-5`).

| File | N/C | Responsibility | IDs |
| --- | --- | --- | --- |
| `apps/ptah-electron/src/assets/remote-access/bridge.js` | N | Browser bridge: globals, storage, WS auth, module loading, push dispatch, close precedence, reconnect, overlay states (4.13) | R-P1-10, R-P1-13, R-P1-14, R-P1-24, SEC-08 |
| `apps/ptah-electron/src/assets/remote-access/overlay.css` | N | U4 styles (from `design-spec.md`) | R-P1-26 |
| `apps/ptah-electron/src/assets/remote-access/pair.html` | N | U3 markup, no inline script or style | R-P1-16 |
| `apps/ptah-electron/src/assets/remote-access/pair.js` | N | Pairing form, storage probe, `POST /api/pair`, token write (only writer) | R-P1-16, SEC-08 |
| `apps/ptah-electron/src/assets/remote-access/pair.css` | N | U3 styles (from `design-spec.md`) | R-P1-16, NFR-09 |

#### Renderer [`@ptah-extension/core`, `@ptah-extension/chat`]

| File | N/C | Responsibility | IDs |
| --- | --- | --- | --- |
| `libs/frontend/core/src/lib/services/vscode.service.ts` | C | `WebviewConfig.isRemoteClient?: boolean`; getter `isRemoteClient` | R-P1-10, R-P1-31 |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access.store.ts` | N | Desktop state, `providedIn: 'root'`, implements `MessageHandler` for the three `remoteAccess:*` push types: `remoteAccess:*` RPC calls, status, countdown, and the U5 toast signal "New device paired: <label>". Because it is a root message handler, the toast shows with Settings closed (DA-33). In a remote client it calls no RPC and ignores pushes | R-P1-20, R-P1-26, R-P1-31 |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-toast.component.ts` | N | U5: text-only toast (`role="status"`, 5 s) with the visual classes of `settings-toast.component.ts`, reading the store signal. The existing settings toast lives only inside Settings (`settings.component.html:203`, its service is page-provided, `settings-save-feedback.service.ts:88-90`), and the app-shell snackbar is for attention requests, so neither fits (DA-33) | R-P1-20 |
| `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` | C | Host `<ptah-remote-access-toast />` once, next to `<ptah-notification-snackbar>` (`:434`), only when not a remote client | R-P1-20, R-P1-31 |
| `apps/ptah-extension-webview/src/app/app.config.ts` | C | `{ provide: MESSAGE_HANDLERS, useExisting: RemoteAccessStore, multi: true }` next to `PlanLimitsStore` (`app.config.ts:465`) | R-P1-20 |
| `libs/frontend/chat/src/lib/settings/index.ts` | C | Export `RemoteAccessStore` and `RemoteAccessToastComponent` (the chat public barrel re-exports `./lib/settings`, `libs/frontend/chat/src/index.ts:14`) | R-P1-20 |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.ts` (+ template/styles per `design-spec.md`) | N | U1 | R-P1-26, R-P1-02, R-P1-07, R-P1-08, R-P1-29 |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.ts` | N | U2 | R-P1-15 |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-remote-hint.component.ts` | N | Static text "Manage remote access on the desktop" for a remote client | R-P1-31 |
| `libs/frontend/chat/src/lib/settings/advanced-settings.component.ts` | C | Insert the section (Electron and not remote) or the hint (remote) | R-P1-26, R-P1-31 |

### 3.4 Electron behavior that must not change (G7, R-P1-10, R-P1-23, R-P1-33)

- `apps/ptah-electron/src/preload.ts`: no change.
- `apps/ptah-electron/scripts/copy-renderer.js` and `loadFile`: no change. The browser variant is
  built at serve time.
- `IpcBridge`: sender policy, child-window allowlist, `get-state`/`set-state`, `diag:cpu-profile`,
  and desktop push return values stay. The desktop RPC order stays: replay call tap,
  `handleMessage`, child `observeResult`, `flushStreamQueue`, reply, replay result tap
  (`ipc-bridge.ts:604-639`). The dispatcher extraction is a move; the existing
  `ipc-bridge.*.spec.ts` suites must pass unchanged, except for the log assertions named in
  DA-25 if any spec asserts them.
- With remote access off, the sink is `null`: `sendDirectMessage` and `flushStreamQueue` do one
  null check more and nothing else. The replay exclusion of `remoteAccess:*` and
  `agent:permissionResponse` applies also with remote access off, because the desktop admin RPCs
  and desktop prompt answers exist in every Electron run.
- VS Code extension and CLI: capability `remoteAccess` is off; `cli-engine` lists it as
  expected-absent; `platform-cli` is untouched.

### 3.5 Direct `webContents.send` sites (R-P1-12)

P1 routes none of them through the bridge. All are desktop-window by nature. P3 decides
targeting (R-P3-02).

| Site | Channel / type | P1 decision | Reason |
| --- | --- | --- | --- |
| `activation/workspace-restore.ts:172,187` | `to-renderer` workspace restore | Desktop only | Boot-time; the remote client reloads and pulls state |
| `menu/application-menu.ts:197` | `rpc:invoke` | Desktop only | Native menu of the desktop window |
| `menu/application-menu.ts:283` | `to-renderer` menu navigation | Desktop only | Native menu (R-P3-02 menu navigation) |
| `activation/boot-progress-publisher.ts:126` | boot progress | Desktop only | Boot shell (R-P3-02) |
| `activation/recovery-mode-ipc.ts:94` | recovery reply | Desktop only | Sender reply in recovery mode |
| `windows/display-window.ts:316`, `windows/git-window.ts:180` | child state/scope | Desktop only | Child windows |
| `activation/bootstrap.ts:345-348` (`sendToRenderer` capability of the attention notification ports, next to `revealWindow`, `isRendererReady`) | `to-renderer` attention open-target message | Desktop only | Opens a target after a click on a desktop OS notification (B7 confirms the message type by reading the consumer of this port) |
| `activation/bootstrap.ts:193,392` (window handle `send`) | service channels | Desktop only | Window handles for desktop services |
| `platform-electron/.../electron-user-interaction.ts:199,220,269,276,285` | `show-quick-pick`, `show-input-box`, `progress-*` | Desktop only | The preload has no listener for these channels (research section 2) |

---

## 4. Contracts

### 4.1 Constants (`remote-access.constants.ts`)

```ts
export const REMOTE_ACCESS_PORTS = {
  packaged: { local: 47811, tailnet: 47812 },
  dev: { local: 47821, tailnet: 47822 },
} as const; // 1024-65535; local != 41873 (worker-server.ts:33), != 51820 (MCP); tailnet != 443 (DA-10)

export const BIND_HOST = '127.0.0.1' as const;            // SEC-01: the only accepted value

export const PAIRING = {
  codeTtlDefaultSec: 300, codeTtlMinSec: 60, codeTtlMaxSec: 900,   // = worker-protocol PAIRING_TTL_*
  attemptsPerCode: 5,
  globalFailureWindowMs: 10 * 60_000, globalFailureLimit: 10, pauseMs: 10 * 60_000,
  bodyMaxBytes: 4096,
  labelMaxChars: 64,
  revocationSettleMaxMs: 5_000,                             // 4.8 step 0: wait for a pending revocation, else 503
} as const;

export const STATUS_PUSH = { maxWaitMs: 250 } as const;     // leading + trailing throttle (R-P1-20 <= 2 s)
export const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;  // shape part of isSafeRemoteId (4.11.1); not enough alone:
                                                            // a code or a token also matches it (Gate 2 round 2, finding 5)
/** Release decision from S0/E1 (4.5.1, 5.4, DA-47). The coordinator sets it before the merge; B1 writes 'unmeasured'.
 *  'rewritten': no tailnet path from startup. 'unmeasured': tailnet path only in a dev instance; B10 refuses the merge. */
export const SERVE_HOST_HEADER: 'preserved' | 'rewritten' | 'unmeasured' = 'unmeasured';

export const TOKENS = {
  prefix: 'ptr1', idChars: 12, secretBytes: 32,             // ptr1.<12 Crockford>.<43 base64url>
  absoluteLifetimeMs: 30 * 86_400_000, idleLifetimeMs: 14 * 86_400_000,
  lastSeenSaveIntervalMs: 60_000,
} as const;

export const WS_LIMITS = {
  preAuthRawBytes: 4096, authTimeoutMs: 5_000,
  maxPayloadBytes: 32 * 1024 * 1024,                         // SEC-19, DA-11
  backlogCloseBytes: 8 * 1024 * 1024, outboundWarnBytes: 4 * 1024 * 1024,
  maxAuthenticated: 8, maxPerDevice: 4, maxPendingAuth: 4,
  pingIntervalMs: 30_000, pongTimeoutMs: 10_000,            // pong deadline armed at each ping (4.3.4)
  closeGraceMs: 2_000, revokeCloseWithinMs: 1_000,
} as const;

export const EXPOSURE = {
  checkIntervalMs: 60_000, freshnessMs: 180_000,
  cliTimeoutMs: 5_000, cliOutputMaxBytes: 1024 * 1024,
  quitRemovalBudgetMs: 5_000, minCliVersion: { major: 1, minor: 52 },
} as const;

export const HTTP_LIMITS = { requestTimeoutMs: 10_000, headersTimeoutMs: 10_000,
  keepAliveTimeoutMs: 5_000, maxHeadersCount: 64, maxConnections: 64 } as const;

export const REMOTE_CLOSE = {
  PROTOCOL: 4400, UNAUTHORIZED: 4401, SLOW_CLIENT: 4408, DISABLED: 4410,
  TOO_MANY: 4429, MESSAGE_TOO_BIG: 1009,
} as const;
export type UnauthorizedReason = 'expired' | 'revoked' | 'invalid' | 'auth-required' | 'auth-timeout';
export type DisabledReason = 'disabled' | 'funnel' | 'quit';
export type OriginKind = 'tailnet' | 'loopback';

export const STORAGE_FILES = { dir: 'remote-access', devices: 'devices.json', settings: 'remote-access.json' } as const;
export const BROWSER_STORAGE_KEYS = { token: 'ptah.remote.deviceToken.v1', state: 'ptah.remote.webviewState.v1' } as const;
export const REMOTE_PANEL_ID = 'ptah.panel.remote';        // accepted by webview-route-state.ts:35 (DA-12)
```

`bridge.js` and `pair.js` repeat `REMOTE_CLOSE`, the unauthorized reasons, `WS_LIMITS.maxPayloadBytes`
and `BROWSER_STORAGE_KEYS` as literals. A parity spec reads the asset text and compares the
values (precedent `theme-boot-lists.spec.ts`).

### 4.2 Transport abstraction (`ports.ts`)

```ts
export type RemoteMessageSource = { kind: 'remote'; deviceId: string; clientId: string };
export type MessageSource = { kind: 'desktop' } | { kind: 'display' } | RemoteMessageSource;

export interface RpcCall { method: string; params: unknown; correlationId: string }
export interface RpcResponseEnvelope {            // = the IPC reply (ipc-bridge.ts:626-635)
  type: 'rpc:response'; correlationId: string; success: boolean;
  data?: unknown; error?: string; errorCode?: RpcUserErrorCode; cause?: unknown; blockingCell?: unknown;
}

/** Implemented in apps/ptah-electron (electron-remote-gateway.ts). `call.correlationId` is a host id (4.2.2). */
export interface RemoteRendererGateway {
  dispatchRpc(call: RpcCall, source: RemoteMessageSource): Promise<RpcResponseEnvelope>;
  dispatchFireAndForget(type: RemoteFireAndForgetType, message: Record<string, unknown>,
    source: RemoteMessageSource): Promise<void>;
  readStartupConfig(): RemoteStartupConfig;
}

/** Implemented by RemoteClientHub; installed into IpcBridge.setRemotePushSink. Never throws, never blocks. */
export interface RemotePushSink {
  deliver(message: unknown): void;          // never mutates `message` (4.2.3)
  hasLiveClients(): boolean;                // at least one authenticated socket that can receive
}

export const REMOTE_FIRE_AND_FORGET_TYPES = [   // moved here from ws/frames.ts (Gate 2 F13): ports.ts consumes it
  MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
  MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE, MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
] as const;
export type RemoteFireAndForgetType = (typeof REMOTE_FIRE_AND_FORGET_TYPES)[number];

/** Desktop-only path (R-P1-31): ipcBridge.sendToRenderer with a remoteAccess:* type. */
export interface DesktopNotifier {
  notify(type: RemoteAccessPushType, payload: RemoteAccessPushPayload): void;
}

export interface RemoteAccessPlatform {
  readonly userDataDir: string; readonly rendererDir: string; readonly assetsDir: string;
  readonly isDevInstance: boolean; readonly osPlatform: NodeJS.Platform;
  isRoot(): boolean;                                  // POSIX uid 0 (SEC-21); false on Windows
  onSystemResume(listener: () => void): { dispose(): void };   // powerMonitor 'resume'
  readonly clock: Clock;                              // now/setTimeout/setInterval/clear*, fakeable
}

export interface RemoteStartupConfig {               // R-P1-14: auth:ok only
  workspaceRoot: string; workspaceName: string; platform: NodeJS.Platform;   // host OS (DA-23)
  initialView: string | null; zoneChangeDetectionFallback: boolean; isDevInstance: boolean;
}
```

#### 4.2.1 Shared dispatcher (`renderer-message-dispatcher.ts`)

```ts
export class RendererMessageDispatcher {
  constructor(container: DependencyContainer, rpcHandler: RpcHandler,
    pushToRenderer: (m: unknown) => boolean, logger: PromptAnswerLog);
  /** Only the RpcHandler.handleMessage call (+ the 4.14 log for agent:permissionResponse). No flush, no envelope. */
  dispatchRpc(call: RpcCall, options: { source: MessageSource; diagnostics: 'default' | 'redacted' }): Promise<RpcResponse>;
  /** The switch of ipc-bridge.ts:688-893, unchanged schemas; logs per 4.14. */
  dispatchFireAndForget(type: string, msg: Record<string, unknown>, source: MessageSource): Promise<void>;
}
```

The caller owns the order after `handleMessage` (Gate 2 F10):

- Desktop (`IpcBridge`, unchanged order): replay call tap (4.2.4) → `dispatchRpc` → child
  `observeResult` for a child window (`ipc-bridge.ts:614-618`) → `flushStreamQueue()` → reply
  envelope → replay result tap.
- Remote (`ElectronRemoteGateway`): `dispatchRpc` → `ipcBridge.flushPendingPushes()` (the pushes
  that the call queued reach the remote socket through the sink before the reply) → reply envelope
  with the client correlation id restored (4.2.2).

`SETUP_WIZARD_COMPLETE` stays in `IpcBridge` (desktop-only; the remote allowlist excludes it).
The remote path does not tap the replay recorder (DA-17).

#### 4.2.2 Remote dispatch order (per authenticated frame, `ws/remote-rpc-dispatch.ts`)

1. Frame schema (4.3). Not JSON or no usable shape → close 4400.
2. Deadline: `now >= client.deadline` → do not dispatch; the hub closes 4401 `expired`.
3. `rpc:call`: count activity; run `checkRemoteRpc(method, params)` (4.11.1). An unknown method
   (not in `RPC_METHOD_NAMES`) never reaches `RpcHandler`: reply `{ success: false, error:
   'Method not found' }` and log `reason=unknown-method` with no method text. Any other refusal →
   reply `{ success: false, errorCode, error }` on this socket; log the validated method + device
   id. A client `correlationId` that fails `isSafeRemoteId` (4.11.1) → close 4400.
4. Allowed → replace the client correlation id with a host id (`r-<counter>`, kept in a per-socket
   map) and call `gateway.dispatchRpc({ method, params, correlationId: hostId }, source)`. The
   gateway runs it inside `runWithRpcSource({ kind: 'remote', deviceId, clientId })` with
   `diagnostics: 'redacted'`. Existing `RpcHandler` logs, breadcrumbs and Sentry events therefore
   see only a validated method name and a host id, never the client id, params or error text
   (rpc-handler.ts:225-236,251-257,266-276,291-295).
5. Reply only on the originating socket, only while `client.canDeliver()`, with the client
   correlation id restored.
6. Fire-and-forget: type not in the 4-type allowlist → drop, rate-limited log (type only). The
   prompt id is read at the field of its type, after the type's schema: `response.id` (or
   `payload.id`) for the SDK permission response, `payload.id` for the closure and the question
   response, `payload.requestId` for the agent monitor response. A missing id, or an id that fails
   `isSafeRemoteId` (4.11.1) → drop, log type only. Allowed → count activity,
   `gateway.dispatchFireAndForget` inside the remote source scope.

#### 4.2.3 Push mirror tap (`IpcBridge`)

```ts
// sendDirectMessage(message):  this.remoteSink?.deliver(message);  then the existing window path.
// flushStreamQueue():           build singleMessage or batchMessage as today;
//                               this.remoteSink?.deliver(outbound);  then the existing window path.
//   no window:                  if (this.remoteSink?.hasLiveClients()) drain every remaining batch
//                               to the sink (take → build → deliver, in order), then
//                               flushDeferredMessages(); else the existing discard (ipc-bridge.ts:419-423).
```

- The tap sits at the two points where the desktop window receives a message, before the window
  lookup. Remote order and batching equal the desktop order and batching.
- A missing desktop window does not stop remote delivery: `takeStreamEventBatch` takes a bounded
  prefix (`stream-event-batch.ts:24-43`), so the no-window branch loops until the queue is empty
  while a live remote client exists. Deferred direct messages then go through
  `sendDirectMessage`, which taps the sink and returns `false` to the desktop as today. Desktop
  return values do not change.
- `RemoteClientHub.deliver`: return at once when no authenticated socket exists; drop a message
  whose `type` passes `isRemoteAccessMessageType` or is `auth:ok`; for `batch`, build a new
  object with a filtered copy of `payload.events` and drop it when empty. It never mutates the
  input: the desktop sends the same object and keeps its admin events
  (`ipc-bridge.ts:435-439`). `JSON.stringify` once; per socket apply the backlog rule (4.3.4);
  warn for > 4 MiB (type only). It never throws (catch and log type).
- `sendToRenderer` return values do not change (R-P1-12 tests in B7).

#### 4.2.4 Replay exclusion (SEC-16, Gate 2 F1)

The replay recorder taps every desktop RPC call before `handleMessage` and records results and
pushes (`ipc-bridge.ts:291-293,431-442,604-607,636-639`; `replay-recorder.ts:335-338,383-406`).
The `remoteAccess:createPairingCode` result holds the plaintext code. A desktop
`agent:permissionResponse` call holds the decision, `reason` and `modifiedInput`: the recorder
keeps params (`replay-recorder.ts:335-338`) and writes them as `match` into `rpcCases` once two
calls return different data (`:383-399`, `:506-514`). A winning answer returns `{ success: true }`
and a stale one `{ success: false, error }` (`agent-rpc.handlers.ts:1336-1343`), both as outer
successes (`rpc-handler.ts:253-257`), so two answers on one id are enough (Gate 2 round 2,
finding 5). Rules, all before capture:

1. `IpcBridge` computes `const replayExcluded = isReplayExcludedRpc(method)` once per call
   (`method.startsWith(REMOTE_ACCESS_RPC_PREFIX) || method === 'agent:permissionResponse'`,
   exported by `replay-recorder.ts`). When true it calls neither `recordRpcCall` nor
   `recordRpcResult`, so no pending entry (correlation id, params) and no result, error or
   observation exists for that call. The agent monitor answer reaches `RpcHandler` directly
   (`ipc-bridge.ts:845-849`), not through the taps.
2. `sendDirectMessage` skips `recordPush` for a message whose type passes
   `isRemoteAccessMessageType`. `flushStreamQueue` passes the recorder a batch copy without such
   events and skips an empty copy. The desktop window still gets the original message.
3. `ReplayRecorder` repeats both filters (defense in depth): `recordRpcCall` ignores a
   replay-excluded method, `recordRpcResult` deletes a pending entry for it and records nothing,
   `recordPush` drops such pushes and filters batch events.
4. The remote path never taps the recorder (DA-17).

Test (B7, `ipc-bridge.replay-exclusion.spec.ts`): recording on (real `ReplayRecorder` with a fake
`writeFile`), a desktop `remoteAccess:createPairingCode` through the real IPC handler returns a
dummy code from a fake service, a `remoteAccess:statusChanged` push alone and inside a batch, two
distinct desktop `agent:permissionResponse` answers on one id through the real IPC handler (a
winner and a stale answer, dummy `reason` and `modifiedInput`), then `flush()`. The written
recording holds no dummy code, `reason` or `modifiedInput`, no `remoteAccess:` or
`agent:permissionResponse` key in `rpc`, `rpcCases`, `rpcErrors` or the timeline, and an
unrelated RPC and push in the same run are recorded as before.

Diagnostics export: a code search finds no host-side diagnostics export or support bundle. The
diagnostics surfaces are the persistent Electron log and hang log (`log-redaction.ts`), the replay
recording, Sentry, and the renderer `LoggingService.exportLogs()`. `remote-secrets-sinks.spec.ts`
(B7) inspects the first four for the dummy code and token; the store spec (B9) inspects the
renderer export (4.15).

### 4.3 WebSocket protocol (`ws/frames.ts`)

#### 4.3.1 Client → host

```ts
/** The approved frame is { type: 'auth', token } (R-P1-11). `v` is optional; when present it must be 1. */
export const AuthFrameSchema = z.object({
  type: z.literal('auth'), token: z.string().min(1).max(256), v: z.literal(1).optional(),
}).strict();

/** The renderer envelope, unchanged (claude-rpc.service.ts:165,190-206). Unknown keys are stripped. */
export const RpcCallFrameSchema = z.object({
  type: z.literal('rpc:call'),
  payload: z.object({
    method: z.string().min(1).max(128),
    params: z.unknown().optional(),
    correlationId: z.string().min(1).max(128),
  }),
});

// REMOTE_FIRE_AND_FORGET_TYPES and RemoteFireAndForgetType live in ports.ts (4.2); frames.ts imports them.
/** Any other object with a string `type` is a refused fire-and-forget (dropped, logged by type). */
```

Pre-auth: the first text frame must parse as `AuthFrameSchema`. Any other first frame (also
binary, also an auth-shaped frame with `v` other than 1 or with unknown keys) → 4401
`auth-required`. No frame within 5 s → 4401 `auth-timeout`. Version handling: a client that omits
`v` speaks version 1. A future protocol (P3 cursor fields) uses `v: 2`; a P1 host refuses it with
4401 `auth-required`, and the P3 bridge then falls back to `v` omitted. 4400 is never sent before
`auth:ok`. The bridge sends `{ type: 'auth', v: 1, token }`. Token verification is synchronous,
so `auth:ok` is written before `ws` emits the next frame of the same chunk.

#### 4.3.2 Host → client

```ts
export interface AuthOkFrame {
  type: 'auth:ok'; v: 1; deviceId: string; expiresAt: number;   // absolute expiry, epoch ms
  config: RemoteStartupConfig;                                  // R-P1-14; no token, key or file content
}
// rpc:response: RpcResponseEnvelope (4.2), on the calling socket only.
// Push: the host push object verbatim (the same object the desktop gets on 'to-renderer').
```

#### 4.3.3 Close codes

| Code | Reason values | Sent when | Bridge action (R-P1-24) |
| --- | --- | --- | --- |
| 4400 | `protocol` | Post-auth only: a frame that is not JSON or has no usable shape, or an unsafe correlation id (4.2.2) | Reload once, then error overlay |
| 4401 | `expired`, `revoked`, `invalid`, `auth-required`, `auth-timeout` | Token refused, sign-out, epoch bump, live expiry, bad first frame, auth timeout | Delete the token (not for `auth-timeout`), open `/pair?reason=<reason>` |
| 4408 | `slow-client` | Backlog over 8 MiB before a send | Reconnect with backoff |
| 4410 | `disabled`, `funnel`, `quit` | Disable, Funnel found, app quit | Overlay "Remote access is off on the desktop" + Retry, no automatic retry |
| 4429 | `too-many` | Over 8 authenticated, 4 per device, or 4 pending | Overlay "Too many open Ptah tabs for this device" + Retry |
| 1009 | (ws) | Pre-auth raw bytes over 4096; post-auth message over 32 MiB | Overlay "Message too large", reload once |

A close with one of these codes has precedence also before `auth:ok`. Ping timeout terminates
the socket without a close frame (the browser sees 1006, an ambiguous failure).

#### 4.3.4 Socket rules

- `WebSocketServer({ noServer: true, maxPayload: 32 MiB, perMessageDeflate: false })` (D-19).
- Pre-auth budget (SEC-19, DA-24): installed `ws` 8.23.0 unshifts `head` into the socket stream
  and feeds every `'data'` chunk straight to its receiver (`node_modules/ws/lib/websocket.js:271-274,
  1437-1440`). A parallel listener would count `head` twice and cannot stop the receiver from
  parsing a chunk. So `ws-host.ts` wraps the raw `net.Socket` in a `PreAuthGate` duplex
  (`ws/pre-auth-gate.ts`) and calls `wss.handleUpgrade(req, gate, Buffer.alloc(0), cb)` after
  `gate.feed(head)`. The gate:
  - counts each raw byte once (head through `feed`, then every socket chunk);
  - pushes a chunk to `ws` only while `counted + chunk.length <= 4096`; the first chunk that would
    exceed the budget is not pushed at all, the gate sets `overflowed`, and the host sends
    `close(1009)` through the gate and calls `terminate()` after 2 s;
  - after `overflowed`, the host handles no `message` event: no auth success and no dispatch;
  - switches to pass-through when the host sends `auth:ok` (`gate.unlimited()`);
  - forwards writes, `end`, `destroy`, `close`, `error`, backpressure (`push() === false` pauses
    the raw socket, `_read` resumes it) and `setNoDelay`/`setTimeout` to the raw socket.
  The budget counts frame headers, so it is stricter than 4 KiB of payload. `ws.bufferedAmount`
  stays correct because the gate completes a write only when the raw write completes.
- Backlog (R-P1-12): before each send, `ws.bufferedAmount > 8 MiB` → mark closing, `close(4408)`,
  `terminate()` after 2 s, no more sends. A single large message on an empty queue is always sent.
- Heartbeat (R-P1-25): one hub interval of 30 s while sockets exist sends `ping()` and records
  `pingSentAt` per socket. Each ping arms the hub pong timer for the earliest
  `pingSentAt + 10_000` (one timer, re-armed). When it fires, every socket whose pong has not
  arrived since its ping and whose ping is at least 10 s old is terminated. A pong clears the
  socket's wait. Tests: a pong at 9.9 s keeps the socket, no pong by 10 s terminates it within the
  timer tick.
- Deadlines (R-P1-18): `client.deadline = min(record.absoluteExpiresAt, deviceLastActivity + 14 d)`.
  Device activity is shared by all sockets of the device. One hub timer is armed for the earliest
  deadline (clamped to 2^31-1 ms and re-armed). It fires within 1 s of a deadline: the client stops
  dispatch, drops pending replies and pushes, and closes 4401 `expired`. On `onSystemResume` all
  deadlines are evaluated at once.
- Limits: pending-auth count is checked at upgrade (over 4 → upgrade, then close 4429). Total and
  per-device counts are checked after the token is valid (over → 4429).

### 4.4 Route table (`http/route-table.ts`)

```ts
export type RouteId = 'RT-01' | 'RT-02' | 'RT-03' | 'RT-04' | 'RT-05';
export type HttpMethod = 'GET' | 'HEAD' | 'POST';
export interface RouteRow {
  readonly id: RouteId;
  readonly methods: readonly HttpMethod[];
  readonly upgrade: boolean;                       // true only for RT-05
  readonly origin: 'required-exact' | 'if-present';
}
export const ROUTES = {
  renderer:   { id: 'RT-01', methods: ['GET', 'HEAD'], upgrade: false, origin: 'if-present' },
  pairPage:   { id: 'RT-02', methods: ['GET', 'HEAD'], upgrade: false, origin: 'if-present' },
  pairApi:    { id: 'RT-03', methods: ['POST'],        upgrade: false, origin: 'required-exact' },
  sessionApi: { id: 'RT-04', methods: ['GET'],         upgrade: false, origin: 'if-present' },
  ws:         { id: 'RT-05', methods: ['GET'],         upgrade: true,  origin: 'required-exact' },
} as const satisfies Record<string, RouteRow>;

export type RouteTarget =
  | { kind: 'renderer-html' }                                  // '/', '/index.html' (always the browser variant)
  | { kind: 'renderer-file'; file: ResolvedFile }              // existing regular file under rendererDir
  | { kind: 'host-asset'; file: ResolvedFile }                 // '/__ptah/bridge.js', '/__ptah/overlay.css'
  | { kind: 'pair-asset'; file: ResolvedFile }                 // '/pair' -> pair.html, '/pair/pair.js', '/pair/pair.css'
  | { kind: 'api'; name: 'pair' | 'session' | 'ws' };

export type Classification =
  | { outcome: 'refuse'; status: 403 | 404 | 405; rule: 'host' | 'path' | 'method' | 'origin' }
  | { outcome: 'route'; row: RouteRow; target: RouteTarget; authority: AllowedAuthority };

/** Pure. Order: Host (403, before any other work, also with a malformed target) -> raw target (404,
 *  request-target.ts) -> path (404, every method) -> method (405, incl. OPTIONS) -> Origin (403). HTTP and upgrade. */
export function classifyRequest(input: {
  method: string; rawUrl: string; host: string | undefined; origin: string | undefined;
  isUpgrade: boolean;
}, allowed: AllowedAuthorities, files: StaticResolver): Classification;
```

Row handlers after `route`:

| Row | Handler | Specific refusals |
| --- | --- | --- |
| RT-01 | `renderer-html`: transform (4.13.1), CSP header (4.4.1); files: stream with MIME and cache class | 404 if the file vanished |
| RT-02 | Pair page assets with the full pairing CSP header | 404 |
| RT-03 | `pairing-endpoint.ts`: `Content-Type` must be `application/json` (415); `Content-Length` > 4096 or streamed > 4096 → 413 (no further read); JSON + strict schema `{ code: string<=32, label?: string<=64 }`; exchange (4.8) | 400 `{ "reason": "rejected" }`, 429 `{ "reason": "paused" }`, 503 `{ "reason": "store-failed" }` |
| RT-04 | `session-endpoint.ts`: only `Authorization: Bearer <token>`; 200 `{ "status": "valid", "expiresAt": n }` | 401 `{ "reason": UnauthorizedReason }` |
| RT-05 | `ws-host.ts` upgrade | Plain `GET /ws` without `Upgrade` → 405 (DA-19) |

Path rules (`http/request-target.ts`, Gate 2 F11). WHATWG URL parsing removes dot segments
(also `%2e`) and turns `\` into `/`, so `new URL(...).pathname` can turn a hostile target into a
valid route. The raw target is therefore checked before any URL parsing, right after the Host
check: a `Host` outside the allowlist gets 403 before any other work, also when the target is
malformed (R-P1-09, task-description RT table order; Gate 2 round 2, finding 6). After a Host
match, every target refusal is "unknown path" (404, RT-07):

1. Raw target = `req.url` exactly as received. Split at the first `?`; the query never matters
   for routing or authentication and is never logged.
2. The raw path must start with a single `/`. Absolute form (`http://...`), authority form,
   `*`, and a leading `//` → 404.
3. Reject any of these in the raw path: a byte below 0x21 or 0x7F, `\`, `%` not followed by two
   hex digits, an encoded separator or control (`%2f`, `%5c`, `%00`-`%1f`, `%7f`, any case), a
   `%XX` that encodes an unreserved character (`A-Z`, `a-z`, `0-9`, `-`, `.`, `_`, `~`; a
   non-canonical spelling, RFC 3986 section 6.2.2.2), or an empty segment (`//` anywhere). A
   single trailing `/` is allowed only for `/`.
4. Split the raw path at `/`. A raw segment that is `.` or `..`, or that decodes
   (`decodeURIComponent`, per segment) to `.` or `..`, → 404. A decode error → 404.
5. Host-owned routes (`/`, `/index.html`, `/pair`, `/pair/pair.js`, `/pair/pair.css`,
   `/__ptah/bridge.js`, `/__ptah/overlay.css`, `/api/pair`, `/api/session`, `/ws`) match only
   their raw spelling, byte for byte, so `/%70air` is 404 (with rule 3 it never decodes to
   `/pair`). Renderer files use the decoded segments joined with `/`. For a static file, `static-files.ts`
   resolves the segments under the root (`path.resolve(root, ...segments)`), requires the result
   inside the root (`path.relative` neither starts with `..` nor is absolute), then `realpath`s
   both the file and the root and requires containment again (escaping symlinks → 404). Only
   regular files are served.

`/__ptah/` and `/pair` are host-owned names; the renderer build has no such paths.

Upgrade requests use the same classifier in the same order (Host 403 first); refusals are raw `HTTP/1.1 <status>` lines and
`socket.destroy()` (precedent `worker-server.ts:57-63`).

#### 4.4.1 Response headers (SEC-17, R-P1-33)

| Class | Headers |
| --- | --- |
| Every response | `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Never `Set-Cookie`, never `Access-Control-Allow-*` |
| Renderer HTML | `Cache-Control: no-store`; `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'` (nothing else; the meta policy stays the resource policy) |
| Pair page HTML | `Cache-Control: no-store`; `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'` |
| API (RT-03, RT-04) and errors | `Cache-Control: no-store`, `Content-Type: application/json` |
| Host and pair assets (`bridge.js`, `pair.js`, CSS) | `Cache-Control: no-store` (not hashed) |
| Hashed renderer assets (name matches `-[A-Z0-9]{8}\.(js\|css)$`) | `Cache-Control: private, max-age=31536000, immutable` |
| Other renderer files | `Cache-Control: no-cache` |

`http-host.ts` sets `requestTimeout`, `headersTimeout`, `keepAliveTimeout`, `maxHeadersCount`,
`maxConnections` from `HTTP_LIMITS`, and logs method, route id and status only (never headers,
never the query, never the raw path). It calls `server.listen({ host: BIND_HOST, port })` with
the literal; the constructor throws for any other host value (SEC-01).

### 4.5 Origin policy (`http/origin-policy.ts`)

```ts
export interface CanonicalAuthority { host: string; port: number }        // lowercase host, numeric port
export type AuthorityClass = 'loopback' | 'tailnet-managed' | 'tailnet-manual';
export interface AllowedAuthority { authority: CanonicalAuthority; scheme: 'http' | 'https'; class: AuthorityClass }

/** Host header: no scheme; the scheme default comes from the allowed entry it is compared with. */
export function parseHostHeader(value: string | undefined): { host: string; port: number | null } | null;
/** Origin: scheme://host[:port]; refuses 'null', userinfo, path, query, fragment, trailing dot. */
export function parseOrigin(value: string | undefined): { scheme: 'http' | 'https'; host: string; port: number } | null;
/** Manual origin input (R-P1-29): https only, >= 2 DNS labels [a-z0-9-], no IP literal, port 1-65535; 443 omitted in canonical form. */
export function parseManualOrigin(input: string): { canonical: string; authority: CanonicalAuthority } | Refusal;

export class AllowedAuthorities {
  constructor(loopbackPort: number, clock: Clock);
  setManaged(a: CanonicalAuthority | null, lastPassedAt: number | null): void;   // from exposure checks only
  setManual(a: CanonicalAuthority | null, exclusiveConfirmed: boolean): void;     // desktop RPC or preflight step 6 only
  /** Synchronous part of AdmissionControl.revoke (4.8.1): no tailnet authority matches until it is restored. */
  suspend(): void;
  /** After a saved 'manual' sign-out only: the unchanged managed authority (still subject to freshness) and the
   *  unchanged confirmed manual authority match again, with no CLI call (R-P1-19). After any other reason,
   *  setManaged (a later passed check) or setManual (preflight step 6 or a new PA confirmation) restores. */
  restoreAfterManualSignOut(): void;
  /** SERVE_HOST_HEADER 'rewritten' or a persisted host observation (4.5.1): no tailnet authority matches. */
  setTailnetSuppressed(suppressed: boolean): void;
  /** Loopback always; managed only while now - lastPassedAt <= 180_000; manual only with exclusive confirmation;
   *  no tailnet authority while suspended or suppressed. */
  matchHost(hostHeader: string | undefined): AllowedAuthority | null;
  /** Exact canonical match AND origin authority === matched Host authority. */
  matchOrigin(origin: string | undefined, matchedHost: AllowedAuthority): boolean;
}
```

Loopback entries: `127.0.0.1:<localPort>` and `localhost:<localPort>` with scheme `http`. IP
literals other than `127.0.0.1` are refused, so `[::1]` never matches. Forwarded and
`Tailscale-*` headers are never inputs for authorization. The class of the matched authority
becomes the pairing origin kind (`loopback` or `tailnet`).

Origin kind versus authority (DA-09, SEC-08): a device token is bound to an origin kind, not to
one authority. A token paired at `https://a.example.ts.net:47812` is accepted at any allowed
tailnet authority while its record epoch is current. Authority binding comes from the epoch: a
change of the managed authority (new `Self.DNSName` or tailnet port) or of the manual origin is a
loss of trust that bumps the epoch before the new authority enters the allowlist (4.10), so an
old-epoch token cannot authenticate at the new authority. SEC-08 accepts the token as a
replayable bearer; the exclusive-origin rule limits who can read it.

#### 4.5.1 Host observation (`http/host-observation.ts`, enforceable fallback for O1)

Serve is expected to keep the client `Host` (O1). If it rewrites `Host` to the backend
authority, every tailnet request gets 403 by the Host check, and the requirement asks for a
specific state and message, local-only operation and renewed requirements review
(task-description SEC-02). Gate 2 round 2 (finding 7): a runtime check alone reacts only after a
request, needs forwarded headers and was cleared by a restart. Two mechanisms therefore apply.

Release decision (primary). `SERVE_HOST_HEADER` (4.1) records the S0/E1 result:

- `rewritten`: from startup the host allows no tailnet authority (managed or manual), runs no
  `serve` add, shows no tailnet URL, creates no tailnet-scoped code, and shows the state
  `local-only` with `hostRewritten: true` and the exact text "Tailnet path unavailable:
  Tailscale changes the Host header". It does not depend on a request or on forwarded headers,
  so a Serve that rewrites `Host` and sends no `X-Forwarded-Host` is covered. The coordinator
  sends the requirement back to requirements review (5.4, B10).
- `preserved`: the normal path; the runtime check below is a second line.
- `unmeasured` (only before S0): the tailnet path is offered only when `isDevInstance` (so E1
  can run); a packaged instance behaves as `rewritten`. B10 refuses a merge with `unmeasured`.

Runtime check (second line):

- Input per request, before the Host check: the raw `Host`, and `X-Forwarded-Host` and
  `X-Forwarded-Proto` (read only here).
- Trigger: `X-Forwarded-Proto` is `https`, the canonical `X-Forwarded-Host` equals a current
  tailnet authority (managed, or the confirmed manual one), and the canonical `Host` is a
  loopback authority. Serve sets `X-Forwarded-Host` from the client `Host` (O1), so a tailnet
  client cannot cause the trigger; only a process on this computer can, and it can only switch
  the tailnet path off.
- Effect: `allowlist.setTailnetSuppressed(true)` (no managed or manual authority matches), a
  tailnet-scoped code is cancelled (`trust-lost`), the state is `local-only` with the reason
  `tailnet-host-rewritten`, `hostRewritten: true` and the same text, and one log line
  `host-observation result=rewritten`. The service persists `hostObservation: { result:
  'rewritten', tailscaleVersion, appVersion, at }` in the settings store (4.7). No epoch bump.
  The request itself still gets 403.
- Persistence: preflight step 2 (4.10) reads the record and suppresses the tailnet path from
  startup while both versions are unchanged, so a restart or a disable does not clear it. A new
  Tailscale CLI version or a new app version clears the record (a new release decision or a new
  Serve can change the result); the next requests decide again.
- When the canonical `Host` equals the forwarded host, the check writes one debug line per
  listener instance `host-observation result=preserved authority=<canonical host:port>` (the
  canonical authority with its port, through the `authority` log field). E1 records this line
  with the tailnet name replaced by `<tailnet>` (5.4).
- Forwarded headers never grant access: they can only withdraw tailnet authorities.

### 4.6 Device store (`store/device-store.ts`, `store/device-tokens.ts`)

```ts
export interface DeviceStoreFileV1 { version: 1; credentialEpoch: number; devices: DeviceRecordV1[] }

export interface DeviceRecordV1 {
  deviceId: string;                 // = token public id, 12 Crockford base32 chars
  label: string;                    // typed name or UA-derived ("Safari on iPhone"), <= 64 chars, control chars removed
  createdAt: number; lastSeenAt: number; absoluteExpiresAt: number;   // epoch ms
  revokedAt: number | null; expiredAt: number | null;
  tokenHash: string;                // hex SHA-256 of the secret part only
  credentialEpoch: number;          // epoch read at the code compare (R-P1-30)
  originKind: OriginKind;           // 'tailnet' | 'loopback' (4.1)
  listenerInstanceId: string | null;   // loopback only: issuing listener instance (round-3 note 2)
}

export type TokenVerdict =
  | { ok: true; record: DeviceRecordV1 }
  | { ok: false; reason: 'expired' | 'revoked' | 'invalid' };

export interface DeviceStore {
  load(): Promise<'ok' | 'missing' | 'unreadable'>;   // unreadable/corrupt/insecure mode -> fail closed
  readonly health: 'ok' | 'unreadable';
  readonly epoch: number;
  liveRecordCount(kind?: OriginKind): number;          // not revoked, not expired, current epoch (4.7.1)
  verify(token: string, ctx: { authorityClass: OriginKind; listenerInstanceId: string }): TokenVerdict;
  // Every mutation below runs in ONE serialized queue; each resolves only after the durable atomic save.
  createDevice(input: { label: string; originKind: OriginKind; listenerInstanceId: string | null;
    epochAtCompare: number }): Promise<{ token: string; record: DeviceRecordV1 }>;
  bumpEpoch(reason: SignOutReason): Promise<void>;           // epoch+1 and revokedAt on every live record;
                                                             // callers go through AdmissionControl (4.8.1)
  revokeDevice(deviceId: string): Promise<void>;             // used for exchange races and loopback cleanup
  revokeStaleLoopback(currentInstanceId: string): Promise<void>;
  markExpired(deviceId: string): Promise<void>;
  touch(deviceId: string, now: number): void;                // memory; save at most once per minute per device
  resetUnreadable(): Promise<void>;                          // "Sign out all devices" on a corrupt store, after confirmation
}
```

Rules:

- Token: `ptr1.<deviceId>.<secret>`; secret = 32 CSPRNG bytes, base64url (43 chars). Parse regex
  equivalent to `token-store.ts:88-90`. Verify computes SHA-256 of the secret and compares with
  `timingSafeEqual` against the record hash, or against a random dummy hash for an unknown id
  (`token-store.ts:91-98` precedent).
- Verdict order after the hash match: deny-all flag, admission suspended (4.8.1), or store
  `unreadable` → `invalid` (unreadable) / `revoked` (deny-all or suspended); `revokedAt` set or
  `record.credentialEpoch !== epoch` → `revoked`;
  `originKind` differs from the authority class (DA-09) → `invalid`; loopback and
  `listenerInstanceId` differs → `revoked`; absolute or idle expiry passed → `expired` (and
  `markExpired` queued).
- File: `<userData>/remote-access/devices.json`, mode 0600, written through the durable
  `atomic-file.ts` (4.7); directory 0700. On load, a POSIX mode with group or other bits → `unreadable` (precedent
  `token-store.ts:42-43`). Windows: the per-user profile directory (SEC-07).
- Records revoked or expired more than 30 days ago are pruned at each write.
- No RPC returns hashes, ids of other devices' tokens, or the raw token after the pairing response.

### 4.7 Remote access settings store (`store/remote-access-settings-store.ts`)

```ts
export interface RemoteAccessSettingsFileV1 {
  version: 1;
  enabled: boolean;                                            // default false (R-P1-01)
  pendingSignOut: { reason: SignOutReason; since: number } | null;   // R-P1-03
  ownership: OwnershipRecordV1 | null;                         // R-P1-07
  manualOrigin: { canonical: string; exclusiveConfirmedAt: number | null } | null;   // R-P1-29
  lastVerifiedAuthority: { authority: string; mode: 'managed' | 'manual'; verifiedAt: number } | null;   // round-3 note 3
  hostObservation: { result: 'rewritten'; tailscaleVersion: string; appVersion: string; at: number } | null;   // 4.5.1
}
export interface OwnershipRecordV1 {
  tailnetPort: number; path: '/'; target: string;              // 'http://127.0.0.1:<localPort>'
  dnsName: string;                                             // Self.DNSName, lowercase, no trailing dot
  cliPath: string; addArgv: readonly string[];                 // exact add argv; off = [...addArgv, 'off']
  state: 'applying' | 'applied'; generation: number; updatedAt: number;
}
export type SignOutReason = 'manual' | 'foreign-handler' | 'origin-changed' | 'remote-access-off'
  | 'port-held' | 'pending-marker' | 'manual-origin-changed' | 'trust-metadata-lost' | 'store-reset';
```

File `<userData>/remote-access/remote-access.json`, 0600, its own serialized queue. It is not a
file-based setting key, so `settings:set` and `settings:import` cannot reach it
(`settings-rpc.schema.ts:8-12`, D-22).

Durable atomic write (`atomic-file.ts`, both stores; R-P1-30 "temporary file, flush, rename"):
`open(temp, 'wx', 0o600)` → write all bytes → `fd.sync()` → close → `rename(temp, path)` → on
POSIX `open(dir)` + `fsync` + close. Windows skips the directory sync (no directory handles).
The result names the failure stage (Gate 2 round 2, finding 1):

```ts
export type AtomicWriteResult = { ok: true } | { ok: false; stage: 'before-rename' | 'after-rename' };
```

- `before-rename` (open, write, flush, close or rename failed): the save failed, the temp file is
  removed, and the old file is unchanged.
- `after-rename` (the directory sync failed): the save is uncertain. The new content is already
  visible under the final name and the old file is gone, but after a crash either version can be
  on disk. Nothing is removed or restored. The caller treats the save as failed and never
  assumes that the old file remains: it keeps the more restrictive in-memory state and keeps
  admission closed. Device store: an uncertain epoch bump keeps the new epoch in memory and
  returns `failed` (R-P1-30 fallback, deny-all); an uncertain device create keeps the record
  revoked in memory, returns no token and queues `revokeDevice`. Settings store: an uncertain
  marker clear is a failed clear (4.10 step 1); an uncertain fallback write of `enabled: false`
  with the marker counts as failed (`signout-and-settings-not-saved`).

Both stages fail the operation. Both files stay valid JSON at every point, so the load
classification (4.7.1) reads whichever version survives. The `worker-runtime` precedent
(`atomic-file.ts:14-17`) has no flush, so the copy adds it (DA-01).

#### 4.7.1 Load classification (Gate 2 F2)

A pending revocation must survive a lost or unreadable settings file. The service classifies the
pair of stores at every enable and every automatic start, before step 1 of the preflight:

| Settings file | Device store | Result |
| --- | --- | --- |
| ok, valid schema | ok or missing | Normal. Marker, `enabled`, ownership and `lastVerifiedAuthority` as stored |
| missing | missing, or ok with `liveRecordCount() === 0` | New profile: defaults (`enabled: false`, no marker) |
| missing, unreadable, or invalid schema | ok with `liveRecordCount() > 0` | Trust metadata lost: implicit pending sign-out, reason `trust-metadata-lost`. Not an automatic start (`enabled` unknown = off) |
| unreadable or invalid schema | missing, or ok with no live record | No token to revoke. Not an automatic start. The desktop shows the path (`storeError.kind: 'settings-unreadable'`). Ptah writes nothing over the file until PA turns the switch on; that enable replaces the file (4.10 step 1) |
| ok | ok with live tailnet records, `lastVerifiedAuthority === null` | Authority history lost: implicit pending sign-out, reason `trust-metadata-lost` (an authority change cannot be excluded) |
| any | unreadable | `blocked`, every token `invalid`, pairing blocked (R-P1-30); the reset path is S14R |

An implicit pending sign-out behaves exactly like a stored marker (R-P1-03): it runs as
preflight step 1, and no code path binds the listener, applies or reuses a mapping, publishes a
URL, or allows an authority before a saved bump. It is derived from the files, so it persists by
itself while the condition holds: a failed bump leaves it in place for the next enable, and a
restart cannot forget it. After the saved bump, Ptah writes a fresh settings file (marker none,
`lastVerifiedAuthority` none until the first passed check). If that write fails, the enable
stops with `settings-unreadable` and the path; the next start is safe, because the saved bump
left no live record.

`lastVerifiedAuthority` is written on every passed managed check and on every manual
exclusive-use confirmation (mode `manual`, the confirmed canonical origin), so manual mode with
no CLI keeps a history and does not match the "authority history lost" row.

### 4.8 Pairing (`pairing/pairing-code-manager.ts`, `http/pairing-endpoint.ts`)

```ts
export type CodeScope = { kind: 'loopback' } | { kind: 'tailnet'; authority: CanonicalAuthority };
export interface ActiveCode { expiresAt: number; generation: number; scope: CodeScope }
export class PairingCodeManager {
  constructor(clock: Clock, randomBytes: (n: number) => Buffer);   // injectable for dummy codes in tests
  create(ttlSec: number | undefined, scope: CodeScope): { code: string /* XXXX-XXXX */; expiresAt: number };   // replaces the old code
  cancel(reason: PairingCancelReason): void;        // disable, restart, trust loss, user, replaced (never manual sign-out)
  /** SYNCHRONOUS compare-and-consume or count failure. Runs the timing-safe compare also with no active code.
   *  A request whose authority class or authority does not match the code scope is a failure (uniform, counted). */
  attempt(input: string, ctx: { authorityClass: OriginKind; authority: CanonicalAuthority }):
    { ok: true; generation: number; scope: CodeScope } | { ok: false; paused: boolean };
  resume(): void;                                   // desktop "Resume pairing"
  readonly paused: boolean; readonly generation: number; readonly active: ActiveCode | null;
}
```

Code: `encodePairingCode(randomBytes(5))`, `normalizePairingCode`, `formatPairingCode` from
`libs/worker-protocol/src/lib/pairing-code.ts:49-104`; salted SHA-256 and `timingSafeEqual` as
`pairing-window.ts:78-114`. Expiry and pause end are checked on use; no timer (NFR-03).

Scope binding (Gate 2 F4, design P1L): a code created while the panel shows the loopback URL is
`loopback`-scoped and works only for a request whose matched Host is a loopback authority. A
code created for the tailnet URL is bound to that exact authority. When the tailnet becomes
available while a loopback code is active, that code stays loopback-only, so the P1L promise
"This code works only in a browser on this computer" holds. A change of the managed or manual
authority is a loss of trust, which cancels the code anyway.

Code creation (`remoteAccess:createPairingCode`, R-P1-15, R-P1-34 "right before it creates a
pairing code"):

1. Refuse while `admission.pending` (`revocation-pending`), while paused (`paused`), with an
   unreadable device store (`store-unreadable`), or when the listener is not bound or not
   accepting, or `admission.denyAll` is set (`not-running`).
2. Scope: tailnet when the tailnet URL is shown (managed mode with a verified mapping, or a
   confirmed manual origin) and no tailnet suppression applies (4.5.1), else loopback.
3. Tailnet scope: run a fresh `evaluateExposure` (new `status --json` and `serve status --json`
   reads, never the monitor's cached result; 4.9.3) and apply its "Issuance" column (4.9.3
   decision table; Gate 2 round 2, finding 3). Create only on: Funnel finding `none` and
   configured-port verdict `owned` for the current managed authority (managed scope); Funnel
   finding `none` and manual verdict `manual` or `owned` (manual scope, readable status); or an
   unreadable status with the persisted exclusive-use confirmation (manual scope, R-P1-29).
   Every other result creates no code: `unknown` (also a missing `Self.DNSName`) →
   `check-unknown` with no bump; a confirmed loss (`free` with an applied record, `manual` or
   `conflict` in managed scope; `free` or `conflict` in manual scope; a changed authority) → the
   table action through `AdmissionControl` (4.8.1) and `not-exclusive`; a Funnel → the Funnel
   stop (listener stops, DA-22) and `not-exclusive`. Manual origin without confirmation →
   `manual-unconfirmed`.
4. Recheck `admission.generation` against the value read in step 1: a revocation that started
   during the check → `revocation-pending`, no code.
5. `create(ttl, scope)`. The reply `{ ok: true, code, expiresAt, kind, url }` goes only to the
   desktop window (4.12).

Exchange sequence for RT-03 (R-P1-30), after Host, Origin, type and size checks:

0. Capture `instanceId`, the id of the listener instance that accepted the request. If
   `admission.pending`, wait for `admission.settled(PAIRING.revocationSettleMaxMs)`; no code
   compare, no count. `'failed'`, `'timeout'` or `admission.denyAll` → 503 `store-failed`, code
   not consumed. This keeps the code that a manual sign-out preserves usable right after the
   sign-out (R-P1-19).
1. Read body, parse. A malformed body counts as one failure.
2. `manager.paused` → 429 `paused`.
3. Admission recheck and compare in one synchronous step, after the body is parsed (Gate 2
   round 2, finding 4). Predicate `admit = !admission.pending && !admission.denyAll &&
   host.isAccepting(instanceId)` (same listener instance, not closing) and the request's `Host`
   still matches the authority it matched at the start (a withdrawn authority → the uniform 403
   path, no count). If `admission.pending`
   is true (a revocation started during the body read), wait for `admission.settled` once more
   within the remaining budget of step 0, then run step 3 again. `'failed'`, `'timeout'`,
   deny-all or an invalid listener → 503 `store-failed`, code not consumed, no count. When
   `admit` holds, in the same synchronous turn: `attempt(code, { authorityClass, authority })`
   and, on success, capture `admissionGen = admission.generation`, `epochAtCompare =
   store.epoch`, `codeGen = result.generation`. No `await` between the predicate, the compare and
   the consume/count, so the compare can never pair the generation of a pending revocation with
   the epoch before its bump. Failure → 400 `rejected`.
4. `store.createDevice({ ..., originKind: authorityClass, epochAtCompare })` in the store queue.
   Save failure (also an uncertain save, 4.7) → 503 `store-failed`, code stays consumed, status
   `pairing.state: 'save-failed'` with the device store path (design P8).
5. After the save, synchronously before the reply: refuse when `admission.generation !==
   admissionGen` (a sign-out, trust loss or disable was requested after the compare, also while
   its bump is still queued or failed), `admission.pending`, `admission.denyAll`,
   `!host.isAccepting(instanceId)`, `manager.generation !== codeGen` (cancel, disable, new code),
   or `store.epoch !== epochAtCompare`. Refusal → `revokeDevice` (queued), no token, 400
   `rejected`.
6. In the same synchronous turn as step 5 (no `await` between the predicate and the response
   write): 200 `{ token, deviceId, expiresAt }`, `Cache-Control: no-store`. Then the desktop
   push `remoteAccess:devicePaired { label }` and a status update (`lastPaired`).

A manual "Sign out all devices" during the body read increments the generation and makes
`pending` true, so step 3 waits: a saved bump lets the compare run against the new epoch (the
code survives a manual sign-out, R-P1-19); a failed bump sets deny-all, and step 3 answers 503.
A sign-out after the compare is refused by step 5, also when the exchange's save resolves before
the bump runs; the queued bump then revokes the new record too.

#### 4.8.1 Admission control (`service/admission-control.ts`, Gate 2 F4)

One ordering point for pairing, token admission and revocation, separate from the code
generation and the code lifetime:

```ts
export class AdmissionControl {
  /** Injected callbacks (hub close, code cancel, allowlist, listener, store bump, fallback), so B2 compiles before B5. */
  constructor(deps: AdmissionDeps);
  readonly generation: number;      // increments synchronously at each revocation request
  readonly pending: boolean;        // unsettled bump counter > 0: true until EVERY requested bump settled
  readonly denyAll: boolean;        // set by any failed or uncertain bump; never cleared in this process (R-P1-30)
  canAdmit(): boolean;              // !pending && !denyAll
  /** Synchronous part, before any await: generation++, unsettled++, sockets close 4401 'revoked'
   *  (with { disable: true }: 4410 'disabled' and listener.stopAccepting()), code cancel unless
   *  reason === 'manual', allowlist.suspend(). Then queues store.bumpEpoch(reason). On settle: unsettled--;
   *  a failure sets denyAll and runs the R-P1-30 fallback; a saved 'manual' bump with unsettled === 0 and
   *  no deny-all calls allowlist.restoreAfterManualSignOut(). */
  revoke(reason: SignOutReason, o?: { disable?: true }): Promise<'saved' | 'failed'>;
  /** Resolves when unsettled reaches 0: 'saved' when no deny-all, else 'failed'; 'timeout' at maxMs. */
  settled(maxMs: number): Promise<'saved' | 'failed' | 'timeout'>;   // pairing steps 0 and 3
}
```

Rules:

- Every epoch bump goes through `revoke`: manual sign-out, trust loss (4.10), disable,
  automatic switch-off, pending marker, implicit pending sign-out, store reset. Bumps run in the
  one device store queue in request order (durable revocation is serialized).
- Overlapping revocations (Gate 2 round 2, finding 4): `pending` stays true until every
  requested bump settled, not only the first. A failed bump sets `denyAll` for the process life,
  so a later saved bump never reopens admission.
- While `pending` or `denyAll`: every token verify returns `revoked`, upgrades and RT-04 refuse
  old tokens, pairing waits (steps 0 and 3) or answers 503, code creation refuses, and the
  allowlist serves no tailnet authority.
- Return of the authorities: after a saved `manual` sign-out (unsettled 0, no deny-all) the
  unchanged authorities return at once through `restoreAfterManualSignOut`: the managed one
  within its freshness window, the confirmed manual one with no CLI call. The code that survives
  the sign-out is therefore usable at once (R-P1-19, task-description R-P1-19 last rule). After
  any other reason the managed authority returns only after the saved bump and a later passed
  check, and a manual authority only through preflight step 6 or a new PA confirmation (4.10).
- Unused codes survive only `reason === 'manual'` (R-P1-19). Every other reason cancels the code
  in the synchronous part.
- Disable uses `revoke('remote-access-off', { disable: true })`, so the listener stops accepting
  in the same synchronous turn as the generation change, before the service waits for the
  listener to close (4.10 disable).
- Stale results: every asynchronous check or apply (monitor tick, preflight step, mapping apply,
  code-creation check) captures `admission.generation` at its start and applies its result only
  when the generation is unchanged and `pending` is false. Otherwise the result is discarded: it
  cannot call `setManaged`, lift a suspension, write `lastVerifiedAuthority`, or set
  `tailnet-available`. A discarded apply result runs the verified removal (4.9.4 generation rule).
- The monitor is single-flight: a tick that is still running skips the next tick.

### 4.9 Tailscale CLI (`tailscale/*.ts`)

#### 4.9.1 Commands (SEC-15) and the argument builder

```ts
export type TailscaleCommand =
  | { kind: 'version' } | { kind: 'status' } | { kind: 'serve-status' }
  | { kind: 'serve-add'; tailnetPort: number; localPort: number }
  | { kind: 'serve-off'; record: OwnershipRecordV1 };

/** The ONLY argv producer. Never emits 'funnel'. Throws for any other input. */
export function buildArgs(cmd: TailscaleCommand): readonly string[];
//   version      -> ['version']
//   status       -> ['status', '--json']
//   serve-status -> ['serve', 'status', '--json']
//   serve-add    -> ['serve', '--bg', `--https=${tailnetPort}`, `http://127.0.0.1:${localPort}`]
//   serve-off    -> [...record.addArgv, 'off']   (addArgv must equal buildArgs(serve-add) for the record ports)
```

Runner: `execFile(absPath, args, { shell: false, timeout: 5000, maxBuffer: 1 MiB, windowsHide: true, env: minimal })`.
Location: `which('tailscale')` (dependency already present), then per-OS paths: macOS
`/Applications/Tailscale.app/Contents/MacOS/Tailscale`, `/opt/homebrew/bin/tailscale`,
`/usr/local/bin/tailscale`; Windows `%ProgramFiles%\Tailscale\tailscale.exe`; Linux
`/usr/bin/tailscale`, `/usr/sbin/tailscale`, `/usr/local/bin/tailscale`, `/snap/bin/tailscale`.
Only absolute, existing, regular files are used. CLI output is parsed, classified and dropped;
logs hold the command kind, exit code and classification only (SEC-16).

#### 4.9.2 State classification (R-P1-06)

| Input | State |
| --- | --- |
| No CLI found | `not-installed` |
| `version` < 1.52 or unparseable | `version-too-old` / `unknown` |
| `status --json`: exec failure / daemon not reachable, or `BackendState == "Stopped"` | `not-running` |
| `BackendState == "NeedsLogin"` | `logged-out` |
| `BackendState == "NeedsMachineAuth"` | `needs-machine-auth` |
| `CertDomains` empty/absent, or consent URL / "not enabled" in serve output | `https-disabled` |
| `serve status --json` exit != 0 with a permission pattern (O5) | `permission-denied` |
| Timeout, malformed JSON, missing `Self.DNSName` | `unknown` |
| `BackendState == "Running"` and a successful `serve status --json` read | `ready` |

`Self.DNSName` → trailing dot removed, lowercase. Root check (SEC-21) runs before any CLI call.

#### 4.9.3 Serve config mapping (R-P1-28, R-P1-34)

Gate 2 F3: a merged map lets one entry overwrite another and misses other hostnames on the same
port and TCP forwards to the listener. `serve-config.ts` therefore flattens the status into an
entry list and never merges maps.

```ts
export type ServeEntry = {
  source: 'config' | `foreground:${string}` | `service:${string}`;   // top level, each Foreground[*], each Services[*]
  port: number; hostPort: string | null;                            // hostPort for web entries ("<sni>:<port>")
  kind: 'tcp-https' | 'tcp-http' | 'tcp-forward' | 'tcp-terminate-tls' | 'web-proxy' | 'web-text' | 'web-redirect' | 'web-other';
  path: string | null;                                              // web handler mount path
  target: CanonicalTarget | null;                                   // normalized Proxy or TCPForward target
  funnel: boolean;                                                  // AllowFunnel for this hostPort, or for any hostPort on this port (TCP)
};
export function parseServeStatus(json: unknown): ServeEntry[] | 'unknown';
export type FunnelFinding =
  | { kind: 'funnel'; funnelPort: number; target: 'ptah-port' | 'local-target' }   // blocked (SEC-14)
  | { kind: 'none' } | { kind: 'unknown' };
export type ExposureVerdict =                                       // per authority; Funnel is not a verdict
  | { kind: 'free' } | { kind: 'owned' } | { kind: 'manual'; port: number }
  | { kind: 'conflict'; port: number } | { kind: 'unknown' };
export interface ExposureReport {
  funnel: FunnelFinding;                    // A: global, independent of DNS, mode and path
  configured: ExposureVerdict;              // B: managed authority <dnsName>:<tailnetPort>
  manual: ExposureVerdict | null;           // C: the manual authority; null when no manual origin is set
}
export function evaluateExposure(input: { entries: ServeEntry[] | 'unknown'; dnsName: string | null;
  tailnetPort: number; localPort: number; manual: CanonicalAuthority | null;
  record: OwnershipRecordV1 | null }): ExposureReport;
```

Gate 2 round 2 (finding 2): revision 2 returned `unknown` for a missing `Self.DNSName` before it
looked at readable entries, and in manual mode it looked for a Funnel only on the manual port
and only at the exact root target. The report therefore has three parts that are computed
independently. Two target predicates exist:

- `forwards to local port` = a `web-proxy` or `tcp-forward` entry whose normalized target host is
  a loopback name (`127.0.0.1`, `localhost`, `[::1]`) and whose port is `localPort`, with any
  scheme and any target path. It decides only the Funnel finding.
- `listener target` (exact root, ownership only) = scheme `http` (web) or none (TCP), host
  `127.0.0.1` or `localhost`, port `localPort`, path empty or `/`.

A. Funnel finding (every use, every mode, also with `dnsName === null`):

| Order | Rule | Finding |
| --- | --- | --- |
| A1 | Entries unreadable (timeout, exit error, malformed JSON) | `unknown` |
| A2 | Any entry with `funnel === true` whose `port` is `tailnetPort` or the manual authority port (any hostname, any source, any target) | `funnel`, `target: 'ptah-port'` |
| A3 | Any entry with `funnel === true` that forwards to the local port (any hostname, any port, any target path) | `funnel`, `target: 'local-target'` |
| A4 | A Funnel entry whose proxy target cannot be normalized | `unknown` (no tailnet admission, no issuance; the loopback Host check still refuses Funnel traffic, which carries a `ts.net` Host) |
| A5 | Otherwise | `none` |

B. Configured-port verdict and C. manual verdict. The same rules run for `a` = the managed
`<dnsName>:<tailnetPort>` (B) and, separately, for the manual authority with its port, 443 when
omitted (C):

| Order | Finding | Rule | Verdict |
| --- | --- | --- | --- |
| 1 | Unreadable | entries `unknown` | `unknown` (apply nothing, remove nothing) |
| 2 | Port free | no entry with `port === a.port` in any source, any hostname | `free` (a failed check in manual mode, C) |
| 3 | Conflict for every hostname | an entry on `a.port` that is a `tcp-http`, `tcp-forward` or `tcp-terminate-tls`, a text or redirect handler, a proxy to a target other than the listener target, a non-root path, a second `hostPort`, or a duplicate from a foreground or service source | `conflict` (loss of trust, R-P1-28 step 3) |
| 4 | Exclusive shape, no DNS name | B only: the shape of row 5 exists but `dnsName === null` | `unknown` |
| 5 | Exclusive shape | the entries on `a.port` are exactly one `tcp-https` and one `web-proxy` with `hostPort === a`, `path === '/'`, `target` = listener target | `owned` when the record exists and matches port, path, target and `dnsName`; otherwise `manual` (DA-21) |
| 6 | Other hostname | the row 5 shape with `hostPort !== a` | `conflict` |

The Funnel finding is checked first in every use, the configured port and the manual authority
are checked separately, and a missing `Self.DNSName` makes only verdict B `unknown`. The
configured-port verdict decides managed trust only; in manual mode it is shown (S10C) but is not
a manual loss of trust.

Decision per use (Gate 2 round 2, finding 3; exhaustive; "loss" = `AdmissionControl.revoke` with
the reason in brackets). Every use runs the Funnel row first:

| Report | Startup (4.10 steps 4, 6) | Monitor tick, CLI recovery (4.10) | Code issuance (4.8 step 3) | Manual confirmation (4.10) |
| --- | --- | --- | --- | --- |
| Funnel `funnel` | `blocked`, no bind, switch off (DA-22) | close 4410 `funnel`, stop listener, `blocked`, switch off | same as monitor; no code (`not-exclusive`) | same as monitor when running; not saved (`not-exclusive`) |
| Funnel `unknown` with readable entries (A4) | `local-only`; no tailnet authority (also no manual one), apply and remove nothing | no bump; managed gets no pass (ages out); manual held out in memory (`setManual(a, false)`, nothing persisted) until a read gives `none` | `check-unknown` | not saved (`not-exclusive`) |
| Entries unreadable | managed: `local-only`, apply and remove nothing; manual: persisted confirmation admits (R-P1-29) | no change; managed ages out after 180 s; manual stays | managed: `check-unknown`; manual with persisted confirmation: create (R-P1-29) | takes effect (R-P1-29) |
| Managed, B `owned` | reuse, admit | pass | create | - |
| Managed, B `unknown` (no DNS name) | `local-only`, apply nothing | no change; ages out | `check-unknown` | - |
| Managed, B `free` | 4.9.4 add, then verify `owned` | applied record: loss (`origin-changed`, the origin left the allowlist), tailnet path off, record cleared after the save | same as monitor; `not-exclusive` | - |
| Managed, B `manual` | 4.9.4 `manual` branch (discovered, admitted only after PA confirms) | loss (`foreign-handler`), `exposure-unresolved` | same as monitor; `not-exclusive` | - |
| Managed, B `conflict` | loss (`foreign-handler`), conflict state, loopback continues | same | same; `not-exclusive` | - |
| Manual, C `manual`/`owned` | admit | pass | create | takes effect |
| Manual, C `free`/`conflict` | manual loss | manual loss | manual loss; `not-exclusive` | not saved (`not-exclusive`); no bump, because an unconfirmed origin was never a credential origin |

Manual loss (only for a confirmed manual origin; an unconfirmed one is not a credential origin) =
`revoke('manual-origin-changed')` and the withdrawn confirmation
(`manualOrigin.exclusiveConfirmedAt: null`) persisted in the settings queue in the same flow.
The synchronous part of `revoke` removes the manual authority at once. The persisted withdrawal
keeps it out after a restart with an unreadable status or no CLI, until PA confirms again. A
failed or uncertain withdrawal save runs the R-P1-30 fallback (deny-all, remote access off).

A web proxy or TCP forward to the listener on another port without Funnel is reported as a
discovered manual mapping (`manual.discovered`, design S4M). It is never admitted: its authority
is not in the allowlist until PA confirms it as the manual origin (R-P1-29), and the Host check
refuses it until then.

Proxy normalization is assumed + fail-safe: if the CLI stores a form that the rule does not
normalize, the verdict is `conflict` or `manual`, never `owned`, so the status stays
`local-only` and no removal runs. Until the spike S0 runs (5.4, DA-40), B3 uses synthetic
fixtures built from the Go structs of O2; the real redacted JSON replaces them before the P1 PR
merges.

#### 4.9.4 Mapping ownership (R-P1-07)

Branches of step 5 of the preflight (managed mode), on the configured-port verdict of a fresh
report whose Funnel finding is `none` (4.9.3; the `funnel` row is the Funnel finding):

| Verdict | Action |
| --- | --- |
| `free` | Save record `applying` (generation g) → `serve-add` → `serve-status` → `owned` → record `applied` → the managed authority enters the allowlist with `lastPassedAt = now` (only if the admission generation is unchanged, 4.8.1). Any other verdict after the add → no "Available", verified removal of what Ptah added when it still matches the record, else `exposure-unresolved` |
| `owned` | Reuse without `serve-add`: record stays (`applied`; an `applying` record becomes `applied`), the authority enters the allowlist |
| `manual` | No add, no removal. `mode` becomes `manual` with `manual.discovered`; the authority enters the allowlist only after PA confirms it (R-P1-29) |
| `conflict` | Loss of trust (`revoke('foreign-handler')`), conflict state, tailnet path off, no add, no removal |
| `funnel` | `blocked`, switch off (4.10, DA-22) |
| `unknown` | `local-only`, apply nothing, remove nothing, manual steps |

- Stale apply: if the generation or the admission generation changed meanwhile (disable, newer
  enable, revocation), the result is stale → verified removal, no "Available".
- Removal (disable, quit, off-state cleanup): `serve-status` → exact match with the record (the
  `owned` verdict) → run `serve-off` → `serve-status` → port has no entry → clear the record.
  Mismatch or unknown → no `off`, record kept, status `exposure-unresolved`, desktop shows
  inspection steps only.
- Result labels: `removal-failed` with `reason: 'command-failed'` (the `off` command failed) or
  `'handler-remains'` (it succeeded but the verify read still shows an entry on the port), and
  `removal-skipped` with `reason: 'mapping-changed' | 'status-unknown'` (design S16).
- Ptah mapping removal has no user offer: Ptah runs `off` itself for an unchanged record during
  disable, quit and off-state cleanup.
- Manual mapping removal (R-P1-07 case 2, design 3.5), only while `mode === 'manual'` and no
  ownership record exists. With an ownership record (Ptah-owned, possibly unresolved), both RPCs
  answer `not-applicable` and no removal command is ever offered:
  - `remoteAccess:recheckManualMapping {}` → a fresh read and `evaluateExposure` for the manual
    authority (report part C; a Funnel finding answers `changed` and runs the Funnel stop): `owned`/`manual` shape (one `/` handler to the listener) → `{ result: 'match',
    port, target, revision, offCommand }`; `unknown` → `{ result: 'unreadable', port, target,
    revision, inspectCommand }` and the service remembers `(port, target, revision)` as the one
    open confirmation; anything else → `{ result: 'changed', port, inspectCommand }` (no
    `offCommand`).
  - `remoteAccess:confirmManualMappingTarget { port, target, revision }` → `{ ok: true,
    offCommand }` only when the open confirmation equals all three values and the status
    `revision` is unchanged; else `{ ok: false, reason: 'stale' | 'not-applicable' }`.
  - The status `revision` increments on every status change (monitor result, manual origin
    change, mapping change), which invalidates every open confirmation and every shown command;
    the UI clears the recheck result on any later push (design 3.5).
  - The host builds `offCommand` with `buildArgs` for the checked port and target (display text
    only). Ptah never runs `off` for a manual mapping.
- Off-state cleanup (remote access off, record exists): only `version`, `serve-status`, and on an
  `owned` verdict `serve-off` + one verify read. Zero CLI calls when off with no record.

### 4.10 Lifecycle (`service/remote-access.service.ts`, `service/exposure-monitor.ts`)

```ts
export type RemoteAccessState = 'stopped' | 'checking' | 'local-only' | 'tailnet-available'
  | 'exposure-unresolved' | 'blocked';
export interface RemoteAccessShutdown { hasShutdownWork(): boolean; shutdown(o: { budgetMs: number }): Promise<void>; closeNow(): void }
```

The load classification (4.7.1) runs first. Then the preflight (enable by PA, or automatic start
with `enabled: true`), strictly in order. No step after a failed step runs:

1. Root check (SEC-21): uid 0 → `blocked` (`blockedReason: 'root'`), no bind, no CLI call; an
   automatic start also switches off (transition rule below). Device store load: `unreadable` →
   `blocked`, pairing blocked, all tokens `invalid`. A pending sign-out (stored marker, or
   implicit per 4.7.1) → `admission.revoke('pending-marker' | 'trust-metadata-lost')`. On save
   failure: no bind, no `serve` call, no URL, switch off, marker and deny-all kept,
   `startupCause.kind: 'signout-not-saved'` ("Sign-out was not saved"). On success clear the marker
   (for an implicit sign-out: write the fresh settings file, 4.7.1). A failed clear or fresh-file
   write, also an uncertain one (4.7), is an explicit stop (Gate 2 round 2, finding 1; R-P1-03
   "Given a marker exists, then no code path binds the listener or applies a mapping"): no bind,
   no `serve` call (no add, no removal), no URL, no allowlist change; `startupCause` and
   `storeError` are `settings-unreadable` with the settings path. The marker stays where the
   write left it, so the next enable or start repeats the harmless bump and retries the clear
   (R-P1-03 test 4). A manual enable returns `{ ok: false, cause }` and keeps the switch off. An
   automatic start tries to save `enabled: false` with the marker kept; the result of that write
   does not change the stop. The saved bump of this step is the revocation that the transition
   rule needs, so no second bump runs. Then (success only) `revokeStaleLoopback(newInstanceId)`
   (cleanup).
2. Tailscale classification (4.9.2). CLI absent → detection only, no other CLI call (SEC-20).
   Tailnet suppression (4.5.1, Gate 2 round 2, finding 7): `SERVE_HOST_HEADER === 'rewritten'`,
   `'unmeasured'` in a packaged instance, or a persisted `hostObservation` whose
   `tailscaleVersion` and `appVersion` equal the current ones → `allowlist.setTailnetSuppressed(true)`.
   Steps 3-5 still run (history, Funnel, conflicts, bind). Step 6 applies no mapping (an `owned`
   Ptah mapping gets the verified removal of 4.9.4 instead) and admits no tailnet authority, the
   status shows no tailnet URL, code creation has no tailnet scope, and the state is
   `local-only` with `hostRewritten: true` and
   "Tailnet path unavailable: Tailscale changes the Host header". A record with other versions is
   cleared.
3. Authority history check, whenever `status --json` gave `Self.DNSName`, independent of
   `serve status` readability: managed authority `a = Self.DNSName:tailnetPort`. If
   `lastVerifiedAuthority` (mode `managed`) differs from `a` and live tailnet records exist →
   `admission.revoke('origin-changed')` and wait for the save before any later step (failure →
   fallback, stop). `lastVerifiedAuthority` is replaced only after a passed check (step 6), never
   before this comparison. A changed tailnet port constant after an update is the same case.
4. If `serve status --json` is readable: `evaluateExposure` (4.9.3) with the `Self.DNSName` of
   step 3 (or `null`), the configured tailnet port and the confirmed manual authority. The Funnel
   finding comes first, in every mode and also without a DNS name: `funnel` → `blocked`, switch
   off (transition rule). Then the "Startup" column of the 4.9.3 decision table: managed mode on
   verdict B, manual mode on verdict C. `conflict` → `admission.revoke('foreign-handler')`
   (manual mode: manual loss, with the persisted withdrawal), conflict state, tailnet path off,
   the loopback path continues. `unknown` → apply and remove nothing.
5. Bind `127.0.0.1:<localPort>` (new `listenerInstanceId`) within 2 s after the checks of steps
   1-4 end (R-P1-02). `EADDRINUSE` → `startupCause: { kind: 'port-in-use', port }`, no other
   port, switch off. If an ownership record or a live Ptah mapping exists (R-P1-34 item 4), or
   this is an automatic start with `enabled: true` (transition rule) →
   `admission.revoke('port-held')` and verified removal.
6. Managed mode: the branches of 4.9.4 on a fresh verdict. The managed authority enters the
   allowlist only on `owned` with an unchanged admission generation; `lastVerifiedAuthority` is
   persisted then. Manual mode: the confirmed manual authority enters the allowlist when the
   status is unreadable, or when it is readable, the Funnel finding is `none` and verdict C passes
   (4.9.3), and only while the
   persisted confirmation exists (a withdrawn confirmation never re-enters without a new PA
   confirmation). Neither authority enters while tailnet suppression applies (step 2).
7. Persist `enabled: true` after a successful bind (step 5), so a failed manual enable leaves the
   switch off. The loopback URL appears in the status only after step 5 succeeded and while no
   revocation is pending (4.12).

Transition rule (Gate 2 F2, R-P1-34 item 3, DA-30): every actual transition of `enabled` from
true to false revokes through `admission.revoke('remote-access-off')` (or the specific reason
above) before `enabled: false` is saved: PA disable, an automatic start that fails (port in use,
Funnel, root), a live Funnel, and the R-P1-30 fallback (there the bump already failed, and the
marker carries it). This holds also when a normal quit removed the ownership record. A failed
manual enable is not a transition (the switch was already off, and the earlier disable already
revoked), so it does not bump.

Every revocation runs through `AdmissionControl.revoke` (4.8.1): synchronous admission
generation, suspension, socket close (4401 `revoked` within 1 s; 4410 first on disable), code
cancel (not after a manual sign-out), then the queued bump, then the notice "Devices were signed
out: <reason>". A failed bump save: in-memory deny-all, close all sockets, remote access off, save
`enabled: false` + marker in the settings store (`startupCause.kind: 'signout-not-saved'`); if that
save fails too, `storeError.kind: 'signout-and-settings-not-saved'` with both store paths (design
S15C, R-P1-30).

Exposure monitor (while enabled; the only timer when on with no clients, NFR-03): every 60 s,
single-flight, run `status --json` and `serve-status`, then steps 3 and 4 with the same functions
as the preflight, through the "Monitor tick, CLI recovery" column of the 4.9.3 decision table.
CLI recovery, the pre-issuance check (4.8) and a manual confirmation use the same functions and
the same order (Funnel first). A result applies only with an unchanged admission generation
(4.8.1).

- Pass → `lastPassedAt = now`, persist `lastVerifiedAuthority`.
- `funnel` → close all 4410 `funnel`, stop the listener, `blocked`, switch off (transition rule).
- Changed or replaced Ptah mapping → `exposure-unresolved` and `revoke('foreign-handler')`. A new
  foreign entry on the port → `revoke('foreign-handler')`, tailnet path off. A new
  `Self.DNSName` → `revoke('origin-changed')` before the new authority is persisted. A removed
  Ptah mapping (verdict B `free` with an `applied` record) → `revoke('origin-changed')`, tailnet
  path off, record cleared after the save; the next enable or start adds it again.
- `unknown` → no change. The managed authority ages out after 180 s (suspension, S10).
- Manual mode with a readable status: a failed check is a manual loss (4.9.3): one
  `revoke('manual-origin-changed')` and the persisted withdrawal, so the manual authority stays
  out, also after a restart with an unreadable status or no CLI, until PA confirms again (no
  repeated bumps). The same holds for a manual loss found at startup, at CLI recovery or at
  issuance.
- CLI absent: the tick only probes for the CLI. A CLI that appears is classified and runs steps
  3-4 before any tailnet authority is allowed (CLI recovery).

Freshness versus trust loss (round-3 note 3): an unknown result or a check that cannot run never
bumps. The managed authority only ages out of the allowlist after 180 s: new requests and
upgrades there get 403, open sockets stay, and the same token works again after the next pass
(R-P1-34 test 9). Only a confirmed finding (foreign entry, changed mapping, changed authority)
bumps, and it bumps before the origin serves Ptah again.

Disable (R-P1-02; Gate 2 round 2, finding 4): the synchronous part of
`admission.revoke('remote-access-off', { disable: true })` runs first, before any `await`
(generation, pending, all sockets 4410 `disabled`, code cancel, allowlist suspend, listener stops
accepting) → wait for the listener to close → wait for the bump (failure → fallback) → verified
removal → `stopped`, `enabled: false`. An exchange in flight during a slow listener close fails
the predicate of step 3 or step 5 (4.8).

Quit: close all 4410 `quit` → stop listener → cancel code → verified removal within 5 s → keep
`enabled` and the record. No bump (D-07); loopback tokens die with the instance id.

Manual origin (R-P1-29) via `remoteAccess:setManualOrigin`: change, clear or withdrawn exclusive
confirmation → `revoke('manual-origin-changed')`; a new confirmation persists
`lastVerifiedAuthority` (mode `manual`). Manual → managed with an equal authority: no bump;
different authority: bump. A new confirmation (`exclusiveUse: true`) with a CLI and a readable
`serve status` first runs a fresh report and the "Manual confirmation" column of the 4.9.3
decision table (Gate 2 round 2, finding 3): a Funnel → the Funnel stop and `{ ok: false,
reason: 'not-exclusive' }`; verdict C other than `manual` or `owned` → `not-exclusive`, nothing
saved. With no CLI or an unreadable status the confirmation takes effect (R-P1-29).

### 4.11 RPC refusal and permission ceiling seam

#### 4.11.1 Dispatch gate (`policy/remote-rpc-gate.ts`, stateless, P1 interim)

```ts
export type GateVerdict =
  | { allow: true; method: RpcMethodName }
  | { allow: false; reason: 'unknown-method' }                     // reply 'Method not found', no method text logged
  | { allow: false; errorCode: 'HOST_ONLY' | 'REMOTE_FORBIDDEN'; error: string; method: RpcMethodName };
export function checkRemoteRpc(method: string, params: unknown): GateVerdict;   // the one gate name (Gate 2 note)
export function isRemoteFireAndForget(type: string): type is RemoteFireAndForgetType;
/** Secret-safe id rule (Gate 2 round 2, finding 5): a string that matches SAFE_ID_PATTERN, AND that the log.ts
 *  redactor leaves unchanged (no token shape, no `ptr1.` prefix in any case, no upper-case code shape), AND for which
 *  normalizePairingCode(value) === null (the whole id is not a code in any accepted spelling, also lower case).
 *  Accepts the UUID v4 ids that the host creates (prompt ids, renderer correlation ids). */
export function isSafeRemoteId(value: unknown): value is string;
```

Order:

1. `method` not in the set built from `RPC_METHOD_NAMES` (`rpc.types.ts:4436`) →
   `unknown-method`. Only validated names reach logs, breadcrumbs or `RpcHandler` (4.2.2).
2. `method.startsWith(REMOTE_ACCESS_RPC_PREFIX)` → `REMOTE_FORBIDDEN` (all admin RPCs, R-P1-05).
3. `REMOTE_HOST_ONLY_METHODS.has(method)` → `HOST_ONLY` (R-P1-22; includes `settings:import`),
   error text "This action works only on the desktop." The handler never runs.
4. `settings:set` with `key === 'agentOrchestration.codexAutoApprove'` → `REMOTE_FORBIDDEN`.
5. `agent:setConfig` with an own property `codexAutoApprove` (any value) → `REMOTE_FORBIDDEN`
   (whole request).
6. `agent:permissionResponse` whose params are not an object with a string `requestId` that
   passes `isSafeRemoteId` → `REMOTE_FORBIDDEN`, error "Invalid request." The handler never runs,
   so its debug line (`agent-rpc.handlers.ts:1311-1314`) never sees the id. The direct schema
   alone accepts any non-empty id up to 200 characters (`agent-rpc.schema.ts:148-155`).
7. Otherwise allow. Unparseable params for steps 4-5 are passed on: the handler's own schema,
   and for permission keys the strict remote validation of 4.11.4, refuse them.

#### 4.11.2 `REMOTE_HOST_ONLY_METHODS` (22 methods, lower bound, P2 deletes this list)

Dialogs: `settings:export`, `settings:import`, `quality:export`, `enhancedPrompts:download`,
`file:save-dialog`, `workspace:addFolder`, `file:pick`, `file:pick-images`.
OS browser, file manager or terminal: `artifacts:openLink`, `db:openBindingFolder`,
`mcpDirectory:connectOAuth`, `auth:codexLogin`, `agent:openCliSignIn`, `provider:startAccountSignIn`.
External editor windows: `editor:openFile`, `editor:openWorkspace`, `editor:openMerge`.
Windows: `displayWindow:open`, `displayWindow:close`, `gitWindow:open`, `gitWindow:close`.
App lifecycle: `command:execute`.
Count: 8 + 6 + 3 + 4 + 1 = 22 (O10). The batch that writes the list types it as
`ReadonlySet<RpcMethodName>`, so a renamed method fails typecheck. Tests (R-P1-22): the gate spec
checks every member; the Electron remote-dispatch integration spec (B7) registers a spy handler
for each of the 22 methods, sends each as a remote `rpc:call` through the real path, and asserts
that the spy never runs and that the socket reply is `{ success: false, errorCode: 'HOST_ONLY',
error }` (the renderer shows `error`; the bridge spec asserts that the failed `rpc:response`
reaches the renderer as a `message` event). The same 22 calls through the desktop IPC path reach
their spies (desktop parity).

#### 4.11.3 Source scope (`rpc-handlers/src/lib/remote-access/rpc-caller-context.ts`)

```ts
export type RpcSource = { kind: 'desktop' } | { kind: 'remote'; deviceId: string; clientId: string };
export const INTERNAL_SOURCE = { kind: 'internal' } as const;      // no active dispatch: host code
export type GuardSource = RpcSource | typeof INTERNAL_SOURCE;
/** Runs fn in a new scope { source, active: true }; sets active = false when fn's promise settles. */
export function runWithRpcSource<T>(source: RpcSource, fn: () => Promise<T>): Promise<T>;
/** The source of the active dispatch, or INTERNAL_SOURCE when there is none or it has ended. */
export function currentRpcSource(): GuardSource;
/** Runs fn with no scope (AsyncLocalStorage.exit). For independent background work. */
export function runDetached<T>(fn: () => T): T;
```

Rules (Gate 2 F5):

- Entry scopes: `IpcBridge` wraps both desktop message forms (RPC and fire-and-forget) in
  `runWithRpcSource({ kind: 'desktop' })`; `ElectronRemoteGateway` wraps both remote forms in
  `runWithRpcSource({ kind: 'remote', deviceId, clientId })`. A desktop call can therefore never
  inherit a remote scope from an emitter that fired inside remote work, and the reverse.
- Lifetime: the scope is valid only while its dispatch is active. `RpcHandler.handleMessage`
  awaits the handler directly (`rpc-handler.ts:253`) and `agent:setConfig` awaits its queued
  work (`agent-rpc.handlers.ts:820-825`), so deferred writes that belong to the call run while the
  scope is active. A detached descendant that runs after the dispatch settled reads
  `INTERNAL_SOURCE`, never the remote caller.
- Capture: every guarded handler reads `currentRpcSource()` once, synchronously at handler entry
  (before its first `await` and before it enqueues work), and passes that value explicitly to
  `guard.serialize(source, ...)` and to deferred work (`applySetConfig(params, source)`).
  Attribution therefore does not depend on which context a later callback runs in.
- Background work that a handler starts and does not await uses `runDetached`. The guard never
  reads the ambient scope itself.

#### 4.11.4 Permission transition guard

```ts
export type PermissionFieldKey = 'autopilot.permissionLevel' | 'autopilot.effectiveDefault'
  | 'live:sdkHandler' | `session:${string}` | `lane:${CliType}`;
export type PermissionFields = ReadonlyMap<PermissionFieldKey, PermissionLevel | undefined>;

/** Keys whose value is 'yolo' after and was not 'yolo' before (undefined before = not yolo). */
export function introducesYolo(before: PermissionFields, after: PermissionFields): PermissionFieldKey[];

export class RemotePermissionRefusal extends RpcUserError {   // errorCode REMOTE_YOLO_FORBIDDEN | REMOTE_FORBIDDEN
  constructor(errorCode: 'REMOTE_YOLO_FORBIDDEN' | 'REMOTE_FORBIDDEN');
}

export interface GuardTransaction { readonly source: GuardSource; readonly active: boolean }

@injectable()
export class PermissionTransitionGuard {
  /** One FIFO for every permission-bearing write, desktop, remote and internal. No implicit reentry:
   *  a call made inside an active transaction of the same async chain throws GuardReentryError
   *  (fail fast instead of a deadlock). A transaction that has settled does not count. A rejected
   *  transaction does not block the queue. */
  serialize<T>(source: GuardSource, method: string, work: (tx: GuardTransaction) => Promise<T>): Promise<T>;
  /** Inside work: desktop/internal source → no-op. Remote source → compute(); a throw from compute or a
   *  failed validation → REMOTE_FORBIDDEN (fail closed); introducesYolo non-empty → REMOTE_YOLO_FORBIDDEN.
   *  Logs method + device id only. */
  check(tx: GuardTransaction, compute: () => { before: PermissionFields; after: PermissionFields }): void;
}
```

Lock order (Gate 2 F5). Locks are taken only in this order, never in reverse:

1. `AgentRpcHandlers.setConfigQueue` (`agent:setConfig` only, `agent-rpc.handlers.ts:820`).
2. `PermissionTransitionGuard` (one FIFO).
3. Native session controls change queue (`native-session-controls.ts:160,175-224`).
4. Settings persistence queue (`native-session-controls.ts:56-81`).

`config:autopilot-toggle` holds lock 2 for its whole body: check, then the live apply through
`runtimeControls.setPermission` (lock 3: `apply` before `save`, `native-session-controls.ts:189-203`),
then persistence (lock 4). Because the toggle is the only production caller of
`runtimeControls.setPermission` (`config-rpc.handlers.ts:390,413`), no live apply can start
before another transaction's guarded persistence ends, and `savePermission` (lock 4) never
takes lock 2. B4's report repeats the grep that proves the single caller.

Remote validation before the check (Gate 2 F6). A remote request that fails it is refused whole
with `REMOTE_FORBIDDEN`, writes nothing, and never reaches the handler's own fallbacks
(`parsePermissionLevel` returns `ask` for garbage, `config-rpc.schema.ts:30-35`;
`settings-rpc.schema.ts:21-24` accepts any value; `settings-rpc.handlers.ts:222-230` validates only
descriptor-backed keys; `config-rpc.handlers.ts:363-387` uses truthiness for `enabled`):

| Entry | Remote validation |
| --- | --- |
| `config:autopilot-toggle` | `typeof enabled === 'boolean'`; `permissionLevel` ∈ `PermissionLevelSchema`; `sessionId` is a string, `null` or absent |
| `settings:set autopilot.enabled` | value is a boolean |
| `settings:set autopilot.permissionLevel` | value ∈ `PermissionLevelSchema` |
| `settings:set agentOrchestration.codexSandboxMode` | value passes `codexSandboxModeSchema` |
| `settings:set agentOrchestration.cliLaneDefaults` | value passes `CLI_LANE_DEFAULTS_SCHEMA` and the capability check of `validateCliLaneDefaultsPatch` |
| `agent:setConfig` | the handler's schema and `validateCliLaneDefaultsPatch` (`agent-rpc.handlers.ts:922-936`) run first; a throw → `REMOTE_FORBIDDEN` |

Raw reads (`permission-fields.ts`). Every "before" and "after" value comes from the raw stored
value read with the absence sentinel (`cli-lane-defaults-config.ts:18-26`, exported as
`readRawLaneSetting`; the same sentinel pattern for the autopilot keys), never from
`getWithDefault`, so an absent key and a stored default stay distinct. Normalizers:

- Saved fields: `autopilot.permissionLevel` = the raw stored value, which must be absent or in
  the enum (otherwise compute throws → fail closed); `autopilot.effectiveDefault` =
  `resolveSavedCodexPermissionLevel(read, invalidSettings)` with
  `invalidSettings = () => { throw new RemotePermissionRefusal('REMOTE_FORBIDDEN') }`
  (`codex-saved-permission-level.ts:8-23`: `enabled === true` → stored level, else `ask`).
- Live fields: `session:<id>` = `lifecycle.find(id)?.permissionLevel` for the target that
  `autopilotTargetSession` resolves once (reused for the write); `live:sdkHandler` = the level
  that `permissionHandler.setPermissionLevel` receives (`config-rpc.handlers.ts:454`).
- Lane fields: `normalizeCliLaneDefaults(rawDefaults, rawLegacy)` (extracted from
  `readCliLaneDefaults`, `cli-lane-defaults-config.ts:43-52`): `lane:<cli>` = row permission;
  with no `codex` row the legacy value applies, and `danger-full-access` → `yolo` through
  `codexChoice` (`:28-35`). A throw (invalid stored value) → fail closed.

The after-state is the actual result of the write, not the requested value:

| Entry (all inside `guard.serialize`, check before the first write) | before | after |
| --- | --- | --- |
| `settings:set autopilot.enabled` / `autopilot.permissionLevel` | saved fields from raw storage | saved fields with that one raw key replaced by the validated value |
| `settings:set agentOrchestration.codexSandboxMode` | lane fields from (raw defaults, raw legacy) | `normalizeCliLaneDefaults(rawDefaults, newLegacy)`: a lane defaults value without a `codex` row exposes the new legacy value |
| `settings:set agentOrchestration.cliLaneDefaults` | lane fields from (raw defaults, raw legacy) | `normalizeCliLaneDefaults(newDefaults, rawLegacy)`: a value without a `codex` row exposes the stored legacy value (a deletion can reveal `danger-full-access` → refused) |
| `config:autopilot-toggle` | saved fields + `session:<target>` + `live:sdkHandler` | stored = `permissionLevel`; effective = `resolveSavedCodexPermissionLevel` over the values the write stores (`enabled`, `permissionLevel`); `session:<target>` and `live:sdkHandler` = `enabled ? permissionLevel : 'ask'` (`:387`) |
| `agent:setConfig` with `codexSandboxMode` and/or `cliLaneDefaults` | lane fields from (raw defaults, raw legacy) | apply `nextCliLaneDefaultsWrite(...)` (the exact `writes` list of `saveCliLaneDefaults`, `:118-125`: legacy-first merge `:96-100`, paired legacy write when codex is touched `:121-125`) to the raw values, then `normalizeCliLaneDefaults` |

Other writers of these keys run inside `guard.serialize` too: desktop `settings:import` apply.
The batch report lists a grep of every production write of `autopilot.enabled`,
`autopilot.permissionLevel`, `agentOrchestration.codexSandboxMode`,
`agentOrchestration.cliLaneDefaults` and names the lock that covers each one; startup migration
(`agent-rpc.handlers.ts:1888`) runs before any remote socket exists.

Each handler rethrows `RemotePermissionRefusal` before its own error mapping, so the remote
client gets the RPC-level `errorCode`, nothing is written, and no Sentry event is sent.

Gate placement for cases 10 and 11 (Gate 2 F6): `settings:import` (host-only) and the two
`codexAutoApprove` forms are refused by `checkRemoteRpc` before dispatch; the source scope alone
does not refuse them. They are tested only through the real remote path in B7
(`remote-dispatch.integration.spec.ts`) with dialog, file-read and settings-write spies.
Handler-only calls in B4 cannot produce these refusals, and B4 must not import the gate
(`rpc-handlers` never imports `remote-access`, 3.1), so `remote-yolo-matrix.spec.ts` covers cases
1-9 only (Gate 2 round 2, finding 8). The B2 gate spec checks the gate membership independently.

#### 4.11.5 Error codes (DA-02)

| Requirement name | Code | Raised by |
| --- | --- | --- |
| `host-only` | `HOST_ONLY` | Gate step 3 |
| `remote-forbidden` | `REMOTE_FORBIDDEN` | Gate steps 2, 4, 5, 6; guard fail-closed |
| `remote-yolo-forbidden` | `REMOTE_YOLO_FORBIDDEN` | Guard |

### 4.12 Desktop admin RPCs and pushes (`rpc-remote-access.types.ts`)

The view supplies every field of `design-spec.md` section 7, including the proposed ones, so the
UI never needs the fallbacks of design 7.1 (Gate 2 F9).

```ts
export const REMOTE_ACCESS_RPC_METHOD_NAMES = [
  'remoteAccess:getStatus', 'remoteAccess:enable', 'remoteAccess:disable',
  'remoteAccess:createPairingCode', 'remoteAccess:cancelPairingCode', 'remoteAccess:resumePairing',
  'remoteAccess:signOutAllDevices', 'remoteAccess:setManualOrigin',
  'remoteAccess:recheckManualMapping', 'remoteAccess:confirmManualMappingTarget',
] as const;

export type StartupCause =
  | { kind: 'port-in-use'; port: number }
  | { kind: 'funnel'; funnelPort: number | null; target: 'ptah-port' | 'local-target' }
  | { kind: 'root' }
  | { kind: 'store-unreadable'; path: string }
  | { kind: 'settings-unreadable'; path: string }
  | { kind: 'signout-not-saved'; path: string };

export interface RemoteAccessStatusView {
  revision: number;                                   // increments on every change; binds recheck/confirm (4.9.4)
  state: RemoteAccessState; enabled: boolean;
  mode: 'managed' | 'manual' | null;
  tailscale: { state: TailscaleState; version: string | null; consentUrl: string | null };
  ports: { local: number; tailnet: number };          // configured values, always present (instructions, S8, S11)
  urls: { tailnet: string | null;                     // null unless verified or confirmed, not in conflict, not pending, not suppressed (4.5.1)
          loopback: string | null };                  // null until the listener is bound and no revocation is pending
  newConnectionsPaused: boolean;                      // managed authority outside the 180 s window (S10)
  hostRewritten: boolean;                             // 4.5.1: "Tailnet path unavailable: Tailscale changes the Host header"
  conflict: { port: number } | null;                  // S10C
  blockedReason: 'funnel-ptah-port' | 'funnel-local-target' | 'root' | 'store-unreadable' | null;
  funnelPort: number | null;                          // S9A vs S9B
  startupCause: StartupCause | null;                  // kept until the next enable, disable or successful start (design 7.1)
  exposure: { tailnetPort: number; localPort: number; whileOff: boolean } | null;   // S8, S8-off
  manual: { origin: string | null; exclusiveConfirmed: boolean; discovered: { port: number } | null;
            serveCommand: string | null };            // manual steps (R-P1-08), S4M, S5
  storeError: { kind: 'devices-unreadable' | 'settings-unreadable' | 'signout-not-saved'; path: string }
    | { kind: 'signout-and-settings-not-saved'; devicesPath: string; settingsPath: string }   // S15C, switch disabled
    | null;
  removal: { kind: 'removal-failed'; reason: 'command-failed' | 'handler-remains' }
    | { kind: 'removal-skipped'; reason: 'mapping-changed' | 'status-unknown' } | null;      // S16
  pairing: { state: 'none' | 'active' | 'locked' | 'expired' | 'consumed' | 'save-failed' | 'canceled';
             kind: 'tailnet' | 'loopback' | null; expiresAt: number | null;
             canceledBy: 'user' | 'replaced' | 'disable' | 'trust-lost' | 'restart' | 'sign-out' | null;
             storePath: string | null };              // set with 'save-failed' (design P8)
  pause: { resumesAt: number } | null;                // SEC-06 global pause (P6)
  lastPaired: { label: string } | null;               // P5, U5
  counts: { connectedSockets: number; pairedDevices: number };
  notice: { kind: 'devices-signed-out'; reason: SignOutReason; at: number } | null;
}

// Results (zod strict params; every result is a union, never a thrown code):
// enable {}                         -> { ok: true } | { ok: false; cause: StartupCause }
// disable {}                        -> { ok: true } | { ok: false; cause: 'signout-not-saved' | 'signout-and-settings-not-saved' }
// createPairingCode { ttlSec?: 60..900 }
//   -> { ok: true; code: string; expiresAt: number; kind: 'tailnet' | 'loopback'; url: string }
//    | { ok: false; reason: 'not-exclusive' | 'check-unknown' | 'manual-unconfirmed' | 'store-unreadable'
//                          | 'paused' | 'not-running' | 'revocation-pending' }
// cancelPairingCode {}; resumePairing {}
// signOutAllDevices { resetUnreadableStore?: true }
//   -> { ok: true } | { ok: false; cause: 'signout-not-saved' | 'signout-and-settings-not-saved' }   (after the save, R-P1-19)
// setManualOrigin { origin: string | null; exclusiveUse: boolean }
//   -> { ok: true } | { ok: false; reason: 'invalid-origin' | 'not-exclusive' }   (not-exclusive: readable check failed, 4.10)
// recheckManualMapping {}          -> 'match' | 'unreadable' | 'changed' | 'not-applicable' results of 4.9.4
// confirmManualMappingTarget { port: number; target: string; revision: number }
//   -> { ok: true; offCommand: string } | { ok: false; reason: 'stale' | 'not-applicable' }
// Pushes (desktop only): remoteAccess:statusChanged RemoteAccessStatusView; remoteAccess:devicePaired { label };
// remoteAccess:pairingCodeEnded { reason: 'expired' | 'cancelled' | 'consumed' | 'disabled' | 'trust-lost' | 'save-failed' }.
```

- The pairing code appears only in the `createPairingCode` result to the desktop window. `kind`
  comes from the code scope (4.8), never from parsing the URL.
- Status push cadence (`status-publisher.ts`, R-P1-20): leading and trailing throttle with a
  250 ms maximum wait. The first change after a quiet period is pushed at once; under continuous
  changes a push goes out at least every 250 ms, so a count change is visible within 2 s. A
  trailing-only debounce could postpone it without limit under continuous changes.
- URL suppression: `urls.loopback` and `urls.tailnet` stay `null` while a pending or implicit
  sign-out has not been saved (R-P1-03 "before the desktop shows a URL") and while the listener is
  not bound. `ports` always carries the configured values for instructions (design S8, S11).
- Startup cause persistence: an automatic start that fails stores its `StartupCause` in memory
  until the next enable, disable or successful start, so the desktop shows it whenever it reads
  the status (design 7.1). A manual enable returns it in the `enable` result as well.

### 4.13 Browser bridge (`assets/remote-access/bridge.js`)

#### 4.13.1 Browser variant of `renderer/index.html` (`http/renderer-html.ts`)

1. Read `rendererDir/index.html` (the `copy-renderer.js` output) per request.
2. Require exactly one CSP meta (the policy of `copy-renderer.js:157-171`). Missing → 500 and an
   error log ("renderer build not compatible"); fail closed.
3. In that meta, replace `connect-src 'self'` with `connect-src 'self' <wsOrigin>` where
   `wsOrigin` = `wss://<authority>` (https) or `ws://<authority>` (loopback), built from the
   matched allowed authority, never from the raw header (DA-14).
4. Remove every `<script ... type="module" src="X">`; collect `X` in document order.
5. Insert right after the meta: `<link rel="stylesheet" href="./__ptah/overlay.css">` and
   `<script src="./__ptah/bridge.js" data-ptah-modules="[...]"></script>` (HTML-attribute-escaped
   JSON). The lifted classic `inline-*.js` theme script stays in place and now runs after the bridge.
6. `<link rel="modulepreload">` tags stay.

Unit test fixture: run `secureRendererHtml` (`copy-renderer.js`) over the real
`apps/ptah-extension-webview/src/index.html` plus Angular-style module tags, then transform.

#### 4.13.2 Bridge behavior (classic script, runs before every other script)

- Globals (R-P1-10), defined synchronously:
  `window.vscode = { postMessage, getState, setState }`; `getState` = parse
  `localStorage['ptah.remote.webviewState.v1']` or `{}`; `setState` writes it (quota errors
  swallowed). `window.ptahClipboard = { readText: navigator.clipboard.readText, writeText }`.
  `ptahDiag` stays undefined. The state key never holds the token.
- No token → `location.replace('/pair')`. Storage blocked → `/pair` (the page shows the message).
- Connect `ws(s)://<location.host>/ws`; send `{ type: 'auth', v: 1, token }`.
- `auth:ok` → `window.ptahConfig = Object.freeze({ isVSCode: false, isElectron: true,
  isRemoteClient: true, theme: 'dark', workspaceRoot, workspaceName, extensionUri: '', baseUri: '',
  iconUri: './images/ptah-icon.webp', userIconUri: './images/user-icon.png',
  panelId: 'ptah.panel.remote', platform, gpuCompositing: 'hardware', initialView,
  zoneChangeDetectionFallback, isDevInstance })`. Then load the module list one by one (append
  `<script type="module" src>`, await `load`).
- Host pushes: `window.dispatchEvent(new MessageEvent('message', { data }))` (empty origin,
  `preload.ts:69-71`). Pushes received before the main module `load` event are queued and
  dispatched after it, so `main.ts` early capture (`apps/ptah-extension-webview/src/main.ts`)
  sees them.
- `postMessage(msg)`: serialize; over 32 MiB → synthetic failed `rpc:response` for its
  `correlationId`, no send (O8). Track `rpc:call` correlation ids; on any close, dispatch a failed
  `rpc:response` ("Remote connection lost") for each pending id (R-P1-24).
- Close precedence (R-P1-24): table code → row action (also before `auth:ok`), no session check.
  Ambiguous (1001, 1005, 1006, upgrade failure without code, pre-`auth:ok` close without a table
  code) → `fetch('/api/session', { headers: { Authorization: 'Bearer ' + token }, credentials: 'omit', cache: 'no-store' })`:
  200 → backoff reconnect (1 s start, x2, 30 s max, jitter); after 5 consecutive failed upgrades
  with a 200 → "Cannot open the live connection to Ptah" + Retry. 401 → as 4401 with the reason.
  403 → "This address is not allowed by the desktop", no retry. Network error, 502, 503, 504 →
  backoff. 10 minutes without success → "Cannot reach Ptah on the desktop" + Retry. First
  successful reconnect → `location.reload()` (P1).
- Token: only the bridge reads and deletes `ptah.remote.deviceToken.v1`; only `pair.js` writes it.
  The token never goes into a URL, cookie, subprotocol, log or `getState` data.
- Overlay states (U4, visuals per `design-spec.md`): `reconnecting`, `disabled`, `too-many-tabs`,
  `address-not-allowed`, `cannot-open-live`, `cannot-reach`, `message-too-large`, `protocol-error`.
  The `expired`, `revoked` and `not paired` cases navigate to `/pair?reason=expired|revoked|invalid`.
  DOM is written only with `textContent` and attributes.

#### 4.13.3 Pairing page (`pair.html`, `pair.js`)

Storage probe first ("This browser blocks site storage. Allow it for this address to pair.", no
submit). Reason banner from `?reason=` (`expired` → "Session expired", `revoked` → "Signed out
from the desktop", `invalid` → "This device is not paired"; unknown values ignored). Submit with
`fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
credentials: 'omit', cache: 'no-store' })`; `preventDefault` on the form (`form-action 'none'`
blocks a native submit). 200 → write the token, `location.replace('/')`. 400 → "Code not
accepted. Ask for a new code on the desktop." 429 → "Pairing is paused. Try again later." 503 →
"Pairing failed. Ask for a new code." 403 → "This address is not allowed by the desktop". Works at
360 px and 200% zoom (NFR-09, visuals per `design-spec.md`).

### 4.14 One effective prompt answer (R-P1-32)

The downstream resolvers are first-wins: `PermissionPromptService.resolveRequest` deletes the
pending entry (`permission-prompt.service.ts:183-192`), the question registry resolves once
(`ask-user-question.service.ts:284-295`), the Codex and provider-session ports and
`SdkPermissionHandler.handleResponse` return `boolean`. The dispatcher calls them in the same
synchronous order as today, so the first answer to reach the main process wins on every path.

Winner detection (Gate 2 F7). "Applied" comes from the resolver result, never from RPC success
alone:

| Path | Applied when |
| --- | --- |
| SDK permission response / closure (fire-and-forget) | the first resolver in the chain that returns `true` (Codex ports, provider-session ports, prompt service, SDK handler) |
| Question response | `handleQuestionResponse` returns `true` (DA-18) |
| Agent monitor response (fire-and-forget, `ipc-bridge.ts:845-849`) and direct `agent:permissionResponse` RPC | `response.success === true` and `response.data` is an object with `success === true`. `RpcHandler` wraps any returned value in success (`rpc-handler.ts:253-257`), including the losing `{ success: false }` of `agent-rpc.handlers.ts:1336-1343` |

Logging in `RendererMessageDispatcher` (desktop and remote, both paths above): one line per
answer `[remote-access] prompt-answer kind=<permission|closure|question|agent> id=<promptId>
source=<desktop|device:<deviceId>> outcome=<applied|ignored> winner=<source|none>`. A bounded map
(256 entries, 60 s) keeps `promptId → winner` for the log of a losing answer. Remote prompt ids
pass `isSafeRemoteId` before dispatch (4.2.2 step 6, gate step 6 in 4.11.1). Defense in depth:
the dispatcher writes `id=<unsafe>` for any id, desktop or remote, that fails `isSafeRemoteId`.

No answer content anywhere in the resolver chain (SEC-16, DA-25). These existing lines change:

| Site | Change |
| --- | --- |
| `ipc-bridge.ts:789-792` (moves to the dispatcher) `SDK permission response processed` | id and `origin` only, no `decision` |
| `ipc-bridge.ts:845-849` nested `agent:permissionResponse` call of the agent monitor answer | `correlationId` = host id `m-<counter>` from the dispatcher, never `payload.requestId` (desktop and remote), so `RpcHandler` logs, breadcrumbs and Sentry never see a client id (Gate 2 round 2, finding 5) |
| `ipc-bridge.ts:851-854` `Agent permission response failed` | `requestId` only (already `isSafeRemoteId`-checked on the remote path), no `error` text |
| `agent-rpc.handlers.ts:1311-1314` `agent:permissionResponse called` | `requestId` only, no `decision` (B4) |
| `sdk-permission-handler.ts:1560-1578`, `:1598-1601`, `:1610-1617`, `:1651-1658` | no `decision`, `route` or `interrupt` field; one neutral text `Permission request <id> resolved for tool <name>`; the host-closure line keeps `origin` (B7) |
| `permission-prompt.service.ts:196-206` | no `decision`; rule log reads `Permission rule saved` (B7) |
| `ask-user-question.service.ts:151-154,287-293` | unchanged: they hold the id and an answer count, no answer map |

The lifecycle event of `sdk-permission-handler.ts:1580-1593` is UI state, not a log, and stays.
The VS Code host path (`webview-message-handler.service.ts:422,500`) is not reachable from a
remote client and stays unchanged.

### 4.15 Logging and redaction (SEC-16, NFR-05)

`log.ts` exposes `remoteLog.event(name, fields)` with an allowlist of field names (`state`,
`reason`, `method`, `deviceId`, `clientId`, `routeId`, `status`, `code`, `kind`, `count`,
`port`, `cliExit`, `classification`, `promptId`, `source`, `outcome`, `winner`, `type`,
`result`, `authority`). Any other field is dropped. Each string value first goes through the
redactor, which replaces token-shaped (`ptr1\.[0-9A-HJKMNP-TV-Z]{12}\.[A-Za-z0-9_-]{43}`, and any
remaining `ptr1.` prefix with what follows it up to a separator) and code-shaped
(`[0-9A-HJKMNP-TV-Z]{4}-?[0-9A-HJKMNP-TV-Z]{4}`) substrings, and is then cut at 200 characters.
Redaction before truncation means a cut can never leave an unredacted part of a token (Gate 2
F7). The host never logs request headers, bodies, query strings, raw paths, frame contents, CLI
output, `Sec-WebSocket-Key`, cookies or params.

Sinks outside `log.ts` that remote traffic can reach, and their rule:

| Sink | Rule |
| --- | --- |
| `RpcHandler` debug, warn, error lines, hang breadcrumbs, slow-handler breadcrumb, Sentry (`rpc-handler.ts:225-304,321-329`) | Remote calls arrive with a validated method name and a host correlation id, and run with `diagnostics: 'redacted'` (3.3 vscode-core row): no `error.message`, sanitized Sentry copy |
| `RendererMessageDispatcher` catch blocks (`ipc-bridge.ts:641-671` today) | On the remote path: method and error class name only |
| `agent-rpc.handlers.ts:1311-1314` debug line (`requestId`) and the agent monitor path (`ipc-bridge.ts:845-852`) | A remote id reaches them only after `isSafeRemoteId` (gate step 6, dispatch step 6); the nested call uses a host correlation id (4.14); `decision` is removed (4.14) |
| Resolver chain logs | 4.14 table |
| Persistent Electron log, hang log, replay sanitizer (`log-redaction.ts`) | Token pattern added (B7); the code never reaches these by construction |
| Replay recording | 4.2.4 |
| Renderer `LoggingService` history and `exportLogs()` (`libs/frontend/core/src/lib/services/logging.service.ts:247,314`), the only diagnostics export in the code (it has no production caller today) | `RemoteAccessStore` and the U1/U2/U5 components never pass the create response, the code, a URL with a token or a device token to `LoggingService` or `console`; the store spec spies on both and asserts that `exportLogs()` holds no dummy code |

---

## 5. Test strategy

Lanes run only focused commands (CLAUDE.md:61-65): `npx jest --config <project jest config>
--runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`,
`npx eslint <changed files>`. The Jest config is `jest.config.ts` in every affected project except
`libs/backend/cli-engine/jest.config.cjs`. Lanes never run `npm run verify`, `nx` or git. Each
lane runs its checks one at a time after its edits are complete, under the machine-wide lock
(section 6 rules). The coordinator runs `npm run verify -- --related -p <projects>` and
`npm run verify -- -t lint,typecheck -p <projects>`, plus
`npm run verify -- -t typecheck-templates -p ptah-extension-webview` after B9. PR CI is the full
gate. No local build, serve, e2e or package targets.

### 5.1 Unit specs

Paths relative to the worktree root. `RA` = `libs/backend/remote-access/src/lib`. Every path
named here is either an existing file (marked "existing") or a file that its batch creates
(section 6).

| Spec | Covers |
| --- | --- |
| `RA/remote-access.constants.spec.ts` | Port rules (range, != 41873/51820, tailnet != 443, local != tailnet), lifetimes, limits, `SAFE_ID_PATTERN` boundaries (128 and 129 characters, control characters, spaces); `SERVE_HOST_HEADER` is one of the three values |
| `RA/atomic-file.spec.ts` | Call order with a fake `fs`: open `wx` 0600, write, `fsync(file)`, close, rename, `fsync(dir)` on POSIX only; a failed write, flush or rename returns `before-rename`, keeps the old file and removes the temp file; a failed directory sync returns `after-rename` and neither removes the new file nor restores the old one (R-P1-30, Gate 2 round 2 finding 1) |
| `RA/http/request-target.spec.ts` | Raw target rules 1-5 of 4.4 before URL parsing (after a Host match): absolute form, `//`, `\`, NUL, `%00`, `%2e%2e`, `%2f`, `%5c`, an encoded unreserved character (`%41`, `%70`), overlong (> 2048), query on routes that refuse one; a raw target that normalizes to an existing route (`/./pair`, `/a/../ws`, `/%70air`) is 404; host-owned routes match only their raw spelling (SEC-18) |
| `RA/http/origin-policy.spec.ts` | SEC-02/03 canonical cases: preserved tailnet Host + Origin accepted; `Host: 127.0.0.1:<p>` + tailnet Origin refused; `X-Forwarded-Host` ignored for admission; foreign/`null`/missing Origin; manual port 443 with port omitted and `:443`; `[::1]` refused; userinfo, trailing dot, non-numeric port; freshness 180 s (test 9); manual origin input rules (R-P1-29); `originKind` typed and never inferred from the request |
| `RA/http/host-observation.spec.ts` | 4.5.1: a rewritten Host with a matching forwarded host suppresses every tailnet authority (managed, and the confirmed manual one), sets `hostRewritten` and returns the record to persist with the Tailscale and app versions; forwarded headers never add an authority; preserved Host logs `host-observation result=preserved authority=<canonical host:port>` once per listener instance, with the canonical authority and its port (E1 evidence) (SEC-02, O1) |
| `RA/http/route-table.spec.ts` | Full sweep: every route x method (GET, HEAD, POST, PUT, DELETE, OPTIONS, PATCH) x upgrade flag; order Host → raw target → path → method → Origin; an invalid Host with an invalid target (`/../x`, `/%2e%2e/ws`, absolute form) → 403, for HTTP and upgrade; a valid Host with the same targets → 404; `POST /missing` 404, `GET /api/pair` 405, `POST /` 405, `OPTIONS /missing` 404, `GET /ws` without upgrade 405; forged `Tailscale-User-*` headers without a token change nothing (R-P1-09, SEC-04, SEC-18, SEC-22) |
| `RA/http/static-files.spec.ts` | Containment of decoded segments, symlink escape refused, MIME, cache classes (SEC-17/18) |
| `RA/http/renderer-html.spec.ts` | Fixture from `secureRendererHtml`; bridge first, modules removed and listed in order, `connect-src` gains the exact `wss://`/`ws://` authority from the allowlist, missing meta → refusal; Electron file untouched (R-P1-10, R-P1-33) |
| `RA/http/security-headers.spec.ts` | Header sets per class; no `Set-Cookie`, no `Access-Control-Allow-*` |
| `RA/http/http-host.spec.ts` | Listens on the literal `127.0.0.1`; the constructor throws for `localhost`, `0.0.0.0`, `::`, `::1`; `server.address()` is IPv4; request and header timeouts (SEC-01) |
| `RA/http/pairing-endpoint.spec.ts` | 415, 413 (header and streamed), malformed body counts, uniform 400, 429 pause, 503 store failure, `no-store`, Origin refusal does not count (SEC-06); an exchange that sees a newer admission generation after the save returns the uniform failure and deletes the record (4.8 step 5); delayed body (Gate 2 round 2, finding 4): a manual revocation that starts during the body read and saves → the compare runs against the new epoch and the preserved code pairs; one that fails → 503, deny-all, code not consumed, no count; overlapping revocations (one saves, one still pending) → step 3 waits for both; a listener that starts closing during the save → no token |
| `RA/http/session-endpoint.spec.ts` | RT-04: bearer only; a token in `Cookie` or `?token=` does not authenticate; 401 reasons; `no-store` (R-P1-24, SEC-24 a) |
| `RA/pairing/pairing-code-manager.spec.ts` | Format, TTL bounds, one active code, timing-safe path with no active code, 5 attempts, 10 failures/10 min pause, new codes do not reset, resume (SEC-05/06); scope binding: a loopback code fails on a tailnet authority and the reverse, a code for authority A fails on authority B, the failure counts once |
| `RA/service/admission-control.spec.ts` | `revoke` increments `generation`, sets `pending`, closes sockets and suspends the allowlist before its first `await`; while `pending`, token verify returns `revoked` and code creation refuses; `settled(maxMs)` resolves `false` at the timeout; an exchange started before a revoke cannot issue a token after it; a result with an old generation is discarded; `manual` keeps the code, every other reason cancels it (4.8.1); two overlapping revocations keep `pending` true until both settle; a failed bump sets `denyAll` and a later saved bump does not clear it; `settled` returns `saved`, `failed`, `timeout`; a saved `manual` bump calls `restoreAfterManualSignOut`, other reasons do not; `{ disable: true }` stops listener acceptance in the synchronous part |
| `RA/store/device-tokens.spec.ts` | Token shape, hash only, dummy-hash compare for an unknown id (SEC-07) |
| `RA/store/device-store.spec.ts` | Serialized queue order; durable atomic write; 0600/insecure mode → unreadable; corrupt → fail closed; epoch bump revokes all; verdict order incl. "admission suspended"; `originKind` binding; a token minted for tailnet authority A is refused after the authority changes to B and the epoch bumps (DA-09); loopback instance binding after a simulated crash and restart, tailnet token kept; last-seen save at most once a minute; pruning; `liveRecordCount(kind)`; an uncertain (`after-rename`) bump keeps the new epoch in memory and returns `failed`; an uncertain create keeps the record revoked and returns no token (R-P1-17/19/30/34) |
| `RA/store/remote-access-settings-store.spec.ts` | Defaults off; marker persistence; ownership record; last verified authority survives quit and mapping removal; load classification table of 4.7.1 (missing, valid, corrupt, insecure mode, unreadable) and the implicit pending sign-out for corrupt or lost trust metadata; a failed or uncertain marker clear reports failure; the withdrawn manual confirmation and `hostObservation` survive a restart |
| `RA/ws/frames.spec.ts` | Schemas; unknown keys stripped; `auth` with and without `v: 1`, `v: 2` refused; fire-and-forget allowlist; refused types |
| `RA/ws/pre-auth-gate.spec.ts` | Duplex in front of `ws` (4.3.4): counts `head` bytes and later chunks once; 4096 passes, 4097 ends with 1009 and nothing past the budget reaches the receiver; coalesced frames; after `auth:ok` the gate is a pass-through; destroy propagates both ways (SEC-19) |
| `RA/ws/ws-host.spec.ts` (real upgrades on a loopback `node:http` server) | First frame rules (4401 `auth-required`, `auth-timeout`); `head` bytes, fragmented and coalesced first frames; 4096/4097 boundary through the gate; no auth attempt and no dispatch after an overflow; 4400 post-auth only; 32 MiB boundary, +1 byte, fragmented over limit, several images under limit (SEC-19) |
| `RA/ws/remote-client-hub.spec.ts` (fake timers) | Limits 8/4/4 boundary (last allowed opens, next 4429); pong deadline: pong at 9.9 s keeps the socket, none by 10 s terminates; deadline during stream, idle with ping only, second socket extends idle, absolute not extended, resume evaluates at once; backlog 8 MiB → 4408, 20 MiB single message on an idle socket sent; desktop-only push filter alone and inside a batch, on a filtered copy that leaves the input object unchanged; serialize once; `deliver` never throws; `hasLiveClients()` (R-P1-12/18/25/31, NFR-02) |
| `RA/ws/remote-rpc-dispatch.spec.ts` | Steps 2-5 of 4.2.2: deadline check; gate verdict mapped to the error reply; host correlation id `r-<n>` replaces the client id on the gateway call and the client id returns in the reply; unsafe client correlation id (also a dummy code or token shape) → close 4400; fire-and-forget prompt id read at the field of each of the 4 types, unsafe or missing → dropped before the gateway; gateway throw → generic error reply with no message text |
| `RA/policy/remote-rpc-gate.spec.ts` | `checkRemoteRpc` order 1-7: unknown method first (`METHOD_NOT_FOUND`, no name echo), every admin method → `REMOTE_FORBIDDEN`, each of the 22 host-only methods → `HOST_ONLY` (count asserted), `codexAutoApprove` both forms, `settings:import` → `HOST_ONLY`, `agent:permissionResponse` with a dummy code, lower-case code, token or `ptr1.` prefix as `requestId` → `REMOTE_FORBIDDEN`; `isSafeRemoteId` accepts UUID v4 and refuses those shapes and 129 characters (R-P1-05/21/22, SEC-16) |
| `RA/tailscale/tailscale-cli.spec.ts` | Argument builder never emits `funnel` (property test over all command kinds), argv only, `shell: false`, timeout and output cap, location per OS (SEC-14/15) |
| `RA/tailscale/tailscale-state.spec.ts` | Every state row of 4.9.2, fake outputs incl. permission texts and the consent URL |
| `RA/tailscale/serve-config.spec.ts` | Every rule of 4.9.3 over the flattened entry list: Funnel on the same port under another host name, Funnel on another `hp` that targets the local port, Funnel to the local port with a non-root target path, TCP forward to the listener, foreign path, normalized Proxy forms, `Foreground` entries that collide with the managed port, manual origin on a non-default port, unknown shapes → `unknown`; missing `Self.DNSName` with a readable status → Funnel and conflict found, only verdict B `unknown`; manual port 443 with a Funnel on configured port 47812 to another target → `funnel` (`ptah-port`); distinct manual and configured ports give independent verdicts B and C; synthetic fixtures until S0 replaces them (5.4) |
| `RA/tailscale/serve-mapping.spec.ts` | Branch table of 4.9.4 per verdict; reuse of an owned mapping runs no `serve` add; R-P1-07 tests: crash recovery `applying`/`applied` (off: removed on match; on: reused), replaced mapping (no `off`, `exposure-unresolved`), Funnel blocks, late apply after disable (verified removal, no "Available"), timeout/malformed (no change), foreign routes untouched, zero calls when off without a record, `not-applicable` with a record kept; manual recheck and confirm: match, unreadable, changed target, stale `revision` refused; removal offers (fake CLI log has no `off`, view model has no command) and labels with reasons |
| `RA/service/exposure-monitor.spec.ts` (fake timers, fake CLI) | 60 s cadence; single flight (a tick during a running check is skipped); a result older than the latest generation is discarded; freshness suspension without bump; live replacement → bump + 4401; a change between a tick and code creation is caught by the fresh check; a Ptah mapping removed between a passed tick and code creation → no code, `revoke('origin-changed')`, 4401, record cleared after the save; a new DNS name → bump even when `serve status` is unreadable; unknown → no bump; manual check failure → one bump and the persisted withdrawal; Funnel found with no DNS name → listener stops; CLI recovery runs the Funnel check first |
| `RA/service/status-publisher.spec.ts` (fake timers) | Leading push at once, trailing push within 250 ms under continuous changes, revision increases, no push after dispose |
| `RA/service/remote-access-status.spec.ts` | View model fields of 4.12 (design §7): nullable URLs, `newConnectionsPaused`, `hostRewritten`, `conflict`, `blockedReason`, `startupCause`, `exposure`, `manual`, `storeError`, `removal`, `pairing`, `counts`; no hash, token, code or full DNS name in a field that the remote client can read |
| `RA/service/remote-access.service.spec.ts` (fake store, CLI, timers) | Gate 2 round 2: (finding 1) R-P1-03 test 4 as two runs: first attempt with a saved bump and a failed marker clear → no listener, no `serve` call, `urls` null, marker kept, `startupCause` `settings-unreadable`; then the retry → bump again, clear, bind, old token 401 `revoked` over HTTP and 4401 over WSS; (finding 3) confirmation against a readable conflict → `not-exclusive`, nothing saved, tailnet Host 403; a manual loss found by the monitor, then restart with CLI absent → the manual authority stays out (403) until PA confirms again; (finding 4) disable with a delayed listener close → generation, 4410 and stop of acceptance before the close resolves, no token from an in-flight exchange; manual sign-out with a confirmed manual origin and no CLI → the preserved code pairs at that origin right after the save; (finding 7) `rewritten` through the service option `serveHostHeader` (default `SERVE_HOST_HEADER`, the test seam) → no `serve` add, no tailnet URL, no tailnet code, tailnet Host 403, exact text, also after a restart and with no forwarded headers on any request; a persisted host observation suppresses after a restart and clears with a new Tailscale version. R-P1-03 tests 1-5 plus marker corruption, CLI recovery, automatic start failure → off with no record, restart; R-P1-34 tests 1-11, each ends with an old token 401 `revoked` over HTTP and 4401 over WSS through the in-memory host; test 9 recovery keeps the same token and a socket that survives; tests 8-unknown and 9 do not expect `revoked`; R-P1-02 disable order and warning flag; R-P1-04 port in use with and without a record; R-P1-30 concurrency (two correct, N wrong, cancel/disable/sign-out/epoch bump during exchange, rotating codes across the global limit, unwritable store during pairing and sign-out, corrupt store at start, restart after saved and failed sign-out); blocked device save + requested bump + delayed or failed bump → no token; a tailnet authority change cannot reuse the old epoch; manual-to-managed equal/different authority; root refusal before bind; no CLI call beyond detection for a manual origin; timers when off (none), on with no clients (one 60 s interval) (NFR-03) |
| `RA/log.spec.ts` | Field allowlist incl. `result`, `authority`; redaction runs before truncation (a token split at the cut is still redacted); dummy tokens and codes |
| `RA/remote-access-rpc.handlers.spec.ts` | Strict params; the status view has no hashes or code; the code only in the create response; result unions and `kind` for each of the 10 methods |
| `libs/backend/vscode-core/src/messaging/rpc-handler.spec.ts` (existing, extend) | `remoteAccess:` prefix accepted; `diagnostics: 'redacted'`: debug, user-error and failure logs hold the method and host id only, Sentry gets the sanitized copy; `default` unchanged |
| `libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts` (existing, extend) | `host.remoteAccess` entry requires `remoteAccess`; absent from non-Electron profiles |
| `libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts` (existing) | Passes with `remoteAccess` in `expected-absent.ts` |
| `libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.spec.ts` | Source scope (4.11.3): `currentRpcSource()` returns the source inside the dispatch and `INTERNAL_SOURCE` after the dispatch settles, also in a timer or promise that the dispatch started (active flag); `runDetached` gives `INTERNAL_SOURCE`; a desktop entry scope opened inside a callback of remote work reads `desktop`, and the reverse |
| `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.spec.ts` | Normalizers equal the handler normalizers; legacy `danger-full-access` → `yolo`; strict remote validators refuse unknown values, non-boolean `enabled`, extra keys; raw reads see the absence sentinel; invalid stored settings fail closed |
| `libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.spec.ts` | FIFO; no implicit reentry (`GuardReentryError`); a detached child that runs after release does not hold the lock; a queued call rejected by an earlier refusal does not run; no-op check for desktop; fail closed on a compute throw; race test (remote check vs desktop write interleaving) |
| `libs/backend/rpc-handlers/src/lib/remote-access/permission-lock-order.spec.ts` | Lock order `setConfigQueue → guard → native change queue → persistence queue` with real `native-session-controls.ts`; no deadlock when a desktop and a remote write interleave |
| `libs/backend/rpc-handlers/src/lib/handlers/remote-yolo-matrix.spec.ts` | R-P1-21 cases 1-9, each as remote and as desktop (unchanged result, desktop parity); malformed values, non-boolean `enabled`, deletion of the codex row that exposes the legacy value, mixed patches → no write; case 6 neither key changes; case 9 D8 prompt accepted. Cases 10-11 are gate refusals and run only in the B7 `remote-dispatch.integration.spec.ts` (4.11.4; Gate 2 round 2, finding 8) |
| existing `config-rpc.handlers.spec.ts`, `settings-rpc.handlers.spec.ts`, `agent-rpc.handlers*.spec.ts`, `agent-config/cli-lane-defaults-config.spec.ts` | Must pass unchanged |
| `apps/ptah-electron/src/ipc/renderer-message-dispatcher.spec.ts` | R-P1-32 over all sinks: concurrent allow (remote) / deny (desktop) on one id for Codex ports, provider-session ports, prompt service, SDK handler, agent monitor, direct `agent:permissionResponse` RPC → one decision; both decision strings; both question answer maps → one map; the winner for the agent monitor and the direct RPC needs inner success; log capture holds source, id, winner and none of the dummy `reason`, `modifiedInput`, free text; the agent monitor answer calls `RpcHandler.handleMessage` with a host correlation id `m-<n>`, never `payload.requestId`; an id that fails `isSafeRemoteId` is logged as `id=<unsafe>` |
| `apps/ptah-electron/src/ipc/ipc-bridge.remote-sink.spec.ts` | Sink sees the same order and batches as the window over several batches; deferred direct messages; mixed admin and non-admin events in one batch; sink runs without a window and drains the queue; child observation order kept; return values unchanged; sink `null` path; `SETUP_WIZARD_COMPLETE` never reaches the remote path |
| `apps/ptah-electron/src/ipc/ipc-bridge.replay-exclusion.spec.ts` | Recorder enabled through the test seam: desktop calls to each `remoteAccess:*` method with dummy secrets, their results, an admin push alone and in a batch, a correlation entry; two distinct desktop `agent:permissionResponse` answers on one id (winner and stale, dummy `reason` and `modifiedInput`); flush the recording; the recording holds none of the dummy values and no `remoteAccess:` or `agent:permissionResponse` entry in `rpc`, `rpcCases`, `rpcErrors` or the timeline; a non-admin call is still recorded (4.2.4) |
| `apps/ptah-electron/src/replay/replay-recorder.spec.ts` (existing, extend) | Second line of defense: `recordRpcCall`/`recordRpcResult` ignore `remoteAccess:*` and `agent:permissionResponse` (two distinct answers produce no `rpcCases` entry), `recordPush` ignores `remoteAccess:*`; `isReplayExcludedRpc` cases |
| `apps/ptah-electron/src/services/diagnostics/log-redaction.spec.ts` (existing, extend) | Device token shape and bare `ptr1.` prefix redacted; unrelated ids unchanged |
| `apps/ptah-electron/src/remote-access/remote-secrets-sinks.spec.ts` | Dummy code and token through pairing, a malformed frame and a failing handler; dummy code and token as ids: a remote `rpc:call` correlation id, the `requestId` of a remote `agent:permissionResponse` RPC, the `payload.requestId` of a remote agent monitor answer and the `id` of a remote SDK permission answer; capture the persistent log, the hang log, the replay recording, the Sentry capture, the `RpcHandler` logger and breadcrumbs and the `agent:permissionResponse` handler logger: none holds a dummy value (SEC-16; Gate 2 round 2, finding 5) |
| `apps/ptah-electron/src/remote-access/remote-dispatch.integration.spec.ts` | Real gateway, dispatcher and `dispatchRemoteRpc`: interleaved desktop and two remote callers with delayed callbacks keep their sources; R-P1-21 cases 10-11 with dialog, read and write spies; each of the 22 host-only methods refused remotely and accepted from the desktop (parity) (R-P1-21, R-P1-22) |
| `apps/ptah-electron/src/activation/shutdown.spec.ts` (existing, extend) | Deferred path awaits remote shutdown within 5 s; synchronous path calls `closeNow` |
| existing `apps/ptah-electron/src/ipc/ipc-bridge.*.spec.ts` | Must pass unchanged (R-P1-23) |
| `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts` (`@jest-environment jsdom`) | Globals before other scripts; `getState`/`setState` keys; token never in state; `auth` frame carries `v: 1`; module loading order after `auth:ok`; push queue until main `load`; close precedence table; pre-auth 4429 → no session check, no retry; missing-Origin upgrade refusal → session 200 → stop after 5; 403 → no retry; 10-minute stop; first reconnect reloads; pending RPCs fail on close; a `HOST_ONLY` error renders the host-only text; outbound 32 MiB precheck |
| `apps/ptah-electron/src/remote-access/browser/pair.spec.ts` (jsdom) | Storage blocked, reason banners, status mapping, only writer of the token, no native submit |
| `apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts` | Close codes, reasons, limits and storage keys in the JS equal `remote-access.constants.ts` |
| `libs/frontend/core/src/lib/services/vscode.service.spec.ts` (existing, extend) | `isRemoteClient` from `WebviewConfig` |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access.store.spec.ts` | Store reacts to pushes as a root `MessageHandler`; status revision ordering; remote client calls no `remoteAccess:*` RPC and ignores pushes; recheck and confirm flows; URL `null` handling; after a create with a dummy code, spies on `LoggingService` and `console` saw no code and `exportLogs()` holds none (SEC-16) |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-toast.component.spec.ts` | Toast shows "New device paired: <label>" with Settings closed; 5 s; `role="status"`; text only |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.spec.ts` | Sign-out warning before disable; no `off` copy action without an offer; counts update within 2 s under continuous changes (R-P1-07, R-P1-20, R-P1-26) |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts` | U2 states P0-P10; the code shows only from the create response |
| `libs/frontend/chat/src/lib/components/templates/electron-shell.remote-access-toast.spec.ts` | The shell renders the toast once on the desktop and not in a remote client (R-P1-31) |

### 5.2 Host-level integration spec

`libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts` (B6): real
`node:http` host and real `ws` clients on a random loopback port (test seam: port 0 allowed only
in tests), fake CLI, fake store directory under a temp dir, fake gateway.

| Case | Steps |
| --- | --- |
| H1 initial visit (R-P1-09, R-P1-14) | `GET /` → `GET /pair` → `POST /api/pair` (Origin, code) → WS upgrade with Origin → `auth` (`v: 1`) → `auth:ok` with config → `rpc:call` → `rpc:response` |
| H2 route sweep over the wire | Every route/method; refusal column; no `Set-Cookie`/`Access-Control-Allow-*`; no other route returns the config; a valid token in `Cookie` or `?token=` does not authenticate (SEC-24 a); raw requests that normalize to existing routes (`GET /./pair`, `GET /%70air`, `GET //ws`) get 404 before routing with a valid Host, and 403 with an invalid Host, also as upgrades (SEC-18, R-P1-09 order); forged `Tailscale-User-*` headers without a token get the same refusal as no headers (SEC-22) |
| H3 push (hub input only) | Desktop-shaped messages handed to `hub.deliver` reach two sockets in order; an admin push alone and in a batch reaches neither. The `IpcBridge` side of the path is proven in `ipc-bridge.remote-sink.spec.ts` (B7) |
| H4 sign-out | Socket closes 4401 `revoked` within 1 s; HTTP 401 `revoked`; restart (new host instance, same store dir) still refuses |
| H5 close codes | 4400, 4401 (each reason), 4408, 4410 (`disabled`, `funnel`, `quit`), 4429, 1009 |
| H6 SEC-24 b | Foreign path at startup, live replacement, reassignment after disable, recovery: old token refused over HTTP and WSS, new pairing works |
| H7 SEC-02 over the wire | Rewritten Host with tailnet Origin on RT-03 and RT-05 → 403, counters unchanged |
| H8 SEC-16 | Dummy secrets through a failed pairing, a malformed request, a malformed `auth` frame, a fake CLI that echoes args in an error; captured logs contain none of them |
| H9 round-3 note 2 | Kill the host without shutdown, start a new host on the same port: old loopback token refused (`revoked`) on the first request, eligible tailnet token accepted |
| H10 bind time (R-P1-02) | Enable with a fake CLI that answers at once: the listener accepts a connection within 2 s after preflight ends |
| H11 IPv4 only (SEC-01) | `server.address().family` is IPv4; a connection to `[::1]:<port>` fails |
| H12 manual origin (R-P1-29) | Fake CLI absent: set a manual origin; the CLI log holds no call beyond detection; `POST /api/pair` and the upgrade from the manual origin get 403 before the desktop confirmation with counters unchanged; after confirmation, pairing works with port 443 omitted and with `:443`; the status view never offers `off` for a manual origin |
| H13 trust metadata loss (R-P1-34) | Corrupt the settings marker or delete the trust metadata, start a new host on the same store dir: implicit sign-out runs before the listener accepts; the old token gets 401 `revoked` over HTTP and 4401 over WSS; a new pairing works |
| H14 pre-auth overflow over the wire (SEC-19) | Raw TCP client sends a valid upgrade with 4097 bytes before `auth` (in the `head` and in later chunks): close 1009, no `auth:ok`, the fake gateway records no call |

### 5.3 Requirement → test map

Section 10 maps every ID to its spec rows above.

### 5.4 Manual evidence (P1 exit, coordinator or user on a Tailscale host)

Record in the PR test plan. Never record codes, tokens, `Authorization` values or full
`serve status` JSON with a real DNS name (replace the tailnet name with `<tailnet>`). Tailscale is
not installed on the development machine (D19), so a lane cannot run any step here.

**Spike S0 (coordinator or user, not a lane; DA-40).** S0 gates the merge of the phase PR, not
the start of B3: B3 builds on the synthetic fixtures of 4.9.3, and S0 replaces them before the
merge. On a Tailscale host with CLI >= 1.52:

1. Run `tailscale serve status --json` and confirm that `<devTailnetPort>` has no entry. Stop if
   it has one.
2. Run a 10-line `ws` echo server on `127.0.0.1:<devLocalPort>`, then
   `tailscale serve --bg --https=<devTailnetPort> http://127.0.0.1:<devLocalPort>`.
3. Open `https://<machine>.<tailnet>.ts.net:<port>/` from a second device and connect a
   WebSocket from its console. Record the `Host`, `Origin` and `X-Forwarded-*` headers that the
   echo server sees, the WSS result, and the redacted `serve status --json`.
4. Before `off`, read `serve status --json` again and confirm that the entry for
   `<devTailnetPort>` is exactly the mapping from step 2. Then run the `off` form for that
   port and confirm that the mapping is gone and no other entry changed.

The redacted JSON replaces the synthetic `serve-config.spec.ts` fixtures (a sequential
coordinator follow-up after B3). The S0 `Host` result is a release decision (DA-47; Gate 2 round
2, finding 7): the coordinator sets `SERVE_HOST_HEADER` in `remote-access.constants.ts`
(`preserved` when the echo server saw the tailnet authority with its port in `Host`, `rewritten`
otherwise). With `rewritten`, the shipped build offers no tailnet path from startup (4.5.1), the
PR says so with the exact message, and the coordinator sends SEC-02 back to requirements review
with the user before the merge. E1 then confirms `preserved` with Ptah itself; an E1 rewrite
changes the constant to `rewritten` in the same way.

**Exit checklist** (R-P1-27, section 6.1 of the task description). For each item record date, OS
and Tailscale version of the host, second device and browser, and the matching `[remote-access]`
log lines.

| # | Step | Evidence |
| --- | --- | --- |
| E1 | Prerequisite: S0 done. Enable (dev instance while the constant is `unmeasured`); status "Available on your tailnet" | Desktop screenshot (Electron); log `preflight`/`mapping verify`; the canonical authority with port from the `host-observation result=preserved authority=<canonical host:port>` line (tailnet name replaced with `<tailnet>`); the resulting `SERVE_HOST_HEADER` value |
| E2 | Prerequisite: E1 passed. Pair the second device; WSS authenticates | Pairing page screenshot on the device; log `pairing success`, `device connect` |
| E3 | Open a session, send a prompt, see the streamed reply | Device screenshot |
| E4 | Approve one tool permission and deny another from the device | Device screenshots; log `prompt-answer` lines (source, id, winner) |
| E5 | Desktop converges (same messages and decisions) | Electron screenshot |
| E6 | Sign out all devices → device shows `/pair`; pair again | Device screenshot; log `sign-out` |
| E7 | Disable → `tailscale serve status --json` has no Ptah mapping; enable → the E6 token is refused and the device shows `/pair` | Redacted status output; device screenshot |
| E8 | SEC-24 c: second `serve` mapping on another free port to an echo service; the paired browser visits it; recorded headers hold no Ptah credential; a script there finds no Ptah token in its storage | Echo log (redacted) |
| E9 | SEC-24 d: add a foreign path handler on Ptah's tailnet port while connected → socket closes within 60 s + check time, desktop "Devices were signed out"; remove it; old token refused; new pairing works | Screenshots, log `loss-of-trust` |
| E10 | CSP functional check per engine (R-P1-33): Chromium, Firefox, WebKit (iOS Safari): bootstrap, styled chat, one lazy chunk, WSS, zero CSP console errors | Per-engine row; an engine without a check is "unverified" |
| E11 | NFR-01 latency: in the desktop DevTools console and in the remote browser console, run the same snippet (20 warm-up + 200 sequential `config:autopilot-get` calls through `window.vscode.postMessage`, timing each `rpc:response`); record both p95 values; pass if remote p95 - IPC p95 <= 50 ms | Two numbers |
| E12 | Visual review in Electron only: U1/U2/U5 in the desktop app; U3/U4 through the Electron browser capability on `http://127.0.0.1:<devLocalPort>` (O12) | Screenshots |

Without S0 and E1-E7 the PR says "unverified on the tailnet", and `SERVE_HOST_HEADER` stays
`unmeasured`, which blocks the merge (B10). SEC-24 also needs E8 and E9;
without them SEC-24 c and d are "unverified". In both cases the coordinator asks the user to run
the checklist before the phase PR merges (R-P1-27, D-31).

---

## 6. Batches

Rules for every batch (repeat them in each lane brief):

- Working directory: the worktree root. Electron first (CLAUDE.md "Product focus").
- Lanes never run git, `npm run verify` or `nx` (CLAUDE.md:61-65). Lanes run only the focused
  commands in the last column.
- Edit completion barrier: a lane runs its checks only after all its edits are complete, one
  heavy check at a time. Wrap each `npx jest` and `npx tsc` call in
  `node scripts/verify.mjs --exec --task p1-<batch>-<check> -- <command>` so it takes a slot of
  the machine-wide lock (CLAUDE.md:33-34; this wrapper is not `npm run verify`).
- One lane per Nx project at a time. Two batches that touch the same project never run in the
  same wave, so no check of a project starts while another lane edits it.
- Every file has exactly one owner batch. The only exception is the named handoff H-1 below,
  which is sequential.
- Jest flags in the table: `J(<config>) <specs>` means
  `npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>`.
  `T(<tsconfig>)` means `npx tsc --noEmit --project <tsconfig>`. `E` means `npx eslint` on the
  batch's changed files. `RA` = `libs/backend/remote-access/src/lib`.

| Batch | Depends on | Files (exact owner list) | Acceptance IDs | Focused checks (lane) |
| --- | --- | --- | --- | --- |
| **B1 Contracts and scaffold** | - | Shared: `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts` (N), `libs/shared/src/lib/types/rpc.types.ts`, `libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts`, `libs/shared/src/lib/types/messages/message-constants.ts`. vscode-core: `libs/backend/vscode-core/src/messaging/rpc-handler.ts`, `rpc-handler.spec.ts` (extend). rpc-handlers: `libs/backend/rpc-handlers/src/lib/host-profile/{capabilities,host-profile,manifest}.ts`, `manifest.spec.ts` (extend). cli-engine: `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts`. New lib: `libs/backend/remote-access/{project.json,package.json,tsconfig.json,tsconfig.lib.json,tsconfig.spec.json,jest.config.ts,eslint.config.mjs}`, `tsconfig.base.json` (path alias next to `@ptah-extension/remote-machines`), `libs/backend/remote-access/src/index.ts` (create: constants and ports only, H-1), `RA/remote-access.constants.ts` + spec, `RA/ports.ts` (incl. `REMOTE_FIRE_AND_FORGET_TYPES`, `RemoteFireAndForgetType`). No `worker-runtime` change (3.3) | R-P1-04, R-P1-05 (names, prefix, manifest), NFR-06, NFR-10, SEC-16 (redacted option) | `T(libs/shared/tsconfig.lib.json)`; `T(libs/backend/vscode-core/tsconfig.lib.json)`; `T(libs/backend/rpc-handlers/tsconfig.lib.json)`; `T(libs/backend/cli-engine/tsconfig.lib.json)`; `T(libs/backend/remote-access/tsconfig.lib.json)`; `J(libs/backend/vscode-core/jest.config.ts) libs/backend/vscode-core/src/messaging/rpc-handler.spec.ts`; `J(libs/backend/rpc-handlers/jest.config.ts) libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts`; `J(libs/backend/cli-engine/jest.config.cjs) libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts`; `J(libs/backend/remote-access/jest.config.ts) libs/backend/remote-access/src/lib/remote-access.constants.spec.ts`; E |
| **B2 Host core logic** | B1 | `RA/log.ts`, `RA/atomic-file.ts`, `RA/http/{origin-policy,request-target,route-table,static-files,security-headers}.ts`, `RA/store/{device-tokens,device-store,remote-access-settings-store}.ts`, `RA/pairing/pairing-code-manager.ts`, `RA/service/admission-control.ts`, `RA/ws/frames.ts`, `RA/policy/remote-rpc-gate.ts`, and one spec per file (5.1) | SEC-02..07, SEC-16 (log), SEC-17/18, R-P1-09 (classifier), R-P1-15, R-P1-17, R-P1-19 (admission), R-P1-22 (gate list), R-P1-29 (parse), R-P1-30 (store), R-P1-34 (verdict, instance binding, load classification) | `J(libs/backend/remote-access/jest.config.ts) <the B2 specs>`; `T(libs/backend/remote-access/tsconfig.lib.json)`; E |
| **B3 Tailscale client** | B2 (same project) | `RA/tailscale/{tailscale-cli,tailscale-state,serve-config,serve-mapping}.ts` + specs (synthetic fixtures; S0 replaces them before the merge, 5.4) | R-P1-06, R-P1-07, R-P1-08 (commands), R-P1-28 (verdicts), SEC-14, SEC-15 | `J(libs/backend/remote-access/jest.config.ts) <the B3 specs>`; `T(libs/backend/remote-access/tsconfig.lib.json)`; E |
| **B4 Permission seam** | B1 (rpc-handlers after B1) | `libs/backend/rpc-handlers/src/lib/remote-access/{rpc-caller-context,permission-fields,permission-transition-guard,index}.ts` (N) + `{rpc-caller-context,permission-fields,permission-transition-guard,permission-lock-order}.spec.ts`; `libs/backend/rpc-handlers/src/index.ts`; `libs/backend/rpc-handlers/src/lib/di/register.ts`; `libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts`; `libs/backend/rpc-handlers/src/lib/handlers/{config-rpc.handlers,settings-rpc.handlers,agent-rpc.handlers}.ts`; `libs/backend/rpc-handlers/src/lib/handlers/remote-yolo-matrix.spec.ts` (cases 1-9 only; no import of the gate). Not `native-session-controls.ts` (3.3) | R-P1-21 cases 1-9 with desktop parity (cases 10-11: B7), R-P1-32 (agent-rpc log), SEC-12, K17 | `J(libs/backend/rpc-handlers/jest.config.ts)` with the new specs plus the existing `libs/backend/rpc-handlers/src/lib/handlers/{config-rpc.handlers,settings-rpc.handlers,agent-rpc.handlers,agent-rpc.handlers.set-config}.spec.ts`, `libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.spec.ts`, `libs/backend/rpc-handlers/src/lib/chat/codex-host/native-session-controls.spec.ts`; `T(libs/backend/rpc-handlers/tsconfig.lib.json)`; E |
| **B5 Host transport** | B3 (same project) | `RA/http/{http-host,host-observation,renderer-html,pairing-endpoint,session-endpoint}.ts`, `RA/ws/{pre-auth-gate,remote-client,remote-client-hub,ws-host,remote-rpc-dispatch}.ts` + specs | R-P1-09..14, R-P1-16, R-P1-18, R-P1-24 (host side), R-P1-25, R-P1-31 (filter), R-P1-33 (headers, variant), SEC-01, SEC-02 (host observation), SEC-08, SEC-19, SEC-22, NFR-02 | `J(libs/backend/remote-access/jest.config.ts) <the B5 specs>`; `T(libs/backend/remote-access/tsconfig.lib.json)`; E |
| **B6 Service and admin RPC** | B5 (same project) | `RA/service/{exposure-monitor,remote-access.service,remote-access-status,status-publisher}.ts`, `RA/remote-access-rpc.handlers.ts`, `RA/remote-access.tokens.ts`, `libs/backend/remote-access/src/index.ts` (final exports, H-1), `RA/remote-access-host.integration.spec.ts` + specs | R-P1-01..04, R-P1-07, R-P1-15, R-P1-19, R-P1-20, R-P1-28..30, R-P1-34, SEC-10, SEC-11, SEC-20, SEC-21, SEC-24 a/b, NFR-03, NFR-04 | `J(libs/backend/remote-access/jest.config.ts) <the B6 specs> libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts`; `T(libs/backend/remote-access/tsconfig.lib.json)`; E |
| **B7 Electron integration** | B4, B6, B8 | agent-sdk: `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts`, `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts`. Shared: `libs/shared/src/lib/types/permission.types.ts` (`ISdkPermissionHandler`). vscode-lm-tools: `libs/backend/vscode-lm-tools/src/lib/permission/permission-prompt.service.ts`. Electron: `apps/ptah-electron/src/ipc/renderer-message-dispatcher.ts` (N) + spec, `apps/ptah-electron/src/ipc/ipc-bridge.ts`, `apps/ptah-electron/src/ipc/{ipc-bridge.remote-sink,ipc-bridge.replay-exclusion}.spec.ts`, `apps/ptah-electron/src/replay/replay-recorder.ts` + `replay-recorder.spec.ts` (extend), `apps/ptah-electron/src/services/diagnostics/log-redaction.ts` + `log-redaction.spec.ts` (extend), `apps/ptah-electron/src/remote-access/{electron-remote-platform,electron-remote-gateway,remote-access-composition}.ts`, `apps/ptah-electron/src/remote-access/{remote-secrets-sinks.spec.ts,remote-dispatch.integration.spec.ts}`, `apps/ptah-electron/src/di/phase-4-handlers.ts`, `apps/ptah-electron/src/activation/{bootstrap,wire-runtime,boot-coordinator,shutdown}.ts`, `apps/ptah-electron/src/activation/shutdown.spec.ts` (extend), `apps/ptah-electron/src/rpc-host-profile.ts` | R-P1-11 (dispatch), R-P1-12, R-P1-21 (cases 10-11), R-P1-22/23 (wiring, parity), R-P1-32, SEC-11 (quit), SEC-16 (replay, sinks), NFR-06 | `J(libs/backend/agent-sdk/jest.config.ts) libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.unattended.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.cron-tools.spec.ts`; `J(libs/backend/vscode-lm-tools/jest.config.ts) libs/backend/vscode-lm-tools/src/lib/permission/permission-prompt.service.spec.ts`; `J(apps/ptah-electron/jest.config.ts)` with the new and extended Electron specs plus every existing `apps/ptah-electron/src/ipc/ipc-bridge.*.spec.ts`; `T(libs/shared/tsconfig.lib.json)`; `T(libs/backend/agent-sdk/tsconfig.lib.json)`; `T(libs/backend/vscode-lm-tools/tsconfig.lib.json)`; `T(apps/ptah-electron/tsconfig.app.json)`; E |
| **B8 Browser assets (U3, U4)** | B1 | `apps/ptah-electron/src/assets/remote-access/{bridge.js,overlay.css,pair.html,pair.js,pair.css}`, `apps/ptah-electron/src/remote-access/browser/{bridge,pair,asset-parity}.spec.ts`. The `design-spec-review.md` round 3 notes go into the brief (D18) | R-P1-10, R-P1-13, R-P1-16, R-P1-24, R-P1-26 (U3/U4), SEC-08, NFR-09 | `J(apps/ptah-electron/jest.config.ts) apps/ptah-electron/src/remote-access/browser/bridge.spec.ts apps/ptah-electron/src/remote-access/browser/pair.spec.ts apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts`; E. Visual review E12 by the coordinator |
| **B9 Renderer U1, U2, U5** | B1 | core: `libs/frontend/core/src/lib/services/vscode.service.ts` + `vscode.service.spec.ts` (extend). chat: `libs/frontend/chat/src/lib/settings/advanced/remote-access/*` (N: store, toast, section with template and styles, pairing panel, remote hint, their specs), `libs/frontend/chat/src/lib/settings/advanced-settings.component.ts`, `libs/frontend/chat/src/lib/settings/index.ts` (export `RemoteAccessStore`, `RemoteAccessToastComponent`), `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` + `electron-shell.remote-access-toast.spec.ts`. webview: `apps/ptah-extension-webview/src/app/app.config.ts`. The `design-spec-review.md` round 3 notes go into the brief (D18) | R-P1-02 (warning), R-P1-07 (offers in view), R-P1-08, R-P1-15, R-P1-20, R-P1-26, R-P1-29 (UI), R-P1-31 (hint), U5 | `J(libs/frontend/core/jest.config.ts) libs/frontend/core/src/lib/services/vscode.service.spec.ts`; `J(libs/frontend/chat/jest.config.ts) <the B9 chat specs>`; `T(libs/frontend/core/tsconfig.lib.json)`; `T(libs/frontend/chat/tsconfig.lib.json)`; `T(apps/ptah-extension-webview/tsconfig.app.json)`; E |
| **B10 Verification and evidence** (coordinator) | all, S0 | PR test plan only | R-PG-01..04, R-P1-27, R-P1-33 (E10), NFR-01 (E11), 6.1 exit (E1-E9), SEC-23 | See below |

**Waves.** At most 3 lanes at once, one lane per project.

| Wave | Batches | Projects edited |
| --- | --- | --- |
| W1 | B1 | shared, vscode-core, rpc-handlers, cli-engine, remote-access (new), root `tsconfig.base.json` |
| W2 | B2, B4, B9 | remote-access; rpc-handlers; core, chat, ptah-extension-webview |
| W3 | B3, B8 | remote-access; ptah-electron |
| W4 | B5 | remote-access |
| W5 | B6 | remote-access |
| W6 | B7 | agent-sdk, shared, vscode-lm-tools, ptah-electron |
| W7 | B10 | none (coordinator checks and evidence) |

**Handoff and project sequence.**

- H-1: `libs/backend/remote-access/src/index.ts`. B1 creates it with the constants and ports
  exports. B6 adds the service, handlers, tokens, `createRemoteAccessService`,
  `dispatchRemoteRpc` and `isSafeRemoteId` (used by the B7 dispatcher log, 4.14) exports. B2, B3 and B5 do not edit it (their specs import relative paths).
  B6 starts only after B1, B2, B3 and B5 complete, so the two edits never overlap.
- Projects edited by more than one batch run in sequence: `shared` B1 → B7, `rpc-handlers`
  B1 → B4, `remote-access` B1 → B2 → B3 → B5 → B6, `ptah-electron` B8 → B7. Each pair has
  different files, except H-1.
- The coordinator runs no check of a project while a lane edits files of that project.
- Sequential coordinator follow-ups after B3 (no lane edits these files then): the S0 fixture
  replacement in `serve-config.spec.ts` and the `SERVE_HOST_HEADER` value in
  `remote-access.constants.ts` (5.4).

**Brief notes (Gate 2 round 2 implementation notes, non-blocking; copy into the named briefs).**

- B1: `RemoteAccessState`, `SignOutReason`, `TailscaleState`, `StartupCause` and the status view unions live in shared `rpc-remote-access.types.ts`; `remote-access` imports them.
- B2/B5: map `tailnet-managed` and `tailnet-manual` to `OriginKind` `tailnet` in one function in `origin-policy.ts`, used by pairing, verify and status.
- B2/B5: `AdmissionControl` gets hub close, code cancel, allowlist and listener callbacks by injection (`AdmissionDeps`), so B2 compiles before B5.
- B5: latch an overflow from `feed(head)` before the upgrade callback and send 1009 once the `WebSocket` exists; check the backlog against `bufferedAmount` (`ws/lib/websocket.js:144`); keep the real upgrade tests.
- B4: read the live SDK before-value with `ISdkPermissionHandler.getPermissionLevel()` (`permission.types.ts:171`, `sdk-permission-handler.ts:417`).
- B4: the guard spec separates a refused transaction (its own later work does not run) from the next independent queued call (it still runs).
- B6/B9: H12 asserts no automatic manual removal and no `off` offer before a recheck, and keeps the positive display-only cases of 4.9.4 and design 3.5.
- B6: H13 enables remote access explicitly after the metadata loss, because the implicit sign-out leaves `enabled` off (4.7.1).

**B10 (coordinator only).**

1. After each wave: `npm run verify -- --related -p <projects of the wave>`, then
   `npm run verify -- -t lint,typecheck -p <projects of the wave>`. After B9:
   `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. After B7: the same two
   commands for `agent-sdk`, `shared`, `vscode-lm-tools`, `ptah-electron`, `remote-access`.
2. S0 and the exit checklist (5.4) by the coordinator or the user on a Tailscale host. The
   coordinator sets `SERVE_HOST_HEADER` from S0/E1 before the merge. A phase PR with
   `unmeasured` does not merge; `rewritten` ships local-only and goes to the user for SEC-02
   requirements review before the merge (DA-47).
3. Independent review, including the SEC-23 security review (`review-security`), before the
   first push.
4. The phase PR targets `feat/remote-browser-access`, never `main`. Record evidence for each PR
   (the phase PR and each sync PR) with
   `gh pr view <n> --json baseRefName,statusCheckRollup,reviewDecision`: base branch, green CI,
   clean reviews. A pending, failed, cancelled or unavailable check blocks the merge.
5. No direct push to `feat/remote-browser-access`. Sync from `origin/main` only through a
   reviewed sync PR. Only the user merges into `main` (R-PG-01..04).

---

## 7. Risks, rollback and feature flag

### 7.1 Risks introduced or sharpened by this design

| # | Risk | Mitigation |
| --- | --- | --- |
| A1 | Dispatcher extraction changes desktop IPC behavior | Pure move; the desktop order (replay call tap, `handleMessage`, child observation, flush, reply, result tap) stays in `IpcBridge` (3.4, 4.2.1); all `ipc-bridge.*.spec.ts` suites unchanged; the remote-sink spec asserts return values and child observation order |
| A2 | The permission queue serializes desktop setting writes | Writes are user-driven and short; no implicit reentry: the handler holds an explicit transaction handle and one lock order (`setConfigQueue → guard → native change queue → persistence queue`, 4.11.4); `permission-lock-order.spec.ts` with the real `native-session-controls.ts`; FIFO and `GuardReentryError` specs |
| A3 | The source scope leaks into long-lived work | The scope carries an active flag that the dispatch clears when it ends, so a timer or promise that outlives the dispatch reads no source; handlers capture the source at entry; `runDetached` for background work; `rpc-caller-context.spec.ts` (4.11.3) |
| A4 | Renderer HTML shape changes (Angular builder) | Transform fails closed (500 + log) on a missing CSP meta; the fixture spec uses the real `copy-renderer.js` function |
| A5 | `serve` Proxy string form differs from the normalization | Fail-safe: an unknown shape gives `unknown` (no "Available", no removal); synthetic fixtures in B3; S0 replaces them before the phase PR merges (5.4, DA-40) |
| A6 | `serve --bg` blocks for consent | 5 s timeout, `https-disabled` with the printed consent URL |
| A7 | TOCTOU between the free-port read and `serve-add`, and between the last check and code creation | Verify read after apply; a fresh `evaluateExposure` before each tailnet pairing code (4.8 code creation step 3); residual (a user mapping added in the apply window can be overwritten) documented for P4 docs |
| A8 | 32 MiB is smaller than the largest legal lane payload | Bridge precheck with a clear message; P2 upload path |
| A9 | Large plain-JS bridge without types | jsdom specs per state, parity spec for shared constants, `textContent`-only DOM writes |
| A10 | New capability breaks other hosts' surface specs | B1 updates `cli-engine` expected-absent and runs the manifest and surface specs |
| A11 | Abrupt crash leaves a mapping | Off-state cleanup and preflight (R-P1-07); loopback tokens die with the instance id; residual for a process that came and went |
| A12 | `PreAuthGate` depends on the `ws` 8.x socket contract (`setSocket` unshifts `head` and reads `data` events, `websocket.js:234-274`) | The gate is a real `Duplex`, so `ws` sees a normal socket; `ws` is pinned by the lock file; `pre-auth-gate.spec.ts` and the real-upgrade `ws-host.spec.ts` fail on a contract change; H14 over the wire |
| A13 | A local process can withdraw the tailnet path through host observation (a rewritten Host with a matching forwarded host), and the result is persisted | Host observation can only remove tailnet authorities, never add one (4.5.1), so the worst case is a denial of service by a local process, which can already stop the listener; the status shows `hostRewritten`; the record clears with a new Tailscale or app version |

Task risks K1-K19 keep the mitigations of `task-description.md` section 11; this plan implements
them as mapped in section 10.

### 7.2 Feature flag and rollback

- The flag is the remote access setting itself: `enabled` defaults to `false` in its own settings
  file (R-P1-01). Off means no listener, no timer, no CLI call (except the off-state cleanup with a
  record), and a `null` push sink. No second flag (role rule: no speculative options).
- The UI section is labeled "(preview)" (R-P1-26).
- Rollback: revert the P1 merge on `feat/remote-browser-access`. Nothing reaches `main` before the
  user merges the integration PR (R-PG-03). Data under `<userData>/remote-access/` is inert
  without the code. A mapping that a reverted build left behind points to a closed port (502); the
  P4 docs name the `off` command. A disable before downgrade removes it.
- Delivery (R-PG-01..04): the P1 PR targets `feat/remote-browser-access`; the orchestrator merges
  only after green CI and a clean review including the SEC-23 security review; sync from
  `origin/main` only through a reviewed sync PR; only the user merges into `main`.
- Delivery evidence (B10 step 4): for the phase PR and each sync PR, the PR test plan records the
  output of `gh pr view <n> --json baseRefName,statusCheckRollup,reviewDecision`. Negative
  cases: a PR with a base other than `feat/remote-browser-access` (phase) or the integration
  branch (sync) is not merged; a pending, failed, cancelled or unavailable check blocks the
  merge; a direct push to the integration branch is not allowed; nothing merges into `main`
  without the user.

---

## 8. Forward constraints (P2-P4)

- **P2** remote `always_allow`: map to `allow` or add rule creation to the remote ceiling; decide in P2.
- **P2** replaces `REMOTE_HOST_ONLY_METHODS`, the admin prefix rule and the `codexAutoApprove`
  rule in `remote-rpc-gate.ts` with the fail-closed registry, keeps `checkRemoteRpc` (the one
  gate name, N-1) as the dispatch seam with its unknown-method-first order, moves `PermissionTransitionGuard.check` behind per-method permission evaluators
  (R-P2-03), keeps every R-P1-21 test, and reviews further autonomy-bearing fields found here but
  out of P1 scope (`agent:setConfig.mcpExternalCallerAccess`, lane spawn permissions). The upload
  path removes base64 attachments from WebSocket frames (O8). The `codexAutoApprove` refusal may
  be lifted only with the O9 audit plus a test, or the key joins the normalized check.
- **P3** turns `RemoteClientHub` into the client registry (desktop as a client), adds targeted
  delivery, removes the bridge reload after reconnect, and implements stream resumption with the
  round-3 note 1 tests: two tabs of one device disconnected at equal sequence numbers with
  different queued targeted events and exchanged complete cursors; per-tab proof on resume with an
  authorized snapshot on mismatch; atomic claim before replay; a duplicated tab with copied
  storage. `auth` frame `v` increments for cursor fields.
- **P4** moves U1/U2 to the Remote access tab and deletes the Advanced section (R-P4-02), adds
  per-device revoke on `DeviceStore.revokeDevice`, lifetime and port settings (a tailnet port
  change calls `bumpEpoch('origin-changed')`), and fixes the stale `codexAutoApprove` doc
  (`apps/ptah-docs/src/content/docs/providers/codex.md:66`). Docs state the residual trust of
  R-P1-34 and A7.

---

## 9. Decisions

| ID | Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| DA-01 | New lib `@ptah-extension/remote-access`, tags `scope:electron, type:feature`, host-owned manifest entry `host.remoteAccess`. Electron-only wiring stays in the app. `atomic-file.ts` is a small copy, not an import of `worker-runtime` (second use; the role rule shares code at the third use; importing `worker-runtime` would pull its session runtime into the graph) | (a) new lib, (b) host code in `apps/ptah-electron`, (c) handlers in `rpc-handlers` with Electron ports | (b) is blocked for the RPC class by `APP_RPC_HANDLER_CLASS_SELECTOR` (`eslint.config.mjs:173-177`, used in the `apps/**` rule block at `:542`). Precedent (a): `MachinesRpcHandlers` in `libs/backend/remote-machines`, host-owned entry (`manifest.ts:643-646`, `rpc-host-profile.ts:57,64`). `scope:electron` lets only Electron import it (`eslint.config.mjs:323-330`), which enforces NFR-06. (c) puts a desktop-only server into a lib that VS Code and the CLI load | Yes |
| DA-02 | Error codes `HOST_ONLY`, `REMOTE_FORBIDDEN`, `REMOTE_YOLO_FORBIDDEN` | lowercase names from the requirement | `RPC_USER_ERROR_CODES` is SCREAMING_SNAKE and parsed by `rpcUserErrorCodeSchema = z.enum(...)` (`rpc-error-codes.types.ts`); a lowercase code would fail that parse. Mapping in 4.11.5 | Yes |
| DA-03 | Permission ceiling = explicit source scope (set at both entry points, valid only while its dispatch is active, captured at handler entry) + one serialized guard with an explicit transaction handle and no implicit reentry; the check runs inside the handlers' write path (revised in revision 2, see DA-37) | (a) dispatch-only param check, (b) guard in handlers, (c) refuse any request touching the keys, (d) ambient caller context + reentrant guard (revision 1) | (a) cannot see stored state and races (K17). (c) breaks lowering and D8. (d) let a remote scope reach detached work and let nested work skip the queue (Gate 2 F5). Precedents: `mcp-request-context.ts:64-80` (scope), `setConfigQueue` (`agent-rpc.handlers.ts:812-827`) | Yes |
| DA-04 | Browser variant of `index.html` built at serve time | (a) serve-time transform, (b) a second build output from `copy-renderer.js` | R-P1-33 forbids changing the Electron output without an Electron check; (a) keeps `loadFile` input byte-identical | Yes |
| DA-05 | Bridge and pairing page are plain JS assets with jsdom specs outside `assets/` | (a) plain JS assets, (b) new esbuild target | Precedent `preparing-workspace.js` + `preparing-workspace-shell.spec.ts:1-14`; (b) adds a build and packaging change that lanes cannot verify locally | Yes |
| DA-06 | Desktop-only path = closed `remoteAccess:` push type prefix, filtered by the remote mirror (also inside `batch`) | (a) type filter, (b) a separate `sendToDesktopOnly` API | One mechanism, fail closed by prefix, testable; desktop delivery code stays unchanged | Yes |
| DA-07 | Remote mirror tap at the two window-send points of `IpcBridge`, before the window lookup; with no window and a live remote client the stream queue keeps draining to the sink; the hub filters a copy of a batch | (a) tap at send points, (b) tap at `sendToRenderer` entry like `mirrorPush` | (a) gives the same order and batching as the desktop (R-P1-12). Today the no-window branch discards the queue (`ipc-bridge.ts:419-423`), which would lose remote events; (b) would bypass batching (Gate 2 F10) | Yes |
| DA-08 | Loopback tokens bound to a per-bind `listenerInstanceId` | (a) instance binding, (b) revoke on stop only | Round-3 note 2: a crash skips shutdown revocation | Yes |
| DA-09 | A token is bound to its pairing origin kind (`tailnet` or `loopback`), not to one authority. A change of the managed tailnet authority (new DNS name or port) bumps the credential epoch, so a token minted at the old authority cannot authenticate at the new one | (a) kind binding + epoch bump on an authority change, (b) per-token authority binding, (c) any allowed authority | (b) adds a per-token migration and breaks the equal-authority manual-to-managed case (R-P1-29) for no gain over (a), because the bump already refuses every older token. (c) lets a loopback token act on the tailnet origin. Tests: device-store spec (authority A → B with bump) and service spec (Gate 2 N-3) | Yes |
| DA-10 | Ports: packaged 47811/47812, dev 47821/47822 | Other values | R-P1-04 constraints; distinct from 41873 and 51820; not 443 | Yes |
| DA-11 | Keep the 32 MiB post-auth limit; bridge prechecks outbound size | (a) 32 MiB, (b) 64 MiB to cover a full lane turn | O8 numbers; (b) doubles worst-case buffered memory (8 sockets); P2 upload is the real fix | Yes |
| DA-12 | `panelId: 'ptah.panel.remote'` | `remote-<id>`, `electron-remote` | `webview-route-state.ts:33-39,186-188` accepts only `''`, `electron-main`, or `ptah.panel.<id>` | Yes |
| DA-13 | Keep the `codexAutoApprove` refusal in P1 | (a) keep, (b) lift after audit | Round-3 note 4; O9 audit recorded | Yes |
| DA-14 | Always add the exact `ws(s)://<authority>` to the browser meta `connect-src` | (a) always, (b) user-agent sniffing | R-P1-33 allows the variant; UA sniffing is unreliable; the source is the allowlist, never the raw header | Yes |
| DA-15 | Device store = owner-only JSON with hashes only, not `safeStorage` | (a) 0600 JSON, (b) encrypted vault | SEC-07 allows either; hashes of 256-bit secrets are not reversible; precedent `token-store.ts`; no Keychain prompt dependency | Yes |
| DA-16 | Visual review of U3/U4 through the Electron browser capability with `allowLocalhost` | (a) existing capability, (b) new dev window code | O12; no new code | Yes |
| DA-17 | No replay capture of remote access or prompt answers: the remote path does not tap the recorder; in `IpcBridge` desktop calls to `remoteAccess:*` methods and to `agent:permissionResponse` (revision 3), their results, their correlation bookkeeping and `remoteAccess:*` pushes (alone or in a batch) are excluded before capture; `ReplayRecorder` repeats the filter (4.2.4) | (a) exclude before capture + recorder filter, (b) record and sanitize later, (c) exclude the remote path only (revision 1) | `ipc-bridge.ts:604-607` records every desktop RPC before `handleMessage`; `replay-recorder.ts:322-340` keeps params in `pendingCalls`; `:348-410` records results; `:420-470` records pushes except `rpc:response`. (b) keeps the code in memory and depends on a pattern match; (c) leaves the desktop path that shows the code (Gate 2 F1) | Yes |
| DA-18 | `handleQuestionResponse` returns the resolve boolean | (a) boolean, (b) log first arrival as winner | (b) names a wrong winner for a stale id; change is additive (`ask-user-question.service.ts:284-295`) | Yes |
| DA-19 | Plain `GET /ws` without `Upgrade` → 405 | 405, 426 | The route table defines only 403/404/405 for refusals | Yes |
| DA-20 | Pairing replies 400 `rejected`, 429 `paused`, 503 `store-failed` | Other codes | 403 is reserved for Host/Origin (R-P1-24 maps 403 to "address not allowed"); the generic failure stays uniform | Yes |
| DA-21 | An exclusive handler without an ownership record is a manual mapping; it needs the desktop exclusive-use confirmation and is never removed by Ptah | (a) manual mapping, (b) adopt it as managed | R-P1-28 step 3, R-P1-07 removal rule | Yes |
| DA-22 | A Funnel on the tailnet port or toward the local listener blocks the start or, while running, closes all sockets 4410 `funnel`, stops the listener and turns the switch off; the transition rule (DA-30) bumps the epoch; no automatic recovery, PA enables again after the Funnel is gone | (a) automatic restart after a later passing check (revision 1), (b) switch off + bump | SEC-14 (`task-description.md:1426-1429`): do not start or stop at once; R-P1-28 (`:383`): a new Funnel stops the listener; R-P1-34 item 3 (`:521`): Ptah turning remote access off is a loss of trust, so (a) would keep tokens across a window in which Ptah did not hold the origin | Yes |
| DA-23 | `RemoteStartupConfig.platform` = host OS | host OS, client OS | R-P1-14 names the platform in the startup config; paths shown are host paths | Yes |
| DA-24 | Pre-auth 4 KiB is enforced by `PreAuthGate`, a `Duplex` between the raw socket and `ws` that counts every raw byte once (the upgrade `head` is fed through it) and passes nothing past the budget | (a) gate duplex, (b) counter on the raw socket `data` event beside `ws` (revision 1), (c) `ws` message size | `ws` 8.23.0 unshifts `head` into the socket and reads `data` itself (`websocket.js:234`, `:271`, `:274`, `:1437-1441`), so (b) cannot stop bytes that `ws` already read and parsed, and an auth frame could succeed after the overflow. (c) buffers a whole message up to `maxPayload` (Gate 2 F8) | Yes |
| DA-25 | Remove decision disclosure from the resolver chain logs: `agent-rpc.handlers.ts:1311-1314`, `sdk-permission-handler.ts:1560-1578`, `:1598-1601`, `:1610-1617`, `:1626-1634`, `:1651-1658`, `permission-prompt.service.ts:196-206` (4.14); behavior and return values unchanged | keep, drop only one line (revision 1), drop all | R-P1-32 / SEC-16 ("no decision text"); each listed line prints `decision` or a decision word today (Gate 2 F7) | Yes |
| DA-26 | One hub heartbeat interval and one hub deadline timer while sockets exist; each ping arms a pong deadline (`WS_LIMITS.pongTimeoutMs` = 10 s) through one hub pong timer, re-armed for the earliest deadline (4.3.4) | per-socket timers, no pong deadline (revision 1) | NFR-03 timer set; a missing pong deadline let a dead socket hold a slot of the 8/4/4 limits (Gate 2 F8); the spec checks 9.9 s and 10 s | Yes |
| DA-27 | `AdmissionControl` owns a synchronous admission generation: sign-out, trust loss and disable increment it at the request, suspend admission and close sockets before the first `await`; an exchange captures it at the code compare and rechecks it after the device save; pairing waits for a pending revocation to settle (at most `PAIRING.revocationSettleMaxMs`) | (a) generation + suspension, (b) order by the store queue only (revision 1) | The store queue orders writes but not the in-memory compare and reply, so an exchange could return a token minted after a sign-out was requested (Gate 2 F4); 4.8.1 | Yes |
| DA-28 | A pairing code is bound to its scope (loopback, or one tailnet authority) at creation; an exchange from another scope fails and counts once | (a) scope binding, (b) any allowed authority (revision 1) | A code shown for the loopback URL must not pair a tailnet device, and a code made before an authority change must not pair at the new authority (Gate 2 F4, R-P1-15) | Yes |
| DA-29 | Settings and device store loads are classified (new profile, ok, unreadable, missing with surviving devices, authority history lost); lost or unreadable trust metadata with surviving devices is an implicit pending sign-out that blocks bind, publication and `serve` changes until a saved sign-out (4.7.1) | (a) classify and fail closed, (b) treat a missing file as a new profile (revision 1) | (b) forgets a pending marker after a corrupt or deleted settings file while device records survive, so old tokens would work again (Gate 2 F2, R-P1-03, R-P1-34) | Yes |
| DA-30 | Every actual transition of `enabled` from true to false revokes through `AdmissionControl.revoke` before `enabled: false` is saved (PA disable, failed automatic start, live Funnel, R-P1-30 fallback), also when a normal quit removed the ownership record | (a) every transition revokes, (b) revoke only when an ownership record exists (revision 1) | R-P1-34 item 3 (`task-description.md:521`) names any turn-off; (b) skips the bump after a quit removed the record (Gate 2 F2) | Yes |
| DA-31 | Remote RPC diagnostics: `checkRemoteRpc` checks the method against `RPC_METHOD_NAMES` first (no name echo); the host replaces the client correlation id with `r-<counter>` and refuses unsafe client ids; `RpcHandler.handleMessage` gets `diagnostics: 'redacted'` for remote calls | (a) three controls, (b) pass client values through (revision 1) | `rpc-handler.ts:225-237` logs the raw method and `:266-276`, `:291-295` log `error.message` and send it to Sentry; a remote client controls those strings (Gate 2 F7, SEC-16) | Yes |
| DA-32 | The raw request target is checked before any URL parsing and after the Host check (`request-target.ts`, revision 3 order, DA-46): absolute form, `//`, backslash, encoded separators and dot segments, encoded unreserved characters, malformed percent encoding, control bytes → 404; then per-segment decode and containment | (a) raw check first, (b) WHATWG `URL` parse, then check (revision 1) | (b) normalizes `/./pair`, `/a/../ws` and `%2e%2e` before the check, so a refused target can reach a route (Gate 2 F11, SEC-18) | Yes |
| DA-33 | U5 "New device paired" is a new text-only toast component hosted once in `electron-shell.component.ts`; `RemoteAccessStore` is a root `MessageHandler` registered in `app.config.ts`, so the toast shows with Settings closed | (a) new shell toast + root store, (b) reuse the settings toast, (c) reuse the notification snackbar | (b) exists only inside Settings (`settings.component.html:203`, page-provided service `settings-save-feedback.service.ts:88-90`); (c) is for attention requests (`electron-shell.component.ts:434`) (Gate 2 F9, R-P1-20) | Yes |
| DA-34 | Host observation (second line behind DA-47): when Serve rewrites `Host` (the request `Host` is the loopback authority and the forwarded host matches a tailnet authority), the host withdraws every tailnet authority, persists the result with the Tailscale and app versions, sets `hostRewritten` and shows the required message; forwarded headers can only withdraw access, never add it (4.5.1) | (a) runtime fallback, (b) trust forwarded headers, (c) assume a preserved Host | SEC-02 Host-rewrite rule (`task-description.md:1340-1345`); S0 is not done yet (D19), so (c) has no evidence and (b) lets any local client claim the tailnet origin (Gate 2 F12) | Yes |
| DA-35 | Removal of a manual mapping needs `remoteAccess:recheckManualMapping` (`match`, `unreadable`, `changed`) and a confirmation bound to the port, the target and the status revision; a stale revision is refused | (a) bound confirmation, (b) a plain `{ confirmed: true }` flag (revision 1) | (b) can confirm a mapping that changed after the recheck (Gate 2 F9, R-P1-07) | Yes |
| DA-36 | `serve status --json` is flattened into a list of entries (every authority, path and forwarder, top-level and every foreground config) and `evaluateExposure` applies ordered rules to that list; no merged maps | (a) entry list, (b) merged `Web`/`TCP` maps (revision 1) | Merging hides a Funnel on another host name at the same port, a TCP forward to the listener, and foreground collisions (Gate 2 F3, SEC-14, SEC-24) | Yes |
| DA-37 | Source scope with an active flag, explicit capture at handler entry, no implicit guard reentry, and one lock order `setConfigQueue → guard → native change queue → persistence queue`; `native-session-controls.ts` does not change | (a) as stated, (b) a reentrant guard and an ambient scope (revision 1) | Its only RPC-reachable caller runs inside the guard (`config-rpc.handlers.ts:390,413`, `session-runtime-router.ts:47-48`); `permission-lock-order.spec.ts` proves the order (Gate 2 F5) | Yes |
| DA-38 | Remote writes of permission-bearing fields are validated strictly before the check (boolean `enabled`, level enum, sandbox enum, lane schema, no extra keys); raw reads use the absence sentinel; invalid stored values fail closed | (a) strict remote validation, (b) reuse the lenient desktop parsers (revision 1) | `parsePermissionLevel` falls back to `'ask'` (`config-rpc.schema.ts:30-35`), `settings:set` takes `unknown` (`settings-rpc.schema.ts:21-24`) with descriptor-only checks (`settings-rpc.handlers.ts:222-230`), and the toggle reads a truthy `enabled` (`config-rpc.handlers.ts:387`), so (b) can compute a wrong after-state (Gate 2 F6) | Yes |
| DA-39 | B8a and B8b merge into one browser assets batch B8; one lane per Nx project at a time; every file has one owner batch except the named handoff H-1 | (a) as stated, (b) split logic and visuals over the same files (revision 1) | The split gave `pair.html` and `bridge.js` two owners, and two lanes in one project could run checks while the other edits (Gate 2 F13, CLAUDE.md "Do not start a check of a project while a lane edits files of that project") | Yes |
| DA-40 | The Serve spike S0 belongs to the coordinator or the user on a Tailscale host, not to a lane; it checks that the test port is free before the add and that the exact mapping is its own before `off`; it gates the merge of the phase PR, not the start of B3 | (a) coordinator/user, merge gate, (b) a B1 lane step (revision 1) | Tailscale is not installed on this machine (D19); a lane must not change `serve` configuration; B3 can proceed on synthetic fixtures that fail safe (Gate 2 F12) | Yes |
| DA-41 | A failed or uncertain marker clear after a saved sign-out stops the preflight (no bind, no `serve` call, no URL, `settings-unreadable` with the path); `atomic-file.ts` reports `before-rename` or `after-rename`, and an `after-rename` result is uncertain: the caller keeps the restrictive in-memory state and never assumes the old file remains (4.7, 4.10 step 1) | (a) stop + staged result, (b) continue after a failed clear (revision 2), (c) treat a directory-sync failure as "old file kept" (revision 2) | R-P1-03 (`task-description.md:285-286`): "Given a marker exists, then no code path binds the listener or applies a mapping"; after `rename` the new file is visible, so (c) is false (Gate 2 round 2, finding 1). `settings-unreadable` reuses the existing settings-write failure kind of 4.7.1 | Yes |
| DA-42 | `evaluateExposure` returns a report: a global Funnel finding (configured and manual ports on any hostname, every Funnel forward to the local port with any path), a configured-port verdict and a manual verdict, each computed independently; a missing `Self.DNSName` only makes the managed verdict `unknown` (4.9.3) | (a) report, (b) one verdict for one selected authority (revision 2) | SEC-14 (`task-description.md:1426-1429`) and R-P1-28 step 3 (`:365-372`) stop on any Funnel on Ptah's port or any handler that targets the local port; (b) returned `unknown` before the Funnel check and missed a Funnel on the configured port in manual mode (Gate 2 round 2, finding 2) | Yes |
| DA-43 | One exhaustive decision table per use (startup, monitor and CLI recovery, issuance, confirmation). Managed issuance needs `owned`; a removed Ptah mapping (`free` with an applied record) is a loss with reason `origin-changed`; a confirmed manual loss persists the withdrawn confirmation; a new confirmation with a readable status runs the check first (4.9.3, 4.10) | (a) table, (b) per-site rules with an `exclusive` verdict (revision 2) | `exclusive` was not a declared verdict; a free port or an unowned shape does not prove the owned mapping exists; R-P1-34 item 2 (`task-description.md:518-520`) counts an origin that leaves the allowlist as a loss; the design reason list (S12) has no removal reason, and "the tailnet address changed" is the closest (Gate 2 round 2, finding 3; R-P1-15 `:748-751`) | Yes |
| DA-44 | `AdmissionControl` counts unsettled bumps (`pending` until all settle) and keeps a process-life `denyAll`; the exchange rechecks admission after the body is parsed, in the compare step; step 5 and the reply check deny-all and listener validity; disable invalidates synchronously before the listener close; a saved manual sign-out restores the unchanged authorities (4.8, 4.8.1, 4.10) | (a) as stated, (b) a boolean `pending` and a wait before the body read only (revision 2) | With (b) a sign-out during the body read let the compare take the new generation with the old epoch; a failed bump then ended `pending` with no deny-all check (Gate 2 round 2, finding 4; R-P1-30 `task-description.md:855-862`; R-P1-19 `:820-821`) | Yes |
| DA-45 | Prompt answers and ids: `agent:permissionResponse` is replay-excluded; `isSafeRemoteId` = `SAFE_ID_PATTERN` + no token, `ptr1.` or pairing-code shape (log redactor patterns plus `normalizePairingCode`); the gate refuses an unsafe `requestId`; remote dispatch drops a fire-and-forget answer with an unsafe prompt id; the nested agent monitor RPC uses a host correlation id (4.2.2, 4.2.4, 4.11.1, 4.14) | (a) as stated, (b) shape pattern only (revision 2), (c) a positive allowlist of UUID ids | (b) accepts a code and a token (`replay-recorder.ts:335-338,383-399,506-514`; `agent-rpc.schema.ts:148-155`; `agent-rpc.handlers.ts:1311-1314`; `ipc-bridge.ts:845-852`). (c) would refuse ids of the Codex and provider-session ports, whose format the plan does not fix. Host ids are UUID v4 (`branded.types.ts:159-160`, `permission-description.ts:197-198`), which the redactor leaves unchanged (Gate 2 round 2, finding 5) | Yes |
| DA-46 | Classifier order Host (403) → raw target (404) → path → method → Origin for HTTP and upgrade; host-owned routes match only their raw spelling; an encoded unreserved character is refused (4.4) | (a) Host first + canonical raw spelling, (b) raw target first (revision 2) | R-P1-09 (`task-description.md:583-590`): a Host outside the allowlist gets 403 before any other work; (b) answered 404 for a malformed target with a bad Host, and decoding let `/%70air` reach `/pair` (Gate 2 round 2, finding 6) | Yes |
| DA-47 | `SERVE_HOST_HEADER` (`preserved`, `rewritten`, `unmeasured`) is a release decision from S0/E1: `rewritten` suppresses every tailnet admission, `serve` add, URL and code from startup; `unmeasured` works only in a dev instance and blocks the merge; the runtime observation covers both tailnet authorities and is persisted with the Tailscale and app versions (4.1, 4.5.1, 4.10 step 2) | (a) release constant + persisted observation, (b) runtime observation only (revision 2), (c) a user setting | SEC-02 (`task-description.md:1340-1345`) requires local-only operation and renewed review when Serve rewrites `Host`; (b) reacts only after a request with forwarded headers and cleared on restart; (c) puts a security decision in user hands (Gate 2 round 2, finding 7) | Yes |

## Clarifications Needed

None. Every open item has evidence or a fail-safe default (section 1). No user-reserved decision
came up.

---

## 10. Traceability

Spec names refer to section 5.1 rows; H-numbers to 5.2; E-numbers to 5.4.

| ID | Design | Tests |
| --- | --- | --- |
| R-PG-01..04 | 7.2 delivery, 6 B10 | B10 step 4 evidence: `gh pr view <n> --json baseRefName,statusCheckRollup,reviewDecision` for the phase PR and each sync PR; negative cases (wrong base, pending/failed/unavailable check, direct push, merge into `main` without the user) block the merge |
| R-P1-01 | 4.10, 7.2 | service spec (timer set when off, zero CLI calls), serve-mapping spec (zero calls when off without a record) |
| R-P1-02 | 4.10 step 5, disable, 4.12 | service spec (disable order, warning flag), H10 (bind within 2 s), section component spec (warning) |
| R-P1-03 | 4.10 step 1, 4.7, 4.7.1 | service spec tests 1-5 (test 4 as a failed first clear with no listener, then the successful retry), marker corruption, restart; settings-store spec (load classification, failed clear); atomic-file spec (stages); H13 |
| R-P1-04 | 4.1, 4.10 step 5 | constants spec, service spec (port in use with and without a record) |
| R-P1-05 | 4.7, 4.11.1, 4.12 | gate spec (admin prefix), manifest spec, H2 |
| R-P1-06 | 4.9.1-4.9.2 | tailscale-cli, tailscale-state specs |
| R-P1-07 | 4.9.4 | serve-mapping spec (branches, recheck/confirm, revision, `not-applicable`), section component spec (no `off` without an offer) |
| R-P1-08 | 4.9.2, 4.12 `manual` | tailscale-state spec, store spec |
| R-P1-09 | 4.4 | request-target, route-table specs (Host first, invalid Host with invalid target → 403, HTTP and upgrade), H1, H2 |
| R-P1-10 | 4.13 | bridge spec, renderer-html spec |
| R-P1-11 | 4.3, 4.2.2 | frames (`v` optional), ws-host, remote-rpc-dispatch specs, H5 |
| R-P1-12 | 4.2.3, 4.3.4, 3.5 | `ipc-bridge.remote-sink.spec.ts` (B7: batches, deferred directs, no-window drain, order), hub spec (copy filter), H3 (hub input, B6) |
| R-P1-13 | 4.13.2 | bridge spec |
| R-P1-14 | 4.3.2, 4.2 | H1, H2 |
| R-P1-15 | 4.8, 4.8.1, 4.9.3 decision table, 4.10 | pairing-code-manager spec (scope binding), admission-control spec, service spec (fresh check before code, test 8), exposure-monitor spec (removal between a tick and issuance) |
| R-P1-16 | 4.8, 4.13.3 | pairing-endpoint spec, pair spec |
| R-P1-17 | 4.6 | device-store spec |
| R-P1-18 | 4.3.4, 4.6 | hub spec (deadlines), session-endpoint spec |
| R-P1-19 | 4.6 `bumpEpoch`, 4.8.1, 4.10 | admission-control spec (`manual` keeps the code, restore after a saved manual sign-out), pairing-endpoint spec (delayed body), service spec (preserved code pairs at a confirmed manual origin with no CLI), H4 |
| R-P1-20 | 4.12, `status-publisher.ts` | status-publisher spec (250 ms trailing push), status spec, store spec, toast spec (Settings closed), section spec (counts within 2 s) |
| R-P1-21 | 4.11.3, 4.11.4 | remote-yolo-matrix (B4, cases 1-9 with desktop parity), guard, fields, rpc-caller-context, lock-order specs; `remote-dispatch.integration.spec.ts` (B7, cases 10-11 through the real gateway with dialog, read and write spies) |
| R-P1-22 | 4.11.2 | gate spec (22 members); `remote-dispatch.integration.spec.ts` (each method refused remotely, accepted from the desktop); bridge spec (host-only text rendered) |
| R-P1-23 | 3.4 | existing `ipc-bridge.*.spec.ts`, remote-sink spec (return values) |
| R-P1-24 | 4.13.2, 4.4 RT-04 | bridge spec, session-endpoint spec |
| R-P1-25 | 4.3.4 | hub spec |
| R-P1-26 | 3.3 renderer, 4.12 | section, pairing panel, hint specs, E12 |
| R-P1-27 | 5 | all, 5.4 (S0, E1-E12) |
| R-P1-28 | 4.10, 4.9.3 | serve-config spec (entry list rules, global Funnel finding, missing DNS with readable Serve), exposure-monitor spec, service spec |
| R-P1-29 | 4.5, 4.9.3, 4.10 | origin-policy spec, service spec (no CLI beyond detection; confirmation against a readable conflict; restart with CLI absent after a manual loss), H12 (manual sequence, 403 before confirmation, 443 forms, no `off`) |
| R-P1-30 | 4.6, 4.7, 4.8, 4.8.1, 4.10 | atomic-file (stages), device-store (uncertain saves), admission-control (counter, deny-all), pairing-endpoint (delayed body, overlapping revocations, listener close), service specs (blocked save + delayed/failed bump → no token, disable with a delayed listener close) |
| R-P1-31 | 4.2.3, 4.12, 4.13 | hub spec, H3, hint spec, shell toast spec |
| R-P1-32 | 4.14 | dispatcher spec (all sinks, both decision strings, both question maps, inner success for the agent monitor and the direct RPC); agent-sdk and prompt service specs (no decision in logs) |
| R-P1-33 | 4.4.1, 4.13.1 | headers, renderer-html specs, E10 |
| R-P1-34 | 4.6, 4.7.1, 4.10, section 2 | service tests 1-11 (test 9 recovery with the same token and a surviving socket; 8-unknown and 9 without `revoked`; authority change cannot reuse the old epoch), device-store spec (DA-09), H6, H9, H13, E9 |
| SEC-01 | 4.1 `BIND_HOST`, 4.4, 3.3 http-host | http-host spec (literal bind, constructor refusal, IPv4 `server.address()`), H11 |
| SEC-02/03 | 4.1 `SERVE_HOST_HEADER`, 4.5, 4.5.1 | origin-policy, host-observation specs (canonical authority with port), service spec (`rewritten` from startup, restart, missing forwarded headers), H7, S0/E1 |
| SEC-04 | 4.4 | route-table spec |
| SEC-05/06 | 4.8 | pairing-code-manager, pairing-endpoint specs |
| SEC-07 | 4.6 | device-tokens, device-store specs |
| SEC-08 | 4.13 | bridge, pair specs, H2 |
| SEC-09/10 | 4.3.4, 4.10 | hub, service specs, H4 |
| SEC-11 | 4.10 quit/disable, 3.3 shutdown | service, shutdown specs |
| SEC-12 | 4.11.4 | remote-yolo-matrix, fields specs |
| SEC-13 | 4.11.1 | gate spec |
| SEC-14/15 | 4.9.1, 4.9.3 | tailscale-cli spec (never `funnel`), serve-config spec (global Funnel finding: any hostname on the configured or manual port, any forward to the local port, no DNS name), exposure-monitor spec |
| SEC-16 | 4.2.4, 4.15, 4.14, 4.11.1 `isSafeRemoteId` | log spec (redact before truncate), H8, dispatcher spec (host correlation id), gate spec (unsafe ids), `ipc-bridge.replay-exclusion.spec.ts` (two desktop answers), replay-recorder spec, `remote-secrets-sinks.spec.ts` (dummy secrets in ids), rpc-handler spec (redacted), log-redaction spec, store spec (renderer `exportLogs()`) |
| SEC-17/18 | 4.4, 4.4.1, static-files | request-target, headers, static-files specs, H2 (raw requests) |
| SEC-19 | 4.3.4 | pre-auth-gate spec, ws-host spec (real upgrades), H14 |
| SEC-20 | 4.10 step 2, 4.5 | service spec (CLI absent: detection only), H12 (no CLI beyond detection) |
| SEC-21 | 4.10 step 1 | service spec (root refusal before bind, no CLI call) |
| SEC-22 | 4.5 (no `Tailscale-*` input) | route-table spec, H2 (forged `Tailscale-User-*` headers without a token) |
| SEC-23 | 7.2, 6 B10 | B10 security review |
| SEC-24 | 4.10, 4.6, 4.9.3 | session-endpoint spec, H2, H6, E8, E9 (c and d need E8 and E9) |
| NFR-01 | 5.4 E11 | manual |
| NFR-02 | 4.3.4 | hub spec |
| NFR-03 | 4.10 monitor, 4.3.4 | service spec timer set |
| NFR-04 | 4.10, 4.3.4 | exposure-monitor, hub specs |
| NFR-05 | 4.15 | log spec |
| NFR-06 | 3.1, DA-01 | lint (module boundaries), cli-engine surface spec, manifest spec |
| NFR-07 | 5, 6 | process |
| NFR-08 | 4.9.1, 4.6 | tailscale-cli spec (per-OS paths), device-store spec (mode) |
| NFR-09 | 4.13.3, B8/B9 | E12 |
| NFR-10 | 4.1, 4.3 | asset-parity spec, constants spec |
