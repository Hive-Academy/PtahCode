# Fix round 4 review — stable monitor IDs

**APPROVED**

Reviewed-Run: 7806be25-45d1-41fa-9a8c-f75c1b039554

Reviewed `5aee3641fe..cb1e1f5e31` under `libs/` and `apps/` against decisions 12, 15 and 21. Decision 21 supersedes positional IDs.

| Check | Result | Evidence |
| --- | --- | --- |
| 1. Stable IDs | Pass | `monitor-id.ts` hashes UTF-8 bytes with 32-bit FNV-1a. Node confirmed `"" → m811c9dc5`, `a → me40c292c`, `foobar → mbf9cf968` and `pad-302 → m002c164c`. The service rereads and hashes the current list on each lookup without caching IDs or positions. |
| 2. Errors and cap | Pass | `desktop-control.service.ts` lines 678–727 reject duplicate native IDs and same-list hash collisions with fixed `backend-failure` before capping. Lines 261–272 retain the primary. Listing, both captures, pointer movement and every drag point use that capped list. Valid absent, removed or excluded IDs yield `monitor-not-found` in the service. Points unique to excluded displays fail with `out-of-bounds`. |
| 3. Backend text | Pass | List and capture results select public fields and hashed IDs. Errors use host messages. The failure observer and Electron logger receive only the operation as context. MCP returns sanitized list data to the result observer and keeps capture delivery disabled, with no backend caption. |
| 4. Ten tool inputs | Pass | `operations.ts` defines `^m[0-9a-f]{8}$`. The service, both capture schemas and handler list validation share it. Handlers parse the same ten strict schemas used to publish the tools. The other eight inputs reject extra monitor IDs. |
| 5. Regression tests | Pass | `desktop-control.service.spec.ts` lines 742–933 check reordered IDs, actual backend targets for both captures, removal and cap behavior. Lines 1024–1073 use distinct duplicate and collision cases with one primary each. Node confirmed both `costarring` and `liquid` hash to `m5e4daa9d`. Literal vectors pin the helper. Service and dispatcher tests check raw and base64 sentinels, including a confirmed observer call. |
| 6. Added code | Pass | No new `any`, swallowed catch, focus or raise calls in the scoped diff. |

## New findings

None at any severity. Decision 21 limits collision detection to one list. A colliding replacement that never appears alongside the removed display is indistinguishable under the specified stateless scheme.

The single focused desktop-control Jest run passed all 52 tests in 5 suites. Node emitted a module-loading warning for the Jest config. MCP and Electron tests were reviewed statically.
