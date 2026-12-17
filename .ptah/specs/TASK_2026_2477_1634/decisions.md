# Decisions

## D1 - Namespace the keys instead of tracking an owner tab on each intent

The issue offers two fixes: track the intent's tab as well as its owner, or
namespace the keys. Namespacing was chosen because the shared namespace is the
root cause for more than one lookup: `hasOtherSessionIntent` (wrong contention),
`hasUserIntent` (wrong stand-down) and the `userArrived` marking of recovery
watches all read the same raw keys. Adding an `ownerTabId` to `UserIntent`
would only patch the first reader and leave the others sharing the namespace.

## D2 - Namespace the recovery watches and activation gates too

These maps mix session and tab ids in one key space exactly like
`userIntents`. A wrong entry in the watch map makes a recovery stand down, and
the gate would serialize two unrelated entities. All three now use
`session:<id>` / `tab:<id>` keys built by one helper (`intentKeys`).

## D3 - `cancelUserIntents` still cancels both namespaces of an id

`chat:abort` carries a single `sessionId`; the existing spec drives it with a
tab id to model a tab close (`chat-session-parent-delivery-activation.spec.ts`,
`chat-session-watchdog-recovery.spec.ts`). The kind of the id is therefore not
known at a stop, so a stop cancels the open intents of both namespaces of that
id, preserving the documented "stop of the session or tab" behavior. This is a
deliberate conservative cancellation, not a shared lookup key: no lookup can
mistake one namespace for the other.

## D4 - `sessionRoles` / `recoveryRoles` keep their alias semantics

`appliedRoles` is keyed by tab id until the SDK resolves the session UUID, so
the tab id is deliberately an alias of the session there, not a second entity
sharing a namespace. It is outside this issue's contention logic and was left
unchanged.
