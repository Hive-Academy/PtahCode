# Phase 6 — Renderer tool output ownership

The CLI agent store now reuses the event string for matching large segment text on live frames, inline restore and paged history. The workspace lookup memo no longer keeps old tabs alive. No component, public input, backend, host or template changed.

## Findings

I grouped distinct V8 string nodes over 20,000 bytes by snapshot string-table entry in /home/<user>/projects/Heap-20261214T222200.heapsnapshot and followed incoming edges. The following locations use post-change line numbers. Paths are relative to libs/frontend.

- 33 pairs had one string under streamEvents[].output and another under segments[].content. A 53,196-byte example had node indexes 300143 and 766282 on the same restored agent and tool call. chat-streaming/src/lib/agent-monitor.store.ts:2583,2590–2591 takes both representations on restore, and :2697–2705 appends both on page load. Live ingestion queues them at :2109,2112 and chat-streaming/src/lib/agent-output-frame.ts:114,129 retains them. The arrays already receive distinct decoded values. Array spreads copy references. There is no evidence that these spreads allocate the duplicate strings.
- The apparent third copy is a reference. chat/src/lib/services/agent-monitor-tree-builder.service.ts:212 caches the tree, :828 assigns resultEvent.output and :485 uses segment.content on the segment path. chat-execution-tree/src/lib/builders/tool-node.fn.ts:226 also assigns output directly. In 32 pairs two toolOutput properties pointed at the same event string. One pair had one such property.
- The 58,260-byte review pair was tool input. The same store ingestion sites retained tool_start.toolInput.changes[0].diff and tool-call.toolInput.Content for the same call. The helper shares this exact match at chat-streaming/src/lib/agent-tool-text.ts:84–87. Serialized toolArgs has a different format and is untouched.
- The 106,732 and 41,116-byte summaries were rawContent on separate generations of user messages. chat-streaming/src/lib/history-message-builder.service.ts:88,106 joins history text and assigns it. Both old messages led to the same tab array, held by the workspace memo in chat/src/lib/services/chat-message-handler.service.ts:444,448–450. The current messages were retained by the finalized view. The fix weakens the old array reference and leaves summary construction intact.

## Files changed

- libs/frontend/chat-streaming/src/lib/agent-output-frame.ts
- libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts
- libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts
- libs/frontend/chat/src/lib/services/chat-message-handler.service.ts
- libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts
- libs/frontend/chat-streaming/src/lib/agent-tool-text.ts
- libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts

## Decisions

- Reuse the event string at agent-tool-text.ts:77 on equal call ID and exact string content, including errors. Keep both shapes for independent rendering and eviction. A persistent interning cache would introduce another retention path. Temporary lookups only scan the bounded card history when a batch contains a candidate. The integration points are agent-output-frame.ts:134 and agent-monitor.store.ts:2614,2708. These calls can be removed independently.
- Use 4,096 UTF-16 code units as the large-text cutoff to avoid copying segment objects for ordinary small results. This local constant is adjustable. Preserve different previews, structured outputs, unmatched IDs and multi-change edits. No truncation or JSON conversion was introduced.
- Use WeakRef for tab identity to retain hit caching and invalidation on array replacement without rooting the prior history. Removing memoization would repeat cross-workspace scans. The change is local and reversible.
- Read both required repository skills, angular-developer and typescript-advanced-types. Angular is ~22.2.7. The lane's focused checks take precedence over the Angular skill's build instruction. No UI work was needed.

## Checks

- Focused Jest with each project's jest.config.ts, --runInBand --coverage=false --runTestsByPath and the listed specs passed. chat-streaming had 234 tests and chat had 132 tests. The new cases cover segment-first paging, event-first live frames, differing previews, restored review fields, full Unicode tree output and weak workspace caching. The store tests assert replacement of the original decoded object, preservation of prior snapshots and equality with the full event string.
- npx tsc --noEmit --project passed separately for libs/frontend/chat-streaming/tsconfig.lib.json and libs/frontend/chat/tsconfig.lib.json.
- npx eslint on all seven files passed with seven warnings, five non-null assertions elsewhere in the store spec and two oversized service/store files.
- ptah_get_diagnostics on the seven files reported 543 errors across the projects including sibling specs. The requested-file errors are outside edited ranges, including agent-monitor.store.spec.ts:426, agent-monitor-tree-builder.service.spec.ts:148 and chat-message-handler.service.spec.ts:155. Three new fixture type errors were fixed before the final run. No changed production file had a reported error. The broader diagnostic result remains red.

## Heap verification and outstanding work

1. In Electron, restore the same session with the CLI card expanded and all history pages loaded. Exercise live inspection, review and compaction. Confirm the full result and review remain readable.
2. After pending frames and history reloads settle, clear console references, force GC in renderer DevTools Memory and take a heap snapshot. Compare the same call IDs and strings against the supplied baseline.
3. For each matching pair, inspect incoming edges. Expect one string node shared by output, content and tree toolOutput. Check the review diff and Content similarly. An obsolete tab array should have no strong path from _workspaceMemoTabs. Compare node IDs within each snapshot, not across snapshots.

No fresh Electron run or snapshot was taken under the focused-check restriction. String equality alone cannot establish physical V8 sharing. Actual savings remain unmeasured. No builds, Nx, serve, e2e or git operations ran.

## Fix round 1

All six findings addressed. The renderer keeps the existing finalized transcript limits and component inputs. No host or backend edits were made by this lane.

### Findings, fixes and evidence

