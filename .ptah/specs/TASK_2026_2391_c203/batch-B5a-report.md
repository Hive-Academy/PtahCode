# Batch B5a report

## Resolver

Files:

- CREATED `libs/backend/memory-curator/src/lib/memory-owner-resolver.ts`
- CREATED `libs/backend/memory-curator/src/lib/memory-owner-resolver.spec.ts` (28 tests, including the delegate probes)

### Exported signatures

```ts
export type MemoryOwnerResolverLiveness = Pick<MemoryOwnerLiveness, 'isLive' | 'assertAvailable'>;
export type MemoryOwnerProvenanceReader = Pick<IBotSessionAssociation, 'get'>;
export const MAX_DELEGATE_CHAIN_DEPTH = 16;
export function captureQueueScope(resolution: CaptureOwnerResolution): QueueScope;

@injectable()
export class MemoryOwnerResolver implements IMemoryOwnerResolver {
  constructor(
    @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION) provenance: MemoryOwnerProvenanceReader,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION) admission: IBotMemoryAdmission,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS) liveness: MemoryOwnerResolverLiveness,
    @inject(TOKENS.LOGGER) logger: Logger,
  );
  resolveForSession(sessionId: string, cwd: string | null): CaptureOwnerResolution;
}
```

`captureQueueScope` returns `ORDINARY_QUEUE_SCOPE` for `none` and `queueScopeFromAccess(access)` for `bot`.

The resolver depends on the provenance contract only. It does not import `sqlite-bot-session-provenance.ts`. It reads provenance only through `get`. It has no queue or transcript dependency, so no refusal can drain a queue or read a transcript. The spec checks both the constructor arity of 4 and that no write method is ever called.

### Order of checks in `resolveForSession`

1. `liveness.assertAvailable()`. An incomplete gate or a closed database throws `MEMORY_UNAVAILABLE` for every session, ordinary ones included (plan F9, accepted decision). An untyped throw maps to `MEMORY_UNAVAILABLE` and is logged.
2. `provenance.get(sessionId)`. A throw is logged with its cause and becomes `MEMORY_UNAVAILABLE`, never `none`.
3. No row returns `{ kind: 'none' }`.
4. A refused row throws `DELEGATE_ADMISSION_REFUSED` for a child and `PROVENANCE_UNRESOLVED` for a root.
5. A child walks its parents through `get`, up to 16 levels. Each parent must be active, have the same bot and the same canonical root (`normalizeWorkspaceRoot`), and `isLive` must hold for it. A missing or refused parent, a null parent id, a cycle or a chain that is too deep throws `DELEGATE_ADMISSION_REFUSED`. A lookup or `isLive` throw becomes `MEMORY_UNAVAILABLE`.
6. A non-null `cwd` that is blank, or whose `normalizeWorkspaceRoot` differs from the canonical provenance root, throws `ROOT_RULE_VIOLATION`.
7. `admission.admit({ botId, runRoot: root, requested: { root } })` runs with the stored provenance root. Typed refusals pass through (`OWNER_NOT_LIVE`, `OWNER_CONTEXT_MISSING`, `ROOT_RULE_VIOLATION`, `MEMORY_UNAVAILABLE`). Any other error becomes `MEMORY_UNAVAILABLE`.
8. The call returns `{ kind: 'bot', access }`.

### For B8 (wiring)

- Register `MemoryOwnerResolver` as a singleton at `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER` (`Symbol.for('PtahMemoryOwnerResolver')`).
- Register these first:
  - `BOT_SESSION_ASSOCIATION` (`SqliteBotSessionProvenance`)
  - `BOT_MEMORY_ADMISSION`
  - `MEMORY_OWNER_LIVENESS`
  - `TOKENS.LOGGER`
- Exporting it from the barrel (`index.ts`) is B8's job. This batch did not touch `index.ts`.

### For B5c (trigger and boot callers)

```ts
let resolution: CaptureOwnerResolution;
try {
  resolution = resolver.resolveForSession(sessionId, cwd);
} catch (error: unknown) {
  if (error instanceof MemoryOwnershipError) {
    logger.warn(`[...] capture deferred: ${error.code}`);
    return; // boot callback: return 'failed'
  }
  throw error; // not expected: the resolver maps untyped errors to MEMORY_UNAVAILABLE
}
const scope = captureQueueScope(resolution);
// queue methods take `scope`; curate takes `resolution.kind === 'bot' ? resolution.access : undefined`
```

- Call the resolver first, before any queue drain, transcript read, processed mark or placeholder write.
- On a `MemoryOwnershipError`, defer. Drain nothing, mark nothing and write no placeholder. A boot or backfill callback returns `'failed'` so the session is retried later. This also applies to `MEMORY_UNAVAILABLE` for an ordinary session while the gate is incomplete.
- On `none`, keep today's ordinary behaviour: the queue scope is `ORDINARY_QUEUE_SCOPE` and there is no access.
- On `bot`, pass `resolution.access` to `curate` and `captureQueueScope(resolution)` to every queue method (read, drain, mark).

### Verification (from the worktree root; logs are in `.ptah/tmp/b5a2-*.log`)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-owner-resolver.spec.ts` passed: 28 of 28 tests.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` exited 0 with 0 errors. `tsconfig.spec.json` also exited 0 with 0 errors.
- `npx eslint` on both files exited 0 with no findings.

### Decisions

