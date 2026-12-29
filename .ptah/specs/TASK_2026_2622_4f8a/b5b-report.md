# B5b Antigravity chat slash commands

## Changes

- Amendment 1 and step 1. The interceptor folds only the name of mixed-case `/clear` on explicit opt-in. Chat start uses the workspace preparation provider. Continue passes the stored preparation provider to the router. Neither trusts a renderer opt-in. File paths such as `/project/a.ts explain` remain ordinary text. A first word beginning with `/..` is refused.
- Step 2. ACP retains full lane commands, including refreshed paths. It compares only names and descriptions for the versioned chat snapshot, including during load replay. The first empty advertisement supersedes the cold seeds. Path-only changes never invalidate chat. Only Antigravity chats expose the typed slash hook.
- Step 4. The common open path binds the contained lookup to the acquired cwd, provider and chat. Only new chats adopt the draft ledger. Both credentials share the Electron template service with autocomplete. The pool isolates peeks by root, provider, profile and session. It subscribes before checking an installed snapshot, invalidates on removal and drops stale callbacks. Both load and resume fallback use the same installation path.
- Amendment 2 and step 6. The turn stream confines attachments, resolves and reads under a per-turn Stop signal, then waits for permission changes. Stop aborts preparation alongside the existing follow-up hook. A raw slash cannot consume an owed instruction prefix. The mode RPC runs once in preflight. A single-use prepared object binds the original text and version to the acquired session. The final guard checks identity, generation, mode, permission, command version, Stop, idle state and instructions before turn allocation. Submission has no intervening await before the ACP prompt call. Only then does the history-wrapped prompt return a receipt. The user echo and history keep the original input. Templates send their expansion once.
- Amendment 3 and step 5. Antigravity start and continue use typed admission. The router performs no lookup or compact reservation for Antigravity. Only the final native compact calls `admitManualCompact`, including after a cold load. A command update during the last permission wait also blocks stale coalescing. Coalescing settles the continuation without a query. Reservations release on refusal or completion. Only a native receipt enables the manual marker. The automatic drop detector and usage accounting are unchanged. Text-only `/usage` completes without recording usage or resetting context.
- Amendment 5. Added the three SDK specs and updated the adapter's manual compact fixture to return a typed receipt. Covered the template case and the following automatic drop at 23,504 to 12,955 tokens.
- No edits to B5a files, CLI lanes, history reader, gap marker, 20-second load fallback or usage accounting.

## Files in the B5b write set

- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` and `acp-session-runtime.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts` and `acp-provider-session-runtime.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`
- `libs/backend/agent-sdk/src/lib/helpers/slash-command-interceptor.ts` and `slash-command-interceptor.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts` and `provider-session-chat-adapter.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts` and `provider-session-turn-stream.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/antigravity-compaction.ts` and `antigravity-compaction.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts` and `provider-session-pool.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` and `chat-session-provider-profile.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts` and `chat-slash-command-router.provider-session.spec.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts` and `provider-session-composition.spec.ts`

## Focused verification

Failing-first runs are in `.ptah/tmp/b5b-{red,dispatch-red,rpc-red,host-red,draft-red,drift-red,mode-red}.log`. They include missing snapshot notifications, mixed-case handling, instruction ordering, draft adoption and admission races. The drift run also surfaced an incorrectly scoped usage test helper, fixed before rerunning.

| Focused Jest group | Passing |
| --- | ---: |
| ACP session and provider runtime | 144 |
| SDK interceptor, adapter, stream and compaction | 196 |
| Pool, start profiles and provider-session routing | 191 |
| Electron composition | 49 |
| Unchanged Antigravity CLI lane | 3 |
| Unchanged fake ACP pool and native, account and idle coalescing routers | 78 |
| Total across 15 distinct suites | 661 |

Jest ran through `node scripts/verify.mjs --exec` with each project config, `--runInBand --coverage=false --runTestsByPath`. Logs are `.ptah/tmp/b5b-final-core.log` and `.ptah/tmp/b5b-final-host.log`. The total excludes repeat runs.

- All eight `npx tsc --noEmit --project` checks passed. These covered the lib and spec configs of acp-runtime, agent-sdk and rpc-handlers, plus the app and spec configs of ptah-electron. Both Electron configs passed after B5a added the draft method.
- `npx eslint` on all 22 changed TypeScript files exited 0 with zero errors and seven warnings. Six files exceed the 700-line limit. The remaining warning is an existing non-null assertion in the Pi adapter test at `provider-session-chat-adapter.spec.ts:453`.
- The optional Ptah diagnostics service reported all 22 files unchecked after its 45-second timeout and two retries. The direct project compiler results above cover the changed files.

## Boundaries and open risks

- Verification uses fake ACP agents, synthetic turns and test credentials. No live agy, user database, UI or end-to-end run.
- The autocomplete injection token is exported from the handler only. Electron binds the same global symbol and uses the handler constructor's optional lookup type. Keep the binding aligned if the handler token or constructor order changes.
- The ACP runtime remains usable in headless lanes. Unsupported command failures carry a pathless error code there and the chat stream converts them to `RpcUserError`. Stop can abandon a pending mode RPC. Its eventual reply cannot submit the cancelled prompt.
- No B5a files were modified by this lane. The earlier Electron type error for missing `adoptDraft` was reported to the parent and B5a supplied the method.

## Contract integration

B5b uses B5a's exported resolver, expansion helper and prepared-turn type in `acp-provider-session-runtime.ts:29–33,289–365`. The session hooks and receipt fields compile against the shared contracts. No signature mismatch remains. B5b left all three contract files untouched.

## File-path follow-up

The coordinator supplied the literal test input `/home/me/a.ts explain this`. Start and continue classify Antigravity input with the shared parser and `isProviderSlashTraversal`. If neither matches, the original prompt goes through ordinary dispatch without a slash flag. Queued continuations check the stored provider for ambiguous inputs so the generic slash regex cannot reject Antigravity file paths. The router and ACP runtime also use the shared traversal check. No B5a changes were needed in this lane.

- Before the fix, start called the interceptor and queued continue returned `INVALID_PARAMS`. Ordinary continue already passed. See `.ptah/tmp/b5b-paths-red.log` and `.ptah/tmp/b5b-queued-red.log`.
- Three RPC cases cover start, continue and queued continue. The ACP start case checks a single submission with pending instructions followed by the exact path prompt, with no template scan.
- Follow-up verification in `.ptah/tmp/b5b-paths.log` passed all 113 RPC and 69 ACP tests. The four new cases bring the cumulative count to 665 across the same 15 suites. All four lib and spec type checks for rpc-handlers and acp-runtime passed. ESLint on the five follow-up files reported zero errors and one file-length warning.

## Draft adoption confirmation

`provider-session-pool.ts:643–657` supplies the request provider ID, acquired cwd and session ID, with `!attach` as the new-chat flag. Both load and resume carry an attach object. `provider-session-composition.ts:780–788` calls `adoptDraft` once when that flag is true, before creating the scoped lookup. Autocomplete uses the same template instance. The passing pool test at `provider-session-pool.spec.ts:516` checks both flags. The Electron test at `provider-session-composition.spec.ts:1214` checks the matching menu and session scopes for both provider IDs. The B5a interface is present and its implementation remains untouched.
