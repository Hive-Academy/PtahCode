# Brief G8a — G-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G8a.md`.

## Goal

Pure `credentialLabels(id)` (design §7) and `CONNECTION_PAIRS` / `orderConnectionsByPair`.

## Write set (only these)

- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/connection-credential-labels.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/index.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:46-79,161-179`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:144: | F1 grid | `C/providers-settings-state.service.ts:661-736`, `[1758] C/providers-settings-state.service.ts:691-740`, `[1758] P/provider-connection-options.ts:4-15`, `P/providers-settings.component.ts:276-278,324-333,381-456,482-493,870-884,1135-1167`. Bypass the profile-status visibility filter for the pair. Join by `entry.id` for native status, by mapped physical slot for API `hasKey`, hint and unreadable. Emit each descriptor once even absent. `CONNECTION_PAIRS` defaults to `[anthropic, claude-cli]`, `[gemini-api, antigravity-cli]`, then in C-VIEW `[codex-api, openai-codex]`, remaining registry order. `orderConnectionsByPair(list, activeId)` promotes usable active pair and member. Filter per name/id without ghost partners. Exclude setup-only from configured count. | Global active sorting separates partners. Keep loading, list failure/Retry, no matches, legend, wizard, scoped deep links and unrelated providers functional. |
- implementation-plan.md:147: | Labels and layout | Implement `credentialLabels(providerId)` with §7 names, badges, subtitles, picker, Used By, route, drawer heading/subtitle, auth mode, credential, billing and dashboard title plus safe state/account details. Gemini shows GA, API key, API key · pay-as-you-go. Antigravity shows CLI, CLI sign-in · Antigravity CLI. Use `ptahCardGrid` 27rem with 1/2/3 at 54/81rem, action cluster below provenance under 26rem. Blocked “Main agent · Needs attention · {state label}” full width. | Billing-derived labels drift. Status stays text, one inline action. Keep visible names, accessible status and non-color cues at narrow widths. |

## Acceptance criteria

- Parity 94,95: §7 strings exact; pairs `[anthropic, claude-cli]`, `[gemini-api, antigravity-cli]`, then registry order.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
npx eslint libs/frontend/core/src/lib/services/connection-credential-labels.ts libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts libs/frontend/core/src/index.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts
```
