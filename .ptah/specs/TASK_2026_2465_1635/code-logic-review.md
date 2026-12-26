# Code Logic Review — `TASK_2026_2465_1635`

## Summary

| Metric              | Value |
| ------------------- | ----- |
| Overall score       | 8/10  |
| Assessment          | APPROVED |
| Blocking issues     | 0 |
| Serious issues      | 0 |
| Moderate issues     | 1 |
| Failure modes found | 4 |

Scope reviewed: the three changed files in full (`sqlite-bot-repository.ts`,
`bot-repository.ts`, `sqlite-bot-repository.spec.ts`), the bots schema
(`0084_bots.ts`), the application layer that consumes the repository
(`bot-application.service.ts`, `bot-schema-upgrades.ts`,
`bot-workspace-authorizer.ts`), and the existing win32 case-insensitive specs in
`bot-retention.spec.ts`.

Checks run: `npx jest` on `sqlite-bot-repository.spec.ts` (27 passed),
`npx jest` on `bot-retention.spec.ts` + `bot-schema-upgrades.spec.ts` (28
passed), `npx tsc --noEmit` on both `tsconfig.lib.json` and `tsconfig.spec.json`
(clean). The implementer's lint/related-test results were read, not repeated.

Band justification: no blocking or serious defect was found in the diff, and
every issue-listed repository path now routes through one comparison. It is not
in the 9-10 band because the fix is not end-to-end for `list`/`get` when the
stored JSON spelling differs in case from the caller (Moderate 1), and the
quota rewrite and test coverage leave small gaps (Minor 2-4).

## Five logic questions

### 1. How does this fail silently?

- `sqlite-bot-repository.ts:352-359` (quota): the per-row `safeParse` failure is
  dropped from the sum. An unparseable staged-image row silently buys quota
  instead of failing the upload or logging. Unreachable through normal writes
  because `0084_bots.ts:55-66` constrains `bytes`/`workspace_root`, but a
  hand-edited, restored or migrated row is invisible.
- `sqlite-bot-repository.ts:445-450` (`inScope`): a row whose `workspace_root`
  is not a string disappears from `list`/`get` without ever reaching `decode()`,
  which is the method that would report `invalid-row`. This matches the old SQL
  predicate (no regression), but the diagnostic path is now gated by a filter
  that reports nothing.
- `sameRoot(null, null)` is `true` (`sqlite-bot-repository.ts:89-90`). Only the
  remaining SQL `scope_kind` predicate and the table CHECK keep NULL-root user
  rows from matching a workspace scope. Correct today; the JS helper itself
  cannot distinguish the two kinds.

### 2. What user action produces unexpected behaviour?

- Reopening a workspace under a different spelling while a row's
  `definition_json` carries the old spelling: the repository now returns the
  row, but `readStoredBot` compares `JSON.stringify(record.scope)` with the
  caller scope exactly (`bot-schema-upgrades.ts:72`) and `update` repeats the
  exact compare (`bot-application.service.ts:267`). `list` turns the row into an
  `unreadable` entry (`bot-application.service.ts:110-117`) and `get`/`update`
  throw `BOT_SCHEMA_UNSUPPORTED`. This is pre-existing above the repository, but
  it means the legacy row is still not usable in that subset of cases.
- A no-op `save` from a scope that differs only by case: the scope check now
  passes (`sqlite-bot-repository.ts:216`) but the no-op detector compares raw
  strings (`:231-233`), so the call throws `conflict` instead of returning
  `{ changed: false }`. The current application layer rejects the mismatch
  earlier, so this is a contract inconsistency rather than a live path.

### 3. What input data makes this produce a wrong answer rather than an error?

- A staged-avatar row outside the assumed shape (see question 1) makes the
  20 MiB quota wrong by the skipped row's size.
- Unicode-normalization variants of the same path (NFC vs NFD) are not equated;
  `toLowerCase` does not normalize. Windows-reported paths are normally stable,
  so this is residual, not a regression.
- Legacy rows keep their unfolded `workspace_root` forever: the UPDATE at
  `sqlite-bot-repository.ts:236-249` never rewrites it. The same workspace can
  therefore persist under two keys in `bots` and `bot_avatar_images`. Matching
  stays correct on win32 through `sameRoot`, but the indexes at
  `0084_bots.ts:40-41` and `:73-75` no longer serve the legacy key, and a DB
  moved to a case-sensitive host would split the workspace in two.

### 4. What happens when a dependency fails?

- No new external dependency. `sameRoot` cannot throw for string inputs;
  `inScope` and the quota reduce swallow schema failures instead of raising
  (question 1). SQLite errors still propagate through `normalize()`
  (`sqlite-bot-repository.ts:541-555`). `process.platform` is read per call and
  never cached, so the behaviour follows the host at each operation, exactly
  like `root()`.

### 5. What is missing that the requirements never mentioned?

- macOS's default case-insensitive volumes still compare exactly. That is the
  stated requirement, but the same bug class exists there.
