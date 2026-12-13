# B11f and B11g live Codex usage attribution

## Changes

Paths below are relative to `libs/backend/`.

- `agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts:88–93` adds optional `accountRef` to the per-write attribution. The serialized usage checkpoint remains unchanged.
- `agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts:72–74,138,589,785,807,1185–1193` takes `usageRef` from the prepared profile result on open, keeps it with the session and supplies it as `accountRef` to `persistUsage`. Billing checks cannot replace it.
- `agent-sdk/src/lib/session-metadata-store.ts:518–527` forwards the reference for all billing modes. The producer stays `codex-checkpoint` and only API-key spend receives an owner key.
- `rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:70–74,655–666` reads the admitted execution reference first, then uses an optional host lookup for separate admission. The reference accompanies the profile and stays outside the runtime profile and billing result.
- Verified the existing metadata bridge at `agent-sdk/src/lib/wiring/codex-chat-metadata-port.ts:23–29`, SDK validation at `agent-sdk/src/lib/session-stats/session-usage-sink.ts:176`, sink contract at `platform-core/src/interfaces/session-usage-sink.interface.ts:35` and SQLite forwarding at `persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts:25,254,288,327`.

## Coverage

- `agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts:654–716` checks legacy host attribution and consumes concurrent turns from two open sessions with distinct references and ownerless subscription billing.
- `agent-sdk/src/lib/session-metadata-store.spec.ts:3665–3710` checks API-key spend, named subscription, second ambient, legacy ambient, unknown billing and omitted reference.
- `rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts:479–485,657–707` exercises the real host profile for start and resume, including execution precedence, lookup arguments and omitted admission.

## Focused checks

Each command ran individually under the repository lock. Logs are under `.ptah/tmp/b11fg-*.log`.

```sh
node scripts/verify.mjs --exec --task b11fg-sdk -- npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts
node scripts/verify.mjs --exec --task b11fg-agent-sdklib -- npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
node scripts/verify.mjs --exec --task b11fg-agent-sdkspec -- npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
node scripts/verify.mjs --exec --task b11fg-rpc -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts
node scripts/verify.mjs --exec --task b11fg-rpc-handlerslib -- npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
node scripts/verify.mjs --exec --task b11fg-rpc-handlersspec -- npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
node scripts/verify.mjs --exec --task b11fg-electron -- npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
node scripts/verify.mjs --exec --task b11fg-cli-enginelib -- npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
node scripts/verify.mjs --exec --task b11fg-cli-enginespec -- npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
node scripts/verify.mjs --exec --task b11fg-lint -- npx eslint libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts
```

## Results and open items

- Jest passed 384 SDK tests in three suites and 23 host contract tests in one suite. The usage owner change is type-only, so the existing owner suite ran unchanged.
- All seven TypeScript checks passed. ESLint exited 0 with three warnings, two file length limits in the adapter and metadata store and an existing non-null assertion in the metadata spec at line 4092.
- B7a/B7d still need to supply the admitted reference for production starts and resumes. Until then hosts without either source retain legacy behavior. No billing inference or ambient guess is made. B11k owns fallback reporting under D-26.
- No commits or broad checks ran. The dependency graph was still building on retry, so focused usage searches and consumer type checks covered impact. No matching CLI skill was available for this backend change.
