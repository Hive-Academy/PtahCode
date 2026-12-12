# Gemini phase review — TASK_2026_2443_4054 (GitHub #1732)

You are an independent reviewer from a different model family. Review only. Do not edit any file except your report.

## Scope

The Gemini phase: commits `9cbb21f1c4..6d30ceac6a` on branch `feat/gemini-codex-api-cards` (the diff is `git diff f376e8796d HEAD -- libs apps`, 217 files, about 11.8k insertions). Read it by area, not as one dump. Start with `git log --stat f376e8796d..HEAD`.

Context files (all under `.ptah/specs/TASK_2026_2443_4054/`): `context.md`, `implementation-plan.md` (Gemini rows), `design-spec.md`, `decisions.md` (D-12, D-13, D-14 and D-21..D-59), `report-<ID>.md` per batch.

## Binding rules to check against

- D-12: four separate providers, one credential each, NO fallback. `antigravity-cli` = agy CLI sign-in only, never bills or reads a saved Gemini key. `gemini-api` = Gemini API key only. `openai-codex` = ChatGPT sign-in only. `codex-api` = Codex API key only (Codex phase not built yet; only forward references exist).
- D-14: no data migration; hint only.
- Official surfaces only: ACP methods that agy advertises, documented env vars (`GEMINI_API_KEY`). Never private endpoints; never read or copy another tool's token files or keyring.
- No raw key or key prefix in settings, session seeds, labels, logs, telemetry, errors, RPC results or persisted references.

## Find (behavioral defects first, then contract and security gaps)

1. Any path where a `gemini-api` run, retry, restore, background role, lane, curator or resume can use the agy CLI sign-in, or an `antigravity-cli` path can use the saved key. Include fallbacks, defaults, missing `nativeConnectionId`, stale caches and race windows (key replaced during a turn; warm session retirement, G4f).
2. Any key exposure (logs, errors, snapshots, specs with realistic key shapes, telemetry, MCP outputs).
3. Billing and ownership: API turns priced and charged to the launch-bound owner; CLI turns never charged; unknown stays unknown; no double counting between the store and the dashboard.
4. Specific checks the coordinator wants answered:
   - G2c guard tests: do they assert the refusal, not only the happy path?
   - The `ApiKeyMethods` harness fallback instance: can it mask a missing real binding?
   - Listing key guards and `gemini-api` model listing for a user with a key but no agy sign-in.
   - The `ptah.agent` help text: does it document `nativeConnectionId`?
   - The spawn limit gate: does a `gemini-api` lane use its own quota/owner, not the agy one?
   - Wizard `connectedProviderIds` still uses the route status for `gemini-api` (D-56): defect or acceptable?
   - Settings usage mapping duplicates the private dashboard `apiKeyUsageOnly` rules (D-59): divergence risk?
   - `planAccounts()` has no load/error state (D-59): user-visible gap?
5. Tests that pass for the wrong reason (mocks that bypass the guarded code, assertions on stubs only).

## Rules

MANDATORY LANE RULES (repeat of CLAUDE.md): Worktree: /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109 (stay inside). Never commit, push, run `npm run verify` or `nx`. You may run focused checks only: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Do not edit source files. Never enter, print or log real keys.

## Report

Write `report-review-G.md` in the task folder. For each finding: severity (blocker / major / minor / note), file:line, the concrete failure scenario, and the suggested fix. List the specific checks in item 4 with a verdict each. Say plainly when you found nothing in an area. Do not pad.
