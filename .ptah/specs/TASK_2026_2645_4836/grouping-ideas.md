# Grouping ideas for the Memory graph (TASK_2026_2645_4836, PR 2), rev 2

The user chooses. Illustrations: `mockup/memory-page-mockup.html#c`.

What `memory:graph` returns today (`libs/shared/src/lib/types/rpc/rpc-memory.types.ts`):
nodes with `id, subject, preview (160 chars), tier, kind, salience, hits, pinned, sessionId,
workspaceRoot, createdAt, lastUsedAt`; edges `semantic` (cosine, top k = 8 per node, at or
above `minSimilarity`), `subject`, `session`; `totalMatching`, `capped`. Limits: at most 1,500
nodes per result and an edge cap of 6 x `maxNodes`. Raw embeddings are not sent. The store has
about 2,800 memories, so a loaded graph can be a part of the store. `graphology` is installed;
`graphology-communities-louvain` and metrics packages are not. No speed has been measured yet;
the PR 2 plan includes a benchmark at 1,500 visible nodes and 2,800 stored memories.

Columns: **Loaded** = works on the loaded graph (≤ 1,500 nodes, capped edges). **Full store** =
needs full-store data or a new aggregation call. **Paid** = needs a paid model call. **Local
model** = needs a local model (only if a suitable one is installed).

| # | Idea | Question answered | Data needed | Loaded | Full store | Paid | Local model | Effort | Notes |
| - | --- | --- | --- | --- | --- | :-: | :-: | :-: | --- |
| 1 | Topic groups with names (hulls) | What are my memories about? | semantic edges, subject, preview | Yes; groups describe loaded nodes only, a capped graph can split or miss topics | Optional (store-wide topics) | No | No | M | Louvain (new dependency) or own label propagation; names = top TF-IDF terms of subject + preview. Name chip carries identity, not hue |
| 2 | Group by subject, kind, session, time, workspace | How do memories split by a field I pick? | subject, kind, sessionId, createdAt, workspaceRoot | Yes; counts are for loaded nodes | Optional (true totals per group) | No | No | S | Clusters mode already groups by subject, session, kind. "Topic (automatic)" = idea 1 |
| 3 | Groups collapse into bubbles with a count | Can I see the whole store without 1,500 dots? | group key (1 or 2) | Yes, bubbles of loaded nodes | **Needed** for whole-store counts | No | No | M | Bubble area = count; click opens one group |
| 4 | Focus + neighbors at 1, 2, 3 steps | What is related to this memory? | edges (cached adjacency) | Yes; neighbors outside the loaded set are missing | Optional (`focusId` param on `memory:graph`) | No | No | S | Others dim; step count is a segmented control |
| 5 | Time view: how knowledge grew | When did each topic appear and grow? | createdAt + group key | Partly: only the loaded window | **Needed** for a true history (weekly counts per group) | No | No | M | Stacked weekly bars + text breakdown; replay steps, none with reduced motion |
| 6 | Insight markers: near-duplicates, isolated, old | What should I clean up or check? | semantic weight ≥ 0.95, links after filters, lastUsedAt, hits | Yes, with care: "isolated" may mean "neighbor not loaded"; duplicates only among top-8 neighbors | Better (store-wide duplicate scan) | No | No | S | Each marker = ring + word in inspector + filter chip |
| 6b | Insight marker: contradictions | Which memories disagree? | meaning of content | No | — | Only without suitable local inference | Conditional | L | Not proposed. Possible with a suitable local model; otherwise needs a paid call |
| 7 | Bridges between topics (extra) | Which memories connect separate areas? | edges + group key | Yes; can miss bridges through unloaded nodes | Optional | No | No | S after 1 | Count distinct neighbor groups per node |
| 8 | Session trail (extra) | What did one session teach, in order? | sessionId, createdAt | Yes, for the loaded memories of the session | Optional (load one whole session) | No | No | S | Numbered path; pairs with "Open source session" |

## Recommended first set (the choice stays with the user)

1. **Topic groups with names (1) inside Group by (2)**: one "Group by" control, first option
   "Topic (automatic)", then Subject, Kind, Session, Time, Workspace. Uses data that exists, no
   model calls, and labels say that groups cover the loaded memories.
2. **Collapse into bubbles (3)** on the loaded graph; whole-store counts follow if the user
   picks the full-store scope.
3. **Focus with 1–3 steps (4)**: small; uses existing edges.
4. **Insight markers without contradictions (6)**: cheap cleanup value, with the
   loaded-scope caveat in the marker text.

Later: time view (5, best with an aggregation call), bridges (7), session trail (8).

## Questions for the user

1. Louvain as a new dependency, or a small own label propagation?
2. PR 2 scope: loaded graph only, or whole store with a new aggregation call?
