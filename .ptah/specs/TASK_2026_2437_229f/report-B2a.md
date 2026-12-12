# B2a auth-provider producers

Active auth, strategy selection, route reporting and workspace profiles distinguish the stored API key (`anthropic`) from CLI login (`claude-cli`). Native registry pins clear credential and base URL overrides. Resume accepts both direct Claude ids symmetrically. Live comparisons stay exact. ProviderAuthResolver normalizes legacy stored CLI pins on input, while ProviderEnvResolver rejects the method spelling as an unknown provider. Tier settings share the Anthropic key. Fetchers and live caches retain their connection ids. No migration or capability removal.

## Changed files under libs/backend/auth-providers/src/lib/

- auth/active-provider-resolver.ts
- auth/auth-manager.ts
- auth/workspace-provider-profile-resolver.ts
- auth/provider-env-resolver.ts
- auth/provider-auth-resolver.ts
- auth/effective-route.ts
- provider-models.service.ts
- auth/active-provider-resolver.spec.ts
- auth/auth-manager.spec.ts
- auth/workspace-provider-profile-resolver.spec.ts
- auth/provider-env-resolver.spec.ts
- auth/provider-auth-resolver.spec.ts
- auth/effective-route.spec.ts
- provider-models.service.spec.ts
- auth/ambient-deletion.e2e.spec.ts
- di/register.spec.ts

## Focused checks

All ran sequentially. Final logs are under `.ptah/tmp/B2a-*.log`.

- Jest with --runInBand --coverage=false --runTestsByPath passed 10 suites and 496 tests with 0 failures. Includes all nine changed specs and workspace-provider-profile-resolver.provider-session.spec.ts. The ambient deletion spec ran through Jest. The first run had 7 failures from stale expectations and a late DI fixture registration, corrected before rerunning.
- tsc --noEmit passed both tsconfig.lib.json and tsconfig.spec.json, 2 passed and 0 failed.
- ESLint passed on all 16 files with 0 errors and 3 warnings. Two existing files exceed the line limit and an existing model service spec uses a non-null assertion.

## Open issues

No known implementation failures. ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available. No matching backend CLI skill was available. Missing metadata tests exercise the synthesized CLI identity at the resolver boundary. The upstream session reader is outside this batch.

## Needs from others

No blockers. The coordinator's planned cross-project regression set and CI remain outside this lane.
