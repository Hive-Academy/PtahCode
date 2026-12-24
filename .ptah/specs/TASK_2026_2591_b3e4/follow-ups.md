# Follow-ups after the independent reviews

These items are known and accepted for this change. None is a release blocker.

1. Tool calls during the first metadata write.
   The in-memory policy and level apply before the first tool call. Only the stored copy
   can lag the first tool call. A failed first write ends the session. A hold of the first
   tool call until the write is durable is not built.
2. Resume of an orphan transcript by id.
   A transcript can exist with no metadata record after a crash or a failed first write.
   A resume of such an id by the user takes the global level. A limited child cannot start
   this resume. Only the user can, through the renderer resume call. A refusal of a resume
   with no record is not built.
3. Short 8.3 names on Windows.
   A hash-based short name for a protected path is not matched by the path check.
4. Refusal text.
   The owner label is not in the denial text of the restored-child plan path. A damaged
   restored child is named a lane in one message.
5. Limit of the limited level.
   Allowlisted commands (`npm run`, `npx nx`, `npm test`, `npx jest`, git hooks and
   `ptah_run_check`) run project code. The limited level is not a sandbox. The docs and the
   child contract say so.

## Added after the bot review of 5f64f24fa0

6. Codex children.
   Only the Claude adapter restores a stored child limit after a restart. A resumed
   Codex child does not read it. Nothing restored it before this change.
7. Stored lane policy.
   A lane resume without a previous agent id cannot read the stored policy of the lane,
   so the resume is capped at plan. This is stricter than needed and fails closed.
8. Handoff of a resumed child.
   After a restart a resumed limited child gets a refusal named `unattributed-caller`.
   It is a refusal. The message name is misleading.
9. A busy child when the limit write fails.
   The child is not stopped. Its in-memory policy still applies.
10. Lane notice text.
    The notice says project instructions are not loaded. They are appended as plain text.

## Added after the thread review of e69ccd602b

11. User allow rules and the child policy (decision recorded).
    A limited child, and a limited Claude lane, load the user settings, as a top-level
    session does. A user allow rule is an explicit choice of the user, and it applies to
    the parent at the same level. The child gets no more than the parent. Option A, a
    `PreToolUse` gate that runs the child policy before a user rule, is a possible later
    change. It is not part of this change. Dropping the user settings source for a child
    is not planned, because the child would lose user hooks and skills.
12. Handoff of a restored child.
    A child that was restored after an app restart cannot hand off. The refusal fails
    closed. A restricted successor path for such a child is not built. (Same area as item 8.)
13. Quoted paths in the unattended Bash policy.
    `git diff -- 'src/routes/[id].tsx'` now asks or is refused, because a quoted token with
    `[` is read as an unresolved expansion. The unquoted form passes. A shell-word splitter
    is needed for a safe fix. The result is stricter than before, never wider.
14. Resume during a pending settings save (native session controls).
    If the save fails while a stop and a resume run, the new session can keep the level
    that the user asked for. The user was told that the change failed. A fix applies the
    restored level to the new session, or makes the resume wait for the pending change.

### Minor items of the independent reviews (not fixed)

From the review of the Major fixes (head 6329e8541b):

15. A failed store write of a lowered level is tried once more, then the live level stays
    lowered and the stored level can stay wider. A durable "not stored" state that later
    follow steps retry is not built. (The one retry was added in e69ccd602b.)
16. `persistChildLimit` builds the record once and retries the same record. If a follow
    lowers the child while the first write is retried, the retry writes the earlier level.
    Build the record again on each attempt.
17. A resume that picks a lower level because the parent is live (for example after an app
    restart) does not store that level. A later resume with no live parent uses the stored
    start level.
18. A policy that the adapter registers while the live level call waits is not released
    by that step. A later reconcile can release it. Very narrow.

From the review of the thread fixes (head e69ccd602b):

19. In the busy-session path of a refused restored level, a failed release in `close` hides
    the permission failure. Log the release failure and throw the permission failure.
20. The metadata store flush after a child limit or level write runs outside the write
    queue. On legacy synchronous storage the order of two flushes is not guaranteed. A
    failed flush in `setChildLimit` skips the `created` event.
21. A parent level drop during `startOnHost` itself can reach the first prompt of a
    successor at the earlier level. The reconcile that follows lowers it. The new tests do
    not assert the stored record of the successor.
22. If the stored-level restore in the config rollback rejects, the level of the failed
    toggle stays stored and the failure is only logged. A stopped session with an
    unreadable record returns success although its level was not stored.
23. No test shows that a path with an inner space passes the path-args check.

From the review of the merge of PR 1985 (head 9d97af52aa):

24. No test saves a record through `setChildUserLevel` or `narrowChildLevel` and then reads
    `questionCards`. The code keeps the value.
25. A limited child of a live project-page session is told to use
    `ptah_project_state_update`, which it must ask for. It sees a prompt or a refusal. A
    child-specific refusal text is possible. (The arity check of `create` in the
    limit-first-write spec was added in 9d97af52aa.)
