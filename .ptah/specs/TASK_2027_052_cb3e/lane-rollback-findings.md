# Rollback of a failed child start: findings

## Cause (reproduced)

The worktree was clean for git, but not empty of ignored files. Harness sync writes its records into
the new root when the session starts, before the provider step fails. `rollbackOwned` asked git for
ignored entries and refused on any entry.

Status command of the rollback, run on the unused orphan of the real failure
(`.claude-worktrees/feat-pi-p2-codex-commands-fe0876d60e56`), exit code 0, complete output:

```text
!! .ptah/harness/
```

The directory holds `state.json` and `claude.manifest.json` only. Both were created at 12:17:00, one
second after the checkout (12:16:59). With `--ignored=traditional` git lists the files:

```text
!! .ptah/harness/claude.manifest.json
!! .ptah/harness/state.json
```

## Ruled out

- `node_modules`: the exclude pathspec matches the link. No status line names it.
- Git error, `safe.directory`, pathspec error: the exit code was 0.
- `.husky/_`, MCP config: not present in the unused orphan.

The second orphan (`feat-pi-codex-commands-3e770b3e936c`) also shows `!! .husky/_/*` and
`!! .ptah/specs/README.md`, but a coordinator used that worktree after the failure.

Not traced: which call started the sync (session preflight or folder propagation). Both write the
same files.

## Fix

- The rollback accepts `.ptah/harness/state.json` and `.ptah/harness/<target>.manifest.json`, ignored
  or untracked. They hold no user work.
- Every other entry is still refused. This includes `.ptah/harness/.history/` (saved user copies) and
  `.ptah/harness/.lock` (a sync may still write).
- The refusal reports only counts by kind (untracked, ignored, modified or deleted), with no file
  name and no content. The text reaches the model provider and the host log, and a local file name
  can hold private text. `git status --ignored` in the worktree shows the files.
- A git failure reports only the exit code, because the stderr of `git status` can name files.

## Evidence

The new integration specs use real git. On the old provisioner 6 specs fail; with the fix all pass.

## Limit

In a repository that does not commit its `.claude` skills and commands, harness sync also copies
those into the worktree. The rollback then still refuses, and reports only the counts. A safe removal
must compare each copy with its manifest hash; that is a follow-up.

## Decisions

- Accept only the exact record files, not the whole `.ptah/` directory. Options: whole directory,
  `.ptah/harness/`, exact files. Reason: `.history/` holds user copies. Reversible.
