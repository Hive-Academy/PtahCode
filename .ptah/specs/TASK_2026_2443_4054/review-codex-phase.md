# Codex phase review (D-61) · TASK_2026_2443_4054 · #1732

Reviewer: fresh-context Claude `code-logic-reviewer` subagent, read-only, range `00882e3a1a..HEAD`
(C-W1..C-W9, head `2047fd705f`). Verdict: no Critical, no confirmed Serious findings.

## Findings and disposition

| # | Severity | Finding | Disposition |
| --- | --- | --- | --- |
| 1 | Moderate | `auth-status-cache.ts:166-181` strips Codex evidence from any in-flight reply that crossed any `invalidate()`, including non-Codex callers (Anthropic key saves, scope changes, effective route). The card flickers to signed out. | Fix in C9a (separate Codex generation). Renderer part (treat `reason:'stale'` as keep last value) after C-W10. |
| 2 | Moderate | Two `auth:codexLogin` calls that both snapshot before enqueueing: the second waits behind the first login, then returns `confirmation-required`. | Fix in C9a (synchronous busy check at enqueue). |
| 3 | Moderate (defensive) | Login `perform` awaits `done` with no bound, so a foreign attempt state could hold the home queue forever. | Fix in C9a (ownership check + bound). |
| 4 | Moderate | `HostQueue` is shared only via `WeakMap<IStateStorage>`. Without a shared storage, instances do not serialize. | Check/fix in C9a. |
| 5 | Moderate (risk) | `codexApiSpendOwnerKey` equals the ChatGPT unknown-identity owner key (`unknownOwnerKey('openai-codex', home)`). | Accepted: D-75 chose this address to keep spend recorded before the split. Plan snapshots refuse non-account `openai-codex` owners, and ChatGPT entries never read spend. Cite in the PR. |
| 6 | Info | Capability timing: `LlmRpcHandlers` captures `RUNTIME_HOST_CAPABILITIES` once; Electron re-registers before phase-4 resolution, so the card shows today. Fragile ordering. | Confirm in the Electron visual review; no change. |
| 7 | Info | `cli-engine` resolves `SDK_CODEX_HOME_AUTH` lazily; benchmark lanes refuse if `platform-cli` does not register it. | Check in C9a. |
| 8 | Minor | `native-session-restore.ts` (~118-140) relabels a stored `openai-codex` identity with API-key billing evidence as `codex-api`. | Accepted: matches the D-73 evidence projection; `admit` gates every turn. |
| 9 | Minor | A transient `unknown`/`busy` probe makes `requireChatPayer` kill the context. | Accepted: fail-closed. |
| 10 | Minor | `staleHome` hides a revision bump when the generation changed. | Accepted: renderer re-reads before any command (`confirmedCodexCommand`). |

Checked and fine: per-dispatch admission on chat, lane and background paths; `forCodexActivation`
revision checks; no raw key, home path or provider text in Codex replies, logs or Sentry;
stale-revision and wrong-letter refusals return before any mutation; `afterStorage` rechecks; no
D-12 fallback in `resolveNativeSessionProvider`.
