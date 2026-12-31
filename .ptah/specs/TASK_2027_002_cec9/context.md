# No work without an owner

## Problem

Work stops and nobody knows. On one day in a busy workspace:

- Two approved goals had no session after a release and two handoffs. One branch held 16 uncommitted files and no commit for two days; another held 2 commits and was more than 650 commits behind `main`. They were found only because the user asked.
- A goal list kept by agents named owner sessions that had ended days ago. Newer goals existed only as prose below its table.
- 132 worktrees and branches held unmerged commits or uncommitted files. A content check showed only 9 of them were real unowned work; the rest were merged under another name, replaced by a `-2` branch, or scratch copies. Nobody could tell which without the check.
- 18 task carriers on `main` said `in_progress`; 15 had no live worktree and no change for days.
- Orders sent to a child session just before its handoff had to be sent again.
- A review result was held by the coordinator of the workspace, but the session that owned the branch did not know it and reported "ready" with four serious findings open.
- A task with several pull requests was linked to one session, so the first merge could close the whole task as done.
- Follow-ups named in a release text two weeks earlier (five parts of one feature) had no task and no owner. They were found by chance.
- About 80 follow-up lines lived only in a goal list, with no task and no owner.
- An urgent order (a release push that was already approved) waited in a child's message queue behind an older, longer order. The child went idle, was reported as "completed, no deliverable", and then started on the older order. Nobody was told that an urgent order waited, for how long, or behind what.
- A deliverable written as a sentence, not a path, was reported as missing with "treat the task as NOT done". Real misses get lost among such false alarms.
- Held messages are lost at an app restart. A separate change tells the parent when a held message is lost because the session ends; the restart case stays open.

## Root causes

| #   | Cause                                                                                                                                                                                                                                                                                   | Where                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| R1  | Ownership is typed prose (goal lists, state notes), never recomputed from the source. It goes stale the moment a session ends.                                                                                                                                                          | process                                                                                                                      |
| R2  | The child-session registry lives in memory. On a clean host shutdown, live children are marked `stopped (host-shutdown)` in memory only, with no completion and no successor; a crash marks nothing. Only a few ended children are kept. A release restart ends every child in silence. | `session-children/session-spawner.service.ts` (`dispose`), `session-child-succession.ts` (stop-type ends start no successor) |
| R3  | A parent notice follows the handoff acknowledgements to a successor, but it is dropped with a log line when that target is not active, the child record is gone, or the send fails. A stored report does not wake a parent that is not live.                                            | `session-spawner.service.ts` (`sendParentNotice`)                                                                            |
| R4  | A handoff is complete when the handoff file exists. Nothing checks that each open item has a receiver. Coordinator-to-coordinator handoffs carry their lists as prose.                                                                                                                  | `session-handoff.service.ts`                                                                                                 |
| R5  | Held messages are claimed from an in-memory adapter after the successor accepts its prompt. A message that arrives between claim and settle has no path, and nothing is durable over a restart.                                                                                         | `session-held-message-transfer.ts`                                                                                           |
| R6  | Rework creates a new branch; the old one stays with no "replaced by" record. Noise hides the real orphans.                                                                                                                                                                              | process                                                                                                                      |
| R7  | Task status is typed. Close-out runs only for merged PRs; nothing detects a stale `in_progress` task.                                                                                                                                                                                   | `task-end-hook` close-out and reconcile scan                                                                                 |
| R8  | "Wait until X" items (a push order, "after the release") have no trigger. When X happens, nobody is watching.                                                                                                                                                                           | process                                                                                                                      |
| R9  | Review results are files or messages, not facts of the item. "Ready" is typed by the owner, not computed from open findings at the head.                                                                                                                                                | process; review lanes record a verdict, not the item                                                                         |
| R10 | Close-out takes only the newest session link of a task and treats its first merged PR as the end of the task.                                                                                                                                                                           | `task-end-hook/close-out/task-pr-reconcile-scan.ts:149-176`                                                                  |
| R12 | A session's message queue is first in, first out, with no priority and no age. Nothing reports an order that waits, and an idle session with a queued order counts as finished.                                                                                                         | session message queue; lane completion state                                                                                 |
| R13 | A lane's deliverable is judged only by "a file exists at this path". A value that is not a path cannot pass, so it reads as a miss.                                                                                                                                                     | `cli-agent-runtime/cli-agents/lane-completion-envelope.ts` (`nextAction`)                                                    |
| R14 | A pin that the router drops is reported only as a warning in the spawn reply. A standing order that limits providers is prose, so the router cannot know it.                                                                                                                            | `vscode-lm-tools/code-execution/mcp-core/spawn-route-resolver.ts` (`pin-not-user-named`)                                     |
| R15 | A CLI lane that stops at its provider's usage limit reports status `completed` with exit code 0; only the stop reason says `usage-limit`. A caller that reads the status counts unfinished work as done.                                                                                | lane completion status and signal                                                                                            |
| R11 | A follow-up written in prose (goal list, release text, review report) has no carrier, so nothing can be late.                                                                                                                                                                           | process                                                                                                                      |

