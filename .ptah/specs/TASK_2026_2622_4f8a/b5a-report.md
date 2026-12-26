# Batch B5a Report: Contracts, Contained Command Templates & Antigravity `/` Menu

## 1. Files Changed (B5a Write Set + Specs)

### Contracts & Shared Types (Step 1)
- `libs/shared/src/lib/types/rpc/rpc-misc.types.ts` — added optional `sessionId?: string` on `AutocompleteCommandsParams` and `AutocompleteCommandsInvalidatedPayload`.
- `libs/shared/src/lib/types/messages/message-constants.ts` — added `MESSAGE_TYPES.AUTOCOMPLETE_COMMANDS_INVALIDATED = 'autocomplete:commandsInvalidated'`.
- `libs/backend/provider-session-contracts/src/lib/provider-slash-command.ts` (new) — added `AntigravitySlashCommandKind`, `ProviderAvailableCommand`, `AntigravitySlashTemplateRef`, `AntigravitySlashResolution`, `ProviderSlashTemplateScan`, `ANTIGRAVITY_COLD_START_CHAT_COMMANDS`, `isValidProviderSlashCommandName`, `isProviderSlashTraversal`, `parseProviderSlashCommand`, `expandSlashCommandTemplate`, and `resolveAntigravitySlashCommand`.
- `libs/backend/provider-session-contracts/src/lib/provider-slash-command.spec.ts` (new) — unit specs for grammar, traversal detection, multiline/`$` preservation, callback expansion, seeds vs authoritative `[]`, and `/clear` precedence.
- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts` — added `PreparedProviderSlashTurn`, `AntigravityTemplateLookup`, optional `preparedSlash` on `ProviderTurnInput`, optional `slashCommandKind` on `ProviderTurnReceipt`, optional `antigravityTemplates` on `AcpProviderSessionOpenRequest`, and optional `getAvailableCommands`, `onCommandsUpdated`, `prepareSlashTurn` on `ProviderSession`.
- `libs/backend/provider-session-contracts/src/index.ts` — re-exported all new contracts, types, constants, and functions.

### Contained Command Templates (Step 2)
- `libs/backend/workspace-intelligence/src/autocomplete/contained-command-templates.ts` (new) — implemented `ContainedCommandTemplates` (`list`, `adoptDraft`, `scanForDispatch`, `read`, `forScope`).
- `libs/backend/workspace-intelligence/src/autocomplete/contained-command-templates.spec.ts` (new) — unit specs covering absent dirs, project-over-user recursive scan, `.claude/skills` exclusion, escaping symlinks, same-scope duplicates, deletion followed by another session's refresh, `adoptDraft` (deletion/swap between draft menu and first send, non-replacement of existing session ledgers, non-shared/non-deleted draft ledger copy, no-op when absent, provider/workspace isolation), scan-to-read swap (`dev`/`ino`), frontmatter stripping / frontmatter-only & blank rejection, and stale `list()` completion ignoring.
- `libs/backend/workspace-intelligence/src/index.ts` — exported `ContainedCommandTemplates`, `ContainedCommandTemplateScope`, and `ContainedCommandTemplatesOptions`.

### Autocomplete Schema & Handler (Step 3)
- `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.schema.ts` — added optional bounded `sessionId: z.string().trim().min(1).max(256).optional()` to `AutocompleteCommandsParamsSchema`.
- `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.schema.spec.ts` — added unit tests for `sessionId` validation.
- `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts` — added optional `@inject(AUTOCOMPLETE_ANTIGRAVITY_LOOKUP, { isOptional: true })` lookup, workspace authorization guard (`isAuthorizedWorkspace`), and `isGeminiConnectionId(providerId)` candidate resolution using `resolveAntigravitySlashCommand`.
- `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.spec.ts` — added unit specs for unbound-host fallback, unauthorized `workspaceRoot` rejection, `antigravity-cli`/`gemini-api` parity, cold-start vs authoritative `[]` precedence, query/maxResults filtering, and pathlessness.

### Frontend Facade, Composer, Message Handler & Chat Input (Step 4)
- `libs/frontend/core/src/lib/services/command-discovery.facade.ts` — added `CommandDiscoveryScope`, scoped `(sessionId, providerId, workspaceRoot)` RPC calls, indefinite-cache bypass for `isGeminiConnectionId(providerId)`, stale/out-of-order response discarding, `invalidateCommands`, and `onInvalidated`.
- `libs/frontend/core/src/lib/services/command-discovery.facade.spec.ts` — added specs for Antigravity cache bypass, scope switching, reverse-order response discard, and in-flight invalidation.
- `libs/frontend/chat/src/lib/services/composer-input.controller.ts` — added `ComposerCommandScope` on `ComposerInputSources`, scope-switch cache clear/refetch, monotonic `_commandFetchSeq` cancellation guard, and reactive re-fetch of open matching `/` menus on `onInvalidated`.
- `libs/frontend/chat/src/lib/services/composer-input.controller.spec.ts` — added specs for `commandScope` forwarding, scope-switch refresh, and in-flight invalidation re-fetch / stale-response ignore.
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts` — subscribed to `MESSAGE_TYPES.AUTOCOMPLETE_COMMANDS_INVALIDATED` and forwarded validated `{ sessionId, providerId }` payloads to `CommandDiscoveryFacade.invalidateCommands`.
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` — added specs for subscription, valid payload forwarding, and malformed payload dropping.
- `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts` — wired `commandScope` (`sessionId`, `workspaceRoot`, tab `providerId`) into `composerInput.connect(...)` and added defensive guards on `vscodeService.config` and `chatStore.currentSessionId`.
- `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.spec.ts` — added spec verifying `commandScope` wiring from active tab / workspaceRoot / providerId.

---

## 2. Behavior per Plan Step & Binding Amendments

- **Plan §1 & §2.1 (Contracts, Grammar, Expansion, Resolver):**
  - `isValidProviderSlashCommandName` enforces `/^[A-Za-z][A-Za-z0-9._:-]{0,127}$/` and `!name.includes('..')` (accepting dotted names like `review.v2`).
  - `isProviderSlashTraversal` returns `true` only when the first word starts with `/..` or `/\..` so callers reject explicit traversal before falling back to `unknown`, while ordinary leading file paths like `/home/me/a.ts explain this` or `/src/../x.ts why` pass through untouched.
  - `parseProviderSlashCommand` trims leading/trailing message whitespace while preserving internal multiline indentation and literal `$` sequences (`$&`, `$$`, `$1`).
  - `expandSlashCommandTemplate` replaces `$ARGUMENTS` via `() => args` (never interpreting `$` replacement patterns and never recursing into skills/commands) or joins `[cleanBody, args]` once with `\n\n`; blank bodies or blank expansions return `undefined`.
  - `resolveAntigravitySlashCommand` follows strict precedence: `/clear` (case-insensitive) -> `local-clear`; active native set (`snapshot ?? seeds`) -> `native-compact` (`compact`) or `native`; contained `templates.get(folded)` -> `template`; otherwise `unknown`. Authoritative empty `snapshot: []` suppresses `seeds`, allowing `project/compact.md` to win.

- **Binding Amendment 4 (`ContainedCommandTemplates` & Autocomplete Authorization):**
  - One shared `ContainedCommandTemplates` service handles both listing (`list`) and dispatch (`scanForDispatch` + `read`, or `forScope`).
  - Project `.claude/commands` is anchored to `resolveProjectRoot(workspaceRoot)` and confined to the commands subtree; user `~/.claude/commands` is anchored to `resolveProjectRoot(os.homedir())` and confined to the commands subtree. `.claude/skills` is never scanned. Absent optional directories return empty (`scanFailed: false`).
  - Escaping symlinks and same-scope folded-name duplicates mark the folded name in `errored` and remove it from `entries` so it never falls back to `user` or raw text.
  - Listed winners are keyed by `(normalizeWorkspaceRoot(workspaceRoot), providerId ?? '', sessionId ?? '__draft__')` -> `folded` `{ scope, dev, ino }`; stale `list()` completions are ignored; another session's `list()` does not overwrite another session's ledger after deletion.
  - `adoptDraft(scope)` copies the draft-scope ledger (`new Map(draftLedger)`) to `scope.sessionId` only when `sessionId` is set, the session has no existing ledger, and a draft ledger exists for the same `(workspaceRoot, providerId)`, without sharing or deleting the draft ledger. Both `autocomplete:commands` and `ProviderSessionPool` dispatch pass the same connection `providerId` (`antigravity-cli` or `gemini-api`).
  - Returned `AntigravitySlashTemplateRef` objects are mapped in a private `WeakMap` to their exact `{ file: ContainedFile, root: ContainedRoot }`; `read(ref)` reads via `readContainedText` (which re-checks `realpath` and `dev`/`ino`), strips Markdown frontmatter leniently (`gray-matter` with `{}` + tolerant fallback), and rejects missing/swapped/unreadable/frontmatter-only/blank files with pathless `RpcUserError('PROVIDER_SESSION_UNSUPPORTED_OPTION')` naming `/<name>`.
  - `autocomplete:commands` authorizes explicit `workspaceRoot` via `isAuthorizedWorkspace` before calling `antigravityLookup` and rejects unauthorized roots with `RpcUserError('UNAUTHORIZED_WORKSPACE')`.

- **Binding Amendment 5 (B5a Write-Set Specs):**
  - Created `libs/backend/provider-session-contracts/src/lib/provider-slash-command.spec.ts` and `libs/backend/workspace-intelligence/src/autocomplete/contained-command-templates.spec.ts` and updated the autocomplete and frontend specs in the B5a write set.

- **Plan §2.4 (Frontend Scoping & Live Invalidation):**
  - `CommandDiscoveryFacade` and `ComposerInputController` scope fetches by `(sessionId, providerId, workspaceRoot)`, discard stale/reverse-order RPC completions, bypass indefinite caching for `antigravity-cli` and `gemini-api`, clear on scope change, and re-fetch open matching `/` menus (including during in-flight RPCs) on `AUTOCOMPLETE_COMMANDS_INVALIDATED`.
  - Claude, Codex, Grok, Kimi, OpenCode, Pi, and CLI-lane menus are unchanged. No filesystem path is returned or displayed in the renderer. No templates or visible styles were modified.

---

## 3. Binding Interface for B5b (`provider-session-composition.ts`)

`AutocompleteRpcHandlers` (in `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts`) injects an optional dependency via:

```ts
export const AUTOCOMPLETE_ANTIGRAVITY_LOOKUP = Symbol.for(
  'AutocompleteAntigravityLookup',
);

