# Delegation caller-end disposer is discarded

## Goal

libs/backend/rpc-handlers/src/lib/bots/register-bot-adapters.ts calls stopDelegationsWhenCallerEnds and discards the disposer it returns (reported at line 176). Keep it and call it on shutdown.

## Source

Goal register session, 2 January 2027 (registered in PR #2292). Review follow-up of PR #2274.

## Acceptance

- The disposer is held and called when the container or host is disposed.
- A test covers disposal; pull request CI passes.

## Next step

Find the host disposal path for the delegation services.
