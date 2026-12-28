# PR #2084 · Bots phase 2b · T3 independent triage

Reviewed `feat/bot-continuation` at `87f57d3052` against `origin/main...HEAD`. P1–P6 follow `.ptah/tmp/findings-87f57.txt:79-84` in order. CR1 is the single CodeRabbit issue at lines 4–5. This was a static review of code, tests and file-scoped diffs. No tests were executed. The tests below are recommendations.

Paths use `RPC` for `libs/backend/rpc-handlers/src/lib`, `SDK` for `libs/backend/agent-sdk/src/lib`, `DB` for `libs/backend/persistence-sqlite/src/lib`, and `Chat` for `libs/frontend/chat/src/lib/services`. Plan references are to `implementation-plan.md` in this task.

## P1 · Listed bot session fails to open read-only — CONFIRMED, minor

The guard implements plan lines 229–231 correctly. It must reject ordinary resume. The defect is the missing first read in the ordinary list flow. Plan line 380 describes read-only access, and `context.md:99-105` brings the UI into this PR.

- Top-level bots are eligible for the workspace list. See `SDK/session-metadata-store.ts:3079-3101,3918-3919`, `RPC/handlers/session-list-query.ts:77-79` and `RPC/handlers/session-rpc.handlers.ts:751-766,813-846`. The load RPC only validates metadata (1046–1072).
- `Chat/chat-store/session-loader.service.ts:1397-1418,1702-1706` asks `chat:resume` for the initial tail and throws on failure. Even without activation, `RPC/handlers/chat-rpc.handlers.ts:407-432` checks both IDs before replay. The separate history RPC at 435–441 needs an existing cursor (`RPC/handlers/chat-rpc.schema.ts:258-265`). The tests at `RPC/handlers/chat-rpc.bot-guard.spec.ts:155-183,231-240` cover refusal and subsequent paging, leaving initial open uncovered.
- Impact is limited to that entry point. Talk to bot reads its own transcript (`libs/frontend/bots-ui/src/lib/bot-conversation.store.ts:755`).

**Minimal fix (M).** Keep the resume refusal. On `BOT_SESSION_OWNED` for a listed session, let the loader request the initial tail through `chat:history-page`. Make the cursor optional in `libs/shared/src/lib/types/rpc/rpc-chat.types.ts:700` and the RPC schema. In `RPC/chat/session/chat-history-read.service.ts:173-193` use the end of the session's own authorized transcript when no cursor is supplied. Mark the tab read-only and disable sends and follow-up adoption. Test list → open → older page in the loader and RPC specs, asserting no live query, adoption or send, and continued refusal of direct resume.

## P2 · Fresh ordinary chat during a bot-store fault — CONFIRMED, major

`Chat/message-sender.service.ts:988-1000` supplies a tab UUID, required by `RPC/handlers/chat-rpc.schema.ts:78-81`. The new check at `RPC/handlers/chat-rpc.handlers.ts:370-379` runs before start. A thrown link or provenance read records a failure (`RPC/bots/bot-session-ownership.guard.ts:172-193,271-276`). Known bot evidence wins (227–233). On failure, a tab alone needs a live record or trusted ordinary metadata (246–255,488–490). A fresh tab has neither. The guard spec at 196–251 and 289–345 explicitly distinguishes proven ordinary sessions from a refused brand-new tab.

This can block all fresh ordinary starts for the duration of a bot-store outage. Existing proven ordinary sessions can still pass. The SDK's unmarked-session warning and continuation at `SDK/sdk-agent-adapter.ts:1492-1504` and `SDK/helpers/sdk-query-options-builder.ts:1689-1701` are unreachable for that start. This conflicts with plan lines 79 and 177–185 even though the guard test codifies it.

