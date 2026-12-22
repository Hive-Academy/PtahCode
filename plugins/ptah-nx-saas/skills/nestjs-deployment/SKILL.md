---
name: nestjs-deployment
description: "Productionizes NestJS apps for containers. Use for Docker builds, migrations, health checks, CORS, rate limits, or deployment."
---

# NestJS Deployment Patterns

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

- Use this during a Stage B deployment task after the app and its runtime dependencies are known.
- Produce a runtime image with the compiled app, production dependencies, and migration assets; verify packages that cannot be bundled before choosing externals.
- Run the deploy-migration command of the persistence library recorded in `.ptah/scope-decisions.md` in the container start command before serving traffic. That command is `prisma migrate deploy` only when the record names Prisma; a project on another library runs its own, and a project with no migration tool runs none. Where no record exists yet, the existing configuration confirmed above stands in for it. Keep readiness dependent on required services and preserve a rollback path.
- Keep validation, CORS, throttling, security headers, health checks, and structured logging active in production.

## Load by task

- For image stages, runtime files, compose, and ignore rules, load [Docker builds](references/docker-multistage.md). Its schema copy and client-generation stages are Prisma's; replace them with the recorded library's own build artifacts when the record names another one, and drop them when the library needs neither.
- For CORS, validation, throttling, logging, health checks, and memory, load [production hardening](references/production-hardening.md).
- For deploy migrations and rollback, load [database migrations](references/database-migrations.md). Its commands are Prisma's; read the recorded library's current migration documentation when the record names another one.
- For native packages or libraries that break when bundled, load [webpack bundling](references/webpack-bundling.md).