- **Cwd comparison.** Both sides are canonicalised: `normalize(cwd) === normalize(provenance root)`. The alternative compared `normalize(cwd)` to the raw root. The stored root is canonical already, so normalising it is idempotent, and the check stays correct if a non-canonical root was ever stored. The raw stored root is still what goes to `admit`, which compares strictly. This is reversible.
- **Blank cwd.** A non-null blank `cwd` is `ROOT_RULE_VIOLATION`. Otherwise `path.resolve('')` would resolve it to the process cwd.

## Provenance

Files:

- CREATED `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts`
- CREATED `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.spec.ts` (21 tests, real migrated SQLite through `createMemoryOwnershipFixture`)

### Exported signatures

```ts
@injectable()
export class SqliteBotSessionProvenance implements IBotSessionAssociation {
  constructor(
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION) connection: Pick<SqliteDbProvider, 'db'>,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS) liveness: Pick<IMemoryOwnerLiveness, 'isLive'>,
    @inject(TOKENS.LOGGER) logger: CuratorLogger,
  );
  get(sessionId: string): BotSessionProvenance | null;
  registerRoot(input: { sessionId; botId; workspaceRoot }): void;
  registerChild(input: { sessionId; parentSessionId; workspaceRoot }): void;
  markUnresolved(input: { sessionId; role; reason }): void;
  rekey(fromSessionId: string, toSessionId: string): void;              // own BEGIN IMMEDIATE
  rekeyInTransaction(fromSessionId: string, toSessionId: string): void; // caller's transaction
}
```

### Behaviour

- `get`: no row is `null`. An alias follows one hop and returns the target with `viaAlias` set to the looked-up id. A missing target is refused (`alias-target-missing`); a second hop is refused (`alias-chain`). An active row with a bot and a root is active; anything else is refused with `refusal_reason ?? 'unresolved'`. A lookup failure propagates (never `null`).
- `registerRoot`: blank session id `PROVENANCE_UNRESOLVED`, blank bot `OWNER_CONTEXT_MISSING`, blank root `ROOT_RULE_VIOLATION`, all before any write. An identical active root (directly or through its alias) is a no-op. An already refused row throws `PROVENANCE_UNRESOLVED` without a write. A conflict sets the terminal row to `refused` / `conflicting-registration` inside `db.transaction`, commits, then throws `PROVENANCE_UNRESOLVED` after the transaction, so the refusal is durable.
- `registerChild`: a missing or non-active parent stores a refused child (bot NULL, reason `parent-unknown`) and throws `DELEGATE_ADMISSION_REFUSED` after the commit. A parent at another canonical root stores a refused child (bot = parent bot, reason `parent-root-mismatch`) and throws the same code. Otherwise an active child is stored with the parent's bot and `parent_session_id` = the parent's resolved (post-alias) session id. An existing row: identical is a no-op, refused throws (`DELEGATE_ADMISSION_REFUSED` for a child), a conflict refuses durably and throws `PROVENANCE_UNRESOLVED`.
- `markUnresolved`: no row inserts a refused row (bot, root, parent NULL; blank reason becomes `unresolved`). Active or aliased refuses the terminal row. Already refused is a no-op.
- `rekey`: `BEGIN IMMEDIATE`, `rekeyInTransaction`, `COMMIT`; on error `ROLLBACK` (a failed rollback is logged) and rethrow.
- `rekeyInTransaction`: blank, equal or unknown `from` is a no-op; `from` already aliased to the terminal of `to` is a no-op. `from` aliased elsewhere, a broken alias at `to`, or a cycle (`to` aliases `from`) is `PROVENANCE_UNRESOLVED`. An active `from` whose bot is not live is `OWNER_NOT_LIVE` with nothing changed (an `isLive` throw propagates). An existing terminal of `to` must match `from` in state, role, bot, canonical root and parent, else `PROVENANCE_UNRESOLVED`; a missing one is inserted as a copy of `from` (refused rows stay refused, so a refused `from` keeps `to` refused). `from` becomes `aliased` with `alias_of` = target; a refused child with a NULL parent stays `refused` with `alias_of` set, because the 0088 CHECK forbids `aliased` there. Existing aliases of `from` are repointed to the target, so lookup stays one hop.

### For B8 (wiring)

- Register `SqliteBotSessionProvenance` as a singleton at `MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION` (`Symbol.for('PtahBotSessionAssociation')`), after `MEMORY_OWNER_LIVENESS`, `PERSISTENCE_TOKENS.SQLITE_CONNECTION` and `TOKENS.LOGGER`.
- Barrel export from `index.ts` is B8's job; this batch did not touch it.

### Decisions

- **Root mismatch at child registration is refused durably** (`parent-root-mismatch`). Options: accept and let the resolver refuse later, or refuse at registration. Refusing at registration matches the missing-parent rule and the resolver's same-root chain check. Accepted by the coordinator; reversible.
- **Root comparison** for identity and mismatch uses `normalizeWorkspaceRoot` on both sides; stored roots are kept as given.
- **Refused-for-mismatch child keeps the parent bot id** for diagnostics; the missing-parent child stores NULL as in the design.

### Deviations

- None from the handoff design.

### Verification (from the worktree root; logs in `.ptah/tmp/b5a1-*.log`)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.spec.ts`: 21 of 21 passed.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0, 0 errors. `tsconfig.spec.json`: exit 0, 0 errors.
- `npx eslint` on both files: exit 0, no findings.
