# B5: slash commands for Antigravity chats

Sources, in order of authority: `d4-review-3.md` "Binding amendments" 1-5, `decisions.md`, then the
B5 section of `implementation-plan.md`. Follow `lane-rules.md`. B4 is out of scope.

B5 is split into two lanes. Neither lane edits a file of the other lane.

## B5a: catalog, templates, menu (gemini)
- `libs/backend/provider-session-contracts/src/lib/provider-slash-command.ts` (new),
  `provider-session.types.ts`, `src/index.ts`: ALL contracts of plan section 1. Write these FIRST,
  and send a report when they compile, because B5b imports them.
- `libs/backend/workspace-intelligence/src/autocomplete/contained-command-templates.ts` (new) and its
  export. Amendment 4.
- `libs/shared`: `rpc-misc.types.ts`, `messages/message-constants.ts`.
- `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.schema.ts`, `autocomplete-rpc.handlers.ts`.
  Use a small injected lookup interface; B5b binds it.
- `libs/frontend/core/.../command-discovery.facade.ts`, `libs/frontend/chat/.../composer-input.controller.ts`,
  `chat-message-handler.service.ts`, `chat-input.component.ts`.
- Specs of these files.

## B5b: runtime, dispatch, compaction (codex)
- `libs/backend/acp-runtime/src/lib/`: `acp-session-runtime.ts`, `acp-provider-session-runtime.ts`,
  `acp-vendor-profile.ts`, `profiles/antigravity-acp-profile.ts`.
- `libs/backend/agent-sdk/src/lib/`: `helpers/slash-command-interceptor.ts`,
  `provider-session/provider-session-chat-adapter.ts`, `provider-session-turn-stream.ts`,
  `antigravity-compaction.ts`, and the coordinator wiring of amendment 3.
- `libs/backend/rpc-handlers/src/lib/chat/`: `provider-session-host/provider-session-pool.ts`,
  `session/chat-session.service.ts`, `session/chat-slash-command-router.service.ts`.
- `apps/ptah-electron/src/di/provider-session-composition.ts`: binds the template service and lookup.
- Specs of these files. Amendments 1, 2, 3 and 5.

Both: keep the gap marker, `ProviderSessionHistoryPort.read`, and all other providers unchanged.
Reports: `b5a-report.md`, `b5b-report.md`.
