# L6 — Codex API manager and limits

## Changed files

Under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`

- `lane-spawn-policy.ts`
- `agent-spawn-environment.service.ts`
- `agent-process-manager.service.ts`
- `messaging/agent-lane-resume.service.ts`
- `limits/lane-owner.resolver.ts`
- `limits/lane-limit-lookup.service.ts`
- `lane-spawn-policy.spec.ts`
- `agent-spawn-environment.service.spec.ts`
- `agent-process-manager.service.spec.ts`
- `messaging/agent-lane-resume.service.spec.ts`
- `limits/lane-owner.resolver.spec.ts`
- `limits/lane-limit-lookup.service.spec.ts`
- `agent-process-manager.account-binding.spec.ts`
- `agent-process-manager.restore.spec.ts`

## Behavior

- The API lane uses Codex model, reasoning effort, legacy sandbox, parent ceilings, network translation, budgets and policy logging. A saved API permission row remains independent of subscription preferences.
- The manager requires the API handle to confirm providerId codex-api, tracks and restores that provider, and keeps API usage out of plan windows. It forwards each usage contribution once with API billing and the historical home spend key. The displayed API owner and ledger spend key are separate. Neither depends on a key revision. Both current and legacy API lookups avoid ChatGPT account and snapshot reads.
- Manager and messaging guards reject lane/provider conflicts, legacy login records and contradictory transport before launch. The manager checks the durable thread identity before detection or fresh handoff, including raw IDs after the agent map expires. Existing subscription adapters without the new lookup retain their previous behavior. A refusal uses the requested new-thread message.
- Used the local typescript-advanced-types and ddd-architecture skills. Kept the policy and ownership logic in existing services.

## Integration required

- **L7** must expose public `readCodexResumeIdentity(threadId: string): Promise<CodexThreadIdentity | undefined>` on **both** Codex adapters. Delegate to the existing host identity store without launching a process. The L6 structural port reads threadId, providerId and apiTransport. CliSessionReference stores providerId but has no transport field. API resumes fail closed until this hook exists. Recheck full identity and fingerprint in the adapter, preserve env-key in the strict schema, confirm providerId on the handle, and wire API discovery to the existing home spend key. Keep subscription identities unchanged.
- **L9** must register createApi alongside create, provide both adapters the durable identity lookup including apiTransport across restarts, and retain the shared home scope. Verify end-to-end usage attribution and same-lane resume after restart.

## Verification

- Focused Jest with cli-agent-runtime/jest.config.ts, runInBand, coverage disabled and runTestsByPath for the eight specs listed above passed 747 tests in 8 suites. Includes raw and restored mismatches, absent manager records, valid restart, cold release ordering, spend-only ownership, replacement credential, one usage total and no ledger calls on success or failure.
- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json passed. No L7 or sibling errors surfaced. Ptah diagnostics reported zero errors.
- npx eslint on the fourteen TypeScript files exited 0 with nine warnings on existing code (non-null assertions, any, file length, empty function, error cause, unused import). The Nx module boundary rule skipped because no cached project graph was available.
- No live credentials, host launches, production services or full workspace checks. Identity lookup, ledger, rotation and adapter behavior were tested with doubles. L7 and L9 integration remains unverified.