**Minimal safe fix (M).** Give `chat:start` a separate degraded path in the handler and guard. If the only uncertainty is unavailable bot storage and no live, metadata or bot evidence exists, start with a fresh host-minted routing identity and keep the caller tab only for UI correlation. Bind that identity to the ordinary session in `RPC/chat/session/chat-session.service.ts`. Never treat an arbitrary supplied UUID as proof of freshness or allow an uncertain resume. Retain refusal for positive or conflicting evidence. Test a throwing repository and association separately, successful new start and follow-up, a supplied old bot ID that cannot address its existing query, and unchanged refusal on ambiguous resume/delete.

## P3 · Live config RPCs — CONFIRMED for configuration drift, minor

A local renderer can target a live bot. `RPC/handlers/config-rpc.handlers.ts:418-469,488-496,658-664` accepts yolo and auto-edit and can even select the first active session on an omitted ID. The transition check restricts remote callers (`RPC/remote-access/permission-transition-guard.ts:87-94`). `SDK/codex-app-server/legacy-session-controls.ts:117-139` updates the query and live level. `SDK/helpers/session-lifecycle/session-query-executor.service.ts:1995-2001` reads that level on each callback.

**The alleged policy bypass is refuted.** Plan lines 187–200 explicitly permit a user to raise the live level. The builder installs both the wrapper and first PreToolUse hook (`SDK/helpers/sdk-query-options-builder.ts:2064-2081,2217-2218`). Both call the same policy decision. Host denials, explicit denials, no-tools and deny-mode restrictions precede level handling (`SDK/permission/bot-run-policy-gate.ts:203-235,255-264,295-305`). The handler checks again at `SDK/sdk-permission-handler.ts:873-914`. A tool left undecided in ask mode can be auto-approved at yolo, or for eligible edits at auto-edit (1104–1134). Only calls reaching the prompt boundary get the bot no-prompt refusal (977–985). Denied Bash remains denied even after a live raise (`SDK/sdk-permission-handler.bot-policy.spec.ts:342-381`).

**The narrower issue** is that model and effort setters reach the live query outside the claimed configuration (`RPC/handlers/config-rpc.handlers.ts:240-268,1118-1141`, `SDK/codex-app-server/legacy-session-controls.ts:143-191`). The saved snapshot stays immutable while live execution can diverge from it. The handlers are unchanged from main, but this PR introduces the affected bot runs and their exact resolved configuration contract (`context.md:30-36`, `RPC/bots/bot-session-host.adapter.ts:173-185,258-270`). An implicit first-session toggle also lacks an explicit user choice of that bot.

**Minimal fix (S).** In the config handlers check bot ownership before session-targeted model/effort mutations, including fallback paths. Skip a bot chosen implicitly for a global toggle. Preserve explicit user level changes and the independent deny checks. Add config RPC tests with a live bot ID, no runtime or persistence calls for rejected overrides, an omitted target, explicit level change and an ordinary session control. Retain the live-raise policy test.

## P4 · Provenance exception interrupts ID resolution — CONFIRMED, minor

The PR inserts `botSessionAssociation?.get(tabId)` outside the rekey try block at `RPC/chat/session/chat-session.service.ts:899-917`. Optional chaining handles a missing service only. `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts:133-142,570-574` reads SQLite synchronously. A throw skips this subscriber's role transfer and pending-lineage deletion at 918–928. `SDK/helpers/callback-registry.base.ts:24-42` logs the failure and protects other subscribers, but cannot resume this one. The fault must coincide with ID resolution.

**Minimal fix (S).** Put the get and conditional rekey inside the same narrow try/catch and leave ordinary bookkeeping after it. In `RPC/chat/session/chat-session.bot.spec.ts` trigger ID resolution with a throwing get, verify a warning, no rekey, role transfer to the real ID, old role cleanup and pending-lineage removal. Repeat with a throwing rekey.

## P5 · MCP approval capabilities — CONFIRMED, minor

The builder knows bot status but omits it from the MCP call (`SDK/helpers/sdk-query-options-builder.ts:1813-1821,2466-2474,3264-3272`). The existing session credential sets cron approval true and browser approval true for non-gateway IDs (3304–3324). The new bot path uses a generated tab ID (`libs/backend/bots/src/lib/bot-run-pump.ts:887,999`), so it inherits ordinary interactive capabilities. Gateway sessions lose browser approval only. This is a new caller of unchanged credential logic.

