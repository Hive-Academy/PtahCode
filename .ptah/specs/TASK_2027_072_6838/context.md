# Resolver handling of the declared root

## Goal

The resolver should accept a declared root only when it is inside the caller read roots (getCallerReadRoots). Also handle the stored-token case for a folder that has been closed.

## Source

Goal register session, 2 January 2027 (registered in PR #2292). Review follow-up of PR #2267.

## Acceptance

- A declared root outside the caller read roots is rejected.
- A stored token for a closed folder does not grant access.
- Tests cover both cases; pull request CI passes.

## Next step

Read the resolver that uses getCallerReadRoots and write failing tests.
