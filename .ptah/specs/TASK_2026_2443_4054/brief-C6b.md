# Brief C6b — C-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C6b.md`.

## Goal

Remove the derived `signInMode`; Codex state resolver (§6.2 C1-C18 states and actions).

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings.types.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:119-160`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:276: | D-9 if #1764 landed | Delete `[1758] P/codex-sign-in-mode.ts:6` and replace its behavior tests with §7 id tests. Remove derived connection `signInMode` at `[1758] C/providers-settings.types.ts:148` and `[1758] C/providers-settings-state.service.ts:717`. Replace helper imports, template and calls for badge/subtitle `[1758] P/providers-settings.component.ts:458,771`, picker `[1758] P/main-agent-options.ts:66-82` and Used By `[1758] P/provider-consumer-rows.ts:274-281`. | Keeping the helper would mislabel saved inactive keys. Preserve unrelated wizard browser/device mode. No capability removal. |
- implementation-plan.md:278: | §6.2 state | Extend G-VIEW pure resolver with `key-inactive`, `activating`, `activation-failed`, `api-active-unsaved`, `api-active-confirmed`, `home-signed-out`, `home-unknown`, `home-other-account`, `host-unsupported` and card actions `activate-key`, `save-key`. Bind all fields per `design-spec.md:125-159,398-403` and table below. | Independent boolean toggles permit contradictory states. Check busy and revision, keep operational error distinct from slot failure. |
- implementation-plan.md:284: |---|---|
- implementation-plan.md:285: | C1 / C2 | ChatGPT absent → Add API key, stored → Key not active, Activate via A. Both ineligible. |
- implementation-plan.md:286: | C3 / C4 | Switching busy, no action or new work. Checking preserves last time and eligibility for an otherwise eligible binding. |
- implementation-plan.md:287: | C5 / C6 | Marked, stored, confirmed API and check ok → Connected. Only C5 or C17 selected becomes active, keeping that row's credential and time. |
- implementation-plan.md:288: | C7 / C8 | Activation failed → Retry via fresh A/F/H or C10. Native rejection → Replace key. Neither permits old-account work. |
- implementation-plan.md:289: | C9 / C10 / C11 | Missing server → install and Check again. Unknown → Retry, store only. Unreadable slot → Retry/replace/remove. No activation. |
- implementation-plan.md:290: | C12 / C17 | “API key active, not saved in Ptah” → Save key or E. E enables “Using active account”, no saved indicator or masked hint, Stop returns to C12. |
- implementation-plan.md:291: | C13 / C14 | Blocked driver overlay on C1–3, C7–12, C15–16 or C18 keeps row action. Native unsupported disabled. |
- implementation-plan.md:292: | C15 / C16 / C18 | Signed out absent → Add, saved → Activate, H before login. API home with stored but unmarked key → Key not active, F. |

## Acceptance criteria

- C1-C18 field fixtures; parity 93,96.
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
npx eslint libs/frontend/core/src/lib/services/providers-settings.types.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts
```
- Coordinator (from G8b, D-45c): `siblingKeyHint` (provider-connection-card.state.ts) answers only for `antigravity-cli`. Add the Codex O1 case for `openai-codex` with a saved `codex-api` key, and its spec. Read report-G8b.md.
- Coordinator (D-65): connection display names come from the shared map that N1 adds (`Codex (subscription)` / `Codex (API)`). Use it; never add a string copy. Keep the credential kind as a separate descriptor, not appended to the name.
- Coordinator (D-67, from report-C1a.md caller audit): in `providers-settings-state.service.ts` (:749-794) `runtimeInstalled` comes from the provider-session row, which the Codex App Server does not have. Derive `codex-api` readiness from the Codex runtime status instead, and test it.

## Coordinator note (C6a, D-76)

- C6a deleted `codexSignInLabels` / `codex-sign-in-mode.ts` and removed its describe block from
  `provider-connection-card.state.spec.ts`. Add the replacement tests there: Codex card labels come from
  the provider id (`openai-codex` -> `CONNECTION_DISPLAY_NAMES['openai-codex']`, `codex-api` ->
  `CONNECTION_DISPLAY_NAMES['codex-api']`), never from a billing/sign-in mode.