1. **Finalized trees.** The tab memo in execution-tree-builder.service.ts:505–515 kept the event map, indexes and original nodes after history replay. message-finalization.service.ts:216,478 now clears the tab entry immediately after the live build and in a finally block around history construction. This includes empty and duplicate-root returns. clearForTab releases the indexes and removes only the tab entry (execution-tree-builder.service.ts:907–935). The separate older-page cache retains its own lifetime. execution-tree-retention.ts:499–513 copies the retained UTF-16 ranges so a sliced string cannot keep a much larger input alive. The retention spec checks empty finalization, released history, an intact 105,000-character summary, an intact 18,000-character result and the existing oversize marker. The builder suite checks page isolation.
2. **Retired replay filters.** session-history-replayer.service.ts:1141–1160 registers a filter that outlives the active replay. persisted-content-filter.ts:90–105,176–200,228–233 drops the original results option at construction, clears states, history and raw results at retirement, and keeps compact signatures only for late history reconciliation. Discard disables reconciliation. history-tool-result-patch.ts:18–35,59 invalidates an old output cap and applies the same finalized-tree budget to changed messages. Filter tests cover compaction, terminal retirement, caller-owned maps, identical and changed late results, and discard. Patch tests cover consecutive oversized replacements and a later full under-budget result.
3. **Persistence snapshots.** tab-manager.service.ts:3405–3408 and tab-workspace-partition.service.ts:696 now weakly reference the prior tab arrays. Quota failure also clears the active snapshot. tab-persistence.ts:492,569 treats a collected generation as needing a write. The two persistence suites check weak ownership, collection, quota backoff, skipped redundant writes and background storage.
4. **CLI content.** agent-tool-text.ts:24–55,93–126 shares command, result and error text plus exact same-key large top-level tool inputs, including Edit arguments. The single-change Content/diff mapping remains specific to that shape. Direct tests cover both arrival orders with separately decoded text, frozen inputs and differing previews. The store and tree suites exercise ingestion and full output derivation.
5. **Fast paths.** agent-tool-text.ts:65–104 checks eligible segment types and nonempty IDs and skips the second segment pass when both candidate maps are empty. The direct suite spies on iteration to verify these exits.
6. **Regression coverage.** agent-tool-text.spec.ts covers 4095/4096 characters, null and structured output, ambiguous multi-change diffs, unchanged array and sibling identity, copy-on-write and exact text equality. The ownership checks in findings 1–3 test release separately from text equality.

### Files edited in this round

- libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts
- libs/frontend/chat-state/src/lib/tab-manager.service.ts
- libs/frontend/chat-state/src/lib/tab-persistence.ts
- libs/frontend/chat-state/src/lib/tab-workspace-partition.service.spec.ts
- libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts
- libs/frontend/chat-streaming/src/index.ts
- libs/frontend/chat-streaming/src/lib/agent-tool-text.spec.ts
- libs/frontend/chat-streaming/src/lib/agent-tool-text.ts
- libs/frontend/chat-streaming/src/lib/execution-tree-retention.ts
- libs/frontend/chat-streaming/src/lib/message-finalization.retention.spec.ts
- libs/frontend/chat-streaming/src/lib/message-finalization.service.ts
- libs/frontend/chat/src/lib/services/chat-store/history-tool-result-patch.spec.ts
- libs/frontend/chat/src/lib/services/chat-store/history-tool-result-patch.ts
- libs/frontend/chat/src/lib/services/chat-store/persisted-content-filter.spec.ts
- libs/frontend/chat/src/lib/services/chat-store/persisted-content-filter.ts

The original seven-file list above covers the earlier work. This round expands the original approximate file count to address the review across three libraries and their tests. The only new source file this round is agent-tool-text.spec.ts.

### Checks

Focused Jest ran serially with each project's jest.config.ts, --runInBand --coverage=false --runTestsByPath. All 704 tests passed in 15 suites.

- chat-state passed 66 tests in tab-manager.persistence and tab-workspace-partition.service.
- chat-streaming passed 384 tests in agent-tool-text, execution-tree-retention, execution-tree-builder.service, message-finalization.retention, message-finalization.service, message-finalization.session-history, streaming-handler.inbound-peer and agent-monitor.store.
- chat passed 254 tests in persisted-content-filter, history-tool-result-patch, session-history-replayer.service, agent-monitor-tree-builder.service and chat-message-handler.service.
- npx tsc --noEmit --project <project>/tsconfig.lib.json passed for each of those three libraries.
- npx eslint passed across all 21 Phase 6 frontend files with nine warnings on existing code (three file lengths, five non-null assertions, one unused parameter).
- ptah_get_diagnostics reported 565 errors across the projects including sibling specs. The requested-file errors listed were outside edited lines (including tab-manager.persistence.spec.ts:137 and message-finalization.retention.spec.ts:125). Two new spec errors were corrected and no longer appear. The broader diagnostics remain red.

### Decisions and limits

- A retired signature uses error state, output type, length and two 32-bit hashes. A collision could skip a late history patch. Differently ordered JSON keys may cause an extra patch. Active deduplication still uses exact comparisons, and retired filters always forward the live event.
- The agent card displays toolArgs directly (chat-ui/src/lib/molecules/agent-card/agent-card-output.component.ts:117–120,158–161). Its separate serialized representation remains intact. No arbitrary nested JSON rewrite was introduced.
- For Electron heap confirmation, repeat the earlier procedure after normal history load, compaction, terminal resync, workspace reactivation and quota backoff. Check that the finalized tab cache entry is absent, retired filters have no raw results or history blocks, old tabs have no strong persistence edges, and folded head/tail strings do not retain the original via sliced-string parents. Compare exact event and segment string nodes for commands and edits. No new Electron snapshot or visual run was performed. Physical savings remain unmeasured.
- The shared worktree temporarily changed branches externally during checks. The parent was notified and the latest status shows the original feat/memory-models-byo-embeddings branch again. No Git writes by this lane.
