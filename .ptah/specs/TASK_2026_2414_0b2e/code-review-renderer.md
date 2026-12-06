VERDICT: CHANGES REQUESTED

# Renderer logic review of 3eed589897 (chat inspector TASK section)

Score: 7/10

Scope read: all of session-task-reader.ts, the new parts of inspector-task-section.component.ts, the
spec titles, file-link-router.service.ts (the opener), and the backend index and broadcast code.
I did not run the specs. I did not read implementation-notes.md.

## Findings

### Serious

1. **Document open passes the worktree path through a tab-root opener.**
   session-task-reader.ts, `openDocument`, the line that builds `path` (about line 391 in the file).
   - The reader builds an absolute path under the resolved root and calls `opener.open({ path, origin })`.
   - `FileLinkRouterService.resolveContext` (file-link-router.service.ts:222-243) takes the tab's workspace
     path or the active root, not the resolved root.
   - So the dock request is `{ path: <worktree>/..., workspaceRoot: <tab main root> }` (lines 146-149), and
     the VS Code `file:open` call does the same (189-194).
   - The reader's own read passes the contained-folder check against the worktree root. The editor open does
     not use that root.
   - If the display or file backend rejects paths outside the workspaceRoot it is given, a worktree
     outside the main root fails with a generic blocked file. A worktree inside `.claude-worktrees/` may
     pass.
   - I could not confirm the backend rule. This is the one "read path that still uses the tab workspace".
   - Fix: pass the resolved root as the opener's workspaceRoot. `FileLinkOpenRequest` already has a
     `workspaceRoot?` field (line 64), so it may only need setting. Otherwise add a test that proves a
     worktree path outside the tab root opens.

2. **Live refresh probably never fires for worktree reads.**
   The `tasks:changed` filter (session-task-reader.ts effect at about lines 254-280) now matches
   `link.workspaceRoot`, which is the worktree root. That filter is correct.
   - The backend only broadcasts for roots with a started index watcher (`isStarted`,
     `ensureStarted`).
   - task-index.service.ts:224-226 states that a read-only sibling worktree is deliberately not started, so
     no watcher runs there.
   - If `getDigest` on a worktree root does not start a watcher, edits in a worktree never push a
     change. The inspector stays stale with no indication.
   - The spec only simulates a synthetic event for the worktree root (`refreshes on tasks:changed only for
     the resolved root`), so it cannot catch this.
   - Fix: confirm what the backend does for worktree roots. If it does not watch them, add a poll, a
     refresh on focus, or show "worktree view may be out of date". Note it in the PR either way.

### Moderate

3. **The opened document path mixes separators on Windows.** session-task-reader.ts, about line 391.
   - The path is `root.replace(/[\\/]+$/, '') + '/.ptah/specs/<id>/<file>'`, so it yields
     `C:\...\wt/.ptah/specs/...`.
   - Win32 accepts this. The dock title and any exact-string comparison against a normalized path (open
     tab dedup, containment prefix checks) may not. The old main-checkout path had the same shape, so this
     is not a regression.
   - The worktree path now comes from git (`git worktree list`), which usually uses forward slashes on
     Windows. That makes it more likely to mismatch a backslash `workspaceRoot`.
   - Fix: use the separator already in the root, or normalize both sides. Add a Windows-root test.
     None of the added specs exercises a `\` root.

4. **Stale-read handling is correct but untested.** `isCurrent(key, link)` drops a result when the link
   object changed, even if the key is the same.
   - `read()` runs again through `dirty`, so a resolution-only change causes an extra digest round
     trip. That is wasted work, not a bug.
   - No spec covers a response from the old root arriving after the root changed. The spec
     `re-reads from the main checkout when the worktree is removed` is the closest, but it does not
     hold the old response open.
   - The `result` and `previewCache` keys include the root, so a stale write cannot cross roots. I
     found no race, but there is no test for it.

5. **Accessibility of the source line.**
   inspector-task-section.component.ts, the `data-testid="task-source"` `<p>` in the template.
   - The worktree path and the explanation text live only in `title`. That is invisible to keyboard and
     touch users and is read inconsistently by screen readers.
   - Worktree removed and unchecked: the visible text is enough, so this is minor for those cases.
   - Worktree: the path is available only on hover.
   - The branch icon is `aria-hidden`, which is fine. The `{{ ' ' }}` spacing and the truncated branch are
     fine.
   - Suggestion: add an `sr-only` full-text sentence, or an `aria-label` carrying the root. Add a test for
     it.

6. **`unknown` is shown as a "could not be read" absence when the digest is null.**
   `taskAbsence` is only reached for `status === 'unknown'`. A transport failure gives `error`, which is
   a separate path, so this is correct.
   - Resolution `main` with `missing=false` and a null digest gives "found in the main checkout, may have
     been moved". This is defensible.

### Minor

7. `sameResolution` compares `branch` and `searchedWorktrees`. `searchedWorktrees` changing alone makes the
   link not-equal, so `read()` re-runs with an extra digest call. It is harmless.
8. The `lead.missing` case also hides the fallback documents list. This is existing behaviour and is
   unchanged.

## Checks against the brief

1. **Read paths.** Digest, folder listing, preview (`getArtifact` and `readFolderMarkdown`), the
   `openDocument` read, and the `tasks:changed` filter all use `link.workspaceRoot`
   (`lead.resolution?.root ?? tab root`). Only the opener hand-off (finding 1) still uses the tab
   workspace. `openDocument` also fails with `unavailable` when `root` is empty.
2. **Stale state.**
   - The key is root plus task id.
   - Changing the root clears the result, preview, open error and timer.
   - `state` overlays the live `lead`, so a same-root resolution change updates the copy.
   - In-flight reads are dropped by `isCurrent`. I found no race.
3. **Copy.** All six cases are covered. "Everywhere" wording is only reached with `missing === true`.
   An unresolved link says "worktrees not checked". A resolved link with a null digest says "could not
   be read". The change from the old hard-coded `missing: true` on every null digest is correct. No
   source line is shown for `main`.
4. **Windows paths.** See finding 3.
5. **Accessibility.** See finding 5.
6. **Test gaps.**
   - No spec for the worktree-root opener hand-off.
   - No Windows root.
   - No stale-response spec.
   - No watcher test (finding 2).
   - No a11y assertion.
   - No spec for lead `missing=true` with a non-empty folder.

Required before approval: findings 1 and 2, confirmed or fixed. Finding 3 is recommended.
