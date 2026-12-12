# Brief G8e — G-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G8e.md`.

## Goal

Overview tab binds the shared card state; tiers route through the catalogue helper; drawer tabs for API ids.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:268-299`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:145: | F1.2 pure state | Extend `[1758] P/provider-connection-card.state.ts:50-90,129-180` with a pure native resolver. Return status text, tone, dot/spine, credential, last check, one action, Used By visibility/count, picker availability/reason and active flag. Bind identical result in `P/provider-connection-card.component.ts:186-199,229-274,297-302,433-435,488-516` and `D/overview-tab.component.ts:201-236`. Preserve existing generic resolver. | Separate templates drift. Apply latest evidence first, then §6 precedence blocked-main overlay > unreadable > state > hint. Hide active state unless verified usable. Busy guards prevent duplicate requests, older replies cannot undo failures. |
- implementation-plan.md:149: | F2 editor | `D/credentials-tab.component.ts:136-150,413-416`, `D/antigravity-api-key-block.component.ts:36-105,126-202`, `[1758] D/connection-kind.ts:17-24,47-52`, `P/connection-detail-drawer.component.ts:216-259`. Choose API views by exact id before the provider-session branch at `[1758] D/credentials-tab.component.ts:413-417`. Modify `[1758] D/overview-tab.component.ts:185-196` to avoid a mask overriding row-specific copy. Route shared tier read/write/undo at `[1758] D/models-tiers-tab.component.ts:123-145` through the catalogue helper while retaining connection context. API tabs Overview & Used By, Credentials, Models & Tiers. No Accounts, Advanced or Claude defaults. Keep CLI install/sign-in/Check again. Show sibling links, common models note and unsupported tiers. | A generic provider wizard can change selection. Mount the key editor only under its API id. Preserve docs links, Google metering, encrypted-storage hint, masked floating field, placeholder, draft-only reveal and §10 errors. |

## Acceptance criteria

- Parity 97: API tabs Overview & Used By, Credentials, Models & Tiers; no Accounts, Advanced or Claude defaults. Leave the "Provider sign-in" strings (C6a owns them).
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts
```
- Coordinator (from G8b, G-W10; D-45): G8b added `resolveGeminiApiCardState` and `siblingKeyHint` (provider-connection-card.state.ts) and `runtimeInstalled` / `nativeUnavailable` on `ProvidersConnection`. Map the connection to the resolver input exactly: `hostSupported = !nativeUnavailable`; `keyStatus` = `unreadable` if `keyUnreadable`, else `saved` if `hasKey`, else `missing`, and `unavailable` when `connections().status === 'error'` (G11, the `gemini-api` card still renders); `runtimeInstalled = runtimeInstalled === true`; `usedByCount = null` until Used By is complete; `protocolUnsupported = check?.reason === 'method-unsupported'` (the coordinator adds this reason, D-45). Read report-G8b.md.
- Coordinator (D-45a done at G-W10 integration): the host records `reason: 'method-unsupported'` (ACP `protocol-unsupported`) and `'timeout'` (`handshake-timeout`) for `gemini-api`; `resolveGeminiApiCardState` reads `lastCheck.reason === 'method-unsupported'` itself, so callers need not set `protocolUnsupported`. The overview copy map has the new reason.
- Coordinator (from G8d, G-W11): `CredentialsTabComponent` now emits `(openSiblingRequested)` with the literal target provider id (open that connection's Credentials tab) and takes `[showingSiblingHint]` (boolean, default false) to hide its pointer while the drawer shows the §8.2 sibling alert. Bind both where the credentials tab is rendered. G8d did not move the Codex key block; C-VIEW owns that. Read report-G8d.md.
- Coordinator (from G8c, G-W11): `ptah-sibling-key-hint` (sibling-key-hint.component.ts) has variants `card`, `alert`, `pointer`. In the drawer, render `variant="alert"` for the §8.2 sibling alert where the design places it, and pass `[showingSiblingHint]="true"` to the credentials tab while the alert shows (G8d contract) so the pointer does not repeat. `(openRequested)` emits the target API id. Read report-G8c.md.
