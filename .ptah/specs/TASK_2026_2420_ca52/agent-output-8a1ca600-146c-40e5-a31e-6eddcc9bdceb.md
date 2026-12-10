# Round-two backend handoff

The software-architect assignment permits one architecture document. A coding lane is needed for the visibility service, resolver and regression edits. The reassignment report returned `no-parent-recorded`.

## Task-root registration

Implement `verifyTaskRootRegistration(candidate, openRoots): Promise<'registered' | 'removed' | 'ordinary'>` in `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts`. Use the realpath identity and Windows folding already provided by `canonical-path.ts:132`. Resolve Git common directories using the bounded `rev-parse --git-common-dir` pattern in `git-evidence/git-merged-evidence.service.ts:223`. Anchor repository scans at a live checkout. Record linked checkout provenance for all entries of an authoritative list, including the current root. Inventory currently excludes the current root at `git-task-folder-visibility.service.ts:412`. Retain known checkout identities and their observed aliases across list cache expiry, failed close, and directory removal.

Use the existing bounded worktree-list execution and parser. Give registration-only scans their own in-flight promises keyed by canonical Git common directory and the host removal generation. Release a promise when it settles. Gather registration metadata in this operation. The task inventory at lines 413–419 opens sibling specs directories and remains the separate resolver input. A generation advance must fence an older positive result, including a positive obtained while a list was already in progress.

Return `registered` for a current, live checkout whose registration and checkout identity agree. Return `removed` as the fail-closed admission outcome for a known or identifiable linked checkout that cannot be confirmed. A failed Git call alone gives no evidence of removal and must preserve previously known provenance. Return `ordinary` for ordinary folder provenance. A linked checkout opened alone must seed provenance while discoverable, including by inspecting its Git administrative relationship. A directory already recreated before the host has observed any Git metadata needs provenance from the opening or removal event to be distinguished from an ordinary folder.

Recheck the candidate at the point of task use. The same canonical string can denote a replacement directory. Confirm the local Git administrative relationship and filesystem identity against registration, and reject generation changes while admission is pending. The enum is a point-in-time result. The backend RPC lane must place the call at the task operation boundary, including index startup and editor Open. If admission and first I/O can yield separately, coordinate an internal identity or generation fence at that boundary. The guarded path in `tasks-rpc.handlers.ts:1758–1853` should combine the result with existing canonical containment and authorized repository checks. For `ordinary`, allow an existing authorized open folder or contained ordinary workspace. For `removed`, reject even an exact open match. A missing service or an indeterminate known checkout needs fail-closed handling on guarded host paths.

## Resolver and session listing

Modify `libs/backend/task-specs/src/lib/task-link-resolver.ts`. The resolver reads local task IDs alongside inventory at line 95 and can publish them through multiple branches at lines 176–227. Gate local task I/O on checkout provenance before `readMainIds` at line 239. An open stale checkout supplies no local IDs, including when the session path equals the open root. Preserve the distinction between an unreadable or unverified source and a definitively missing task. Apply equivalent verification before using sibling inventory positives when the registration may have changed during inventory. Publish canonical identity for resolved roots through the caller contract coordinated with the RPC lane.

`session-rpc.handlers.ts:679` already resolves links once for the page and lines 853–855 delegate to `TaskLinkResolver.resolve`. Reuse that entry point for S1. Inspect the exception fallback at lines 857–905 for a stale-root index read. Keep expected registration failures inside the resolver's result contract so they do not trigger that fallback. If the fallback remains reachable for a removed checkout, the session RPC owner needs to gate it before `findMissingTaskIds`. Keep the existing request shape unless the session RPC owner finds a concrete need for additional identity data.

For R2-7, the callers must use the same host canonical identity for resolved links, open-workspace fallback and removal notices. Retain the last known identity for removal notices that arrive after the path disappears. Treat notices without a known identity as broad invalidation. Summaries targeting that identity are invalidated regardless of their `resolvedFrom` value.

## Decisions

- Use coalesced registration-only scans and keep full inventory for discovery. The existing scan opens sibling task directories after obtaining registration, which creates the race and fan-out described in R2-5 and R2-6. The internal query can be revised independently of the RPC schema.
- Keep the existing `session:list` resolver integration. The existing page-level call already reaches the affected backend component. A caller-side fallback guard is conditional on the fallback remaining reachable, and can be added independently.

## Regression handoff

Proposed test names for the service, resolver and owning RPC suites:

- `rejects a known worktree recreated at the same path while its layout workspace remains open`
- `admits a contained ordinary workspace and rejects a removed nested worktree`
- `rejects a replacement when Git emitted the old registration before checkout removal`
- `shares overlapping registration scans across open folders in one repository and generation`
- `starts a new registration scan after removal advances the generation`
- `does not read local task IDs from a removed workspace listed as main`
- `does not publish a stale local task summary in session:list`
- `uses one canonical identity for a junction alias and its real checkout`
- `matches case-only Windows spellings of a registered checkout`

Assert that registration performs no sibling specs reads. Exercise the organization refresh, digest and preview overlap at the RPC boundary and count Git list invocations independently of inventory. Use a deferred listing and a replacement checkout to expose the timing window. The parent owns the sequential focused Jest, TypeScript and ESLint verification.
