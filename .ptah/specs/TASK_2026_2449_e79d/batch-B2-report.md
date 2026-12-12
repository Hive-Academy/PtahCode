# Batch B2 · Card tree mode

Implemented the B2 component contracts for the CompactRail, CompactSession and shared permission actions. The batch covers tree names, relation summaries, fixed card heights, row-owned tint and focus repair, and permission controls that can leave the tab order.

## Changed files

- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-lane.types.ts`
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.ts`
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.spec.ts`
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts`
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.spec.ts`
- `libs/frontend/chat-ui/src/index.ts`
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts`
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts`
- `libs/frontend/chat/src/lib/services/index.ts`
- `libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.ts`
- `libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.spec.ts`

## Acceptance evidence

| Acceptance item | Focused tests and coverage |
| --- | --- |
| AC-4.2, AC-4.3, AC-4.10 | `ranks positive board counts and writes the off-board suffix separately`, `keeps the board roll-up, orphan glyph and original height in comfortable`, and the same case for dense. Both assert the line-two position with empty regular meta and the shared card height. The canvas fold/unfold interaction is integrated in B6. |
| AC-4.11 | `keeps the total and running tooltip once all children are off board`, `shows the child count with a running tooltip on a parent`, and both density cases distinguish board count 4 from relationship total 6. |
| AC-4.13 | `uses the resolved tint for pointer and row focus, ignores descendant focus, and clears on destroy` and `matches a focused session against the tree tint parent override`. The existing `session-relation.spec.ts` also passed. |
| Tree-mode legacy bypass | `forwards tree inputs without evaluating the legacy relation computed` spies directly on the computed. |
| AC-5.5, NFR-1.6 | `writes the full §11 name for a %s` covers parent, orphan, orphan and parent, in-tree child, and off-board-only parent. Both density cases cover the hidden name and absence of a card-level `aria-current`. The canvas row owns the child's `Child of {parent}` description and the `aria-labelledby` reference in B6. |
| AC-3.7, D-A8 | `keeps the child badge and omits the orphan glyph for an in-tree child` and `shows the orphan hint on line two and uses base-content for active small text`. |
| D-A9 | `uses compact relation text in a dense callout and preserves the action controls` checks the compact copy, full tooltip, 88 px cap, message flex, and action tab stops. |
| D-A10 | `shows the orphan hint on line two and uses base-content for active small text` verifies the focused color rule for the relation and glyph. |
| D17 | `keeps every control pointer-operable when tabbable is false` and the default-true case cover visible actions, More, overflow actions, the reason input, Send denial, and Cancel while the editor and overflow are open. |
| Focus repair and legacy parity | `repairs focus to the owning treeitem when a callout is replaced`, `rebuilds a same-text question when its id changes`, `marks a child with the parent label and a child-of name`, and `passes the rail tab stop to the presentational card independently of selection`. |

## Checks

| Check | Initial exit | Rerun exit | Final result |
| --- | ---: | ---: | --- |
| `jest-chat-ui` | 0 | 0 | 48 passed across 2 suites |
| `jest-chat` | 0 | 0 | 73 passed across 2 suites |
| `jest-notification-center` | 0 | — | 9 passed in 1 suite |
| `tsc-chat-ui-lib` | 2 | 0 | No diagnostics |
| `tsc-chat-lib` | 2 | 0 | No diagnostics |
| `tsc-notification-center-lib` | 0 | — | No diagnostics |
| `tsc-chat-ui-spec` | 2 | 2 | 21 diagnostics in existing specs and dependencies |
| `tsc-chat-spec` | 2 | 2 | 395 diagnostics in existing specs and dependencies, including unchanged fixtures in the CompactSession spec |
| `tsc-notification-center-spec` | 2 | — | 7 TS2737 diagnostics for existing BigInt literals under the configured target |
| `eslint` | 1 | 0 | 0 errors, 1 max-lines warning in CompactSession |

Each command wrote its output to `.ptah/tmp/B2-<check>.log`. The reruns replaced the corresponding logs.

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.spec.ts libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.spec.ts > .ptah/tmp/B2-jest-chat-ui.log 2>&1
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-relation.spec.ts > .ptah/tmp/B2-jest-chat.log 2>&1
npx jest --config libs/frontend/notification-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.spec.ts > .ptah/tmp/B2-jest-notification-center.log 2>&1
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json > .ptah/tmp/B2-tsc-chat-ui-lib.log 2>&1
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json > .ptah/tmp/B2-tsc-chat-lib.log 2>&1
npx tsc --noEmit --project libs/frontend/notification-center/tsconfig.lib.json > .ptah/tmp/B2-tsc-notification-center-lib.log 2>&1
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json > .ptah/tmp/B2-tsc-chat-ui-spec.log 2>&1
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json > .ptah/tmp/B2-tsc-chat-spec.log 2>&1
npx tsc --noEmit --project libs/frontend/notification-center/tsconfig.spec.json > .ptah/tmp/B2-tsc-notification-center-spec.log 2>&1
npx eslint libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-lane.types.ts libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.ts libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.spec.ts libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.spec.ts libs/frontend/chat-ui/src/index.ts libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts libs/frontend/chat/src/lib/services/index.ts libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.ts libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.spec.ts > .ptah/tmp/B2-eslint.log 2>&1
```

## Deviations and remaining verification

- All three library typechecks passed. The required spec-project typechecks still exit 2 on existing test or dependency diagnostics. The complete logs include the full diagnostics. Repairs to the test projects and shared types are outside B2 scope.
- The first TypeScript run exposed an `ElementRef` inference error in the new tree focus-repair path. The first lint run flagged the empty template-outlet tag syntax. Both issues were corrected before the final runs.
- A tree row with an undefined tint override uses a null parent so tree code can avoid the legacy parent computed. B6 supplies the resolved tint parent for each row. Legacy callers can omit the override to keep the organization parent lookup.
- Electron visual review requires the integrated canvas tree consumer. The B2 verify list covers the component and style contracts through Jest. Renderer template typechecking and the Electron visual review are pending on the integrated rail.
- Loaded angular-developer and angular-frontend-patterns. Consulted ui-ux-designer for tokens only.

**Verdict** · B2 implementation complete. All 130 focused tests, the three library typechecks, and lint passed. Existing spec-project errors block an all-green verification result.