## What the product already has (reuse, do not rebuild)

- `session_organization` SQLite store: per session `worktreePath`, `branch`, `status`, `parentSessionId`, task links and PR links. Durable.
- Task carriers (`task.md`: status, assignee, claim, updated) and the SQLite task index.
- PR reconciler in `task-end-hook`: watches PRs of tasks that have a session link and a branch (open, merged, closed or unknown; no head, no checks), from startup, with a delay from 5 up to 60 minutes.
- Host-run lease: heartbeat every 30 s per host run (not per lane or session).
- Handoff adoption: lanes and children already move to the successor tab (`adoptWork`); the gap is durability and open items, not the re-point.
- Durable parent envelope store for reports and completions.
- `HostAttentionCoordinator` for native notifications (a "Task failed" scope exists and is unused).
- Cron scheduler with named handler jobs.
- Verify lock status (slot holders and queue, with process and task names).

## Design

### a) One record per open piece of work

An open item is a branch (or a detached worktree) that holds commits not on `main` or uncommitted files, plus every `in_progress` task.

Computed every time from the source, never typed:

| Fact                                           | Source                                                                                                                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| commits ahead and behind, last commit time     | git                                                                                                                                                                                                       |
| uncommitted files, newest file change          | git status, file times                                                                                                                                                                                    |
| content already on main                        | per-file patch test and line share (as in the checker)                                                                                                                                                    |
| PR state, head, checks                         | PR reconciler cache, `gh`                                                                                                                                                                                 |
| owner session and whether it works on the item | a durable child row (P1) + the session active in the adapter + a turn or lane of that session in that worktree. `session_organization.status` is a typed label and is not used as liveness                |
| PR head, state, checks, merge time             | one repository-wide PR query with its own stored cache and age (P2); old data gives `unknown`                                                                                                             |
| waiting proof                                  | CI on the PR head, verify-lock entry of the worktree (with the lock's own stale check), running lane, stored user question, provider limit with reset time                                                |
| open findings at the head                      | review lane outcomes recorded against the item and its head (a review lane brief names the item; its verdict and findings file are stored with it), PtahCode Review results, unresolved PR review threads |

Identity: each item has its own id. Branch, head commit, worktree git folder and task id are aliases; matching goes worktree folder, then branch, then head ancestry. A rename or a `-2` rework keeps the item.

Typed, and only these: `nextStep` (one line), `actor` (`session`, `coordinator` or `user`), `replacedBy`, and a park with a reason and a condition. Each field stores its writer, time and head commit; when the head changed, `nextStep` shows as old. `dueAt` is set by the host from the item kind, with a hard maximum; one extension without a change is allowed, then the coordinator must confirm. `actor = user` must create a stored user question. They live in one new table in the existing session-organization store, keyed by the item id.

`Ready` is computed, never typed: a head is ready only when the required reviews ran on that head and no finding is open. A finding stays open until a later head is reviewed or a coordinator closes it with a reason. A session that reports "ready" while the computed state says otherwise gets the list of open findings back instead of a pass.

A task is done only when every linked PR is merged or closed with a reason, every phase of its phase table is done, and no open item carries its id. The reconcile scan and the board are changed to respect open phase rows in a separate task; this design does not change them again. It only reads their result: an item whose task has open phases is never `nothing-open`.

Item kinds: a branch or detached worktree with work; the main checkout (uncommitted files, local commits not on origin); an `in_progress` or `in_review` task (carriers read from every worktree and unmerged branch, merged by id); an approved goal that has a task but no branch yet (label `approved`, any status that is not final). Stashes are counted.

States, in this order: `done` (branch head is part of a merged PR head, or every changed file is equal on main; line share alone is only "likely merged"), `replaced` (`replacedBy` names a live or done item that covers every changed file; cycles refused), `parked` (until its condition: PR merged, release tag exists, task done, or a date; always with a last date), `waiting` (a proof from the table above, each with its own maximum, and a total of 6 h that only real progress resets), `active` (the owner works on it and a change came before `dueAt`), `needs-owner` (everything else), `unknown` (a source failed; listed, never hidden).

### b) No owner, no silence

An item becomes `needs-owner` when its owner ends, fails, is interrupted (host stop or crash), hands off without a proved successor, or shows no change by `dueAt`.

Who is told. Each repository has one coordinator role with a lease and an epoch (the front desk, or the user's main session). Order: the live parent; else the live coordinator role; else the user. With two possible targets, the user. Assigning an item is a compare-and-set on the item, so two coordinators cannot both take it.

- Notice 1 goes to that coordinator, 10 minutes after the change (a change that reverts in that time sends nothing). The notice is kept on the item, not only in a session inbox, so deleting a session cannot remove it. Stored is not delivered: the item stays `needs-owner` until a live session accepts it.
- The main user channel is durable: a permanent count in the app and the list, with "seen" and "acted" recorded. The OS notification is an extra, with its own setting that is on by default; it goes out when no coordinator is live, or the coordinator did not resolve the item in 30 minutes. When the user returns, one summary is shown.
- Notices group by cause and show at most 5 items (uncommitted work and the oldest first), then a count. They repeat with growing force until the item is resolved, not until it is touched. "Ask to drop" is an open user question, not a resolution.

False alarms are avoided by proofs, not by silence: CI running on the current head (at most 3 h; queued with no runner at most 30 min), an entry of the worktree in the verify lock that the lock itself does not judge stale (at most 2 h), a running lane, a provider limit (until its reset plus 30 min), and a stored user question (reminded once a day; after a restart that lost it, the item says "question lost, ask again"). `waitingSince` is stored on the item, with a 6 h total.

Restart and several hosts: nothing depends on memory. P1 writes a durable child row at start (state, host run id) and the end cause at each end; at startup a "running" row whose host run is dead means "interrupted". The scan runs at startup and every 5 minutes, under one scan lease per repository (git common folder), so two windows or two hosts do not both notify. No notice goes out until session restore is ready and two scans agree. A unique key on item, state and epoch makes one transition give one notice. The scan stores "last good scan" and the number of items read; a scan older than 15 minutes while the app runs is itself an alarm, and the script reads that time too.

### c) A handoff is complete only when every item has a receiver

The receiver check never refuses a handoff: a session at its budget limit must still be able to hand off. Before the handoff completes, the host lists the items owned by the predecessor and by its children. Each item goes to the successor by default (owner and parent links re-point, as `adoptWork` does for lanes today). An item that the handoff file names as unowned, or that the host cannot confirm, is marked "unowned: not confirmed" and sends notice 1. When any handoff is refused for another reason, the host still writes the item list.

Proof of takeover: for a top-level session, the acknowledgement record in state `closePending` or `closeCompleted`; for a child, whose successor is told not to acknowledge, the first settled turn of the successor. No proof within 10 minutes turns the items `needs-owner`. Between two coordinators the same rule applies, and the coordinator role moves with a new epoch. A handoff file newer than the last proved takeover is itself an open item.

Orders become records: id, item, target head commit, sender, state (stored, delivered, accepted, done, cancelled), expiry. They are stored before they are sent, go to the owner of the current epoch, and repeat until accepted. An order for a session with no item keeps a session address. This closes the claim-to-settle gap of R5 and the "send it again" problem. Because the records are durable, held messages survive a restart: after restore, each order in state `stored` or `delivered` is sent again to the owner of the current epoch, and an order whose target is gone becomes an item with `actor = sender`. The notice for a held message lost at session end (built in a separate change) stays; the durable record adds the restart case.

Orders carry a priority (`normal` or `urgent`, set by the sender) and their age. Rules:

- An urgent order goes before older normal orders in the queue. It never interrupts a running turn unless the session supports steering into a running turn.
- An order not accepted within 10 minutes (urgent) or 60 minutes (normal) becomes an item with `actor = sender`. Its notice says how long it waited and what is ahead of it (the order id and age, or the running turn).
- A session that goes idle with an order still queued is not "completed". Its state is "idle, N orders queued", and the queue is drained before any completion is reported.

Lane deliverables (R13): a value that is not a path (no path separator and no file extension, or it contains spaces and does not exist) is shown as "not a path, check by hand", not as missing. The spawn call warns when a deliverable does not look like a path. "Treat as NOT done" is kept for a real path that is missing or empty.

### Stale tasks and follow-ups: an owner or an end, without a flood of tasks

Stale tasks (`in_progress` or `in_review` with no live owner and no change). The scan proposes one end per task, computed from the source, and the coordinator accepts them as one batch per day (default: accept after 24 h unless someone objects; nothing is deleted):

| Fact                                                                 | Proposed end                                                                             |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| every linked PR merged and every child task done                     | `done`                                                                                   |
| no branch, no worktree, no commit carries the task id                | back to `backlog` with the note "owner ended, no work started" (an un-claim, not a loss) |
| a branch or worktree with work carries the id                        | the item becomes `needs-owner` (rule b)                                                  |
| an epic whose children are done but whose own status was never moved | `done`, after its phase table is checked                                                 |

Follow-ups. A follow-up is not a task of its own. It is one line in a follow-up list of the task it came from (a section of that task's `context.md`, with an id per line), or, when it has no source task, of one standing follow-up task per area. Rules:

- A follow-up line must have a source task. A review report, release text or goal list may name follow-ups only by their line id.
- A task cannot move to `done` while its list has open lines, unless each open line is moved (to a new task or the area task) or closed with a reason ("won't do", "covered by #n"). The move is one action for the whole list.
- New tasks come from follow-ups in batches: at most one new task per area per week, holding the lines that belong together. The rest stay in the area task, ranked by risk.
- The scan reports two numbers per area: open follow-up lines, and the age of the oldest. An area whose oldest line is older than 30 days is itself an item with `actor = coordinator`.
- A release PR body that mentions a follow-up, a later part or "not in this release" must name a line id or a task id. A CI check on release PRs enforces it.

Migration: the about 80 follow-up lines of the old goal list and the release-text follow-ups go into area tasks in one pass (one task per area, not one per line).

### Who runs the checker, and when

A script that nobody starts repeats the problem, so P0 depends on no one's memory. Status: this PR adds only the script. Steps 1 to 3 below are row P0b of the phase table and are not built yet; until they land, the script runs only when someone starts it.

1. A scheduled job of the app (the existing cron scheduler, a prompt job on the smallest model) runs `npm run open-work -- --public` every hour in the main checkout. When the "no owner" count is above zero or grew, it writes one short notice to the coordinator session of the workspace, and to the user when no coordinator is live. Cost: one small model turn per hour.
2. The session-handoff skill runs `npm run open-work` before it writes the handoff file and copies every item that the predecessor owned into the "Open items" section with a receiver or "unowned".
3. A coordinator session runs it at its start (the coordinator start rules already require reading the state file; the checker output replaces the typed owner column).
4. From P2 the host scan replaces 1 and 3 with a named cron handler that needs no model, and P4 replaces 2.

### d) Where the user sees it

The Tasks board fits best: the user already looks there for work, and an item usually has a task. Branches with work and no task show as cards in the same lane (and the scan offers to create the task). The session list gets only a count badge on the coordinator row. Sketch, for approval before any UI work:

```
Tasks  [Backlog] [In progress] [In review] [Needs an owner 3] [Done]

Needs an owner                                    since    next actor
  fix/example-a               16 files, no commit     2 d   coordinator
    owner ended (app restarted)      [Assign] [Park until...] [Ask to drop]
  fix/example-b               2 commits, 654 behind   2 d   user
    conflicts with a user decision   [Assign] [Park until...] [Ask to drop]
  Task: workflow speed-up     in_progress, no worktree  3 d   coordinator
Waits for you (2)
  Phone check               "open the chat on the phone"
```

## Options

|          | A. Repo script + rules                                                            | B. Host feature for all users      | C. Both, in steps (recommended)    |
| -------- | --------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------- |
| Cost     | S: one script, specs, two rules                                                   | L: 5 PRs, one migration            | S now, then B's phases             |
| Users    | this repository only                                                              | every Ptah user                    | both                               |
| Found by | someone running it (start of a coordinator, before a handoff, hourly cron prompt) | the host, at start and every 5 min | the script at once, the host later |
| Notices  | none; a list on demand                                                            | coordinator, then user             | list now, notices later            |

Tested against the problems above:

| Problem                                            | A                                                                                                                  | B                                                                                  | C                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ----------------------------------------- |
| Goals with no session after a restart and handoffs | yes, as soon as someone runs it                                                                                    | yes, within 5 min of the restart                                                   | yes                                       |
| Stale owner names in the goal list                 | partly: shows real owners, but the prose stays                                                                     | yes, if goals become tasks (migration)                                             | yes                                       |
| 132 items, 9 real orphans                          | yes (content proof)                                                                                                | yes                                                                                | yes                                       |
| Stale `in_progress` tasks                          | yes                                                                                                                | yes                                                                                | yes                                       |
| Orders lost around a handoff                       | no                                                                                                                 | yes (orders stored against the item)                                               | yes, in P1                                |
| "Ready" reported with four serious findings open   | no: the review was a file at the coordinator, not on a PR                                                          | yes: review outcomes are stored against the item and head, and "ready" is computed | yes, from P2                              |
| Task closed as done by the first of several merges | partly: the checker lists branches that hold work while their task is done ("likely replaced, its tasks are done") | yes: done needs every linked PR and every phase                                    | partly in P0, fully by the phase-row task |
| Follow-ups in a release text with no task          | no                                                                                                                 | yes: the release PR check and follow-up lists                                      | yes, when the release check lands (P2)    |
| Urgent order waits behind an older one             | no                                                                                                                 | yes: priority, age and the "idle, N orders queued" state                           | yes, in P1                                |
| Deliverable sentence reported as missing           | no                                                                                                                 | yes: "not a path, check by hand" and a spawn warning                               | yes, in P1 (small change)                 |
| Held messages lost at a restart                    | no                                                                                                                 | yes: durable order records are sent again after restore                            | yes, in P1                                |
| Task closed while phase rows are open              | partly (see above)                                                                                                 | covered by a separate task; the open-work service reads its result                 | same                                      |
| 15 stale tasks, about 80 follow-up lines           | tasks yes, follow-up lines no                                                                                      | yes, with batch ends and follow-up lists                                           | tasks in P0, follow-ups from P2           |

What none of them catches: work that lives only in chat or prose with no branch and no task (rule: a follow-up becomes a task when it is written down; goals become tasks in P0); a live session that keeps changing files without progress (the due time limits the damage, it does not detect it).

Phase 0 tested against the manual inventory of the problem day (18 real unowned items among 132): no real item was missed; 12 were in the "no owner" list, 3 moved correctly to "likely replaced" after new sessions took them, 3 were recent. 17 of the 29 "no owner" rows were false alarms; each needs a typed fact (scratch, replaced by a different design) or is a file that main lacks, where the script is strict on purpose. Earlier output on the same workspace: 32 items with no owner and real work, 29 likely merged, 11 likely replaced, 14 with only task files, 15 stale tasks, in about 15 s. A manual per-file check of the same day found 9 real orphans and a few items that need a decision among those 32: closed PRs, work replaced by a different design, scratch worktrees. The script cannot know those without the typed `replacedBy` and park fields of P2.

## Plan (one PR each)

| Phase                 | Scope                                                                                                                                                                                                                                                                                                                                                                                                 | Acceptance (provable)                                                                                                                                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0                    | This PR: the read-only checker `npm run open-work` and its specs, nothing else. Still open in P0: the hourly scheduled run, the handoff-skill step and the coordinator-start step (P0b); the conversion of goals into tasks with an `approved` label (P0c)                                                                                                                                            | exits 0 in under 30 s with a clear list; a missing base or a failed worktree or branch list exits non-zero; an item that git cannot read is `unknown` and listed; a failed `gh` prints "unknown"; no absolute path by default; `--public` prints counts only |
| P1                    | Durable child rows (start, end cause, host run id) and durable orders; `sendParentNotice` stores instead of dropping; durable orders with priority, age and the "idle, N orders queued" state (R5, R12); deliverables that are not paths shown as "check by hand" (R13). R10 (close-out respects open phase rows) is done in a separate task                                                          | spec: a killed host with a live child gives "interrupted" after restart and one notice; an order sent during a handoff reaches the successor; zero drops                                                                                                     |
| P2 + P3 (one release) | Open-work service (with computed "ready" from review outcomes, follow-up lists and the release PR check): item ids and aliases, computed states, waiting proofs with totals, repository PR query with cache age, coordinator role with lease and epoch, scan lease, last-good-scan health; notices with delay, grouping and durable user channel; MCP tool and RPC limited to the caller's repository | specs per state and per waiting proof; stale PR data gives `unknown`; two hosts give one notice; restart gives the same states and no notice before restore is ready; no OS notice holds a branch name                                                       |
| P4                    | Handoff item list and takeover proof (child: first settled turn; top level: ack state); never refuses                                                                                                                                                                                                                                                                                                 | a budget-limit handoff with an unowned item completes and sends one notice; no proof in 10 min gives `needs-owner`                                                                                                                                           |
| P5                    | Tasks board lane "Needs an owner" and session badge                                                                                                                                                                                                                                                                                                                                                   | only after the sketch is approved; visual check in both themes                                                                                                                                                                                               |

## Phases

P1 to P5 start only after the user approves this design and the board sketch.

| Phase                                                   | PR                       | State                       | Batches |
| ------------------------------------------------------- | ------------------------ | --------------------------- | ------- |
| P0a checker and specs                                   | this PR (not opened yet) | in progress                 | 1       |
| P0b scheduled run, handoff step, coordinator-start step | none                     | open                        | 0       |
| P0c goals become tasks                                  | none                     | open                        | 0       |
| P1 durable child rows and orders                        | none                     | waiting for design approval | 0       |
| P2 + P3 open-work service and notices                   | none                     | waiting for design approval | 0       |
| P4 handoff item list and takeover proof                 | none                     | waiting for design approval | 0       |
| P5 Tasks board lane and badge                           | none                     | waiting for design approval | 0       |

Migration: one SQLite migration (item table with aliases and typed fields) in P2. One-time conversion of the goal list into tasks (a program task with a phase table) in P0c. The first scan of an existing workspace sends one summary, not one notice per item. The open follow-up-queue cases of TASK_2026_2490_307f stay a separate task: they concern the chat queue, not owners.

## Coordinator inputs and where the design covers them

| Input                                                                                                                                                  | Who sees it, and when                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Phase                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| An urgent order waits behind an older order in a child's queue; the child goes idle, reads as "completed, no deliverable", then starts the older order | The sender, as an item with `actor = sender`, 10 minutes after an urgent order (60 for a normal one) was not accepted. The notice gives the wait time and what is ahead. The child's state is "idle, N orders queued", never "completed", and urgent orders go first.                                                                                                                                                                                                                 | P1 (R12)                               |
| A deliverable written as a sentence gives a false "missing, treat as NOT done"                                                                         | The spawner, in the completion signal, as "not a path, check by hand" instead of "missing". The spawn call warns at once. Real missing paths keep the strong text, so they stand out.                                                                                                                                                                                                                                                                                                 | P1, small change (R13)                 |
| Held messages are lost at a restart                                                                                                                    | Nobody needs to see it: orders are stored before they are sent and are sent again after restore. An order whose target is gone becomes an item for its sender. The notice of a lost held message at session end is a separate change and stays.                                                                                                                                                                                                                                       | P1 (R5)                                |
| Phase rows on the board and in the reconcile scan                                                                                                      | Built in a separate task. This design only reads the result: a task with open phase rows is never `nothing-open`.                                                                                                                                                                                                                                                                                                                                                                     | not in this design                     |
| A lane pin that the router drops starts another provider, with only a warning in the spawn reply (`pin-not-user-named` in `spawn-route-resolver.ts`)   | The spawner and its coordinator. A dropped pin is stored on the lane record and repeated in the completion signal ("asked for X, ran on Y"). When a standing order of the coordinator limits the providers (for example "this provider only"), the coordinator records it as a workspace lane rule, and a spawn that would break it is refused, not warned. A run on another provider than asked is an item with `actor = spawner` until someone accepts the result or runs it again. | P1, with the lane-routing owners (R14) |
| A CLI lane that ends at its provider's usage limit reads `completed`, exit code 0; only the stop reason says `usage-limit`                             | The caller, at once, in the completion signal: the lane state is "stopped: limit, resets at <time>", never `completed`, and the verdict is not `delivered` even when the deliverable file exists. The work becomes an item waiting on the limit proof until the reset time plus 30 minutes, then `needs-owner` with "resume the lane" (the CLI session id is kept).                                                                                                                   | P1 (R15)                               |

## Critique and answers

One independent review (a fresh lane that did not write the design) looked for ways work would still get lost. All 25 points were checked in the code; 24 are taken into the design above, one is taken in part.

| #   | Point (severity)                                                     | Answer                                                                                                                                                                                              |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Checker reads a git failure as "fine" (high)                         | Fixed in P0: base check, list failures exit non-zero, `unknown` state per item, specs                                                                                                               |
| 2   | Goals are not items (high)                                           | Goals become tasks with an `approved` label in P0; "approved, not started" is an item kind                                                                                                          |
| 3   | 10-minute ack gives an alarm on every child handoff (high)           | Child takeover proof is the successor's first settled turn; the ack only for top-level sessions                                                                                                     |
| 4   | Receiver check can block the handoff that saves the work (high)      | The check never refuses; unconfirmed items are marked and notified                                                                                                                                  |
| 5   | After a restart, who owned what is unknown (high)                    | Durable child row at start and end cause at each end; dead host run = interrupted; tested with a kill (P1)                                                                                          |
| 6   | A stored notice does not reach a coordinator that is not live (high) | Stored is not delivered; the notice lives on the item; no live coordinator goes to the user                                                                                                         |
| 7   | The user notice is easily never shown (high)                         | Durable count and list are the main channel; OS notice is extra, own setting on by default; seen and acted recorded                                                                                 |
| 8   | No exact rule for the coordinator (high)                             | One coordinator role per repository with lease and epoch; fixed order; two targets go to the user; assign is compare-and-set                                                                        |
| 9   | Branch name is not a safe identity (high)                            | Item id with aliases; marks bound to the head commit                                                                                                                                                |
| 10  | "Owner alive" does not show work on this item (high)                 | Liveness = session active plus a turn or lane in that worktree; only a change renews; P0 drops the process signal after 7 idle days                                                                 |
| 11  | Waiting proofs can lie or never end (high)                           | `waitingSince` with a 6 h total; lock's own stale check; queued CI with no runner 30 min                                                                                                            |
| 12  | An open user question can hide work (high)                           | Question stored on the item, daily reminder, "question lost" after restart                                                                                                                          |
| 13  | The reconciler has no PR cache, head or checks (high)                | Claim corrected; P2 adds one repository PR query with cache age; old data is `unknown`                                                                                                              |
| 14  | Done and replaced are too easy (medium)                              | Done = head inside the merged PR head or all files equal (P0 uses ancestry now); line share is only "likely merged"; `replacedBy` must cover every file, no cycles                                  |
| 15  | Main checkout, ignored files and stashes are invisible (medium)      | P0 scans the main checkout and local commits not on origin and counts stashes; a handoff file newer than the last takeover is an item (P4). Ignored scratch files stay out of scope (taken in part) |
| 16  | Loose owner sign and PR limit (medium)                               | P0: process sign only while changes come (7 d), PR limit 3000 with a "cut" warning                                                                                                                  |
| 17  | Task state read from one checkout (medium)                           | P2 reads carriers from every worktree and branch and flags in_review with no open PR and blocked with no live blocker; P0 keeps main only and says so                                               |
| 18  | Orders can go to the wrong receiver or run twice (medium)            | Order records with id, target head, states, expiry, store before send (P1)                                                                                                                          |
| 19  | "Wait until X" has no answer (medium)                                | A park holds a condition from a small list plus a last date                                                                                                                                         |
| 20  | Restart and several hosts give wrong or double alarms (medium)       | No notice before restore is ready and two scans agree; one scan lease per repository; unique transition key                                                                                         |
| 21  | Notice noise and silence (medium)                                    | 10-minute delay, grouped, top 5 with a count, repeat until resolved; "ask to drop" is a question                                                                                                    |
| 22  | Typed fields become stale prose (medium)                             | Writer, time and head per field; host sets `dueAt`; `actor = user` creates a question                                                                                                               |
| 23  | A dead watcher looks like "no open work" (medium)                    | Last good scan stored and shown; an old scan is an alarm                                                                                                                                            |
| 24  | Phase order leaves the loss open too long (medium)                   | P0 runs from a scheduled job; P1 brings durable child rows and orders; P2 and P3 ship together                                                                                                      |
| 25  | The list can leak private names (low)                                | `--public` counts-only mode in P0; notices carry ids and counts; MCP tool limited to the caller's repository                                                                                        |

Claims the review found wrong are corrected above: the reconciler has no PR cache; the host-run lease is per host run; `session_organization.status` is a label; adoption of children already exists; notices follow acknowledgements and drop only in named cases; a crash marks nothing; TASK_2026_2490_307f is about the chat queue.
