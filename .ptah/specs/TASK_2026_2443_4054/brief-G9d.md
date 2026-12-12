# Brief G9d — G-USE · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G9d.md`.

## Goal

Chat view and sender use the exact current or restored id; settings Used By rows and overview counts.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/components/templates/chat-view.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/services/message-sender.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:162: | F5 main agent | `P/main-agent-options.ts:64-92`, `P/main-agent-reassign-popover.component.ts:121-125,194-199,592-613`, `[1758] C/providers-connection-setup.service.ts:219,250,303-344,640,1044`, `C/providers-commit.service.ts:287`, `P/main-agent-section.component.ts:154-165`, `[1758] F/chat/src/lib/components/templates/chat-view.component.ts:479-505` and `[1758] F/chat/src/lib/services/message-sender.service.ts:401`. Show §7 labels from exact current or restored id. Keep eligible choices separate, use native path for scoped save, reload, override clear, defaults, model and effort. | Model or auth-mode joins merge choices. Preserve broken current driver with recovery, refuse ineligible new selections. A failed save retains prior assignment. |
- implementation-plan.md:163: | F6 Used By | `[1758] P/connection-usage.ts:47,84-113`, `[1758] P/provider-consumer-rows.ts:274-281`, `P/providers-settings.component.ts:472-477,535,987-1013`, `D/overview-tab.component.ts:201-236`. Share one scoped consumer projection across badges, hints, links and rows. Key by effective connection, distinguish pinned/follow-main, named and system. | A raw selection count misses inherited consumers. Preserve blocked names and deep links. Loading, incomplete, error with Retry and confirmed zero remain distinct. |

## Acceptance criteria

- Parity 102: loading, incomplete, error with Retry and confirmed zero stay distinct; blocked names and deep links kept.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/components/templates/chat-view.component.ts libs/frontend/chat/src/lib/services/message-sender.service.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts
```
- Coordinator (from G9f, D-55): `ProvidersSettingsStateService.planAccounts()` (core) now returns `{ providerId, owner, selected }` rows for the effective Settings connection, deduplicated by connection and opaque owner key (same-home Codex spend resolves to `codex-api`). No Settings template reads it yet. Wire it where Settings shows usage for an API connection (plan :166 "Reuse apiKeyUsageOnly view for ... Settings"): one row per owner, navigate by each row's `providerId`, keep stale or inactive siblings visible, never show a raw key or key prefix. Read report-G9f.md and report-G9e.md.
