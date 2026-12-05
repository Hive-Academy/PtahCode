# Round 3 — Electron Plan Limits

## Grok usage source

The missing Grok account quota is a pre-existing limitation. The working tree and `main` have identical code for the quota service, CLI owner discovery, and snapshot service.

- Dashboard discovery creates a Grok CLI-store target without a CLI session ID (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:511`). The target carries a CLI session ID only when supplied by the caller (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:185`). The dashboard snapshot forwards the target to the usage service (`libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:343`).
- Grok has a local reader and no account reader in the production registry (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:254`). The read path skips local execution without a session ID and returns `no-usage-source` with reason `no-open-session` (`plan-usage.service.ts:472–499`). With a valid session ID, `grok usage <session-id>` can supply token and cost totals, with an empty quota-window list (`libs/backend/auth-providers/src/lib/quota/readers/grok-session-usage.reader.ts:27–56`). The Grok analytics source also reads session totals from `updates.jsonl` (`libs/backend/usage-analytics/src/lib/sources/grok.source.ts:18–39`). These inputs provide no limit denominator or reset period.
- The branch’s usage-attribution alias map has no Grok entry. The dashboard groups owners from the snapshot and renders mini rows from secondary windows (`libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:447`). The branch’s `lastKnown` logic qualifies the badge and excludes it from current status counts while retaining the rows. The panel regression spec verifies that a Grok owner with supplied windows retains its progress bar alongside a Grok owner with no session.

Restoring live Grok quota bars requires a source of Grok quota windows. The backend was left untouched. The earlier bars reported from the app could not be reproduced from the available snapshot evidence.

## Files changed

- `provider-limit-card.component.ts` under `libs/frontend/dashboard/src/lib/components/plan-limits/` renders 8 px mini bars with rounded track and fill, a theme-relative track, and success, warning, error, or neutral fills based on the existing window tone. It exposes the labeled progressbar role, percent range, and readable value text.
- `provider-limit-card.component.spec.ts` checks the four fill tones, rounded track and fill, rendered width, and ARIA values. It retains coverage for amount-only rows.
- `plan-limits-panel.component.spec.ts` covers the Grok snapshot with both a reporting account and a session-less owner.

## Verification

- Dashboard Jest passed 43 tests across 3 focused suites. An initial fixture incorrectly used the legacy `grok-cli` provider ID for selection and failed one assertion. The rerun uses the actual owner ID and passed all 43.
- Auth Providers Jest passed 72 tests in the focused plan-usage service suite. It emitted a module-loading warning before running.
- Dashboard library `tsc --noEmit` passed with zero errors. ESLint passed for all three changed TypeScript files with zero warnings or errors.
- Reviewed a rendered browser screenshot of a temporary bar preview using the renderer’s Anubis and Anubis Light colors from `apps/ptah-extension-webview/tailwind.config.js:192` and `:270`. The 8 px bars, rounded ends, and visible tracks were present in both themes. The Electron app itself was not launched.
