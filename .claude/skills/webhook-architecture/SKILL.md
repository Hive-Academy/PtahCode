---
name: webhook-architecture
description: "Three-layer NestJS inbound webhooks. Use for endpoints, signature checks, event routing, idempotency, or delivery recovery."
---

# 3-Layer Webhook Architecture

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

- Implement each inbound provider webhook in its Stage B domain module. Keep HTTP extraction, verification/routing, and domain handling in separate layers.
- Preserve the raw request bytes for signature verification. Verify before parsing or dispatching an event.
- Deduplicate provider event IDs before applying domain mutations. Durably persist handler failures in the webhook service. Acknowledge with 200 only when an automatic retry path will redrive the stored failure; otherwise return a retryable response. Consult the recovery guide for manual-retry and queue options.
- Keep provider-specific event mapping in the webhook service; route each event type to one domain handler method, which owns its business changes.

## Load by task

- For controller, verification service, domain handler, and module wiring, load [three-layer pattern](references/three-layer-pattern.md).
- For SDK verification or HMAC, timestamp, and raw body requirements, load [signature verification](references/signature-verification.md).
- For idempotency, failed delivery storage, response handling, and retry queues, load [resilience and recovery](references/resilience-and-recovery.md).
