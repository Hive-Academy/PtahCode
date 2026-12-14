# B3 agent-sdk

Chat and inherited one-shots now use the active connection ID. Explicit snapshots keep their ID even with blank credentials. Unnamed overrides retain their own environment. The two workaround helpers are gone. Tests load the real ActiveProviderResolver from the public barrel with Jest after SDK initialization and stub settings and key access. They check child credentials, submission and provenance.

The curator and router pass the connection ID through to credential checks. Only cellFor folds it for both cell and role decisions. Tests use a matrix containing a single Claude entry. The harness, skill enhancer and background runner already forward their snapshots. No external edits were needed.

The strict live versus persisted comparison is in codex-app-server/session-runtime-identity.ts. Only persisted Claude SDK identities are reconciled there. Tests cover either direction, missing stamps, workspace and third-party mismatches, and failed provider writes. The adapter already restamps on resume. The cited store guards bind Codex and provider-session runtimes exclusively and remain strict. The direct capacity fallback also distinguishes CLI from API when no profile supplies usageProviderId (survey B section 3.1). Quota owner prefixes, pricing and third-party routes are unchanged. No migration or capability removal.

## Files changed

Relative to libs/backend/agent-sdk/src/lib/

- __contracts__/anthropic-provider-id-default.contract.spec.ts
- auth/testing/fake-provider-env-resolver.ts
- auth/workspace-llm-resolver.port.ts
- background-run/background-eligibility.service.ts
- background-run/background-model-router.spec.ts
- background-run/background-model-router.ts
- codex-app-server/session-runtime-identity.spec.ts
- codex-app-server/session-runtime-identity.ts
- curator-llm-adapter/sdk-internal-query.curator-llm.ts
- helpers/compose-child-env.spec.ts
- helpers/plan-limits/session-quota-probe.accounts.spec.ts
- helpers/plan-limits/session-quota-probe.service.spec.ts
- helpers/sdk-query-options-builder.session-env.spec.ts
- helpers/sdk-query-options-builder.ts
- helpers/sdk-query-runner.service.spec.ts
- helpers/sdk-query-runner.service.ts
- helpers/session-lifecycle/session-query-executor.service.spec.ts
- helpers/session-lifecycle/session-query-executor.service.ts
- sdk-agent-adapter.spec.ts

## Focused verification

Ran sequentially with logs in .ptah/tmp/.

- Jest with --runInBand --coverage=false --runTestsByPath passed 13 suites and 704 tests, 0 failed (B3-jest-verified.log). Covered all edited specs plus background eligibility, curator, and stream transformer.
- tsc --noEmit passed 2 of 2 configs, 0 diagnostics (B3-lib.log and B3-spec-verified.log).
- ESLint passed on all 19 changed files with 0 errors and 7 warnings (B3-lint-verified.log). Three file-length warnings, three non-null assertions and one unused variable.
- Initial spec compilation found two fixture typing errors. Initial Jest had 438 passing and two stale router expectations. Both were corrected before the passing reruns.

## Open issues

No outstanding test failures. ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available. Jest emitted a config module loading warning and completed all suites. No matching CLI skill was listed.

## Needs from others

None for B3. The coordinator's normal integration checks cover module boundaries and producer-to-consumer verification.
