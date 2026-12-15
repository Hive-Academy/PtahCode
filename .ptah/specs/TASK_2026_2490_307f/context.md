# TASK_2026_2490_307f — Automatic handoff edge cases left open on PR #1831

Program: TASK_2026_2484_b68b. PR #1831 (Phase A) merged at dfea9dee62 by the user's choice, with
these review findings tracked here (all in
`libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`):

1. Major — queue reconciliation drops owner evidence: the `chat:queued-list` reply establishes the
   owner through the queried tab and its snapshots carry no tab ID, so an existing automatic
   advisory keeps targeting the former owner (Cancel and withdrawal go to the old tab). (~:1013)
2. Major — a lost withdrawal acknowledgement (reply and push both lost) leaves the advisory shown
   as queued; the receipt endpoint does not return the backend's `withdrawn`/`failed` state, and
   undefined receipts are ignored for acknowledged items. Needs the backend receipt to return
   terminal states to the authorized owner. (~:715)
3. Minor (CodeRabbit) — after a reload a missing budget snapshot (still loading) counts as
   ineligible, so the queued advisory can be withdrawn too early; treat it as unknown. (~:683)
4. Minor (CodeRabbit) — reset or close marks the advisory `stopped` after a best-effort
   withdrawal that can reach the backend before `chat:continue` binds the item; a late queued
   acknowledgement for a stopped entry must remove the item. (~:1782)

Review threads: PR #1831 comments on commit dfea9dee62.
