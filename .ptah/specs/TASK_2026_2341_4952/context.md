# TASK_2026_2341_4952 — Phase P5 of TASK_2026_2337_6d89: Antigravity/Grok official usage

Branch: `fix/antigravity-grok-official-usage`. Worktree: this one.
Program: `TASK_2026_2337_6d89` (parent worktree `provider-internal-apis`, read-only reference).
Source findings: `audit/google-github-cursor-kimi-xai.md` and `replacement-google-github-kimi-xai.md`
in the program folder, findings 1, 2, 7, 9, 10, 11.

## Scope

### Antigravity — remove

1. **Finding 1** (Stage 1): delete
   `libs/backend/auth-providers/src/lib/quota/readers/antigravity-oauth-plan-usage.reader.ts`
   (and spec). `POST (daily-)cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary` /
   `:fetchAvailableModels`, `acp_token.json` read, `oauth2.googleapis.com/token` exchange.
2. **Finding 2** (Stage 2): delete
   `libs/backend/auth-providers/src/lib/quota/readers/antigravity-plan-usage.reader.ts` and
   `antigravity-ls.provisional.ts` (and specs). Local language-server `GetUserStatus` call,
   scraped `X-Codeium-Csrf-Token`, OS process-table scraping, spoofed `ideName`,
   `rejectUnauthorized: false`, plain-HTTP fallback.
3. **Finding 9**, all three touchpoints:
   - Delete `antigravity-sign-in.ts` (OS keyring probe `gemini:antigravity`) and spec; remove its
     re-export in `quota/index.ts`.
   - Remove `ensureFolderTrusted()` and its call in
     `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts`
     (writes `~/.gemini/antigravity-cli/settings.json` `trustedWorkspaces` without consent).
     `antigravityAcpProfile.buildSpawn()` already passes `--add-dir <workingDirectory>`
     (`antigravity-acp-profile.ts`) — rely on that official flag only. If an older `agy` still
     blocks on an interactive trust prompt, surface a clear error asking the user to run `agy`
     once in the workspace. Do not weaken `agy`'s own trust boundary.
   - Remove the keyring lookup in `ensureTokensFresh()` in the same adapter file; let the
     existing optimistic default + ACP `auth-required` handling in
     `apps/ptah-electron/src/di/provider-session-composition.ts` cover sign-in readiness.
   - Remove `readGeminiAccount` / `currentAntigravityStoreOwner` / `google_accounts.json`
     parsing and `observeAntigravityAccount` / `observedAntigravityAccount` from
     `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`. Once removed,
     `ownerForAntigravity()` falls back to the stable `cliStoreOwnerKey('antigravity', root)`.

### Antigravity — keep and harden (Finding 10, PRIMARY source)

- Keep `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts` and
  `antigravity-usage.parser.ts`. This runs the official `agy -p /usage --output-format json`
  command (not a scraped endpoint) and already has the `num_turns === 0` zero-billing guard.
  The owner decision in the program `context.md` explicitly accepts this pattern (official CLI
  subprocess, zero model turns) across all providers — this overrides the audit's default
  "REMOVE" note for Finding 10, which is about ToS ambiguity, not about this being a private
  endpoint.
- Simplify `antigravity-plan-usage.reader.ts`'s orchestration so Stage 3 is the only stage (or
  fold the Stage 3 call directly into the reader registered in `plan-usage.service.ts` if that
  reads cleaner — implementer's call, keep the diff small).
- Harden: run the probe before any session starts (not just on-demand UI refresh), cache the
  result, and add backoff on repeated failures so a slow/broken `agy` binary cannot block or
  spam-launch subprocesses.
- Keep `antigravity-acp-profile.ts` (`mcpServers`, capability-gated `_meta.antigravity`) as is —
  already ACP-compliant, no change needed.

### Grok — remove (Finding 7)

- Delete `libs/backend/auth-providers/src/lib/quota/readers/grok-account-plan-usage.reader.ts`
  (and spec). `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits`,
  `~/.grok/auth.json` read, hardcoded OIDC client key.
