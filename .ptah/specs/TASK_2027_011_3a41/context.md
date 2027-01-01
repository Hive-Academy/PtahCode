# Learning program: memory reaches every session, learning runs by itself

Program task. It owns no pull request: each phase is delivered by its own child task. Saved
memories must reach every chat session and every lane, and learning (skill grades, retries,
sweeps) must run without the user's help. The task stays `in_progress` while a row below is open.

## Phases

| Phase | PR | State | Batches |
|---|---|---|---|
| L1 memory reach (TASK_2027_012_4332) | - | in progress | plan, scope fix, render and caps, session wiring, lane wiring, vendor switch |
| L2 learning reliability | - | not started | retries in the database, daily sweep, restart rules |
| L4 skill enhancement sweep | - | not started | design only |
| L5 enhancement to pull request | - | not started | design only |
| R1 learning notifications | - | not started | design only |

## Decisions that shape the work

- A paired remote device gets all features of normal chat. A chat started from a paired device
  gets the same memory block as a local chat. Pairing a new device stays closed.
- Memory is sent to a vendor only while that vendor's switch is on (default on, one-time
  notice, the first lane to a new vendor sends none).
- A memory block never holds secrets, home paths, or memories of another workspace.
- L2 uses migration 0109 (0108 is the last on main).

The L1 plan is in [the L1 task](../TASK_2027_012_4332/l1-plan.md).
