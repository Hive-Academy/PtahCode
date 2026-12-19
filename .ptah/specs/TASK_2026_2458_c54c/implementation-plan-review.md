Verdict: REVISE

## Round 2 disposition

Plan, R and D refer to `implementation-plan.md`, `task-description.md` and `design-spec.md` respectively, all revision 3. This review covers only the eight round-2 findings and changes made to address them.

| Round 2 finding | Disposition | Evidence |
| --- | --- | --- |
| 1. Marker clear and uncertain saves | Resolved | Plan:919–938,1323–1339,1910 stops before bind or Serve on either failure stage and covers retry after a retained marker (R:279–296). |
| 2. Global Funnel check | Partial | Plan:1194–1213,1238,1905 covers missing DNS, both ports and non-root targets. A positive result can still be discarded during sign-out. See 1. |
| 3. Issuance verdicts and manual trust | Partial | Plan:1008–1021,1181–1191,1241–1254,1434–1441 uses declared verdicts and persists withdrawal. Some combinations still skip a required loss. See 2. |
| 4. Revocation during exchange | Resolved | Plan:1027–1058,1072–1111,1424–1429,1890,1893,1910 covers the post-body synchronous compare, queued bumps, permanent denial on failure, the response write, early disable and manual restoration (R:820–821,829–862). |
| 5. Desktop replay and downstream IDs | Partial | Plan:514–536,1454–1474,1850–1855 covers both taps at `ipc-bridge.ts:604–607,636–639`, recorder matches at `replay-recorder.ts:335–338,388–396,506–514` and the nested correlation ID at `ipc-bridge.ts:845–852`. The ID predicate breaks valid calls. See 3. |
| 6. Host before target | Resolved | Plan:696–716,1885,1950 specifies 403 first on HTTP and upgrade, then raw validation and canonical reserved routes including the encoded-letter case (R:583–592). The new runtime side effect is covered under 7. |
| 7. Measured Host rewrite | Partial | Plan:799–809,1340–1349,1910,1989–1996 makes the measured decision effective across starts without forwarded headers and sends rewrites back for review. The runtime fallback violates request and revocation rules. See 4. |
| 8. B4 test placement | Resolved | Plan:1920,1928,2049,2052,2269 puts 1–9 in B4 and 10–11 in B7 with spies. This preserves the handler boundary at `cli-lane-defaults-config.ts:111–127` and the pre-handler gate at Plan:1461–1476. |

## Findings requiring revision

1. **Keep confirmed Funnel stops effective across a concurrent sign-out.** Plan:1112–1117,1395–1403 discards every monitor result if the admission generation changed or a bump is pending. A tick can start, a manual sign-out can advance the generation, and the tick can then report a live Funnel to the same listener. Plan:1101–1104 restores the unchanged authority after the save. The listener can continue until another tick despite a known Funnel (R:382–386,1424–1428). Apply the stop for a positive finding against the still-current listener and ports before discarding stale admission results. Prevent manual restoration from reopening that listener. Cover a delayed positive read crossing both a pending and a completed manual bump.

2. **Handle proven conflicts independently of the selected authority and unrelated unknowns.** Plan:1222–1231,1246,1356–1362,1368–1374 allows a passing manual origin on 443 when a foreign TCP forwarder occupies configured port 47812. Showing S10C while still admitting the manual origin contradicts R:365–372,382–386 and D:201, which require sign-out and tailnet shutdown. Also, Plan:1212,1234–1240 prescribes no bump for an unrecognized Funnel target even when another readable entry proves a foreign path at the confirmed manual origin. That skips the withdrawal at Plan:1247–1254 and allows readmission on a later CLI-absent start (R:512–534). Give confirmed conflicts precedence over admission and unknown-only outcomes. Preserve the distinction between a configured-port conflict and withdrawal of a failed manual confirmation. Make the missing-DNS case at Plan:1905 representable by retaining proven port conflicts separately from inability to verify ownership. Test both combinations at startup and live, including restart after manual loss.

3. **Separate ID validation from log redaction.** Plan:1454–1458,1838–1842,2231 requires the substring redactor to leave valid UUIDs unchanged. A valid v4 ID such as `12345678-abcd-4abc-8abc-abcdefabcdef` matches the eight-digit code pattern in its first field. The renderer uses `CorrelationId.create()` (`claude-rpc.service.ts:165`, `branded.types.ts:159–160`) and SDK prompts use `uuidv4()` (`permission-description.ts:197–199`). Plan:472–485,1471–1474 would close a valid RPC socket with 4400 or discard the first valid prompt answer (R:660–668,983–989). Validate protocol IDs independently, retain host correlation IDs, and redact or substitute unsafe values at every logging boundary, including `agent-rpc.handlers.ts:1311–1314` where the raw ID currently flows. Keep whole-code and token protections. Add deterministic numeric-run UUID cases to the dispatch and sink specs alongside the secret fixtures.

4. **Keep request handling side-effect free and revoke on confirmed runtime withdrawal.** Plan:813–829,1884,2220 runs observation before Host validation on every request. A loopback GET or HEAD with matching forwarded headers can cancel a code, withdraw authorities and persist suppression across restarts. R:583–594 forbids those state changes. The explicit no-bump branch also leaves authenticated sockets and credentials alive after an authority leaves the allowlist (R:515–534). Keep S0/E1 suppression. Make request observation diagnostic only, with ordinary Host, route and Origin checks intact. If retaining dynamic withdrawal, confirm it independently in the service, run the trust-loss revocation and persist suppression there. Cover unchanged settings, code and allowlist after GET/HEAD and socket closure and old-token refusal on confirmed loss.

## Implementation notes (non-blocking)

- **B1/B2/B5.** Keep status and reason unions in shared. Map both tailnet classes to one `OriginKind` at the origin-policy boundary. Keep suspension and restoration explicit on the allowlist port.
- **B2/B5.** Inject hub, cancellation and listener callbacks. Latch overflow from `feed(head)` before the upgrade callback and send 1009 once the WebSocket exists. Check backpressure against `ws/lib/websocket.js:144` and keep the real upgrade tests.
- **B4.** Read the SDK before-value with `ISdkPermissionHandler.getPermissionLevel()` (`permission.types.ts:171`, `sdk-permission-handler.ts:417`). Stop later work in a refused transaction and let the next independent queued call run.
- **B6/B9.** In H12 assert no automatic manual removal and no command offer before recheck. Keep positive display-only cases (D:274–278). Explicitly enable after metadata loss in H13.
- **Coordinator.** Keep S0 fixture replacement and the release constant update sequential after B3 (Plan:2079–2081). Preserve the ordered H-1 handoff and merged B8 ownership. Align E1's “unmeasured” wording at Plan:2004 with the S0 decision at Plan:1991–1996.
- **B5.** On uncertain marker clear, distinguish the current attempt's mandatory stop from the next process reading an already-cleared file after a durable bump (Plan:930–938,1333–1335).

Static review only. No builds, tests, Nx, verification wrappers, rendered checks or live Serve exercises ran.
