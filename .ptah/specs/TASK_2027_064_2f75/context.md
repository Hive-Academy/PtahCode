# Allow Spaces on remote devices

## Goal

Allow Spaces on remote devices and remove the restriction that hid them on remote.

## Source

This is phase P4 of the Spaces program TASK_2027_047_5fc8. The parent link is set on the P4 branch, where the program task exists.

Goal register session, 2 Jan 2027 (registered in PR #2292). The user approved the security trade-off for remote Spaces on 2 Jan 2027.

## Acceptance

- Remote devices can use the space:* operations.
- App keys and agent-connection keys never reach agents or remote payloads; a spec proves it.
- A paired remote device can add a Space connection or change its key (user decision 2 Jan 2027); the key is never sent back to remote devices.
- The documentation no longer says Spaces are limited to desktop.
- A security review records the approved trade-off; pull request CI passes.

## Next step

Find where the remote restriction on Spaces is enforced and plan its removal.
