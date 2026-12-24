# Context: explicit options for host Git calls

Every Git process that the host starts on a workspace gets explicit options.

- `-c core.fsmonitor=false` on every call.
- `-c safe.bareRepository=explicit` only when the parsed subcommand is read-only.

The option logic is in `libs/backend/platform-core/src/utils/git-host-options.ts`. `execGit` and the
direct callers use it. A guard spec fails for a new file that starts `git` without it.

- `direct-git-calls.md`: the inventory of call sites, and the reason for each call that is not changed.
- `bot-report-judgement.md`: the findings of the local review reports, and the verdict on each.
