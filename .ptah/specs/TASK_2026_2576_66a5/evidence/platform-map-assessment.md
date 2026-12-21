# The agent's own HTML map, assessed

Source: `evidence/workspace/platform-map.html`, written by the baseline agent at about 21:18 on
2026-12-21, in direct response to a user request for an HTML view. 142 lines, 18.5 KB,
self-contained. Screenshots: `evidence/shots/11-platform-map-agent.png` and
`evidence/shots/12-platform-map-decisions.png`.

## Why this page is the starting point, not a curiosity

One request produced it, unprompted by any instruction in the flow. The agent chose the format,
built the diagram, wrote the walkthroughs and implemented the theme bridge. **The capability was
never missing.** Nothing in the New Project flow asks for it, which is the whole finding.

So the prototype's job is not to prove that a visual is possible. It is to show what the same agent
would produce if the flow asked for the right thing.

## What it does well

1. **The metaphor carries information.** Nine rooms in a floor plan. Adjacency means something,
   Community is filled gold as the room every other feature depends on, and hatching marks what
   ships after launch. A reader learns the shape before reading a word.
2. **Stripe is drawn outside the building.** The system boundary is visible, which the chat tables
   never showed.
3. **Four situation walkthroughs, each with numbered steps.** "A member pays to join", "A member
   writes a post", "A member finishes a lesson", and — this is the good one — **"A renewal payment
   fails"**. Most handover documents never draw the failure path.
4. **Plain language, consistently.** Notifications "reacts to other domains and makes no business
   decisions." Directory "builds a searchable copy from Identity and Community, so it owns no
   original data." That is a read model explained without the term.
5. **Each room lists what it depends on.** The `u:` field gives "Identity, for who the person is",
   "Billing, for whether they have paid". Dependencies are stated as reasons, not arrows.
6. **It marks its own defaults honestly.** The settled table has a "Where it came from" column, and
   the Angular row reads "My default, easy to change now".
7. **The theme bridge is correct.** It handles the host `theme` message with the nonce check and
   also falls back to `prefers-color-scheme`.

That is a better artifact than the flow has any right to produce by accident.

## What a junior developer would still not understand

1. **Which object is the aggregate root.** Rooms list "Course, Enrollment" and "Offer,
   Subscription, Creator account, Ledger entry" as flat lists. Nothing says which one owns the
   transaction boundary, so a junior cannot tell where to put a write.
2. **The vocabulary.** "Domain" is used throughout and never defined. "Aggregate", "bounded
   context", "entity" and "read model" never appear, so the page cannot be carried back into the
   codebase, where those words are the folder names.
3. **That Identity is a decision.** The room reads "**Your own login system.** One person has one
   account..." — a statement of fact, in the same voice as "Courses made of modules and lessons".
   A junior reads settled architecture. The alternatives are not visible, and neither is the fact
   that Identity was classified Generic.
4. **What anything costs to undo.** The four decision cards carry a recommendation and a reason.
   Not one says how hard it is to reverse. Tenancy and topology are the two most expensive
   decisions on the page.
5. **Where any claim comes from.** "Payments — Stripe Connect" sits in a settled table with no
   comparison, no price, no source and no date. The reader cannot check it or challenge it.
6. **How the membership actually opens.** The payment tour says "Community hears that payment
   succeeded and opens the membership." It does not say that this is an event, that it may be
   delayed, or that an outbox exists. The chat transcript has an outbox rule; the page lost it.
7. **Where the tenant boundary is enforced.** "Shared database, with rows isolated by community"
   appears only as a settled-table row. The floor plan never shows it, so a junior does not learn
   that every query carries a tenant key.
8. **What to do next.** No file layout, no first task, no link between a room and a folder.

## The one place the page actively works against the user

The settled table marks **"Login — Built in-house — You"** and **"Architecture — Microservices from
day one — You"**.

The attribution is accurate and the effect is wrong. Putting a weak choice in a table headed "What
is settled so far", with the user named as its author, makes it look ratified. The page had the
perfect place to challenge both and instead recorded them as closed. The same turn's chat text does
the same thing: it reduces six services to three and then writes "You still get microservices from
day one."

A visual that presents unchallenged choices as settled is worse than no visual, because it adds
authority to them. This is the reason `visual-architect-plan.md` commitment C4 requires the
four-cell "Pushing back" entry to appear *in the artifact*, not only in chat.

## What the prototype changed, point by point

| Gap above | What the prototype does |
| --- | --- |
| 1. Aggregate root | Entity table per context with the root marked, plus a definition at the point of use |
| 2. Vocabulary | Three term buttons — bounded context, aggregate, entity — inline where first used |
| 3. Identity is a decision | The class table, and D1 with the four-cell challenge |
| 4. Cost of undo | A "cost of changing later" cell on every decision |
| 5. Sources | Every external claim carries the official page and the check date; `unknown` is shown as `unknown` |
| 6. The event path | The route view numbers the five hops, and the outbox is defined where it is used |
| 7. Tenant boundary | Community is labelled "the tenancy boundary" on the map itself |
| 8. What next | Step 7 of the payments example: what gets written, and only after the decision |
| The settled-table problem | Nothing is "settled". Every decision is an open control with "keep my choice" present, and two carry a "Pushing back" flag |
