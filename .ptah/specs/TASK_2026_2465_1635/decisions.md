# Decisions

| # | Decision | Evidence / rationale |
| --- | --- | --- |
| 1 | Depth Minimal, BUGFIX flow (implement -> verify -> review) | One library area (`persistence-sqlite` bots), scope fully specified by issue #1635. |
| 2 | Compare workspace roots in JS through one `sameRoot()` helper instead of a win32-only SQL `COLLATE NOCASE` / `lower()` predicate | The stored key is folded with JS `toLowerCase` (Unicode-aware). SQLite's `NOCASE` and `lower()` fold ASCII only (see the acknowledged limitation in `memory-curator/src/lib/code-symbol.store.ts:1424`), so a SQL comparison could disagree with the key for non-ASCII paths. One JS rule is used by every comparison path. |
| 3 | Narrow the `list` / `get` / `readAvatar` / staging-quota SQL predicates and filter rows with `inScope()` in JS | `get` and `readAvatar` select by primary key; `list` and the staging quota are small per-scope sets. This keeps behavior on Linux/macOS exactly identical (`sameRoot` is `===` there) and removes every exact `workspace_root IS ?` comparison at once. |
| 4 | No backfill/normalization migration for legacy dogfood rows | The issue leaves this open. No released build ever wrote bots (issue background: bots first shipped already folded), so only internal dogfood rows could exist, and the read-side fix already makes them readable, writable, and deletable. A migration would add permanent schema history for internal-only data. |
| 5 | Keep `root()` unchanged as the write key | It is the existing storage contract; changing it to the shared `normalizeWorkspaceRoot` (which also folds separators on every platform) would be a separate behavior change outside this issue. |
| 6 | Extract `asPlatform()` in the spec from the existing win32 test | Test-only refactor with no assertion change; the new legacy-casing and non-Windows specs need the same mock/restore. |

## Findings from the independent code-logic review (round 1)

| Finding | Severity | Disposition |
| --- | --- | --- |
| App layer compares scope identity exactly (`bot-schema-upgrades.ts:72`, `bot-application.service.ts:267`), so a legacy row whose JSON spelling differs in case is still unreadable end-to-end | Moderate | Deferred: pre-existing, outside this diff, no data loss. Candidate follow-up issue (needs the maintainer's product decision on scope identity semantics). |
| No-op `save` with a case-different scope compares raw JSON strings and can report `conflict` | Minor | Deferred: unreachable through the application layer today; changing no-op semantics needs a product decision. |
| `list` loads all non-deleted rows of the scope kind before the JS filter | Minor | Accepted: bot counts are small; the index prefix still bounds the scan. Revisit if it grows. |
| Unicode-normalization variants of a path are not equated | Residual | Out of scope: `toLowerCase` does not normalize, and Windows-reported paths are stable. |
| Quota reduce skipped unparseable rows silently | Minor | Fixed in the fix round: now fails `invalid` (corruption signal). |
| Port comment said to pass the stored spelling including case | Minor | Fixed in the fix round. |
| Spec gaps: legacy-cased quota, cross-workspace `list` isolation | Minor | Fixed in the fix round: both specs added. |

