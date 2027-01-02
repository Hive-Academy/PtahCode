# Fix round E: report

All six items are done. No item was skipped. Nothing was committed.

## Items

1. **N2, peer relay: done.** `agent-sdk/src/lib/peer-sessions/peer-session-messenger.service.ts:137-172`.
   - A built-in sender is relayed with no third argument, as before P1.
   - A custom sender is refused, and so is every relay when the metadata store is unbound (`dispatch-failed`).
   - Specs pin all three cases.
2. **R1 and M-a, live switch: done.**
   - New type `CustomAcpBackgroundUse` (`privacy/background-use.ts:28-34`) and optional token `SDK_TOKENS.CUSTOM_ACP_BACKGROUND_USE` (`di/tokens.ts:105`).
   - Adapter: `provider-session-chat-adapter.ts:668` reads the port. The per-turn `prepare({}, id)` is gone, and a spec pins that.
   - Durable reads: `SessionMetadataStore.isBackgroundUseOff` (`session-metadata-store.ts:3044`, `closedBySwitch` at 3063). A custom session stored with `on` whose agent is off or deleted gets the sticky mark and answers `true`. `on` never clears a mark.
   - Electron: `createCustomAcpBackgroundUse` (`custom-acp-composition.ts:93`), bound in `phase-2-libraries.ts:375`, before `registerSdkServices`.
   - Specs: idle session closed on the next read without a turn, port absent, another provider, unreadable switch, and deleted or unknown agent (tested on the Electron port).
3. **M-b, `acp-` prefix: done.** Refused on create in `CustomProviderEntryInputSchema` (`shared/.../provider-registry.ts:456`) and in `assertIdAssignable` (`custom-provider-store.ts:295`). A stored `acp-` entry still loads, and can be edited and removed (spec).
4. **M1 and M-d, private callers: done.** `ptah_agent_spawn`, `ptah_cron_create` and `ptah_session_send` refuse a marked caller with `SESSION_PRIVATE_MESSAGE`; one spec per tool. Cron answers in its own form, `{ status: 'refused', reason }`. Lines: `agent-namespace.builder.ts:827`, `cron-namespace.builder.ts:359`, `session-namespace.builder.ts:196`; wired in `ptah-api-builder.service.ts:901` and `:1217`.
5. **S1, settings writer: done.** `settings-rpc.handlers.ts:139` and `:667`: the key is in `SETTINGS_SET_DENIED_KEYS`, and `settings:import` skips it with an error entry. One spec each. `CustomAcpAgentStore` writes through `ISettingsStore.writeGlobal` (`custom-acp-agent-store.ts:301`), not `settings:set`, so it is not affected.
6. **M4 and m-a, environment denylist: done.** `shared/.../custom-acp-agent.ts:51-83`: all requested names and the `CORECLR_` and `COR_` prefixes are added, and `ENV` is removed. Spec updated.

## Decisions

- **`HOME` is now allowed.** The brief says "keep `HOME` allowed", but `HOME` was on the denylist. I followed the stated end state and removed it. To undo: one line in the denylist, one in the spec.
- **One token feeds both the adapter and the store**, instead of a field built in `provider-session-composition.ts`. The store is resolved on its own, so a chat port alone would not reach it.
- **If the settings are not registered yet, the switch read throws.** The store then answers "private" and stores nothing. Answering `off` would mark `on` sessions for good during an early boot read.

## Verification

All through `scripts/verify.mjs`; logs in `.ptah/tmp/p1-fixE-*.log`.

| Check | Result |
| --- | --- |
| Jest agent-sdk: messenger, chat adapter, `register.provider-session` | pass. The first run had 270 of 271 passing; the failure was a shared mock count in the background-use spec, fixed there |
| Jest agent-sdk: background-use, `session-metadata-store` | 261 passed |
| Jest vscode-lm-tools: agent, cron and session builders | 289 passed |
| Jest vscode-lm-tools: api builder, cron tools, protocol dispatcher | 662 passed, 6 skipped |
| Jest settings-core: both stores | 61 passed |
| Jest rpc-handlers: `settings-rpc.handlers` | 95 passed |
| Jest shared: custom-acp-agent, provider-registry | 149 passed |
| Jest Electron: custom-acp, provider-session, container smoke | 176 passed |
| Jest Electron: knowledge, bots | 31 passed |
| `tsc` lib/app and spec: shared, agent-sdk, settings-core, vscode-lm-tools, rpc-handlers, Electron | no errors |
| `tsc` lib: cli-engine, platform-cli | no errors |
| ESLint on the changed files | 0 errors; warnings are `max-lines` and two in code I did not change |
| `degradation-audit:lint` | pass |

Not run: frontend specs, full project suites.

## Gaps

- **Carry-over does not see the live switch.** `chat-carry-over.service.ts:617` (the fix D directory) uses `hasBackgroundUseOff(metadata)`, which reads the stored field only. An idle `on` session whose agent was switched off can still be carried over if nothing read or used it since. Fix: call `isBackgroundUseOff(sessionId)` there.
- `isKnownBackgroundUseOff` (synchronous gates) shows a switch change only after the next turn or durable read.
- `ptah_cron_update` is not gated: a marked caller can still rewrite the prompt of an existing job. It was not in the brief.
- A refused `ptah_agent_spawn` comes after the spawn admission, so a failed lane entry can appear for a moment.
