# Brief C4c — C-RUN · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C4c.md`.

## Goal

System lane takes the selected home confirmed account id; the probe label stays non-payer.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-lane-composition.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-lane-composition.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-runtime-composition.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:246: | F7.3 N-3 system lane | Replace fixed `providerId: 'codex'` in execution and catalogue profiles at `E/codex-lane-composition.ts:165,215`, `B/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242`, `[1758] E/codex-lane-composition.ts:165,215`, `[1758] B/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242`. Keep `providerId: 'codex'` in `buildCodexAccountProbeProfile` at `X/codex-account-probe.ts:416-428` as a non-payer probe label only. Never propagate it into connection usage rows. Project the **selected lane home's confirmed account** to `openai-codex` or `codex-api`, use the same F4 gates including E. Pass to `[1758] L/cli-adapters/codex/codex-app-server-lane.adapter.ts:310,368,495,769,1394,1487`, owner, run label and Used By. | Family `codex` identifies a binary only. It cannot override a pinned id, change a resumed payer or authorize a different home. Block missing proof. Count a detected lane under its confirmed account kind even when that assignment requires repair. |

## Acceptance criteria

- N-3, parity 87: lane usage carries only `openai-codex` or `codex-api`, never `codex`; `buildCodexAccountProbeProfile` unchanged.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-lane-composition.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
npx eslint apps/ptah-electron/src/di/codex-lane-composition.ts apps/ptah-electron/src/di/codex-lane-composition.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts
```

## Coordinator note (D-71)

- C4d (C-W6) changes `readAccount` in `apps/ptah-electron/src/di/codex-runtime-composition.ts` to take
  `providerId` and call `billingAuth.admit(codexHome, providerId)`. Build on that state; do not revert it.

## Coordinator note (C4d, D-74)

- C4d forwards `live.exited` in the Electron background `createScope().runtime.open` wrapper (C2b had
  dropped it, so every background run failed as unreachable). Keep that forwarding.
- Host integration owned here: supply the confirmed lane identity (selected connection id, never the
  family label), a fresh account probe, and `billingAuth.admit(codexHome, providerId)` immediately before
  each lane dispatch. A refused admission fails the lane; no fallback between the two Codex ids (D-12).
- From C4a (D-74): (a) before `runtime.open`, the Electron chat host must admit the selected home and
  connection id (`billingAuth.admit(codexHome, providerId)`); C4a makes `resolveBilling` fail closed on
  open and submit, but the pre-open check is host work. (b) The Electron history read in
  `codex-runtime-composition.ts` (about :654) accepts only `execution.providerId === 'openai-codex'`;
  accept both Codex ids with `isCodexConnectionId`, keep the identity, session id and home checks.
