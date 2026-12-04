## Status: in_review

PR: https://github.com/Hive-Academy/PtahCode/pull/1537
Branch: `fix/claude-official-usage`
Head: `3ff8e9b5b`
CI: all checks pass (including the require-all-checks `main` gate). Both CodeRabbit review threads replied to and resolved.

### What shipped
- Removed `claude-oauth-plan-usage.reader.ts` and its OAuth-fallback wiring in `plan-usage.service.ts`: no more direct HTTP to `api.anthropic.com/api/oauth/*`, no more reads of `claudeAiOauth`/`oauthAccount` from Claude's credential/config files.
- New idle-account quota probe, split across two layers:
  - `agent-sdk`'s `ClaudeIdleUsageProbeService` (`libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts`): the only file that spawns the zero-turn `query()` subprocess, verifies `num_turns === 0` / `total_cost_usd === 0`, confirms account identity via a `verifyAccount` callback before ever admitting `/usage`, and reads the control response `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`. Registered as a DI singleton (`SDK_TOKENS.SDK_CLAUDE_IDLE_USAGE_PROBE`) so the "never bill again" guard survives for the process.
  - `auth-providers`'s `claude-cli-plan-usage.reader.ts`: resolves the target's config directory, calls the port lazily, maps the raw usage payload with the existing `mapClaudePlanUsage` validator. Never imports the vendor SDK.
- Live `rate_limit_event` reader unchanged. Readings labeled `provider-cli` end to end (shared types, formatter, both frontend label maps).

### Review fixes applied after first push
1. `@nx/dependency-checks` lint failure — the first cut imported the vendor Agent SDK's types directly inside `auth-providers`. Fixed by isolating all vendor-SDK code behind the `ClaudeIdleUsageProbe` port in `agent-sdk` (see above).
2. A DI-ordering test (`register.spec.ts`: "resolves the plan-limit services lazily, with agent-sdk tokens registered afterwards") failed because the port was resolved eagerly in the `PlanUsageService` factory. Fixed by reverting to a lazy getter, matching the `SdkModuleLoader` pattern this reader replaced.

### Test coverage for the experimental control request
Per the program parent's explicit requirement: `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` may change or disappear in any SDK release. Three failure modes are pinned:
- Missing method / rejected call → `claude-idle-usage-probe.service.spec.ts` (agent-sdk, inside the subprocess boundary).
- Malformed response shape → `claude-cli-plan-usage.reader.spec.ts` (auth-providers, caught by the existing `mapClaudePlanUsage` zod validation).
All three degrade to an `unavailable` outcome; nothing throws uncaught, and the plan-usage service falls back to the live SDK `rate_limit_event` reading with no retry storm (existing exponential backoff in `plan-usage.service.ts`, untouched).

### Second review round (CodeRabbit)
1. Zero-cost check in `ClaudeIdleUsageProbeService` accepted a result that omitted `total_cost_usd` (treated `undefined` as proven zero-cost). Fixed to require an exact zero for both `num_turns` and `total_cost_usd`; any unproven or non-zero value now disables the probe for the service's lifetime, the same as a confirmed billed turn. Added the missing `{ total_cost_usd: undefined }` spec case.
2. `claudeProbeCache` let an older, slower CLI probe overwrite a newer success for the same owner key, locking the probe in its failure backoff for several minutes. Fixed with a per-key monotonic sequence stamp (`nextClaudeProbeSequence`), mirroring the pattern `settle()` already uses for the outer owner cache. Added a regression spec reproducing the race.

### Open items
- `CLAUDE_SECURESTORAGE_CONFIG_DIR` vs `CLAUDE_CONFIG_DIR` isolation (finding 16) was not touched as a separate change, but the new probe's certified-env builder (`buildCertifiedClaudeEnv`, reused from `agent-sdk`) already sets both keys to the same canonical directory for a named/stored route, which is a strict isolation improvement over the removed OAuth reader's behavior. No further action taken this phase; left as a program follow-up per the original task brief ("if time allows... otherwise list as follow-up").
- No other providers' files were touched. Shared files (`plan-usage.service.ts`, `plan-usage-reader.types.ts`) were edited additively in the Claude-specific branch only; coordinated with the parent on the P5 overlap warning.

PR is ready for review and merge.
