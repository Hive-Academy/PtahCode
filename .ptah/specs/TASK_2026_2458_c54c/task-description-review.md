# Gate 1 requirements review

Artifact: task-description.md  
Revision 3  
Author family claude  
Reviewer family codex  
Round 3

## Verdict: APPROVED

## Round 2 disposition

Eight findings resolved, one partial in P3, none open. Both minor notes resolved.

| Round 2 item | Status | Revision 3 evidence |
| --- | --- | --- |
| 1. Shared or reassigned origin | Resolved | R-P1-28/29/34 and SEC-08/24 require managed exclusivity or explicit desktop trust, invalidate old credentials on detected loss and test HTTP and WSS after recovery. The replay window and limits of polling are explicit. |
| 2. Pending sign-out | Resolved | R-P1-03/28/30 gate every enable and automatic start before bind or publication. Tests include restart off, repeated failure, marker clear failure and recovery. |
| 3. Forwarded Host | Resolved | SEC-02/03 and RT-03/05 require matching canonical authorities, handle default 443 and reject rewritten Host with tailnet Origin. A rewriting proxy blocks tailnet rollout pending review. |
| 4. Auto-approve | Resolved | R-P1-21 case 11, SEC-12 and §12 deny both settings writes and agent patches containing the field, including mixed requests. Desktop behavior stays intact. |
| 5. Unsafe removal advice | Resolved | R-P1-07/08/29 suppress removal on uncertain ownership. Manual removal requires a fresh target check or explicit desktop confirmation after inspection. Tests cover commands and copy actions. |
| 6. Retry precedence | Resolved | R-P1-11/24/25 prioritize explicit close codes, including pre-auth 4429. A successful probe after an ambiguous failure permits bounded retries. |
| 7. Prompt fixtures and logs | Resolved | R-P1-32 and SEC-16 race distinct valid answer maps for questions and allow/deny for permissions. Logs exclude both winning and losing payloads. |
| 8. Same-device replay | Partial | R-P3-04 adds random stream IDs, device ownership, a single live holder and snapshot fallback. The swap test covers live holders only. Two disconnected streams still satisfy the same owner check. |
| 9. Integration sync | Resolved | R-PG-04 follows D11 through a reviewed, green sync PR into the integration branch. R-PG-03 reserves the final merge for the user. |
| Minor 1. Route precedence | Resolved | R-P1-09 checks Host, path, method, then Origin. The examples distinguish 404 from 405. |
| Minor 2. Startup config | Resolved | R-P1-14 requires config exclusively in `auth:ok` before Angular startup and checks the route sweep. |

## Findings

No Blocking or Serious defect makes P1 unsafe or unbuildable under the stated trust assumptions. The remaining replay issue belongs to P3. P1 reloads after reconnect.

## Architecture notes (non-blocking)

- **P3 stream resumption.** Disconnect both tabs of one device at equal sequence numbers, queue different targeted events, then exchange complete cursors. Neither stream has a live holder. If tab isolation is required, verify a separate per-tab proof on resume and send an authorized snapshot on mismatch. Claim the stream atomically before replay. Also cover a duplicated tab with copied storage.
- **R-P1-34 and T5.** Make loopback credentials valid only for the listener instance that issued them. A crash can skip shutdown revocation. Test abrupt termination and restart with the port free again. Reject the prior loopback token before serving requests while preserving eligible tailnet tokens.
- **R-P1-28/34.** Treat the 180-second freshness timeout as temporary suspension, consistent with test 9. A confirmed origin change triggers durable revocation. Persist the last verified authority across quit so a DNS change is detectable even after mapping removal. Exercise CLI recovery and manual-to-managed transitions.
- **R-P1-21 and SEC-12.** Keep the stricter refusal until the reader audit and tests in §12 are complete. If the key affects autonomy, align SEC-12 with the normalized rule before permitting any writes. The deprecated field alone cannot establish the setting's effect.
- **P1 exit.** Keep the real second-device Serve exercise in §6.1. Record the forwarded Host, successful WSS authentication, prompt outcomes, desktop convergence, revoke and disable without recording secrets. A local-only result cannot satisfy the tailnet exit criterion.

## Decisions

- Accept D-06 as a conservative design choice. Explicit disable releases the origin and signs out every device with advance warning. Normal quit preserves eligible tailnet pairings subject to preflight. This distinction is consistent with desktop revocation and unattended restart.
- Preserve the four phases, Ptah-managed HTTPS Serve, IPv4 loopback only, no Funnel, manual setup guidance and desktop-equivalent approvals. D8 permits prompts in a desktop-selected yolo session while preventing remote selection. P1 revoke-all and P4 individual revocation fit the phase split.
- Static review against context, D8/D11 and research §§8–9. Ptah grep confirmed the RPC registrations in `rpc.types.ts:3939,4053,4136,4138`, the setting and default in `file-settings-keys.ts:110,366` and the optional field in `rpc-agents.types.ts:754`. No matching CLI requirements-review skill was available. No builds, tests or live Serve checks ran.
