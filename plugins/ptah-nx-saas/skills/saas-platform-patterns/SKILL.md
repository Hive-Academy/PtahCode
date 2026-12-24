---
name: saas-platform-patterns
description: "SaaS monetization for NestJS. Use for tiers, trials, license keys, subscriptions, checkout, portals, or pricing."
---

# SaaS Platform Patterns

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

- Activate per Stage B monetization task; use discovery and the roadmap to choose the business model before implementing plans or entitlements.
- Treat subscription state as authoritative for access decisions. Make billing event processing idempotent and reconcile state with the provider.
- Separate license issuance and validation from checkout and portal flows. Keep provider credentials and webhook verification at integration boundaries.

## Model and integration decisions

| Model | Pricing need and fit | Complexity | Route |
| --- | --- | --- | --- |
| Freemium | Free tier with paid gates; developer tools and productivity apps | Medium | [Freemium model](references/freemium-model.md) |
| Trial-to-paid | Time-limited full access; B2B and enterprise software | Low | [Freemium model](references/freemium-model.md) for trial handling |
| Usage-based | API calls, storage, or compute; APIs and infrastructure | High | Define metering before provider integration |
| Seat-based | Per-user team pricing; collaboration and project management | Medium | Count active seats in the domain model |

Models can be combined; start with the simplest model that validates pricing. Keep plan definitions in static configuration, enforce feature gates on the server, and use locally synchronized subscription state instead of calling the payment API on every request.

The webhook architecture skill owns the HTTP and verification layers; this skill's subscription service is its domain handler. The backend patterns skill owns the abstract payment client and provider adapters. Use the workspace architect for placement: licensing in `shared/licensing`, payment adapters in `shared/payments`.

Deduplicate payment events before issuing licenses or changing subscriptions. Keep business rules behind the payment client interface so changing provider does not change domain logic.

## Load by task

- For plan tiers, feature limits, and upgrades, load [freemium model](references/freemium-model.md).
- For issuing, validating, renewing, and revoking licenses, load [license lifecycle](references/license-lifecycle.md).
- For subscription transitions and provider events, load [subscription state machine](references/subscription-state-machine.md).
- For hosted checkout and customer self-service, load [checkout and portal](references/checkout-and-portal.md).
