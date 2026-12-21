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
- If the user chose a **different product from the one in the examples below**, keep the pattern
  and read that product's current documentation. The examples here are illustrations, not a
  choice. A name in a code sample has never been asked about.
- Never state a price, a supported-country list or an acceptable-use policy from memory. Check it
  at decision time, cite the page, and give the date you read it. If you cannot check it, say
  `unknown`.

## Apply

- Use this during a Stage B deployment task after the app and its runtime dependencies are known.
- Produce a runtime image with the compiled app, production dependencies, and migration assets; verify packages that cannot be bundled before choosing externals.
- Run `prisma migrate deploy` in the container start command before serving traffic. Keep readiness dependent on required services and preserve a rollback path.
- Keep validation, CORS, throttling, security headers, health checks, and structured logging active in production.

## Load by task

- For image stages, runtime files, compose, and ignore rules, load [Docker builds](references/docker-multistage.md).
- For CORS, validation, throttling, logging, health checks, and memory, load [production hardening](references/production-hardening.md).
- For Prisma deploy migrations and rollback, load [database migrations](references/database-migrations.md).
- For native packages or libraries that break when bundled, load [webpack bundling](references/webpack-bundling.md).
