| Session | PR | CI | Review | Status |
|---|---|---|---|---|
| checkout-redesign | #41 open | 9/9 passed | Approved | Ready to merge |
| search-index | #42 open | 6/9 passed, 2 running, 1 failed (e2e-shard-2) | — | Blocked on a failing e2e shard |
| billing-export | None | — | — | Waiting on you (last update 3 hours ago) |
| docs-refresh | #44 open | Not started (skipped by path filter) | Not requested | Needs a review request and possibly a CI trigger |

**Needs you:**
- **billing-export:** answer its question about which CSV delimiter to use.
- **search-index:** investigate the e2e-shard-2 failure once the two running checks finish.
- **docs-refresh:** request a review on #44. CI didn't run because the path filter skipped it, so check whether that's the intended behavior for a docs-only change.

**Ready:** checkout-redesign (#41) can be merged.