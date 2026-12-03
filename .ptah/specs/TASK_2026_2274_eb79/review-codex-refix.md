# Follow-up review for PR #1433

Reviewed the eight-file diff in `9b3c18b76a` against the prior Codex and Claude findings.

- All nine `root()` call sites use the folded Windows key consistently for new bot and avatar rows. Bot definitions and revision snapshots still serialize the supplied scope, and repository reads return the decoded definition with its original casing. Both Windows specs save using mixed case and read using different casing. The retention spec checks the returned definition and its revisions, and the application assertion uses an authorizer stub that returns the original spelling.
- Only the create schema makes `scope` optional. Update still uses the required `BotEditableSchema.scope`. Create selects the open root or user scope and passes it through `editable()`, which authorizes workspace scopes before saving. Both RPC regressions delete the scope property and invoke the `bots:create` callback registered by `BotsRpcHandlers`.
- All 17 repository database access sites now use `this.db`. The sole `this.connection.db` access is inside the guarded getter. The fault-injection spec checks the original commit failure, restores the spy, then verifies that a subsequent read and save both throw `unusable` before the fixture rolls back the open transaction.

## Findings

- **Serious** — `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:74`. Existing Windows bots and avatars stored under mixed-case keys become inaccessible even when reopened with their original path spelling. The parent commit stored `C:\Projects\Foo` verbatim. The fixed repository binds `c:\projects\foo` to exact `workspace_root IS ?` predicates in list, get, and avatar reads (lines 121, 132, and 356). Revision and delete lookups depend on get, and direct saves reject the old key at line 190. A compatibility fix must handle both tables and the snapshot consistency check at line 437 while preserving the JSON path spelling. Both Windows regression specs create their rows after folding is enabled, so neither covers the upgrade from an existing mixed-case key.
- **Minor** — `libs/shared/src/lib/types/rpc-bots.schemas.ts:217`. The create schema comment says the application supplies scope before parsing. The application now fills it after parsing and passes it to `editable()` for authorization. Update the comment to reflect the new order.

## Verification

The three changed Jest specs passed in scoped runs (58 tests total), and ESLint passed for the six changed TypeScript files. The existing-row finding follows from the committed storage and query changes and was verified by inspection.

VERDICT: CHANGES_REQUESTED
