Verdict: REVISE

Review family: codex (implementers: gemini, claude)

Reviewed HEAD `55b5dfa365` against round 2. Paths in the table are relative to `libs/frontend/chat/src/lib/components/organisms/session-inspector/`.

| Item | Status | Evidence |
| --- | --- | --- |
| Finding 5 | **PARTIAL** | `session-task-reader.ts:738–756,1138–1145,1183–1190,1263–1280` drops a forced response whose target changed before publication. The deferred F5 test really changes the root before resolving the old RPC and before ticking Angular, asserts `superseded`, cleared busy/error, and zero immediate RPCs, then checks exactly one digest on the new root and its ready state (`session-task-reader.spec.ts:2039–2096`). The post-publication race below remains. |
| C1 | Done | `session-task-reader.spec.ts:2006–2037` starts with an empty digest slot, advances the live-event debounce while organization is pending, and asserts zero requests before the organization result and one forced digest on the expected root afterward. |
| C2 | Done | `inspector-task-section.component.ts:2103–2135,2184–2198` checks context revision after the await and in both focus callbacks. The deferred test lets the loaded handler queue heading focus before changing the revision (`inspector-task-section.component.spec.ts:1665–1707`). It covers the combined guards. |
| C3 | Done | Both F2 cases and the F4 follow-up assert the drained or next request's root and task ID (`session-task-reader.spec.ts:1781,1843,1895`). |
| V1 | Pass by inspection | The related list keeps its ID and `hidden` binding, and applies flex only while expanded. The document menu also keeps its controlled node and gains a scoped hidden rule. The closed content is excluded from display and keyboard traversal (`inspector-task-section.component.ts:859–895,1423–1452,1768–1770`). |
| V4, V6 | Pass by inspection | The narrow-grid selector wins on the left cell of the second row. The counter changes affect numeric styling, with existing accessible labels preserved (`inspector-task-section.component.ts:879,1324–1329,1437,1597–1624,1706–1711`). |
| V5 | Pass by inspection | The reset tracks tab/session revision, so a same-context Re-check retains open disclosures and held controls. A tab or session switch clears the previous selection's UI state and invalidates queued focus work (`inspector-task-section.component.ts:2078–2089,2124–2135,2189–2205`, `session-task-reader.ts:397,1117–1126`). |
| V7 | Pass by inspection | The focus-visible sibling rules restore padding and border on the existing details. The tab order and ARIA bindings are unchanged (`inspector-task-section.component.ts:1248–1299,1756–1760`). |

## New Blocking or Serious

None independent of Finding 5.

**Finding 5 remains Serious.** A same-session list update or organization push can change the root in the microtask gap after `read()` returns `published: true` and before `recheck()` resumes. At `session-task-reader.ts:731–756,767–774,1214,1249–1260`, the continuation checks the attempt and tab/session context, then accepts the historical publication flag without checking the current digest target. For example, let a forced digest publish ready on root A, then change the lead to root B before the continuation and before effects flush. The section is loading B, yet the attempt returns `loaded` and the component announces “Task folder loaded.” A settled absence on A can likewise enter the absence branch, where the component derives copy from B's loading metadata (`inspector-task-section.component.ts:1868–1873,2111–2149`).

Revalidate the forced target synchronously after awaiting the read, before processing the publication or draining work, and use the superseded handoff on mismatch. Bind the component's result announcements and deferred focus to the same target ownership through the final UI update. Add a deferred test that changes the root after the old publication and before the Re-check continuation, plus a component case for a target change before the handler consumes the result. Assert no completion announcement and a normal read on the new root.

## Non-blocking notes

- Finding 4 remains deferred under `decisions.md:7` (D-3). The latest commit does not widen the known same-tab session bounce gap.
- C2 exercises the queued callback, though the context effect also increments the interaction sequence during detection. The test would not independently catch removal of the synchronous callback guard.
- Static review only. The coordinator reported green chat-related tests, lint, typecheck, Angular template typecheck, and degradation audit. I did not rerun those checks. The previous Electron review's debug port had no listener, so V1 and V4–V7 were checked against the reference and source without a fresh Electron render. Both UI skills were available in the checkout.
