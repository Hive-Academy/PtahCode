# Brief G4b — G-ACP, G-LANE · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G4b.md`.

## Goal

ACP wire carries the credential kind from the id; Antigravity profile sanitizes env and adds `GEMINI_API_KEY` only for Gemini.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:87: | ACP wire | Carry explicit credential kind derived from id alongside ephemeral env at `[1758] B/provider-session-contracts/src/lib/provider-session.types.ts:101`, `[1758] B/acp-runtime/src/lib/acp-provider-session-runtime.ts:149`, `[1758] B/acp-runtime/src/lib/acp-vendor-profile.ts:97,235`. In `Y/antigravity-acp-profile.ts:65-67,310,330-337` / `[1758] Y/antigravity-acp-profile.ts:306-310,329-337` sanitize inherited env and overrides at final spawn, add `GEMINI_API_KEY` solely to Gemini. Choose auth by id. In `[1758] B/acp-runtime/src/lib/acp-session-runtime.ts:1126-1142` require advertised `gemini-api-key` and successful authentication before API session work, even if an existing CLI login would skip an auth challenge. Preserve CLI login and advertised `oauth-personal`. | Env presence and auth-challenge-only retries are unsafe selectors. Missing method → unsupported, missing binary → install agy, timeout → unavailable, actual auth rejection on open or later → mark this API revision rejected. Stop, sanitize and offer retry/replace/remove. No alternative auth attempt. |
- implementation-plan.md:104: **Tests** — `L/cli-adapters/antigravity-cli.adapter.acp.spec.ts:415-420` and `Y/antigravity-acp-profile.spec.ts:146-153` (also `[1758] L/cli-adapters/antigravity-cli.adapter.acp.spec.ts:415-424` and `[1758] Y/antigravity-acp-profile.spec.ts:136-160`) each **rewrite: inverted for antigravity-cli, kept for gemini-api**. Retain the positive assertions under Gemini. In `agent-process-manager.service.spec.ts`, `agent-lane-resume.service.spec.ts` and `ptah-cli-registry.spec.ts` test bare system, explicit API, resumed, unsupported, inherited and malicious override inputs. Capture all CLI child envs with the key saved. Assert no sentinel anywhere on CLI sign-in spawns and no `GEMINI_API_KEY` on agy CLI, exactly one allowed destination on the API launch.

## Acceptance criteria

- Parity 76,77,78. REWRITE `antigravity-acp-profile.spec.ts:136-160`: inverted for `antigravity-cli`, positive cases kept for `gemini-api`. Inherited sentinel `GEMINI_API_KEY` stripped on CLI spawns.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json
npx eslint libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
```
