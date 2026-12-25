# PR #1933 round 2

Resolved all three requested findings in the mention scanner and its spec.

- Non-rate-limit 403 responses from bot identity, comment listing, collaborator permission, pull lookup, and reaction requests stop the affected repository for the tick. One warning contains only the repository, operation, and status. Other repositories continue. Collaborator 404 denials and rate-limit 403/429 backoff remain intact.
- Each PR scan caches allowed and denied results by lowercase login. Failed lookups are never stored. The next scan starts with an empty cache.
- After base configuration loads, eligibility uses fresh settings. Disabling mention reviews or the repository during that wait skips the decision.

## Focused verification

All four checks exited 0.

| Check | Result |
| --- | --- |
| Jest scanner spec | 1 suite passed, 47 of 47 tests passed |
| TypeScript review-core library | 0 errors |
| ESLint scanner and spec | 2 files, 0 errors, 0 warnings |
| Degradation audit | 5,277 files scanned, 0 unsuppressed sites |

Jest emitted a nonfatal module-loading warning for jest.config.ts. The existing scan catch audit marker remains in place. Migrations and finding 4 concerning the post-commit publication deadline were left unchanged.
