# C4a · TASK_2026_2443_4054 · #1732

## Outcome

New chats use the selected Codex connection. Native resumes keep their stored connection across workspace changes. The resolver checks home and workspace identity and produces a credential-free seed. Unsupported consumers, legacy SDK paths and setup profiles refuse both IDs. The router uses the shared Codex guard and preserves historical cleanup.

Chat requires live subscription evidence for `openai-codex` and live API evidence for `codex-api`. Static billing cannot authorize either. The adapter checks resume and opened identities and rechecks the live home, process generation and provider across the billing read before publishing. Host billing failures are sanitized. It preserves the original context for runtime capability reporting.

C4b's in-memory `admitChatDispatch` profile hook puts the final check inside the native context. Other hosts must provide live admission through `resolveBilling`, which the adapter calls again before turn, steer and compaction. Electron owns saved activation and external API eligibility through home admission. No login, key transfer, payer substitution or assignment rewrite was added.

## Files

- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts`
- `libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts`
- `libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts`
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts`
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts`
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-lifecycle.spec.ts` (additional spec approved by coordinator)
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-codex-resume-once.spec.ts` (additional spec approved by coordinator)
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` (additional spec approved by coordinator)

## Focused checks

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-lifecycle.spec.ts` — 3 suites, 250 passed
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts` — 1 suite, 121 passed
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0
- `npx eslint libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-lifecycle.spec.ts` — exit 0, 0 errors, 2 max-lines warnings on codex-chat-adapter.ts and workspace-provider-profile-resolver.ts
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-codex-resume-once.spec.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` — 2 suites, 33 passed
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0
- `npx eslint libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-codex-resume-once.spec.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` — exit 0, no warnings or errors

All Jest commands exited 0 with no snapshots. Node warned about ES module loading for each jest.config.ts. The first SDK run exposed a wrapped context reaching markUnsupported. The implementation now passes the original runtime context and the unchanged assertion passes.

The supplementary Ptah diagnostics request scoped to the nine files exceeded its 1024 MB limit. The six direct focused tsc checks above all completed successfully.

## Coordinator handoff

C4c owns Electron pre-open home and provider admission and the history read guard. C4a depends on the host enforcing current activation or eligible external API status and on preserving the C4b hook through runtime construction. No additional file changes requested. No live account or Electron run was performed. Tests used synthetic data. No skill was required by the brief. No commit, push, nx or verify.
