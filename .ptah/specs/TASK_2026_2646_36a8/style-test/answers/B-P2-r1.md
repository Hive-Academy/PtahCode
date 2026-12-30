1 of 4 sessions is ready to merge; 3 need attention.

```ptah-ui
title Parallel sessions
stats
  Sessions | 4
  Ready | 1
  Need attention | 3
table
  Session | PR | CI | Review | State
  checkout-redesign | #41 open | 9 of 9 passed | approved | ready to merge
  search-index | #42 open | 6 of 9, 1 failed, 2 running | unknown | failed
  billing-export | none | none | none | waiting for input
  docs-refresh | #44 open | not started | not requested | CI not run
note error search-index: e2e-shard-2 failed
note warn docs-refresh: CI skipped by path filter, so it has not run
note info Decision needed: billing-export is waiting on the CSV delimiter
```

Decision needed for billing-export (last update 3 hours ago):
1. Comma (recommended, the usual CSV default, unless the consumer expects another format).
2. Semicolon or tab, if your consumers need one of those.