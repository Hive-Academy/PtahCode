# Issue #1543 provider connection status

## Root causes on b934407ac

- Claude. The saved-connection check called `performHealthCheck().available` and recorded a successful check if the binary was installed (`libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts:212`). The route behind the Providers card independently translated the same installation memo to Connected (`libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:148` and `:219`). Main connection already used the ambient Claude login reader (`libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts:48`), so it could correctly show Not signed in while Providers reported success.
- Antigravity. On the reported snapshot c61b166a5, `libs/backend/auth-providers/src/lib/quota/readers/antigravity-sign-in.ts:169` returned unknown when it lacked conclusive evidence. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:299` treated every value except signed-out as signed in. On this branch, #1538 already sets `authenticated: false` and `authenticationCheckedOnOpen: true` (`libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-auth-status.ts:53`). The route already represented this as unknown and the explicit check returned `authentication-deferred` (`effective-route-method.ts:210` and `connection-check.ts:233` on the base). Main connection still mapped the deferred row to Ready (`libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts:147`). The drawer also labeled the deferred result CLI ready.

The local `gh issue view 1543` and `gh pr view 1554 --json files,state` calls could not authenticate. The public issue and PR supplied the report and overlap details. [Issue #1543](https://github.com/Hive-Academy/PtahCode/issues/1543) · [PR #1538](https://github.com/Hive-Academy/PtahCode/pull/1538) · [PR #1554](https://github.com/Hive-Academy/PtahCode/pull/1554)

## How the screens agree

- Claude Providers and Main connection now consume the same host ambient login reader. It uses the official `claude auth status --json` command and requires `loggedIn` to confirm sign-in. Check connection forces a fresh read and Credentials uses the existing ambient status RPC with refresh. Installation remains a separate fact. [Claude CLI reference](https://code.claude.com/docs/en/cli-reference)
- Antigravity Providers, Check connection, and Main connection use the same provider-session status row. The deferred row gives Providers an unknown verdict, Check connection a neutral Not verified result, and Main connection a Not verified badge and ACP explanation. Onboarding preserves the ability to proceed when the selected provider authenticates at session open. An installed, positively authenticated row still maps to Connected or Ready.
- The route omits old verified records for Claude and provider-session connections when the current credential status lacks confirmation. A selected CLI route needs positive probe evidence to display Active in Providers. No new model calls are involved.

## Changed files

- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts` injects the shared ambient reader.
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts` maps official Claude authentication status to the explicit check result.
- `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts` maps the same Claude reader and provider-session rows to the Providers status.
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts` confirms Claude from the ambient status RPC and shows unverified copy for deferred credentials.
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts` and `connection-drawer/overview-tab.component.ts` require evidence for the active CLI card and show a neutral deferred check.
- `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts`, `provider-panel.component.ts`, `ready-strip.component.ts`, and `ready-connection-step.page.ts` propagate and display the unverified state while preserving onboarding progression.
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts` covers connected, signed-out, missing CLI, unreadable, and timeout outcomes plus refresh.
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts` checks route and recorder agreement with Claude installed and Antigravity deferred. The signed-in Antigravity row remains covered.
- `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts` and `ready-connection-step.page.spec.ts` cover deferred readiness and the rendered Main connection badge and sign-in text.

## Verification

The focused commands ran serially.

- `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts` passed, 74 tests.

- `npx.cmd jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts libs/frontend/onboarding/src/lib/ready/provider-readiness.store.spec.ts libs/frontend/onboarding/src/lib/ready/ready-connection-step.page.spec.ts` passed, 79 tests.
- `npx.cmd jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts` passed, 90 tests.
- `npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts` passed, 122 tests.

- `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts` exited 134 after hitting Node's default heap limit during compilation.

- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed.

- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` passed.

- `npx.cmd eslint @(git diff --name-only -- '*.ts')` exited 0 with 12 warnings and no errors. The warnings are on existing declarations and file-length limits. The module-boundary rule was skipped because a cached Nx project graph was unavailable.

- `npx.cmd --node-options=--max-old-space-size=4096 jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts` reported 79 passing tests in 2 suites and exited 1. A background SQLite reconciliation attempted to require `better-sqlite3` after the smoke suite's Jest environment tore down (`libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:876`). The retry therefore does not count as a clean pass.

## Open items

- Antigravity still defers its actual credential check to normal ACP session open. Onboarding and Check connection remain unverified before that boundary. This change adds no idle ACP session creation or persistent sign-in evidence from a session. [Antigravity CLI reference](https://antigravity.google/docs/cli/reference)
- The Electron DI smoke suite needs its background SQLite reconciliation drained before Jest teardown for a clean exit. The failing stack is outside the auth changes.
- No Angular template markup changed. The Windows worktree was verified with the focused checks above. A clean Linux Electron profile and screenshot review require a suitable Electron build, so visual verification is pending.
- The matching Angular skill was read from the repository because the native skill invocation tool was unavailable. Native PowerShell and rg supplemented Ptah search for targeted source reads.
- Ptah search located the relevant surface. The dependency graph was still indexing and the scoped Ptah diagnostics exceeded their 45-second response budget. Focused npx checks supplied the verification results above.

## Deferred

Review finding 1 is deferred to a follow-up. Antigravity stays unverified until a supported positive credential status source is wired into the provider-session probe.
