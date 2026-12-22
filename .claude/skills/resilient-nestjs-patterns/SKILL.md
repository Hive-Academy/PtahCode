---
name: resilient-nestjs-patterns
description: "Use for NestJS retries or fallbacks and dynamic modules. For overlapping work with nestjs-backend-patterns or webhook-architecture, may load both skills."
---

# Resilient NestJS Patterns

## Before any vendor-specific guidance

Read `.ptah/scope-decisions.md` first.

- If this capability's decision is **open or absent**, do not pick a product. Raise it with the
  user and run it through the sourcing order: the pattern, the facts it depends on, the vendor
  class, a real comparison with dated sources, a conditional recommendation, their decision, and
  only then the product's own guidance.
- If the project **already runs a product for this capability** and simply has no record for
  it — an existing codebase that predates `.ptah/scope-decisions.md` — that is not an open
  decision to source. Read the configuration that is already there, confirm it with the user in
  one sentence, and keep using it. Record it in `.ptah/scope-decisions.md` as the existing
  configuration, dated and marked as inherited rather than sourced, so a later reader can tell
  the two apart. The comparison above is for a capability this project has not chosen yet, not
  for one it already runs in production.
- If a fact that **gates eligibility** — the country of the business, the regions money must
  reach, who owes the tax — is still unknown, the decision stays open and no product is
  recommended. Show the shortlist with that row marked `unknown` and name the one fact that
  resolves it. A fact that only moves cost, effort or lock-in does not stop the recommendation.
- If the user chose a **different product from the one in the examples below**, keep the pattern
  and read that product's current documentation. The examples here are illustrations, not a
  choice. A name in a code sample has never been asked about.
- Never state a price, a supported-country list or an acceptable-use policy from memory. Check it
  at decision time, cite the page, and give the date you read it. If you cannot check it, say
  `unknown`.

## Apply

- Use during a Stage B module task when the module needs orchestration, reliability, events, or configurable wiring.
- Keep controllers at the HTTP boundary, domain services responsible for business rules, and database services responsible for persistence and transactions.
- Retry only transient external failures with a bounded policy; make fallback behavior explicit. Keep side effects behind events when they should not block the core transaction.
- Expose configuration through a dynamic module when provider choices vary by environment or tests.
- When patterns compose, a thin controller calls a business orchestrator; it delegates persistence to a DbService, external calls to a resilient adapter, and emits a domain event only after the transaction succeeds. Event listeners handle email or SSE; the module exports the orchestrator and supplies production and test providers through `forRoot` and `forTesting`.

## Selection and adoption

| Current problem | Route |
| --- | --- |
| Controller calls Prisma, owns transactions, or mixes HTTP mapping with business rules | [Domain service layering](references/domain-service-layering.md) first |
| Service has unrelated method clusters or too many collaborators to test | [Service orchestration](references/service-orchestration.md) after layering |
| Transient provider errors, a local fallback, or provider downtime | [Retry and fallback](references/retry-and-fallback.md); this can be adopted independently |
| Email, cache invalidation, audit work, or SSE coupled to the core method | [Event-driven architecture](references/event-driven-architecture.md) after service boundaries are clear |
| Repeated provider setup, environment choices, or test substitutes | [Dynamic modules](references/dynamic-modules.md) once the module structure is stable |

Adopt only patterns justified by a current problem; do not decompose a small cohesive service just to fit this sequence.

## Failure patterns

| Symptom | Correct route |
| --- | --- |
| Fat controller with business logic | Domain service layering |
| God service spanning unrelated concerns | Service orchestration |
| Silent failure from an empty catch around an external call | Retry and fallback with explicit failure handling |
| Synchronous email or other side effect blocking the response | Event-driven architecture |
| Copy-pasted provider arrays across modules | Dynamic modules |
| Premature decomposition of a small service | Keep it cohesive (YAGNI) |

## Load by task

- For a domain service coordinating several collaborators, load [service orchestration](references/service-orchestration.md).
- For controller, business, and database boundaries, load [domain service layering](references/domain-service-layering.md).
- For external provider failures, load [retry and fallback](references/retry-and-fallback.md).
- For decoupled side effects or SSE, load [event-driven architecture](references/event-driven-architecture.md).
- For configurable provider wiring and test substitutes, load [dynamic modules](references/dynamic-modules.md).
