# Scope decisions - community platform

Recorded 2026-12-21. "Who decided" is either the user (their answer) or the architect (a recommendation the user delegated with "Recommend for me").

## Product (intake)
- Product: creator-run community platform (discussion feed, paid membership, courses), consumer (B2C). Context: user, intake. Restated for confirmation in chat; not yet explicitly confirmed.
- Preferences recorded, not decided: build own login (data ownership), microservices from day one, creator payments, ~3-month launch.

## Stage A Round 1 (business)
| Question | Answer | Who | Date |
|---|---|---|---|
| Domains | Community; Membership & Payments; Courses | user | 2026-12-21 |
| MVP scope | Feed + paid membership first; courses later | user | 2026-12-21 |
| Monetization (platform earns) | Yes: percentage of each member payment | user | 2026-12-21 |

Note: the monetization answer means the platform takes a fee on member payments. This makes creator payouts and fee splitting a sourcing question; it is not a subscription-to-platform billing model.

## Stage A Round 2 (stack; frontend and API only)
| Question | Answer | Who | Date |
|---|---|---|---|
| Frontend | Recommend for me -> Angular (initializer default) | architect, on user's delegation | 2026-12-21 |
| API | Recommend for me -> NestJS (initializer default) | architect, on user's delegation | 2026-12-21 |

Open fact that could change the frontend choice: whether creator public pages must be indexed by search engines. Unknown; to ask in the sourcing stage.
Persistence, authentication and tenancy are deliberately NOT decided here; they go through the sourcing pass.

## Domain model (Stage 1 of 6 page, published 2026-12-21)
- Warrant score about 4 of 5 (assumed: audit need yes; team count assumed small). Status: assumption, awaiting user confirmation.
- Bounded contexts and class:
  - Community - core
  - Membership & Payments - core (plans, access rules, fee split); card capture and recurring billing inside it - generic
  - Courses - supporting; video hosting - generic
  - Identity - generic (sign-in) with supporting roles inside a community
  - Notifications - generic
- Capability decisions above are the architect's classification, status: proposed, not yet confirmed by user.
- Open: whether the user accepts this model (asked in chat); whether moderation tooling should be outsourced (open).

## Sourcing (open)
- Authentication: OPEN. Sourcing pass not yet run. Note: user wants own login for data ownership; ownership and writing sign-in code are separate questions.
- Payments: OPEN. Sourcing pass not yet run. Fact already known: platform takes a fee per payment (see Round 1).
- Video hosting, email/push delivery, payouts onboarding: OPEN (generic, to be sourced).
- Moderation tooling: OPEN (supporting; outsourcing undecided).

## Deployment units, library layout, design, roadmap
- OPEN. Next stages: deployment units (Stage 2 of 6), sourcing page (Stage 3 of 6), library layout (Stage 4 of 6), design proposal (Stage 5 of 6), roadmap (Stage 6 of 6).

## Outside facts cited
- None yet. Any price, vendor policy or country list must be recorded here with its source page and date before it is stated.

## Update 2026-12-21 - domain model accepted
- The user accepted Stage 1 of 6 "as written". Status of the warrant assumptions (audit need yes; small team) and capability classes moves from proposed to accepted.

## Stage 2 of 6 - deployment units (2026-12-21)
- Context: whole product (five bounded contexts).
- Class/mode: not a capability; architecture decision.
- Provider kind: none (hosting not decided here).
- Choice: modular monolith - one deployment unit with strict module borders (Community, Membership & Payments, Courses, Identity, Notifications as modules). Background jobs run inside the same deployment unit as a second runtime role.
- Reason (architect recommendation, accepted by user): one release, one transaction across access and money, one log; modules can move out later because they own data and use their doors. Split only for a named reason: more than one team, a different load shape, or a compliance boundary.
- Decided by: user, 2026-12-21, from the Stage 2 page. The user's earlier preference for microservices from day one was weighed and not chosen; recorded as overridden by the user's choice of the recommendation.
- Challenge on record (published): the microservices goal ("scale") is served by caching, indexes and hosted heavy services first; split costs and the change-later cost are on the page.
- Outside facts cited: none.

## Sourcing facts - round 2026-12-21 (all four UNANSWERED: cards returned on the deferring first option)
- Where login details may be held (authentication): unanswered - open. Blocks authentication sourcing.
- Sales tax handling (merchant of record vs us): unanswered - open. Blocks payment provider kind.
- Countries at launch: unanswered - open. Blocks payment and tax option set.
- Payouts to creators (provider vs us): unanswered - open. Blocks creator payout sourcing.

## Status of the sourcing pass
- Authentication: OPEN (facts missing). No provider kind chosen. No product compared.
- Payments (processing, tax, payouts): OPEN (facts missing). No provider kind chosen.
- Video hosting, email and push delivery, moderation tooling: OPEN (facts not yet asked).
- Stages 3-6 (sourcing page, library layout, design proposal, roadmap), scaffolding and the harness team are blocked on the sourcing outcomes above.
- Standing facts (not dependent on the open answers): platform takes a percentage of each member payment (user, Round 1).
