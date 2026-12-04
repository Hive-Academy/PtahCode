Verdict: REVISE

| Finding | Resolved yes/no | Note |
|---|---|---|
| F1 | Yes | The original unowned BM25 compatibility gap is closed. Migration 0088 leaves the legacy index intact and routes new owned text separately. The cascade routing works with coherent indexes. Two new issues are below. |
| F4 | Yes | Purge selects queue rows by owner. The fixture distinguishes owner from actor and preserves unowned rows. |
| F5 | Yes | Both capture paths carry admitted access through commit. Bot mutations and queue marks check liveness inside their transactions. |
| F6 | Yes | Workspace-memory access retains its exact root in worker and local ID operations, including observation parent lookup and usage. |
| F7 | Yes | Index keys retain the full filter projection and separate caller identity from revision scope. Ordinary usage keeps its signature. |
| F9 | No | The shared-path harness uses real capture but restores away the A data required by later probes and the delete matrix. |
| F10 | Yes | The optional trailing worker argument lets B3a own the port, protocol and client while B3b owns runtime consumption. |

### Serious

- **New (F1) · Lexical rebuild can break cascade routing.** The FK in `0002_memory.ts:39` cascades to the chunk triggers. 0010 preserves the three trigger names, 0017 cleans concepts independently, and 0019 adds an independent chunk vec delete trigger. The new regular owned FTS table supports rowid lookup and plain delete after the parent is gone. But plan lines 155–165 treat absence from that index as proof of legacy membership. The proposed rebuild at line 307 clears and repopulates the owned table, and the current `memory.store.ts:1066–1071` executes the FTS statements outside a transaction. A concurrent cascade or failed refill can then issue an external-content delete for an owned row that was never indexed there. Put both lexical rebuilds in one transaction and gate the legacy delete on positive legacy index membership, or use durable routing metadata. Specify a failed-refill rollback and a purge with an absent owned index entry.
- **New (F1) · Shared owned BM25 can change the IDs on a limited page.** Plan lines 382–390 and 1042 promise a stable owned hit set, while K6 allows another bot's rows to change ranking. Both lexical paths apply a rank-dependent limit (`memory-search.service.ts:484–485,1015–1018`). If two eligible A hits swap across that boundary, B's data changes which A ID is returned even though the page remains full. Scope owned scoring statistics to the effective partition, or obtain an explicit requirement change permitting cross-partition influence on limited pages and align K6 and the acceptance spec with it.
- **F9 · The parity fixture lacks A's owned rows after reset.** The pristine seed at plan lines 1095–1102 gives B owned memory and A queued observations. Every case restores that seed (1103–1106, 1115–1116), yet cases 2 and 3 depend on A's capture from case 1, and the delete matrix expects A's chunk, FTS and vec rows to be removed or retained (1117–1131). Run capture, recall and foreign-ID get as one scenario per host. For each fresh delete cell, seed or capture A's owned memory and assert its derived rows, warm recall and queued work exist before invoking delete.
