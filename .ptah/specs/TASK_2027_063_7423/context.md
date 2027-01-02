# Codex bot lanes and provider-backed main chats

## Goal

Let bots run as Codex lanes, and let main chats run on a configured provider (goals G27-3 and G27-5).

## Source

Goal register session, 2 January 2027 (registered in PR #2292). User decision U5 (approved). Related to the bots-as-lanes work (PR #2274, merged).

## Acceptance

- A bot can run as a Codex lane.
- A main chat can be backed by a configured provider.
- Focused tests cover both paths; pull request CI passes.

## Next step

Check what PR #2274 already delivers, then scope the remaining work.
