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