In `libs/backend/vscode-lm-tools/src/lib/code-execution/browser-policy/browser-policy-guard.ts:173-178,397-434`, gateways are unattended. A normal top-level bot looks like a main session. With an accessible real profile, approval-required action, origin and approval provider, it can reach a human prompt. Approval is still required. Cron writes independently hit host denial (`SDK/permission/bot-host-denied-tools.ts:38-56`, `SDK/sdk-permission-handler.ts:988-991`), but the credential defeats the additional server check at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts:213`.

**Minimal fix (S).** Pass resolved `botSession.isBotSession` into `buildMcpServers`. Omit both approval grants for bots and preserve existing ordinary/gateway behavior. In `sdk-query-options-builder.bot.spec.ts` inspect issued credentials on start and resume, including auto mode. In the browser guard spec assert `approval-required-no-person` and zero prompt calls for an approval-required action. Verify the server denies cron writes with that binding.

## P6 · Live continuation after a failed permission reset — CONFIRMED, minor

`RPC/bots/bot-session-host.adapter.ts:258-270` supplies the initial level. In the new live reuse branch, `RPC/chat/session/chat-session.service.ts:2811-2842,2862-2880` skips a missing setter and rethrows a rejection only for `noTools`. An ordinary bot turn can still dispatch.

The simple stale-yolo explanation overstates the impact. `SDK/sdk-agent-adapter.ts:3395` delegates through `SDK/helpers/session-lifecycle-manager.ts:1177` to `SDK/helpers/session-lifecycle/session-control.service.ts:819-839`. It writes the callback level first and keeps the narrower level on rejection (`SDK/permission/child-limit-record.ts:140-153`). Interactive yolo and ask both map to SDK default. However, auto-edit maps to `acceptEdits` (`SDK/helpers/session-lifecycle/permission-mode-map.ts:22-29`). If the SDK rejects the change back to default, the prior query mode can still approve an in-root edit before the callback (`SDK/permission/sdk-permission-mode.ts:4-8`). P3's hard denials still apply. This requires a prior wider mode and a failed reset.

**Minimal fix (S).** In `continueBotSession`, when a level is required, return a pre-dispatch failure with `confirmedNotDelivered: true` on missing setter or rejection for every bot turn. Preserve drive-lock cleanup. Extend `chat-session.bot.spec.ts:599-642` with live auto-edit → ask, rejected setter, `noTools` false and zero sends. Cover missing setter and successful reset too.

## CR1 · Backup failure before schema 105 — OUT-OF-SCOPE-PRE-EXISTING, minor

The operational risk is real. `DB/migration-runner.ts:93-98` rejects a database newer than the bundled maximum. At 102–110,127–140,186–190,230–251 a failed snapshot disables rotation and migration proceeds. A 104 build can therefore refuse persistence after 105 commits even before any bot runs. This is a downgrade availability risk, without evidence of database corruption.

The scoped diff against `origin/main...HEAD` is empty for `DB/migration-runner.ts`, `DB/migration-runner.spec.ts` and `DB/backup.service.ts`. The existing test at `DB/migration-runner.spec.ts:408-426` explicitly requires continuation after backup failure. This PR adds the schema and registration (`DB/migrations/0105_bot_runs.ts:1-13`, `DB/migrations/index.ts:671-678`). It does not change the shared migration policy. Any verified-backup prerequisite belongs in a separate runner change across hosts. The size below estimates that separate work.

| id | verdict | severity | fix size |
|---|---|---|---|
| P1 | CONFIRMED | Minor | M |
| P2 | CONFIRMED | Major | M |
| P3 | CONFIRMED (configuration drift only) | Minor | S |
| P4 | CONFIRMED | Minor | S |
| P5 | CONFIRMED | Minor | S |
| P6 | CONFIRMED | Minor | S |
| CR1 | OUT-OF-SCOPE-PRE-EXISTING | Minor | M |

SUMMARY: 6 confirmed
