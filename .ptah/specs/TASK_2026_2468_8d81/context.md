# TASK_2026_2468_8d81 — POST /api/pair answers 400 after the code matches

Program: TASK_2026_2458_c54c (remote access). Related: TASK_2026_2466_f5f4 (P2).
Worktree: `.claude-worktrees/fix-pairing-400-after-code-match-e0f192608ad9`
Branch: `fix/pairing-400-after-code-match`

## Classification

- Type: BUGFIX
- Depth: Partial (known area, unknown root cause; the first phase is a diagnostic phase)
- Phase-kind flow: `research` (static trace) -> `implement` (diagnostic) -> real-run observation ->
  `implement` (fix) -> `review` -> `tests` -> `completion`
- Gate 0.1: CLI lanes `enabled`; approval mode `lane-review`.
  `ptah_agent_list` rows: codex installed, weekly 66%, confirmed room; claude installed, limits not
  tracked; grok installed, no usage source; llama code available, confirmed room;
  kimi AT LIMIT (monthly); antigravity Claude/GPT AT LIMIT (weekly).
  Execution-preference memory search returned no hits, so the no-preference default applies.

## Symptom

`POST /api/pair` answers HTTP 400 with the body `{"reason":"rejected"}` after the user types the
correct pairing code. Earlier rounds on this branch recorded HTTP 200 for a direct loopback pairing
(`p2q1-real-pairing-proof.json` in TASK_2026_2466_f5f4), so the failure depends on real application
state or on the request authority, not on the happy path that the unit tests already cover.

## Seven paths answer 400 `rejected`

All of them end with the same status and the same body, and none of them writes a distinguishing
log event. `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts`:

| Id | Location | Condition |
| -- | -------- | --------- |
| A | line 105-107 | `manager.attempt()` returned `ok: false` (wrong code, wrong scope kind, wrong tailnet authority, or the attempt budget) |
| B | line 125 | `store.createDevice()` threw `AdmissionClosedError` (`device-store.ts:199`: epoch moved or `canAdmit()` is false) |
| C | line 132 | `!admission.isCurrent(generation)` |
| D | line 133 | `unavailable()` — `admission.denyAll` or `!isAccepting(listenerInstanceId)` |
| E | line 134 | `manager.generation !== attempt.generation` |
| F | line 135 | `store.epoch !== epochAtCompare` |
| G | line 136 | `res.destroyed` |

Paths C to G share one `||` expression, so the first true condition wins and nothing records which
one it was. This opacity is the reason the root cause is still unknown after several rounds.

## Working hypotheses

- **H1 — path A, scope mismatch.** `PairingCodeManager.attempt()` treats a correct code with the
  wrong scope as an ordinary failure (`pairing-code-manager.ts:83-102`). The code carries
  `{ kind: 'loopback' }` or `{ kind: 'tailnet', authority }` from `PairingStatus.issue()`
  (`remote-access-status.ts:154-175`), and the request carries the authority class that
  `AllowedAuthorities.matchHost()` derived from the `Host` header. A code issued for the loopback
  URL cannot pair a request that arrives with a tailnet `Host`, and a tailnet code must match the
  exact host and port. Tailscale serve makes this likely: the port that `parseOrigin()` derives from
  the issued URL and the port in the forwarded `Host` header do not have to agree.
- **H2 — path D or C/F, a listener restart or a sign-out during the exchange.**
  `RemoteAccessService.preflight()` builds a new `AllowedAuthorities` and a new `HttpHost`
  (`remote-access.service.ts:319-321`). An in-flight request on the old listener survives
  `server.close()`, so `isAccepting(listenerInstanceId)` turns false while the exchange is running
  and path D answers 400.

## Plan

1. **Diagnostic (Batch 1).** Give every 400 path a distinct host-side reason and one log event that
   names the stage. No secrets, no code material, no authority values beyond the class. Unit tests
   must cover every stage.
2. **Observation.** Rebuild Electron, run a real loopback pairing and a Tailscale serve `Host`
   header case, and read the stage from the host log.
3. **Fix (Batch 2).** Repair the named root cause with a failing-first regression test.
4. **Proof.** Real loopback pairing with HTTP 200 and `isRemoteClient === true`.

## Constraints

- Focused checks only: `npx jest --config ... --runTestsByPath`, `npx tsc --noEmit --project ...`,
  `npx eslint <files>`. No `npm run verify` full gate. CLI lanes never run `nx`.
- No account names in home paths inside committed files. Use `dev` or `<user>`.
- Never read or print keys, tokens or token files. Never touch the running application.
- No force push, no merge.
