# Code Logic Review — `TASK_2026_2398_52a5` second PR #1676 follow-up

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 1 |
| Failure modes found | 1 residual |

This scoped review covers the fixes for CodeRabbit comments 4809292679 and 4809292681, including both subsequent catalog revisions. The host now waits on the unique nonsecret subject of the credential issued for one Codex opening (`codex-chat-host-ports.ts:375-427,566-586`). HTTP carries the authenticated subject into a separate observer key (`mcp-caller-token-registry.ts:220-253`; `http-server.handler.ts:676-708`), and subject-keyed waits no longer depend on wall-clock ordering (`mcp-attachment-observer.ts:74-81,135-162`). The old chat's response cannot open the new chat's gate even when request timestamps coincide.

## Five logic questions

### 1. How does this fail silently?

The reviewed catalog path no longer reports readiness from another opening: subject is part of the observer key, and the host verifies the returned subject and catalog event (`mcp-attachment-observer.ts:74-81,142-162`; `codex-chat-host-ports.ts:573-586`). A missing or malformed catalog resolves as false after timeout or abort (`mcp-attachment-observer.ts:147-170`; `codex-chat-host-ports.ts:585-586`). No silent-success path was established within these fixes.

### 2. What user action produces unexpected behaviour?

Beginning a Codex lane task with an existing root path such as `/tmp` now sends text when no skill matches (`codex-app-server-lane.adapter.ts:1109-1165`). A task beginning with a nonexistent root path such as `/new-project` can still be refused as an absent skill because the adapter has no explicit command-intent input (`lane-command-filter.ts:20-25`; `codex-app-server-lane.adapter.ts:1111-1113,1159-1164,1193-1203`).

### 3. What input data produces a wrong answer?

Two valid credentials for one tab, workspace and profile carry different subjects, so equal `requestedAt` values cannot cross-admit (`mcp-caller-token-registry.spec.ts:196-214`; `mcp-attachment-observer.spec.ts:204-223`). Unknown leading `/token` remains textually ambiguous when it is not an existing root path (`lane-command-filter.ts:20-25`).

### 4. What happens when a dependency fails?

An existing path survives a native skill lookup error as text; a real skill still wins, while a truly absent slash skill retains its bounded first-turn retry and refusal (`codex-app-server-lane.adapter.ts:1117-1165`; `codex-app-server-lane.adapter.spec.ts:397-429,487-510`). Catalog waiters resolve undefined on abort, timeout or port close (`mcp-attachment-observer.ts:147-170,312-343`); the host returns false rather than starting the turn (`codex-chat-host-ports.ts:573-586`).

### 5. What is missing that the requirements never mentioned?

The lane task and continuation inputs contain only text. A typed slash-command intent would distinguish unknown commands from paths without a filesystem heuristic (`codex-app-server-lane.adapter.ts:1193-1199,1325-1333`). The catalog gate's per-opening identity is now explicit and does not need a wall-clock cutoff (`codex-chat-host-ports.ts:573-584`; `mcp-attachment-observer.ts:142-145`).

## Failure modes

### Unknown leading path refused as a skill

- Trigger: A first turn or continuation begins with a nonexistent single-component root path, for example `/new-project`.
- Symptom: The lane refuses it as a missing skill; on the first turn the context closes.
- Evidence: `lane-command-filter.ts:20-25`; `codex-app-server-lane.adapter.ts:1111-1113,1159-1164,1193-1203,1325-1333`.
- Current handling: `existsSync` exempts existing root paths only.
- Recommendation: Carry explicit slash-command intent from the caller in a later contract change. The current guard is a bounded fix for the reported `/tmp` case.

## Blocking issues

None established in the reviewed paths.

## Serious issues

None remain. Old and new chat catalog events are separated by unique credential subjects, including when their request timestamps are equal (`mcp-attachment-observer.ts:74-81`; spec `:204-223`).

## Moderate and minor issues

- Moderate: A nonexistent `/token` path remains indistinguishable from a missing slash skill (`codex-app-server-lane.adapter.ts:1111-1113,1159-1164`).
- Minor test limit: The old-attachment timestamp test records stale completion before new completion (`mcp-attachment-observer.spec.ts:190-199`); the subject-isolation test does prove same-millisecond separation (`:204-223`).

