# FIX1 review follow-up

Both findings addressed in the requested order.

- Finding 2. Legacy bare anthropic pins resolve the winning direct connection before model validation. Concrete models use activeAuth.providerId for the live cache. Tier aliases bypass the list. Four conflicting-catalogue cases cover acceptance and rejection on each connection.
- Finding 1. Eligibility loads both Claude connections. Only the matrix definition is shared. Settings use the connection for facts, cells, inherited identity and Setup disclosures. Saved apiKey and claudeCli spellings resolve to their corresponding connection. The existing RPC string maps already support both keys, so only their documentation changed. Tests cover API-only, CLI-only, both and adapter check-on-open behavior.

No migration, capability removal or new dependency on auth-providers.

## Files changed

- `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts`
- `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
- `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`
- `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.spec.ts`
- `libs/shared/src/lib/types/rpc/rpc-background-roles.types.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts`

## Focused verification

Sequential checks logged under `.ptah/tmp/FIX1-*.log`.

| Project | Jest passed | tsc lib | tsc spec |
| --- | ---: | --- | --- |
| auth-providers | 85 | pass | pass |
| agent-sdk | 14 | pass | pass |
| rpc-handlers | 13 | pass | pass |
| shared | documentation only | pass | pass |
| frontend/chat | 3,554 | pass | existing errors |

Jest passed 3,666 of 3,666 tests across six suites with --runInBand --coverage=false --runTestsByPath on the listed specs. TypeScript passed 9 of 10 project checks. ESLint passed on all ten files with zero errors and one max-lines warning in workspace-llm-resolver.ts.

## Open issues

Chat tsconfig.spec.json reported 396 errors, zero on changed lines. The only diagnostic in a touched file is TS2345 at provider-consumer-rows.eligibility.spec.ts:114 on the unchanged ready(data) call, whose generic error text type differs from the eligibility section. No visual changes. Verification used focused Jest including the assignments component, without launching an app.

## Needs from others

None for either finding.
