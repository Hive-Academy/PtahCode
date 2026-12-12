# Brief C6a — C-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C6a.md`.

## Goal

D-9, #1764-merged path: delete the `codexSignInLabels` helper; label sites read `credentialLabels(id)`; replace "Provider sign-in" drawer copy (issue #1771 D4).

## Write set (only these)

- delete (move): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/codex-sign-in-mode.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:161-179`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:276: | D-9 if #1764 landed | Delete `[1758] P/codex-sign-in-mode.ts:6` and replace its behavior tests with §7 id tests. Remove derived connection `signInMode` at `[1758] C/providers-settings.types.ts:148` and `[1758] C/providers-settings-state.service.ts:717`. Replace helper imports, template and calls for badge/subtitle `[1758] P/providers-settings.component.ts:458,771`, picker `[1758] P/main-agent-options.ts:66-82` and Used By `[1758] P/provider-consumer-rows.ts:274-281`. | Keeping the helper would mislabel saved inactive keys. Preserve unrelated wizard browser/device mode. No capability removal. |
- implementation-plan.md:277: | D-9 if #1764 absent, and common work | Apply `credentialLabels(id)` directly at the three main sites `P/providers-settings.component.ts:381-456`, `P/main-agent-options.ts:64-92` and `P/provider-consumer-rows.ts:261-272` (row context `parity-inventory.md:95,103`). Flag the later PR conflict to its owner via coordinator. In either case replace “Provider sign-in” and “Provider sign-in session” at `P/connection-detail-drawer.component.ts:23,238,249` / `[1758] P/connection-detail-drawer.component.ts:238,249`. | No temporary mode. §7 ChatGPT vs API key applies to badge, subtitle, both drawers, picker, role rows, route, session and dashboard even with missing or stale billing. Keep CA initials and disambiguating names. |

## Acceptance criteria

- Parity 95: no `codexSignInLabels` or `signInMode` reads left in chat; ChatGPT vs API key labels by id even with stale billing; wizard browser/device toggle untouched. The helper deletion is a replacement, not a capability removal.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts
```
- Coordinator (from G8a, G-W9): `credentialLabels('openai-codex')` (libs/frontend/core connection-credential-labels.ts) returns the literal card subtitle `ChatGPT sign-in · plan` (design §7 line 169). If "plan" is a placeholder for the ChatGPT plan name, add a non-secret plan detail field and use it; otherwise keep the literal. `codexSignInLabels` is removed by this batch.
- Coordinator (from G8e, D-51): the `antigravity-cli` drawer still shows "CLI subscription" (connection-detail-drawer.component.ts auth mode). If §7 exact-id labels apply to the drawer, change it here with the Codex labels; else record why not.
- Coordinator (D-65): connection display names come from the shared map that N1 adds (`Codex (subscription)` / `Codex (API)`). Use it; never add a string copy. Keep the credential kind as a separate descriptor, not appended to the name.
