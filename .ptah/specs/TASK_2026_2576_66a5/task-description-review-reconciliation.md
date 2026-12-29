# Reconciling `task-description-review.md` against the current document

Checked 2026-12-21 by the coordinating session.

## Why this note exists

The review (`task-description-review.md`, written 21:37) reviewed an **earlier revision** of
`task-description.md`. Its author lane then revised the document (21:44), and this session added
AC 11-16 (22:55). The review's line numbers no longer resolve: it cites AC 4 at `:24` and
Constraint 4 at `:39`, which are now at `:27` and `:91`.

So the verdict REVISE must not be read as the current state. Each finding is checked below against
the document as it now stands. Nothing in the review is dismissed without a reason.

## Blocking

| # | Finding | State | Evidence in the current document |
| - | ------- | ----- | -------------------------------- |
| 1 | AC 4 does not fail the two verified payment disqualifiers, conflates verified with unverified, and uses "or" where "and" is needed. Constraint 4 is untested. | **Fixed** | AC 4 now lists four explicit fail conditions, naming Stripe Managed Payments for Connect payouts and Lemon Squeezy, and requiring **both** merchant-of-record tax and 1099 exposure **and** refund or chargeback liability. A separate "Evidence check" paragraph tests Constraint 4 directly: an unverified claim presented as fact fails, and any price without a rechecked source and date fails. |
| 2 | Constraint 2 does not lock Round 1 or require the .NET initializer to move in lockstep. AC 9 does not state .NET scope. | **Fixed** | Constraint 2 now states Round 1 stays at exactly five named questions, puts new work in Round 2, and requires `dotnet-solution-initializer/SKILL.md:42` to be updated in lockstep. AC 9 now opens "Scope pending Q4 is **non-regression only**" and its proof requires exactly the five Round 1 topics in order, failing on drift between the contracts. |
| 3 | AC 7 asks a verifier to reconcile against a domain model that is never written to disk. | **Fixed, and extended** | AC 7 now requires the settled discovery summary **and domain boundaries** to be saved in the generated project's `.ptah/scope-decisions.md`, with concrete fail conditions for a missing summary, a missing decision, or a missing recommendation, final choice, rationale or override marker. AC 14, added by this session, adds the machine-readable half: the `tech-decisions` fence, one block per record, a strict schema, and a capability recorded `open` rather than omitted. |

## Serious

| # | Finding | State | Note |
| - | ------- | ----- | ---- |
| 4 | AC 5 and AC 6 proofs are subjective; the design artifact path is unnamed; AC 5 collides with Constraint 1 over skill enablement. | **Partly fixed** | AC 5 and AC 6 now carry stated proofs, and skill enablement became explicit **open question 3** rather than a silent decision, which is what the finding asked for. **Still open:** the saved design artifact is not named by path. Carried into version 1 as a named gap, since the design stage writes it. |
| 5 | AC 8 does not cap interrogation length. | **Fixed** | AC 8 is now a three-row table with a hard budget: at most three user replies from intake to design disposition, at most one challenge per choice, zero rebuttals after a final answer, zero requests for justification, and intake facts not re-asked. |
| 6 | Open questions have incomplete option sets; three owner decisions are taken silently. | **Fixed** | Q1 has three options and Q2 has a scope and a trigger, both now **answered** (2026-12-21: Q1 option B; Q2 scope A with trigger 1). The three silent decisions became open questions 3 and 4 and the foundation-scope sentence in Constraint 3. |

## What this changes for version 1

One real gap survives: **the saved design artifact has no named path** (Serious 4). Version 1 names
it, because AC 5 cannot otherwise be checked after the chat closes. It goes in the same record as
everything else, as a `tech-decisions` entry with `capability: "design-direction"`, rather than a
second file.

Nothing else from this review blocks implementation.

## Honest limitation

This reconciliation is the coordinating session checking a review of its own task's document. It is
not an independent second review. The independent check that matters for the design is
`visual-architect-plan-review.md` (codex, cross-side), whose three Blocking findings were fixed and
whose changed sections still owe a focused re-review.