- Remove `~/.grok/auth.json` parsing from `GrokCliAdapter.ensureTokensFresh()`
  (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.ts`). Rely on
  ACP `-32000` (`Authentication required`) → `grok-acp-profile.ts`'s existing
  `"Grok is not signed in: run \`grok login\`"` translation, same pattern as Antigravity's
  `auth-required` handling.
- Update `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` to drop
  `this.readers['grok']` pointing at the deleted reader.

### Grok — build (new primary source, Finding 7 gap)

- Add a short subprocess probe mirroring the Antigravity Stage-3 pattern, registered as
  `this.readers['grok']` (or a CLI-usage source parallel to `antigravity-cli-usage.source.ts`).
- Probe the official Grok CLI usage surface. Check in this order and use whichever exists on the
  installed CLI: `grok --help` / `grok agent --help` for a documented usage flag, `grok usage`,
  a `/usage` slash command through ACP, or ACP usage metadata. Do not guess undocumented flags —
  probe `--help` output first and parse only documented options.
- Rules (same as the Antigravity guard): no direct HTTP to any xAI endpoint, no credential-file
  reads (no `~/.grok/auth.json`), zero model turns (the probe itself must never bill), bounded
  timeout, cached result, source label `provider-cli`.
- Sign-in readiness: use the ACP `auth-required` error (already surfaced by
  `grok-acp-profile.ts`) or an official CLI status command if one exists (check
  `grok --help` / `grok auth status` style commands). Do not reintroduce a credential-file read
  for this purpose.
- If no documented Grok CLI usage surface exists at all, it is acceptable to land Grok as
  `no-usage-source` (matching Antigravity's own documented gap when no official quota API
  exists) rather than inventing an undocumented one. Record this decision in
  `## Proposed Removals` below if it is the outcome.

### Out of scope for P5 (leave untouched)

Finding 11 covers Grok **session-history** plumbing, not quota: `GrokSource`
(`~/.grok/sessions/.../updates.jsonl`), `grok-session-usage.reader.ts` (`grok usage <sessionId>`
via subprocess), `_x.ai/session_notification` parsing in `grok-acp-profile.ts`, and the
`--no-leader` flag. These are "private file formats → SDK/ACP/App Server history APIs", which is
program phase **P6** scope, not P5. Leave them as is. Live ACP usage (`PromptResponse.usage`,
`session/update` `usage_update`) and the 429/rate-limit ledger stay unchanged for both providers.

### Shared files (small, careful edits — other phases touch these too)

- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`
- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`
- `libs/backend/auth-providers/src/lib/quota/index.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts` (only
  if Grok ends up `no-usage-source`; add it to `NO_USAGE_SOURCE_CLIS` there, matching
  `NO_USAGE_SOURCE_PROVIDERS` in `plan-usage.service.ts`)

Rebase on `origin/main` before each push (other phases may have already landed changes to these
files).

## Verification (CLAUDE.md rules apply)

- Lanes: focused checks only — `npx jest --config <project>/jest.config.ts --runInBand
  --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`,
  `npx eslint <changed files>`. No `npm run verify`, no `nx`.
- Coordinator (this session): inner loop `npm run verify -- --related -p auth-providers,cli-agent-runtime,cli-engine`
  plus `npm run verify -- -t lint,typecheck -p auth-providers,cli-agent-runtime,cli-engine`
  (adjust project list to whatever the diff actually touches) before push. No local full gate.
- Push, then read PR CI with `gh pr checks` / `gh run view --log-failed` and fix what CI reports.

## Status

- [x] Implementation lane (Antigravity removal/harden + Grok removal/build) — done
- [x] Inner-loop verification by coordinator — done
- [x] Commit, push, open PR — done: https://github.com/Hive-Academy/PtahCode/pull/1538
- [x] Watch CI, address findings — done: all CI checks pass (CI, Electron E2E, GitGuardian), PR ready for review

## Proposed Removals

- **Antigravity**: proactive local-IDE quota percentage, previously read from the language
  server and the active `google_accounts.json` account, before the first `agy` sign-in. Usage
  now comes only from `agy -p /usage --output-format json` (Finding 10's official CLI probe),
  so a quota reading appears once `agy` itself is signed in and reachable, not earlier. No other
  user-visible loss: owner attribution falls back to the stable `cliStoreOwnerKey`, and the ACP
  `auth-required` path covers sign-out detection the same way other providers already do.
- **Grok**: account quota (the scraped `cli-chat-proxy.grok.com/v1/billing` consumer-credit
  percentage) is removed with no official CLI replacement. The implementing lane probed the
  official Grok CLI (v1.0.92): `grok --help` and `grok usage --help` advertise a `usage` surface,
  but both `grok usage` and `grok usage --json` exit 1 and ask for the interactive `/usage` flow,
  even against an isolated official background leader process — there is no non-interactive JSON
  schema to probe. Grok account quota therefore lands as `no-usage-source`
  (`NO_USAGE_SOURCE_PROVIDERS` in `plan-usage.service.ts`, `NO_USAGE_SOURCE_CLIS` in
  `lane-limit-lookup.service.ts`), the same documented-gap pattern used elsewhere in this program
  when no official quota API exists. Grok's session-history usage (`grok usage <sessionId>`) and
  the live ACP/429 rate-limit ledger are unchanged and keep reporting evidence for that owner.
