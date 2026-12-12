# Brief G8b — G-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G8b.md`.

## Goal

Native card state resolver (G1-G13, A1) and settings state join by id and mapped slot.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings.types.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:95-118,180-203`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:144: | F1 grid | `C/providers-settings-state.service.ts:661-736`, `[1758] C/providers-settings-state.service.ts:691-740`, `[1758] P/provider-connection-options.ts:4-15`, `P/providers-settings.component.ts:276-278,324-333,381-456,482-493,870-884,1135-1167`. Bypass the profile-status visibility filter for the pair. Join by `entry.id` for native status, by mapped physical slot for API `hasKey`, hint and unreadable. Emit each descriptor once even absent. `CONNECTION_PAIRS` defaults to `[anthropic, claude-cli]`, `[gemini-api, antigravity-cli]`, then in C-VIEW `[codex-api, openai-codex]`, remaining registry order. `orderConnectionsByPair(list, activeId)` promotes usable active pair and member. Filter per name/id without ghost partners. Exclude setup-only from configured count. | Global active sorting separates partners. Keep loading, list failure/Retry, no matches, legend, wizard, scoped deep links and unrelated providers functional. |
- implementation-plan.md:145: | F1.2 pure state | Extend `[1758] P/provider-connection-card.state.ts:50-90,129-180` with a pure native resolver. Return status text, tone, dot/spine, credential, last check, one action, Used By visibility/count, picker availability/reason and active flag. Bind identical result in `P/provider-connection-card.component.ts:186-199,229-274,297-302,433-435,488-516` and `D/overview-tab.component.ts:201-236`. Preserve existing generic resolver. | Separate templates drift. Apply latest evidence first, then §6 precedence blocked-main overlay > unreadable > state > hint. Hide active state unless verified usable. Busy guards prevent duplicate requests, older replies cannot undo failures. |
- implementation-plan.md:146: | §6.1 all rows | `design-spec.md:105-117` is the field-by-field fixture. G1 absent Add, G2 saved unchecked Check, G3 checking preserves time, G4 connected, G5 ready selected, G6 deferred “Key checked on open” with picker note. G2/G3/G6 eligible absent contrary evidence. G7 rejected Replace, G8 missing agy install/Check again, G9 unsupported/timeout Retry, G10 unreadable Retry, G11 status unavailable Retry without false zero. G12 overlays selected G1/G7–11 and preserves action. G13 unsupported disabled. | A stored key alone never proves auth. Keep newer rejection through unsuccessful rechecks. G6 cannot spend to preflight. |
- implementation-plan.md:148: | D-14 hint | `P/connection-usage.ts:89-122`, `C/providers-settings-state.service.ts:914-944`, `design-spec.md:184-199,398-405`. A1 requires readable stored sibling plus a confirmed effective driver, effective setup/curator/enhancement pin or named assignment on this CLI in displayed scope. Exclude system-only, loading/error/incomplete, removed/unreadable key and no remaining use. `ptah-sibling-key-hint` takes variant card/alert/pointer, providerLabel, targetId, emits `openRequested`. Add `siblingKeyHint` and `siblingHintRequested` to card. | Existence-only hints mislead. Use exact §8.2 third line and compact info alert in CLI Overview and Credentials. Replace old editor with pointer when no alert. “Open Gemini API” only opens its Credentials. No mutation. |

## Acceptance criteria

- §6.1 G1-G13 as explicit field fixtures; precedence blocked-main overlay > unreadable > state > hint; parity 93,96; hint trigger per §8.1. Do not touch `signInMode` (C6a/C6b own it).
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-settings.types.ts
```
