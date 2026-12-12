# Brief G8d — G-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G8d.md`.

## Goal

Move the Gemini key editor to the `gemini-api` drawer (`GeminiApiKeyBlockComponent`); credentials tab picks the API view by exact id; CLI drawer shows a pointer.

## Write set (only these)

- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts`
- delete (move): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/antigravity-api-key-block.component.ts`
- delete (move): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/antigravity-api-key-block.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:268-299`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:149: | F2 editor | `D/credentials-tab.component.ts:136-150,413-416`, `D/antigravity-api-key-block.component.ts:36-105,126-202`, `[1758] D/connection-kind.ts:17-24,47-52`, `P/connection-detail-drawer.component.ts:216-259`. Choose API views by exact id before the provider-session branch at `[1758] D/credentials-tab.component.ts:413-417`. Modify `[1758] D/overview-tab.component.ts:185-196` to avoid a mask overriding row-specific copy. Route shared tier read/write/undo at `[1758] D/models-tiers-tab.component.ts:123-145` through the catalogue helper while retaining connection context. API tabs Overview & Used By, Credentials, Models & Tiers. No Accounts, Advanced or Claude defaults. Keep CLI install/sign-in/Check again. Show sibling links, common models note and unsupported tiers. | A generic provider wizard can change selection. Mount the key editor only under its API id. Preserve docs links, Google metering, encrypted-storage hint, masked floating field, placeholder, draft-only reveal and §10 errors. |
- implementation-plan.md:150: | Commands and focus | `P/providers-settings.component.ts:1244-1298`, `H/connection-settings-methods.ts:45-77`, `design-spec.md:249,274-289,309-349`. Enter and Save share one trim/nonblank busy guard. Replace starts empty, cancel clears and hides. G removal states Gemini stops and CLI continues. Refresh only affected checks plus dependent views. | Keep failed draft, focus field, show safe alert. Unreadable allows Retry/Replace/Remove. Delete failure retains prior status or reloads. Cancel confirm does nothing. Success clears draft. Announce progress/status, restore check trigger, replacement control or empty field as appropriate. |

## Acceptance criteria

- Parity 51,58,59,61-64,67: same form rules (trim, Enter=Save one write, reveal draft only, Replace starts empty); removal copy says the CLI continues. The file move is not a capability removal.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts
```
