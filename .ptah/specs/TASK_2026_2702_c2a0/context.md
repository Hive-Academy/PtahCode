# Keep chat level and mode when a chat starts again

## Problem

A chat that starts again lost a part of its state:

1. A slash command starts a new query. It took the global permission level, not the level of the chat.
2. A tab restored from storage did not take the child state or the Delegate first mode from the `chat:resume` reply.
3. A chat that continues on another provider ran its first turn without the Delegate first mode and persona, and a child session became an ordinary chat.

## Cause

1. The adapter passed a level only for a limited child session. The levels that `ChatSessionService` keeps after a failed restart or an ended query were not read.
2. Only the full load path copied these fields to the tab.
3. The carry-over started the new chat with no mode and no link to the old session.

## Fix

1. The slash relaunch uses the `resolvePermissionLevel` mechanism of a resume. The live level is read before the old query is retired. With no live query, the kept level applies. A choice that the user makes for the chat wins in both directions. A failed relaunch keeps the level for the next start. A choice whose save is pending does not loosen the start until it is saved, also on a restart of an idle query. When the chat closes during a relaunch that fails, no level is kept. Overlapping relaunches of one chat each see the choice of the user. The rules for limited child sessions and bots did not change.
2. Both load paths use one function with the same guards. An unsent switch is not overwritten.
3. The renderer sends the switch of the tab, and the host uses the stored mode when it is absent. The mode and persona apply only on a provider that supports them. A child session stays a child session.

## Decisions

- The tab switch wins over the stored mode on a carry-over, because a refused turn never stored it. Reversible.
- With no live query, a slash relaunch is not looser than the level the last query ended at. A normal message keeps its present rule (the global level). Reversible.

## Checks

- Focused Jest: all `chat/session` specs, the RPC schema and permission write-site specs, the slash, resume, permission and lifecycle specs of `agent-sdk`, and the session loader and carry-over specs of the chat library.
- `tsc` for the changed libraries, ESLint and Prettier for the changed files.
