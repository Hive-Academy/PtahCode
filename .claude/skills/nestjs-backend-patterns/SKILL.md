---
name: nestjs-backend-patterns
description: "NestJS backend architecture for multi-tenant SaaS. Use for API providers, Prisma, multitenancy, auth, RBAC, or repositories."
---

# NestJS Backend Architecture Patterns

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

- During a Stage B module task, keep controllers thin and put integration, tenancy, and authorization behind services. Stage A may scaffold only thin primitives.
- Wrap each external SDK with an injected provider and export a service from its module; keep provider selection and credentials in configuration.
- Resolve tenant context before database access and deny access when it is missing. Enforce resource permissions at the query or policy boundary, not only in controllers.
- Keep authentication, authorization, persistence, and external integration in their respective modules.
- Place shared Prisma, auth, and provider adapters under `shared/`; place domain controllers and DTOs in the domain's `feature-api` library.

## Load by task

- For an external API adapter or provider switch, load [third-party integration](references/third-party-integration.md).
- For tenant isolation and context propagation, load [multitenancy](references/multitenancy.md).
- For Prisma or ZenStack setup and access policies, load [Prisma and ZenStack](references/prisma-zenstack.md).
- For roles and resource permissions, load [authorization](references/authorization.md).
- For JWT, Passport, or OAuth, load [authentication](references/authentication.md).
