## Rows

| ID | Metric | Baseline | Target | Value | How computed |
| --- | --- | --- | --- | --- | --- |
| 3 | Eligible cold or unknown results that queue a reminder | 0 | 100% | 4 of 4 | Took the queued reminder after one eligible turn per fixture (model-cold, low-confidence, unavailable scope and null engineering). |
| 4 | Reminders with lane list and executor roster | 0 of 2 recent reminders | 100% | 100% | Parsed the shared route ID, six named executor assignments and the lane list in each queued reminder. |
| 8 | Routing text added to a reminded turn | Cap 600 characters; no lane list or roster | At most 600 characters, complete and untruncated | 273 | Measured each string and took the maximum. Checked the rule labels, spawn instruction, route ID, complete roster and lane list. |
| 10 | POST requests while an Ollama model is not resident | 17 local requests in one day | 0 when request budget is shorter than 60,000 ms, local or remote | 0 | Counted POSTs to /v1/systemone through fake fetch. Both 3,000 ms dispatches probed /api/ps and returned a typed model-cold skip. |
| 11 | Full gate trace added to a turn | Gate result for 8 phases is about 25,000 tokens | 0 full traces; reminder only | 0 | Counted reminders containing a candidate trace, candidates, disposition or a score list. |

## JSONL output

```jsonl
{"id":6,"metric":"Fresh seed rows matching an installed lane","baseline":"0","target":"At least 2 families when evidence supports 2; otherwise all evidenced families plus a reported gap","value":2,"pass":true}
{"id":7,"metric":"Seed values with complete cited provenance","baseline":"Existing row is stale and unmatched","target":"100%, with 0 inferred values","value":"100%","pass":true}
{"id":10,"metric":"POST requests while an Ollama model is not resident","baseline":"17 local requests in one day","target":"0 when request budget is shorter than 60,000 ms, local or remote","value":0,"pass":true}
{"id":3,"metric":"Eligible cold or unknown results that queue a reminder","baseline":"0","target":"100%","value":"4 of 4","pass":true}
{"id":4,"metric":"Reminders with lane list and executor roster","baseline":"0 of 2 recent reminders","target":"100%","value":"100%","pass":true}
{"id":8,"metric":"Routing text added to a reminded turn","baseline":"Cap 600 characters; no lane list or roster","target":"At most 600 characters, complete and untruncated","value":273,"pass":true}
{"id":11,"metric":"Full gate trace added to a turn","baseline":"Gate result for 8 phases is about 25,000 tokens","target":"0 full traces; reminder only","value":0,"pass":true}
```

## Verification

- Focused Jest runs passed twice, first with output disabled and then with both suites appending to one temporary file. Lane-routing passed 6 tests and rpc-handlers passed 4 tests in each run.
- Both spec projects passed `npx tsc --noEmit`. The rpc-handlers check exhausted the default Node heap on the first run and exited 0 on retry with `NODE_OPTIONS=--max-old-space-size=8192`.
- ESLint passed on all three TypeScript files. The encoding check reported zero new non-ASCII lines for each.
- Ptah tools and skill discovery were unavailable. Used native PowerShell reads, patch edits and the requested verification commands.

## Not done

No outstanding M1 checks. Other score rows are outside this batch.
