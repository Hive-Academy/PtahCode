# Brief C6d — C-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C6d.md`.

## Goal

Codex key editor moves to the `codex-api` drawer with confirmations.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:204-299`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:279: | F2, F4 drawers | Move `D/codex-api-key-block.component.ts:37-107,128-205` from `[1758] D/credentials-tab.component.ts:174-198,415` to `codex-api` only. Bind `homeAccount`, `ptahActivated`, `activeAccountConfirmed`, `consumersOfSelf`, `consumersOfPartner` and expected revision. Reuse Gemini form rules, OpenAI field and exact home-dependent warnings. Render A/C/D/E/F/H/I inline, including ChatGPT-only secondary store option, C17 Stop and no false saved label. | Saving before confirmation is irreversible. Cancel retains typed draft at confirm, abandon edit clears it. Storage failure refocuses input. Partial success clears it and offers activation retry, replace or remove. |

## Acceptance criteria

- Parity 52,58,60-64,68,84: cancel at confirm keeps the draft; partial success clears it and offers retry, replace or remove.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts
```
- Coordinator (from G8e, D-51): the drawer chooses API tabs, auth mode, billing line and the shared catalogue with `isNativeApiProviderId`; `codex-api` gets them once C-ID adds the id and its catalogue row. The drawer native state (`nativeState`) is `gemini-api` only; add the Codex equivalent here if the design needs it. `toCatalogueProviderId` in models-tiers-tab must map `codex-api` to `openai-codex`.
- Coordinator (D-65): connection display names come from the shared map that N1 adds (`Codex (subscription)` / `Codex (API)`). Use it; never add a string copy. Keep the credential kind as a separate descriptor, not appended to the name.

## Coordinator note (C-W9 result, C6c)

Use C6c's pure model `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts` (read-only): `codexConnectionConfirmation(action, context)` returns null (unavailable), a null prompt (dispatch directly) or a `CodexConfirmation` to show; call `confirmedCodexCommand(action, freshContext, pending)` right before dispatch (null = re-read and reselect), strip the local `action` field, and send `expectedRevision` plus `confirmation` from it. Actions for this block: `save`, `save-only` (ChatGPT home only), `activate`, `delete`. Progress/outcome copy: `CODEX_ACTIVATING`, `codexCommandMessage`. Context = `{ home: codexHome, slot, apiConsumers, subscriptionConsumers }`. `codexHome` comes from `auth:getAuthStatus` and `auth:checkConnection` (C3d, D-77); fail closed ("Check again") when absent.

## Coordinator note 2 (C-W9 result)

`AuthStateService.codexHome()` and `codexKey()` (C6e) hold the latest snapshot and the `codex-api` slot status from auth:getAuthStatus. `CodexSignInService` handles only ChatGPT login; your block dispatches save/activate/delete through the confirmed RPCs from C3a/C3c with `expectedRevision` from the snapshot, then refreshes auth status.
