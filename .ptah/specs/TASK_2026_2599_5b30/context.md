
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
