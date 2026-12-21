# Scope decisions

Status key: `accepted` (you chose it), `proposed` (came back with only the first option, unconfirmed), `open` (not yet chosen).
Date of this record: 2026-12-22. Outside facts: none checked yet.

| # | Decision | Context | Class | Build or adopt | Kind of provider | Choice | Status | Reason | Decided by | When | Page and date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | What is being built | Whole product | n/a | n/a | n/a | Community platform: creators run paid monthly membership communities with posts and discussions; platform keeps a percentage, pays creators the rest | accepted | Stated in intake; restated in Stage 1 explainer, not corrected | Product owner | 2026-12-22 | Stage 1 of 7 explainer, 2026-12-22 |
| 2 | Customer type | Whole product | n/a | n/a | n/a | B2C (consumers) | accepted | Stated in intake; restated, not corrected | Product owner | 2026-12-22 | Stage 1 of 7 explainer, 2026-12-22 |
| 3 | Monetization | Whole product | n/a | n/a | n/a | Yes: platform takes a percentage of each monthly subscription | accepted | Stated in intake; restated, not corrected | Product owner | 2026-12-22 | Stage 1 of 7 explainer, 2026-12-22 |
| 4 | First set of business areas (domains) | Whole product | n/a | n/a | n/a | Memberships, content and discussions, payouts | accepted | Chosen from the intake areas; accounts and login are handled in the sourcing pass | Product owner | 2026-12-22 | Stage 1 of 7 explainer, 2026-12-22 |
| 5 | MVP scope | Whole product | n/a | n/a | n/a | Creator publishes a post; member subscribes and reads it; creator is paid out | accepted | Full money loop in day one | Product owner | 2026-12-22 | Stage 1 of 7 explainer, 2026-12-22 |
| 6 | Frontend framework | Web app | n/a | build | n/a | Angular | accepted | Recommended option picked; TypeScript end to end | Product owner | 2026-12-22 | Stage 1 of 7 Round 2 explainer, 2026-12-22 |
| 7 | API framework | Server | n/a | build | n/a | NestJS | accepted | Recommended option picked; module structure suits later service split | Product owner | 2026-12-22 | Stage 1 of 7 Round 2 explainer, 2026-12-22 |
| 8 | Login and user accounts | Accounts | open | open | open (library, self-hosted service, or managed service) | Not chosen. Own login is a must-have from the intake; provider decided in the sourcing pass | open | Must-have: own user data | Open | open | n/a |
| 9 | Persistence (database and ORM) | Whole product | open | open | open | Not chosen. Decided in the sourcing pass after the domain model | open | Sourcing decision | Open | open | n/a |
| 10 | Tenancy | Whole product | open | open | open | Not chosen. B2C suggests single-tenant; decided in the sourcing pass | open | Sourcing decision | Open | open | n/a |
| 11 | Deployment units (backend) | Whole product | n/a | n/a | n/a | One modular monolith (API program with strict modules; web app is its own unit). Intake asked for microservices from day one; overridden in favour of recommendation | accepted | One release, one transaction across modules for money, one log; modules can move out later. Recorded reason from Stage 3 page. Revisit if more than one team ships or a compliance boundary appears | Product owner (chose the recommended card option) | 2026-12-22 | Stage 3 of 7 page, 2026-12-22 |
| 12 | Billing model (subscription pricing shape) | Memberships | open | open | open (payment processor against a merchant of record) | Not chosen | open | Not yet asked | Open | open | n/a |
| 13 | Payment provider | Payments | open | adopt (expected) | payment processor against a merchant of record | Not chosen; sourcing pass | open | Sourcing decision | Open | open | n/a |
| 14 | Compliance regime | Whole product | open | open | n/a | Not asked: intake does not mention enterprise, health or finance | open | Asked only if triggered | Open | open | n/a |
| 15 | Deployment target | Whole product | open | open | open | Not asked: intake gives no fixed target | open | Asked only if triggered | Open | open | n/a |
