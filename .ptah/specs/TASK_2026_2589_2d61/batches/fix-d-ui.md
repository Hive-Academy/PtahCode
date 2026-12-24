# Machines UI review fixes

Changed only the dormant remote store, adapter, their two specs and a new private remote-work-validation.ts module in libs/frontend/machines-ui. No activation, templates, styles, routes, service exports or backend edits. Both Angular frontend patterns and UI/UX designer skills were available. No rendered surface changed.

## Findings

- S5. Staging records the page mode and whether the update is a delta. Watch continuations must match the staged epoch and revision. The final page merges all delta pages with committed work by key and item revision. A snapshot cannot accidentally complete a watch. An explicit reset can start a replacement snapshot.
- S6. Bound actions require positive session confirmation in the active connection generation and a ready work snapshot. Replay checks current connection, workspace and view authority independently, including before the first snapshot. Revocation still blocks projection.
- S7. Each adapter reserves draft revisions before transport, retaining them on success or uncertain delivery, including exceptions and stale completions. Only an explicit current blocked result permits retry. The set lasts for the adapter lifetime. Integration must also guard against duplicate sends across rebuilt adapters.
- M8. Private Zod schemas validate work, nested cards, live settings and locks. A malformed page item is filtered individually and a malformed direct update returns false. Main must still validate incoming data at integration.

## Follow-up

M7 remains open by request. When registration narrows workspace authorization, prune revoked work from committed and staged data and associated live caches. Verify workItems, workView and backgroundWork no longer expose it.

## Focused verification

Before implementation the two modified suites had seven failures and 13 passes. Failures reproduced watch continuation refusal, blocked replay, premature action grants, duplicate deliveries and the null-item exception.

- Jest passed 127 tests in six suites covering remote-work-store, remote-chat-adapter, remote-projection, machines-api, machines-store and machines-view.component.
- Library TypeScript passed. Spec TypeScript exited 2 with output identical to the pre-edit baseline. Four TS2550 errors concern Promise.withResolvers in copy-command.component.spec.ts at lines 43, 97, 119 and 160. Ten TS2737 errors concern BigInt literals in capability-id-codec.ts at 289 and 290, attention-identity.ts at 20, 22 and three positions on 24, and pairing-code.ts at 55, 57 and 61. No new errors.
- ESLint passed with the existing max-lines warning in remote-work-store.ts. Prettier passed on the five TypeScript files.
- Ptah diagnostics remained unavailable after two 45-second waits. The direct TypeScript checks above completed. The Ptah dependency graph was partial.
