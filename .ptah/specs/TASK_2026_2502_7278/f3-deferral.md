# F3 is deferred: excluding the spec tree costs a live Git signal

## Decision

`GitWatcherService.subscribeWorkspace` keeps `excludeGlobs: []`. The 2,740
measured directory watches that the git-root subscriptions spend on
`.ptah/specs` are NOT saved by this pull request.

The exclusion was approved on the evidence of its cost. The review of its effect
found a cost on the other side that the plan did not know about, so the decision
belongs to the user. Nothing else in the plan depends on it.

## Why

Task carriers are tracked files. `.gitignore` excludes `.ptah/**` and then
re-includes the spec tree (`!.ptah/specs/**`), so an edit to
`.ptah/specs/<id>/task.md` is a working-tree modification that Git reports.

The workspace subscription is the only feed that sees such an edit:

- `apps/ptah-electron/src/services/git-watcher.service.ts:813` —
  `onWorkspaceBatch` schedules the debounced status refresh that ends in
  `GIT_STATUS_UPDATE`. The separate git-directory subscription cannot see it: a
  file write touches no ref, no index and no `HEAD`.
- `apps/ptah-electron/src/services/git-watcher.service.ts:1134` — the same batch
  feeds `FILE_CONTENT_CHANGED`, which tells an open editor that a file changed
  on disk. A carrier open in the review shell depends on it
  (`libs/frontend/git-ui/src/lib/review-shell/review-shell.component.ts:594`).
- The renderer applies those pushes and does not poll
  (`libs/frontend/git-ui/src/lib/services/git-status.service.ts:544`).

With the glob in place, a carrier written from outside Ptah — which is what
agent sessions do all day — would leave the Git status stale until another
watched change, a stage, a commit or an explicit refresh. The task index still
emits `tasks:changed`, but nothing bridges that event to either consumer.

## The trade, in numbers

The 2,740 directory watches are what the git-root subscriptions were MEASURED to
hold on the spec trees before this change. They are not all a saving: after F1
the task index subscribes those same directories through the same host, and the
kernel returns the existing watch descriptor for an inode a process already
watches. The incremental saving of F3 is therefore smaller than 2,740 and has
not been measured — it is only the directories of roots whose spec tree no
subscriber needs.

| Option | Watches | Behaviour |
| --- | --- | --- |
| Keep the subscription (this pull request) | up to 2,740 spent, at most 4.2 % of the 65,536 ceiling | Git status and open-editor notices stay live for carrier edits |
| Apply the exclusion | an unmeasured part of those 2,740 | Both signals are lost for carrier edits made outside Ptah |

F1 and F2 save about 37,000 watches on the measured session, so the change is
worth having without F3.

## What would make F3 safe

Bridge the two signals before excluding the tree: route the task index's own
change event to a Git status refresh, and carry the changed paths so an open
carrier still receives `FILE_CONTENT_CHANGED`. That is a new dependency between
two libraries and belongs in its own task, judged against a 4.2 % saving.

Evidence trail: `.ptah/specs/TASK_2026_2502_7278/lane-f3-f5-report.md` (the
reviewing lane's trace), confirmed independently against `.gitignore` and the
two call sites above.
