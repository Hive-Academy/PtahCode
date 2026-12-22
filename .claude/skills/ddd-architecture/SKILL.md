---
name: ddd-architecture
description: "Models bounded contexts and aggregates. .NET project and solution layout is dotnet-solution-architect, which may apply alongside domain modeling."
---

# Domain-Driven Design Architecture

Decide whether DDD is warranted, then load the one reference that owns the pattern. Do not implement a base class or a library layout from this file.

## When to Engage User

DDD is highly context-dependent. ALWAYS discuss with user before implementing.

If this skill is invoked from `saas-workspace-initializer` Step a2, the Round 1 discovery answers (jobs-to-be-done, candidate domains, MVP scope) are already available — use them and do not re-ask the equivalent questions. Ask only what those answers leave open.

Load [references/discovery.md](references/discovery.md) only when domain discovery is still open.

## Warrant

Score with the user before writing pattern code. Count the yeses:

- Do entities have complex lifecycles? (draft → approved → fulfilled)
- Are there business rules that span multiple entities?
- Do different parts of the system use different terminology?
- Is there a need for audit trails or event sourcing?
- Will multiple teams work on different parts?

| Yeses | Do |
| ----- | -- |
| 0-1 | Simple services. Stop. |
| 2-3 | Tactical patterns only (entities, value objects). |
| 4-5 | Strategic DDD: bounded contexts, then the tactical patterns. |

Situations the score alone does not route:

| Situation | Do |
| --------- | -- |
| Simple CRUD | Same as 0-1. Skip DDD. |
| Multiple teams | Bounded contexts, even when the rest of the score is low. |
| High consistency needs | Aggregates + domain events. Load entities-aggregates.md and domain-events.md. |

## Classify every context, and every capability inside it

Naming the contexts is half the job. The other half decides what gets built at all, and it is the
half that gets skipped.

**"Skip DDD" above means skip the patterns, not this section.** A simple CRUD project still needs
to know which of its capabilities are commodity and which are the product, because that is what
the sourcing pass reads — and a project too simple for aggregates is exactly the one that should
be buying its login rather than writing one. Both Stage A initializers invoke this skill to
classify every capability before sourcing runs, whatever the warrant score said about entities,
aggregates and domain events.

| Class | Meaning | Sourcing rule |
| ----- | ------- | ------------- |
| `core` | This is what the product is. A competitor copying it copies the product. | `build` — not a question. Build it and say so. |
| `supporting` | Specific to this business, but not what it competes on. | `build-or-outsource` — ask, with build as a real option. |
| `generic` | Every product of this kind needs it, and solutions already exist. | `adopt` — ask, with adopt as the recommendation. Building needs a stated reason. |

**Classify the capability, not only the context.** A core context routinely contains generic
capabilities, and one label over the whole context hides them. Billing can be core because the fee
split and the ledger are this product's own rules, while card processing and payout rails inside it
are generic. Authentication is the standard trap in the other direction: a context labelled generic
whose capabilities are then all built by hand anyway.

**The class must have a consequence.** A capability classified `generic` and then built, or `core`
and then outsourced, is a contradiction, not a nuance. It is legal — the user may decide it — but it
is recorded as an override with their reason, where a reader will see it. A classification that
changes nothing is not a classification.

Record the class of each context and capability with the model. When this skill runs inside
`saas-workspace-initializer` Step a2, these classes are the input to its sourcing pass (Step a2.3),
and each one lands in `.ptah/scope-decisions.md` as `subdomainClass` and `sourcingRule`.

## Rules that break silently

1. Copy `Entity`, `EntityId`, and `ValueObject` from the references below. Do not hand-roll a base class.
2. One aggregate per transaction; refer to other aggregates by id. Home: [references/entities-aggregates.md](references/entities-aggregates.md).
3. The domain layer names no persistence technology. An ORM type in a domain interface — including in a specification — means the domain cannot compile without the ORM, and the persistence choice can no longer be made after the model. Home: [references/repository-pattern.md](references/repository-pattern.md).

## References

| Load | When |
| ---- | ---- |
| [references/discovery.md](references/discovery.md) | Domain discovery is still open. |
| [references/entities-aggregates.md](references/entities-aggregates.md) | Writing an entity, an identity type, or an aggregate. |
| [references/value-objects.md](references/value-objects.md) | Writing a value object. |
| [references/cqrs-pattern.md](references/cqrs-pattern.md) | Separating commands from queries, or a read path dominates. |
| [references/domain-events.md](references/domain-events.md) | Recording what happened, eventual consistency, or an audit trail. |
| [references/repository-pattern.md](references/repository-pattern.md) | Persisting an aggregate. |
| [references/layer-layout.md](references/layer-layout.md) | Organizing a domain library into folders. |
