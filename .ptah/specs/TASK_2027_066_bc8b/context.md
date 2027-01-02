# Add a tool to unlink sessions from tasks

## Goal

Provide a tool to remove a session link from a task, because agents can only link their own session today.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). The front desk raised an open question about stopping automatic session links on program tasks.

## Acceptance

- A linked session can be removed from a task through a tool.
- Program tasks no longer receive automatic session links, once the user decides this; until then it is out of scope.
- Focused tests cover both behaviours; pull request CI passes.

## Next step

Find where session links are created and stored, then design the unlink operation.
