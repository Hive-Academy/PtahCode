
## Scope
Keep values clear across the process boundary of execute_code (follow-up of TASK_2026_2590_8bf5).

- Call arguments arrive as an envelope: count `n`, positions `u` of undefined values, values `a`. A default parameter works. Count and order stay the same.
- A host reply of undefined has its own field `undef`. A null reply stays null. Values of the code cannot write the envelope fields.
- A function, symbol, BigInt or circular value in an argument is rejected with an error that names the argument.
- An undefined object field is dropped, as in normal JSON.
- An Error keeps its name and message, in arguments, host replies and results.
- A script result with a BigInt or a cycle gives a clear error. A bare BigInt gives decimal text.
- A child that did not get the kill signal stays in the live set. The kill is tried once more.

## Recorded, not changed
- Pre-aborted run still reaches the start-frame write on a closed pipe (no visible effect).
- The 2 s drain timer is not cleared at settlement (bounded, unreferenced).
- The packed-app check builds its probe environment apart from the launch helper.

## Review notes (different-vendor review of the full diff)
- Fixed: a kill call that returns false is retried like a thrown failure; the retry stops when the child exits or closes.
- Fixed in tests: queue-byte test limit; strict comparison of the dropped undefined field; tests for false return and for exit before retry.
- Not changed, by design: an object with its own `toJSON` is sent as that method returns, as in normal JSON. The code controls its own objects, and a host method controls its own results.
- Recorded: names over 64 and messages over 65536 characters of an Error are cut in the child. A function or symbol returned by a host method becomes undefined (as before).

## Bot review of head 079fbd2501
- Fixed: a value with a `Symbol.toStringTag` of "Error" is no longer treated as an Error.
- Fixed: arguments are encoded in one pass, so `toJSON` gets the true key of each argument.
- Fixed: Error names and messages are no longer cut in the child. The frame size limits still apply.

## Review of the fix for head 079fbd2501 (different vendor)
- Fixed: an argument whose `toJSON` returns undefined is rejected (it would arrive as null).
- Fixed: the rejection names the right argument when `toJSON` throws.
- Fixed: a real Error that has a `toStringTag` keeps its message where `Error.isError` exists. Older runtimes use the class check, where a tagged Error is sent as a plain object.
- Fixed: a throwing `name` getter no longer hides the message.
- Recorded: an Error with a message over the frame limit fails with a size error that comes from the frame parser. A result over 64 MiB can end with a "line too long" error. This existed before this change.

## Value table review (different vendor, head 806a5e931e)
Each kind of value was run in three directions (argument, host reply, script result).
- Fixed: the check of a failed argument no longer runs toJSON a second time. A private holder with getters gives the true argument number in every case. The error text no longer names a wrong cause.
- Fixed: a host reply that is a function, a symbol, or has a toJSON that gives nothing now gives a clear error. It no longer looks like a reply of undefined.
- Documented contract: an Error crosses as plain data with name and message only. A top-level BigInt crosses as decimal text. A function or symbol result is text, as before PR 1989 (String of the value). Date, Map, Set, typed arrays, NaN, Infinity and undefined fields follow normal JSON.

## Confirmation review of head 8942f9bb17 (fresh reviewer)
- Finding: the holder array with getters could be changed by a script that sets `Array.prototype.toJSON`.
- Fixed: each argument is now serialized alone, under its own position as key, in one loop. The holder has no prototype. No getters, and each hook runs once.
- Recorded: a function that has its own `toJSON` is sent as that method returns.