## Data flow

1. Codex host issues a distinct credential subject per opening and retains its release callback (`codex-chat-host-ports.ts:375-427`) — OK.
2. Token registry authenticates the bearer and returns its nonsecret issue subject (`mcp-caller-token-registry.ts:220-253`) — OK; tests confirm no bearer token appears in the result (`mcp-caller-token-registry.spec.ts:196-214`).
3. HTTP captures request time before asynchronous tool listing and records a successful catalog under generic and subject-specific keys (`http-server.handler.ts:627-628,676-708`) — OK for existing observers and the new gate.
4. Observer includes subject in its key and ignores a wall-clock cutoff for subject-keyed waits (`mcp-attachment-observer.ts:74-81,135-162`) — OK for equal timestamps and backward clock changes.
5. Host waits on its issued subject and checks the returned subject (`codex-chat-host-ports.ts:566-586`) — OK for the reviewed stale-response race.
6. Codex lane looks up a real native skill first, then sends an existing absolute path as text (`codex-app-server-lane.adapter.ts:1105-1165,1193-1207`) — OK for the reported case.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Old catalog response must not open next same-tab chat | COMPLETE | Unique subject keys and deterministic equal-timestamp regression (`mcp-attachment-observer.spec.ts:204-223`). |
| Valid subject catalog must survive backward clock change | COMPLETE | Host passes no cutoff; subject wait ignores a supplied cutoff (`codex-chat-host-ports.spec.ts:573-603`; `mcp-attachment-observer.spec.ts:204-223`). |
| Authenticated HTTP request must carry its opening identity | COMPLETE | Registry and handler tests (`mcp-caller-token-registry.spec.ts:196-214`; `http-server.handler.spec.ts:1463-1475`). |
| Existing `/tmp` path must not close Codex lane | COMPLETE | First-turn and continuation regressions (`codex-app-server-lane.adapter.spec.ts:487-510,2520-2531`). |
| Explicit absent slash skill must still refuse | COMPLETE | First-turn refusal tests (`codex-app-server-lane.adapter.spec.ts:375-409`). |
| Unknown leading path must always remain text | PARTIAL | No explicit intent contract; only existing root paths are exempt. |

Implicit requirement left for follow-up: typed slash intent.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Old response arrives after new opening in same millisecond | YES | Separate credential-subject keys (`mcp-attachment-observer.spec.ts:204-223`) | None for this case. |
| Old credential remains live while new chat opens | YES | Different subjects prevent cross-admission (`codex-chat-host-ports.ts:375-427`; `mcp-attachment-observer.ts:74-81`) | Old token should still be revoked on close. |
| Subject request timestamp precedes a supplied cutoff | YES | Subject key ignores cutoff (`mcp-attachment-observer.ts:142-145`; spec `:204-223`) | None for this case. |
| Real `/tmp` skill and `/tmp` path both exist | YES | Skill lookup wins (`codex-app-server-lane.adapter.spec.ts:500-510`) | None for this case. |
| `/new-project` does not exist | NO | `existsSync` false (`codex-app-server-lane.adapter.ts:1111-1113`) | Missing-skill refusal remains. |

## Verification evidence and limits

The implementation workers reported focused Jest and scoped lint/typecheck passes for `cli-agent-runtime`, `rpc-handlers`, and `vscode-lm-tools` under the repository verify lock. The coordinator reported that the final subject-only host and observer tests passed. I read the changed authentication, HTTP, observer, host-gate and Codex lane call paths and their cited tests. I did not run a new test or paid provider call. A scoped `ptah_get_diagnostics` call for four production files returned unavailable after a 45-second TypeScript timeout, so it is not counted as a pass. This verdict is scoped to the two review comments, not all files in PR #1676.

## Decisions

The existing-path guard is accepted as a bounded mitigation because a full slash-intent contract is a separate reversible change. The per-opening subject is accepted as the catalog identity because it survives equal timestamps, overlapping old-token requests, and wall-clock shifts.

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH for same-opening catalog isolation; MEDIUM for the frequency of unknown leading paths.
- Top risk: An unknown leading `/token` still lacks explicit path-versus-skill intent.
- What a robust follow-up would add: a typed slash-command intent contract.
