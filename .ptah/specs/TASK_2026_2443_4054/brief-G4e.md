# Brief G4e — G-ACP · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G4e.md`.

## Goal

Open request threads seed id and an id-gated launch callback; Electron composition reads the `antigravity` slot only for `gemini-api`; pool/attach/prewarm keys include id and revision.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:85: | Open request | `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts:68,289,307`, `[1758] R/chat/provider-session-host/provider-session-chat-host-ports.ts:161-173`, `[1758] R/chat/provider-session-host/provider-session-open-request.ts:68,99,220,272-307`. Thread seed id into input, replace `apiKeyEnv(input.profile)` with an id-gated launch callback. Include id and non-secret revision in pool, attach and prewarm keys. | Profile-only reuse mixes simultaneous same-model sessions. Reject stale revision at dispatch, retire old workers before next run. |
- implementation-plan.md:86: | Electron composition | `apps/ptah-electron/src/di/provider-session-composition.ts:522-531`, `[1758] E/provider-session-composition.ts:165,475-476,524-531`. Only Gemini may read `getProviderKey('antigravity')`. Obtain trimmed secret at native launch, bind spend owner from that same value. Standalone path is G-LANE. | An absent callback, blank/unreadable secret or stale binding blocks API launch. Never prewarm Gemini from a CLI sign-in. CLI path never touches this slot. |
- implementation-plan.md:88: | Role execution | Register a separate Gemini binding sharing the agy profile at `[1758] E/provider-session-composition.ts:165,475-476`, `[1758] K/background-approval-sink.ts:8-17`, `[1758] K/provider-session-background-runner.ts:48,145,199,281-310,418-430,471,505`. Apply same connection-aware key callback, mode, permissions, effort parsing, MCP prefixes and error classification. Check readiness in `[1758] G/background-run/background-eligibility.service.ts:62-74`. | Reusing an entire CLI binding loses API authorization. Deny missing runner or restricted tool mode before a prompt. No generic SDK execution. |
- implementation-plan.md:90: **Tests** — `workspace-provider-profile-resolver.spec.ts`, `provider-session-execution.spec.ts`, `provider-session-open-request.spec.ts`, `provider-session-composition.spec.ts`, `acp-session-runtime.spec.ts` and `provider-session-background-runner.spec.ts`. For `[1758] R/chat/provider-session-host/provider-session-open-request.spec.ts:107-131` and any composition spec with the same profile-based injection expectation, **rewrite: inverted for `antigravity-cli`, positive injection kept for `gemini-api` only**. Assert no key callback or `GEMINI_API_KEY` for the CLI id. Assert a lazy call with `gemini-api` and child-only injection on the API path. Cross both ids with simultaneous same-model opens, warm attach, restart, next turn after replace/delete, inherited sentinel env, absent binary/method, timed out, rejected and valid auth. Compare actual child options and ACP transcript, including every supported role. Check zero CLI slot calls using a getter that throws if touched.

## Acceptance criteria

- Parity 14,77. REWRITE `provider-session-open-request.spec.ts:107-131` and matching composition expectations: inverted for `antigravity-cli`, positive injection kept for `gemini-api`. A throwing getter proves zero slot reads for CLI; same-model opens do not share a pool entry.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts
```
- Coordinator (D-30): G3b advances the shared NativeApiKeyAccess revision on each Gemini key save/delete but retires no warm session. This batch owns that: a pool/attach/prewarm entry whose key revision differs from the current revision must not be reused for a new open; add a spec case.
- Coordinator (D-31): G4c makes the ACP runtime emit a sanitized auth-required outcome (typed, no provider text) when agy rejects the Gemini key, on open or later, and blocks reuse of that session. G4e owns the host side: when a `gemini-api` session ends with that outcome, record the rejection for `gemini-api` against the revision used at launch (the `expectedRevision` passed to `NativeApiKeyAccess.forLaunch`) through the existing connection check recorder, so a later key save (new revision) clears it and a late success for the old revision cannot erase it. Read G4c's report for the exact outcome type. Missing `gemini-api-key` method = unsupported, handshake timeout = unavailable; neither marks the key rejected. Add spec cases.
- Coordinator (D-32, from G4d): in apps/ptah-electron/src/di/provider-session-composition.ts, register the background provider entry `providers['gemini-api']` so Gemini API background runs are admitted. Its launch env comes only from `NativeApiKeyAccess.forLaunch('gemini-api', revision)` with the revision read at dispatch (never a generic key read, never for `antigravity-cli`). `antigravity-cli` background stays CLI sign-in with no key env. Read report-G4d.md for the runner/sink contract. Add a composition spec case for each id.
- Coordinator (D-32b, from G4d item 2): a `gemini-api` BACKGROUND run whose key agy rejects also records the rejection for `gemini-api` against its launch revision (same recorder and rule as D-31). The runner's `apiKeyEnv` callback does not return the revision, so the composition keeps the revision it passed to `forLaunch` and records on the runner's auth failure for that run. Add a spec case.
