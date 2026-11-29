# Batch E6b routing badge

## Changes

The existing header badge consumes the host setting's typed routingBadgeChange output. Its computed label reads ROUTING_BADGE_LABELS. The original modelConfiguredChange binding and ptahBadge directive remain in place.

## Badge text by state

| State | Badge text after `Routing model:` |
| --- | --- |
| off | Off |
| loaded | Loaded |
| cold | Cold — not loaded |
| cannot-load | Cannot load |
| reachable | Reachable |
| unreachable | Unreachable |
| configured | Configured |
| unavailable | Unavailable |
| unknown | Unknown |

Before the first routing event, the configuration signal supplies Unknown (null), On (true), or Off (false).

## Tests

The page spec emits all nine states through the host stub and checks the rendered header badge. It also checks that a later configuration event preserves an explicit Unknown state. Existing tests exercise all three fallback values.

## Verification

Jest passed both requested suites (25 tests). The chat library TypeScript check and ESLint on both changed TypeScript files exited 0.

Encoding checker output for the three source files:

```text
libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.html head non-ascii lines 18 missing now 0 new non-ascii lines 0
libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts head non-ascii lines 3 missing now 0 new non-ascii lines 0
```

## Decisions

A nullable signal distinguishes the period before the first routing event from an explicit unknown state. This preserves the requested fallback even when the configured flag arrives first. The choice is local and reversible.

## Not done

Angular template compilation is pending with the coordinator. Electron theme rendering was outside the specified checks. Ptah tools and host skill discovery were unavailable. The required angular-frontend-patterns skill was read from the worktree, with native file lookup and reads.
