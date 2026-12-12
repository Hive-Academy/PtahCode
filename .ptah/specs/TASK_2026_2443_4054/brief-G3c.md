# Brief G3c — G-KEY · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G3c.md`.

## Goal

Effective route and connection check branch on exact connection before profile status; separate agy install, CLI login and Gemini key evidence; deferred check allowed.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:71: | F1.2–4, F3 | Modify `H/effective-route-method.ts:174,205-207,241`, `R/handlers/connection-check.ts:69,79-80,208,219` and `[1758] H/effective-route-method.ts:149-178,204-220,238-245`, `[1758] R/handlers/connection-check.ts:79-80,186-219`. Branch on connection **before** profile status, generic secret probes or draft verification. Separate agy installation, CLI login and Gemini key evidence. A check can report dependency and saved key, defer actual auth until explicit session open. | A shared agy positive probe would falsely connect both. Keep checks by id, revision and time. Late success cannot erase rejection. No pre-open paid prompt or invented endpoint. |

## Acceptance criteria

- F1.2-4, F3, parity 96: one positive agy probe never connects both; late success cannot erase rejection; no pre-open paid prompt.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts
```
- Coordinator (D-29): use the committed host-only `NativeApiKeyAccess` (exported from `@ptah-extension/auth-providers`): `status(providerId)`, `revision(providerId)`, `save(slot, value)`, `delete(slot)`, `forLaunch(providerId, expectedRevision)`. Key writes and deletes go through save/delete so the revision advances. Never send the secret to the renderer or a log.
