# Gateway naming fix round

## Changes

- The shared resolver requests candidates by position. Tool names retain their fixed candidates and continue with deterministic salted hashes when those candidates are occupied.
- Tool-name assignment rejects aliases that violate the required structure or exceed 25 characters. Tool listing logs missing aliases at debug level and skips endpoints without list state silently.
- Regression tests cover full fixed-candidate collisions for normal and over-budget tools, a second salted candidate, a combined host and literal sibling collision, malformed aliases, and three-server routing in both endpoint orders.

## Decisions

- Use the zero-based candidate position as the hash salt. A separate salt counter was also possible, but using the position follows the review's proposed formula and keeps the fixed candidates in their existing order. This is reversible, though it would rename tools already using salted candidates.
- Follow decisions 11 and 12 for duplicate keys and bare alias ownership. A server with a smaller key can still take the bare namespace and its stored allow rules. The parent should carry that limitation into the PR and the follow-up.

## Checks

- Targeted Jest run passed both requested specs, 106 tests total. Node emitted an ES-module loading warning for the Jest config.
- ESLint passed for all four edited files.
- Ptah diagnostics timed out after 45 seconds and returned no compiler result. The requested library typecheck passed (exit 0).
- The batch's conditional `javascript-typescript-jest` skill was unavailable locally.
