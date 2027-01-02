# Context

Two standing user decisions, recorded in `CLAUDE.md`:

1. Cleanup is never asked about. After the task PR is merged, reviewed and closed out, the
   coordinating session removes the worktree, the local branch and the merged remote branch.
2. Zero required approvals on the `main` ruleset (`required_approving_review_count` is 0), until
   the user says otherwise. The release ruleset is not changed.

No generated copy of `CLAUDE.md` exists. Only `CLAUDE.md` changes.
