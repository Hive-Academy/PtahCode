# Fix the Unsloth address field and busy message

## Goal

Fix the Unsloth address field and the wording shown when the server is busy. The busy-server message tells the user to change the Unsloth address, but setup has no address field.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). Known issues of Pi phase 1, PR #2291 (merged). Program: TASK_2027_048_92ed.

## Acceptance

- Setup shows an Unsloth address field that is saved and used by the health check.
- The busy-server message offers only actions that the UI provides.
- Visual check in both themes; pull request CI passes.

## Next step

Reproduce both on main and record the expected behaviour.
