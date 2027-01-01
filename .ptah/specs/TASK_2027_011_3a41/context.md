# Learning program: memory reaches every session, learning runs by itself

Program task. Saved memories must reach every chat session and every lane, and learning
(skill grades, retries, sweeps) must run without the user's help. The task stays
`in_progress` while a row below is open.

## Phases

| Phase | PR | State | Batches |
| --- | --- | --- | --- |
| L1 memory reach | - | open | plan, render + caps, session wiring, lane wiring, vendor switch |
| L2 learning reliability | - | open | retries in the database, daily sweep, restart rules |
| L4 skill enhancement sweep | - | open | design only |
| L5 enhancement to pull request | - | open | design only |
| R1 learning notifications | - | open | design only |

## Decisions that shape the work

- A paired remote device gets all features of normal chat. A chat started from a paired device
  gets the same memory block as a local chat. Pairing a new device stays closed.
- Memory is sent to a vendor only while that vendor's switch is on (default on, one-time
  notice, the first lane to a new vendor sends none).
- A memory block never holds secrets, home paths, or memories of another workspace.
- L2 uses migration 0109 (0108 is the last on main).

See [l1-plan.md](./l1-plan.md) for the L1 plan.
