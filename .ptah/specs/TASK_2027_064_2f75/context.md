# Spaces on remote devices with full parity

## Goal

Allow Spaces on remote devices and remove the desktop-only restriction (goal G31: no feature is hidden on remote).

## Source

Goal register session, 2 January 2027 (registered in PR #2292). User decision U3 (security trade-off approved by the user).

## Acceptance

- Remote devices can use the space:* operations.
- The documentation no longer says Spaces are desktop only.
- A security review records the approved trade-off; pull request CI passes.

## Next step

Find where the remote restriction on Spaces is enforced and plan its removal.