export interface AntigravityCommandLookup {
  peekAvailableCommands(input: {
    readonly sessionId?: string;
    readonly providerId: string;
    readonly workspaceRoot: string;
  }): readonly ProviderAvailableCommand[] | undefined;
  listTemplates(input: {
    readonly sessionId?: string;
    readonly providerId: string;
    readonly workspaceRoot: string;
  }): Promise<readonly AntigravitySlashTemplateRef[]>;
}
```

Constructor injection in `AutocompleteRpcHandlers`:
```ts
@inject(AUTOCOMPLETE_ANTIGRAVITY_LOOKUP, { isOptional: true })
private readonly antigravityLookup?: AntigravityCommandLookup
```

Because `libs/backend/rpc-handlers/src/index.ts` is outside B5a's write set, `apps/ptah-electron/src/di/provider-session-composition.ts` can register against `Symbol.for('AutocompleteAntigravityLookup')` (exact same symbol as `AUTOCOMPLETE_ANTIGRAVITY_LOOKUP`) with a single shared `ContainedCommandTemplates` instance:
- `peekAvailableCommands({ sessionId, providerId, workspaceRoot })` -> delegates to `pool.peekAvailableCommands({ sessionId, providerId, profile: 'antigravity', workspaceRoot })`
- `listTemplates({ sessionId, providerId, workspaceRoot })` -> delegates to `containedCommandTemplates.list({ workspaceRoot, providerId, sessionId })`

Other hosts that do not register `AUTOCOMPLETE_ANTIGRAVITY_LOOKUP` receive `undefined` (`isOptional: true`) and return `{ success: true, commands: [] }` for Gemini/Antigravity connections without error.

---

## 4. Verification Results (Run After Final Edits)

### TypeScript (`tsc --noEmit`) & Diagnostics
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/backend/provider-session-contracts/tsconfig.lib.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/backend/provider-session-contracts/tsconfig.spec.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/backend/workspace-intelligence/tsconfig.lib.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/backend/workspace-intelligence/tsconfig.spec.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — **PASS** (exit 0)
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — **PASS** (exit 0)
- `ptah_get_diagnostics` on `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.{handlers,schema}{,.spec}.ts` — **PASS** (`Errors: 0 | Warnings: 0`)

### ESLint
- `npx eslint` across all 21 B5a changed/new files — **PASS** (exit 0, 0 errors, 8 pre-existing warnings on untouched lines: `max-lines` in `chat-input.component.ts` / `chat-message-handler.service.ts`, `preserve-caught-error` in `autocomplete-rpc.handlers.ts`, `no-non-null-assertion` in `composer-input.controller.spec.ts`, unused `LucideIconData` in `command-discovery.facade.spec.ts`).

### Focused Jest Runs (via `scripts/verify.mjs --exec`)
1. `provider-slash-command.spec.ts` (`provider-session-contracts`): **1 suite passed, 14/14 tests passed**.
2. `contained-command-templates.spec.ts` (`workspace-intelligence`): **1 suite passed, 13/13 tests passed**.
3. `autocomplete-rpc.schema.spec.ts` + `autocomplete-rpc.handlers.spec.ts` (`rpc-handlers`): **2 suites passed, 44/44 tests passed**.
4. `command-discovery.facade.spec.ts` (`frontend/core`): **1 suite passed, 36/36 tests passed**.
5. `composer-input.controller.spec.ts` + `chat-message-handler.service.spec.ts` + `chat-input.component.spec.ts` (`frontend/chat`): **3 suites passed, 200/200 tests passed**.

---

## 5. Open Risks
- **B5b integration:** `AUTOCOMPLETE_ANTIGRAVITY_LOOKUP` binding in `apps/ptah-electron/src/di/provider-session-composition.ts` and `Pool.peekAvailableCommands` / `AUTOCOMPLETE_COMMANDS_INVALIDATED` emission in `provider-session-pool.ts` belong to B5b; full end-to-end Antigravity `/` menu behavior depends on B5b wiring those hooks.
- **RPC-handlers project-wide `tsc`:** Skipped running project-wide `tsc --noEmit` on `libs/backend/rpc-handlers/tsconfig.{lib,spec}.json` while B5b concurrently edits `libs/backend/rpc-handlers/src/lib/chat/`; verified B5a's 4 `rpc-handlers` files with `ptah_get_diagnostics` (0 errors) and Jest (`43/43` passed).
- **Frontend `tsconfig.spec.json`:** `libs/frontend/core/tsconfig.spec.json` and `libs/frontend/chat/tsconfig.spec.json` are not CI-typechecked (`target: es2016` and pre-existing `auth-state.service.spec.ts` / `mock-rpc-service.ts` type errors exist outside B5a files); B5a frontend specs were verified via Jest execution (`236/236` passed) and production `tsconfig.lib.json` (`0` errors).
