# Local bot reports: findings judged

## Head 74ccbab79abfc277243ae078b9a73a98dc288300

Accepted: 0. Suppressed: 2, both Minor, both with "Verification unavailable: budget".

| Title | File | Judgement |
| --- | --- | --- |
| Longer queue wait widens the window in which a session-end trigger is coalesced away | `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts` (line 1220) | Not caused by this change. The file is not in the diff of this branch against main. It came from main content of that time. No change here. |
| A trigger pass that joins a queued PreCompact pass marks rows the model never read, over a much longer window | `libs/backend/memory-curator/src/lib/memory-curator.service.ts` (line 567) | Same as above. No change here. |

No Critical or Major finding was held, suppressed or unverified for this head.

## Head 50a002c2e35e790de198111c06a043fc4ceb682c (attempt 01MAHQZA06997DZWQG7JGMMNY4)

Accepted: 2. Suppressed: 0.

| Severity | Title | File | Judgement |
| --- | --- | --- | --- |
| Major | Host configuration propagates into Git commands run by commit hooks | `libs/backend/vscode-core/src/utils/exec-git.ts` (line 583) | Valid. Fixed in commit `0d596b675c` and kept since. The bare repository option goes only to read subcommands. A command that can start a hook (commit, merge, checkout, worktree remove, and others) gets the file monitor option only. Real-git specs run a hook that starts git in a bare repository: `exec-git.real-git.spec.ts` and `git-host-options.real-git.spec.ts`. The review thread is resolved. |
| Minor | Other host Git runners still start a repository's fsmonitor program | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.ts` (line 45) | Valid. Fixed. The task cleanup adapters, the lane outcome tracker, harness sync, the approval reader and the review runner use `withGitHostOptions` (earlier commits). `inspect.ts` and `grep-engine.ts` use it since commit `9a5939d2a7`. `nav/git-host-options.spec.ts` runs real git with a file monitor probe. |

## Head d70c0e25942eb9a95de8b689be976e44d7bd393d

No local bot report exists for this head. The check "PtahCode Review" ended with "Review failed before completion".
The report of the final head is read after the push.
