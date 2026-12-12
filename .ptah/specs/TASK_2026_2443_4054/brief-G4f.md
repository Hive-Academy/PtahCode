# Brief G4f — G-ACP · TASK_2026_2443_4054

Required Skills: none

Added by the coordinator (D-37, parent request): plan row :70 says a Gemini key save or delete
"retires warm API sessions". G4e made the pool skip a stale entry on the next open or dispatch
(lazy). No batch closes an idle warm `gemini-api` process when the key changes, so that process
keeps the old (or deleted) key in its environment until the idle sweep. This batch closes it.

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: write it to `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G4f.md`.

## Goal

After a successful Gemini key save or delete, close every idle warm `gemini-api` pool entry whose
key revision is not the current revision. Close a busy entry when its running turn ends. A next
send resumes the same native session with the new key (existing `acquire` path).

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.spec.ts`

## Read set

- `implementation-plan.md:70,85,86` (save/delete row, open request row, Electron composition row).
- `decisions.md` rows D-12, D-29, D-30, D-31, D-36; `report-G4e.md`.
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts` (whole file, ~130 lines).
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts:106-112,144-160,200-229,520-547,633-679`.
- `apps/ptah-electron/src/di/provider-session-composition.ts:386-420,597-645` and the place where the
  composition disposes the pool (find it).
- `libs/backend/auth-providers/src/lib/di/register.ts:81-85` (`NativeApiKeyAccess` is a container singleton).

## Contract

1. `NativeApiKeyAccess.onRevisionChange(listener: (slot: NativeApiKeySlot) => void): () => void`.
   - Call each listener after a successful `save` or `delete` advances the slot revision, outside
     the slot mutation chain, so a listener cannot delay or fail a mutation.
   - A listener that throws is caught and ignored (no key in any log). Other listeners still run.
   - A failed mutation does not advance the revision and calls no listener.
   - The returned function removes the listener.
2. `ProviderSessionPool.retireStaleKeys(providerId: string, currentRevision: number | undefined): Promise<void>`.
   - For each entry with `entry.providerId === providerId`, `entry.keyRevision !== undefined` and
     `entry.keyRevision !== currentRevision`: under that session id's lock (`withLock`), recheck that
     the entry is still the live entry. If no turn runs, close it with a new `CloseReason`
     `'key-changed'`. If a turn runs, mark the entry; the sweep closes a marked entry with
     `'key-changed'` once no turn runs and no lock is held (do not wait for the idle window).
   - Entries of other provider ids (including `antigravity-cli`) and entries without a key revision
     are never touched.
   - The running turn is not aborted: it was admitted with a revision that was current at dispatch.
   - After `dispose`, the call is a no-op.
3. Electron composition: after the pool is created, subscribe once to
   `NativeApiKeyAccess.onRevisionChange`. When the slot is `nativeApiKeySlotFor('gemini-api')`, call
   `pool.retireStaleKeys('gemini-api', gemini.revision())`; log a failure without detail from the
   key. Remove the subscription where the composition disposes the pool.
   - Resolve `NativeApiKeyAccess` only if it is registered (`container.isRegistered(NativeApiKeyAccess, true)`).
     An unregistered class resolve makes a second instance with its own revisions. If it is not
     registered at composition time, report it as an open issue; do not register it yourself.

## Tests (sentinel values only)

- `native-api-key-access.spec.ts`: listener gets the slot after save and after delete; no call on a
  failed write; a throwing listener does not fail the mutation and does not stop other listeners;
  unsubscribe works.
- `provider-session-pool.spec.ts`: idle stale `gemini-api` entry closes with `key-changed` and its
  credential is revoked; a current-revision entry stays; an `antigravity-cli` entry and a no-revision
  entry stay; a busy stale entry stays during the turn and closes at the next sweep after the turn;
  the next `acquire` after retirement opens with `resume` of the same native session id; no-op after
  `dispose`.
- `provider-session-composition.spec.ts`: a Gemini key save calls `retireStaleKeys('gemini-api', <new revision>)`;
  a change of another slot does not; dispose removes the subscription.

## Out of scope

- Background runs and standalone lanes are one-shot launches; they keep the credential they were
  launched with. Do not change them.
- Codex (`codex-api`) retirement belongs to the Codex batches.
