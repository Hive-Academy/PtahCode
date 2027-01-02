# Session unlink tool

## Goal

Provide a tool to unlink sessions from a task, and stop automatic session links on program tasks (rule R5).

## Source

Goal register session, 2 January 2027 (registered in PR #2292). Open question Q4 of the front desk.

## Acceptance

- A linked session can be removed from a task through a tool.
- Program tasks no longer receive automatic session links.
- Focused tests cover both behaviours; pull request CI passes.

## Next step

Find where session links are created and stored, then design the unlink operation.