- Trailing separators and `/` vs `\` are not equated. The port contract
  (`bot-repository.ts:63-69`) puts that on the caller, and
  `bot-workspace-authorizer.ts:34-42` normalizes before the repository sees a
  root, so this is consistent.
- No spec for the staging quota with a legacy-cased row, and no spec that
  `list(workspace B)` excludes workspace A rows now that the filter moved to JS.
- No backfill of legacy keys; the issue explicitly leaves that decision open.

## Failure modes

### Legacy row rejected by exact scope identity above the repository

- Trigger: a row whose `definition_json` scope spelling differs in case from
  the spelling the workspace provider reports now (legacy row reopened under
  another spelling).
- Symptom: `list` shows the bot as unreadable (`BOT_SCHEMA_UNSUPPORTED`) and
  `get`/`update` throw, even though the repository returns the row.
- Evidence: `libs/backend/bots/src/lib/bot-schema-upgrades.ts:72`,
  `libs/backend/bots/src/lib/bot-application.service.ts:267`,
  `libs/backend/bots/src/lib/bot-application.service.ts:110-117`.
- Current handling: repository-level matching is case-insensitive on win32;
  the application layer compares JSON strings exactly.
- Recommendation: follow-up issue to compare scope identity with
  `sameWorkspaceRoot`-style semantics (or map the caller scope to the stored
  spelling) while still displaying the JSON spelling.

### Silent quota under-count

- Trigger: a `bot_avatar_images` row whose `workspace_root`/`size` fails the
  inline schema.
- Symptom: the 20 MiB staging quota is under-counted; a further upload
  succeeds where it should have failed.
- Evidence: `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:352-359`.
- Current handling: `safeParse` failure is skipped silently.
- Recommendation: `this.fail('invalid')` (or at least a debug log) on parse
  failure; the DB CHECKs make any hit a corruption signal.

### Unbounded list scan

- Trigger: many workspaces/bots in one database.
- Symptom: every `list` call loads all non-deleted rows of the scope kind,
  including `definition_json`, and decodes only the matching ones.
- Evidence: `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:133-139`;
  index `idx_bots_scope_list` at `0084_bots.ts:40-41` no longer filters by root.
- Current handling: correct, but the cost scales with the whole DB.
- Recommendation: acceptable for the current scale; if it grows, keep a SQL
  pre-filter (e.g. exact-or-folded key pair) or carry a canonical root column.

### No-op save reports conflict under a case-different scope

- Trigger: `save` with unchanged content whose scope string differs only by
  case from the stored JSON.
- Symptom: `conflict` instead of `{ changed: false }`.
- Evidence: `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:216`
  and `:231-233`.
- Current handling: application layer rejects the mismatch before the
  repository, so unreachable today.
- Recommendation: compare `content()` through the same root equivalence, or
  document that the definition must carry the stored spelling.

## Blocking issues

None. Every issue-listed repository path (`list`, `get`, avatar reads,
revision/delete through `get`, `save` scope check, `decode` snapshot check) was
traced for a legacy row and each now compares through `sameRoot`
(`sqlite-bot-repository.ts:88-93`), with the remaining SQL predicates still
limiting `scope_kind`, tombstone and expiry.

## Serious issues

None.

## Moderate and minor issues

- **Moderate** — App-layer exact scope identity still rejects legacy rows:
  `libs/backend/bots/src/lib/bot-schema-upgrades.ts:72`,
  `libs/backend/bots/src/lib/bot-application.service.ts:267`. Pre-existing, not
  introduced by this diff, but it caps the user-visible benefit of the fix.
- **Minor** — Quota reduce skips unparseable rows silently:
  `sqlite-bot-repository.ts:352-359`.
- **Minor** — `list` loads and decodes every row of the scope kind:
  `sqlite-bot-repository.ts:133-139`.
- **Minor** — No-op `save` compares raw scope strings after authorizing them case-insensitively:
  `sqlite-bot-repository.ts:216`, `:231-233`.
- **Minor** — Spec gaps: no legacy-casing quota case and no cross-workspace
  `list` isolation assertion (`sqlite-bot-repository.spec.ts:352-402`).
- **Minor** — Port comment still says "pass the stored/open-folder spelling"
  although Windows now accepts any casing:
  `libs/backend/persistence-sqlite/src/lib/bots/bot-repository.ts:63-66`.

## Data flow

1. `BotApplicationService` authorizes a requested root and passes the open-folder spelling (`bot-workspace-authorizer.ts:34-42`) — OK.
2. `list`: SQL by `scope_kind` + tombstone (`sqlite-bot-repository.ts:135`) → `inScope` via `sameRoot` (`:138`) → `decode` via `sameRoot` (`:486`) → application `readStoredBot` exact JSON compare (`bot-schema-upgrades.ts:72`) — repository OK, app-level gap for case-different JSON.
3. `get`: SQL by `id` + `scope_kind` (`:147`) → `inScope` (`:150`) → `decode` (`:152`) → application exact compare (`bot-schema-upgrades.ts:72`) — same gap.
4. `readAvatar`: SQL by `image_id` (PRIMARY KEY) + `scope_kind` + expiry (`:391-392`) → `inScope` (`:395`) → row parse (`:396`) — OK.
5. `stageAvatar`: expired-staging cleanup (`:343`) → quota reduce with `sameRoot` (`:352-359`) → insert with folded `root()` (`:372`) — OK, with the silent-skip caveat.
6. `claim`: `readAvatar` → fallback raw lookup with `sameRoot` (`:424`) → owner check → update by `image_id` (`:434`) — OK.
7. `save` (update): SQL by `id` (`:188`) → `sameRoot` scope check (`:216`) → `decode` (`:224`) → raw no-op compare (`:231`) → CAS update that never rewrites `workspace_root` (`:237-249`) → `claim` → revision insert — OK, with the no-op inconsistency.
8. `save` (insert): folded `root()` written (`:205`) — OK.
9. `delete` / `revisions`: both start from `get` (`:165`, `:286`), so they inherit the fixed matching — OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| ----------- | ------ | --- |
| Windows-only case-insensitivity | COMPLETE | `sameRoot` branches on `win32`; linux/darwin stay exact; both branches pinned by specs (`sqlite-bot-repository.spec.ts:352-402`). |
| All issue-listed paths for a legacy row | COMPLETE (repository) | get/list/readAvatar/revisions/delete/save/decode all use `sameRoot`; end-to-end app identity compare still exact (Moderate). |
| JSON-stored spelling preserved | COMPLETE | `definition_json` and `workspace_root` are never rewritten on update (`:236-249`); only comparisons read them. |
| No weakened spec assertion | COMPLETE | Diff extracts the existing win32 test's platform override into `asPlatform` and adds two tests; every prior expectation is intact. |

Implicit requirements not addressed: cross-workspace `list` isolation has no
spec after the filter moved to JS; the quota path has no legacy-casing spec.

## Edge cases

| Case | Handled | How | Concern |
| ---- | ------- | --- | ------- |
| User scope, NULL root | YES | `sameRoot(null, null)` plus `scope_kind` SQL filter and CHECK | Helper alone cannot tell the kinds apart |
| Legacy row, different casing | YES (repo) / PARTIAL (app) | `sameRoot` everywhere in the repository | App-layer exact JSON compare |
| Invalid/corrupt bot row | YES | `inScope` only parses `workspace_root`; `decode` still reports diagnostics | Unchanged from before |
| Row in another workspace | YES | Full-string equality, no prefix match | No direct spec |
| Workspace row with NULL root | N/A | Forbidden by `0084_bots.ts:27-30` | `sameRoot(null, string)` is false anyway |
| Duplicate bot/image ids | N/A | `PRIMARY KEY` (`0084_bots.ts:13`, `:53`) | `.get()` by id is unambiguous |
| Trailing separator / separator variants | NO | Caller canonicalizes (`bot-repository.ts:63-69`) | Authorizer normalizes before the repo |
| Unicode normalization | NO | `toLowerCase` does not normalize | Residual |
| Concurrent writers | YES | Unchanged `BEGIN IMMEDIATE`; comparison is pure | None |
| DB moved between platforms | PARTIAL | win32-folded key is exact-mismatched on Linux | Deliberate per requirement |
| Quota with legacy casing | YES (code) / NO (spec) | JS `sameRoot` reduce | Test gap |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the application layer's exact scope identity keeps a subset of
  legacy rows unreadable even after the repository fix.
- What a robust implementation would add: case-insensitive scope identity at
  the `readStoredBot`/`update` boundary (follow-up), a quota spec with a
  legacy-cased row, a cross-workspace `list` isolation spec, a loud failure for
  unparseable quota rows, and a decision on backfilling the stored key.

## Fix round re-review

Verdict: **APPROVED**

Re-verified the three fixes against the current worktree:

- Quota (`sqlite-bot-repository.ts:352-361`): an unparseable staged row now
  calls `this.fail('invalid')` instead of being skipped. The throw happens
  inside `atomic()`, so the transaction rolls back and the caller gets a typed
  `BotRepositoryError('invalid')` rather than a wrong quota answer. No
  legitimate row can hit it: `0084_bots.ts:55-66` constrains `bytes` and
  `workspace_root`.
- Port comment (`bot-repository.ts:63-66`): now states that Windows accepts any
  casing of the stored spelling while separators must match, which is exactly
  what `sameRoot` does.
- New specs: `lists only the rows of the requested workspace` pins the
  cross-workspace isolation of the JS filter, and `counts staged images of a
  legacy-cased workspace against the quota` pins the quota path over a
  legacy-cased key (10 x 2 MiB unfolded, then a 1-byte stage folded must throw
  `quota`). Both cover the gaps I raised and would fail on the pre-fix code
  paths they exercise.
- Independent checks: `npx jest` on `sqlite-bot-repository.spec.ts` -> 29
  passed; `npx tsc --noEmit` on `tsconfig.lib.json` and `tsconfig.spec.json` ->
  clean.

Remaining concerns: none new. The deliberately recorded items stand as
recorded - the Moderate application-layer exact scope identity
(`bot-schema-upgrades.ts:72`, `bot-application.service.ts:267`) remains the
top residual and is a follow-up outside this diff; the no-op save raw compare
and the `list` scan cost are accepted at current scale. No blocking or serious
issue exists in the diff.
