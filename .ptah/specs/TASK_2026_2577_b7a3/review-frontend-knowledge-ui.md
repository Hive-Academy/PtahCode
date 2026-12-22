# Independent review — frontend knowledge UI

## Verdict
7 blocking defects

## Blocking defects

### 1. A settled turn with no duration keeps an open knowledge window  — libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts:988
`knowledgeFor` passes `turn.settledEndTs` straight into `forTurn`. `forTurn` treats `to === null` as open-ended (`knowledge-injection.store.ts:110-112`). `settledEndTs` is also `null` when the turn has already finished but no assistant message has both a timestamp and a duration (`turn-facts.utils.ts:145-152`, `turn-facts.utils.ts:66-70`). History rebuilds leave `duration` unset unless the complete event carried `tokenUsage` (`libs/frontend/chat-streaming/src/lib/history-message-builder.service.ts:226-232`). The transcript already knows which turns are live (`chat-transcript.component.ts:841-842`) and does not use that signal here.

A later injection therefore matches the earlier duration-less turn **and** the turn it arrived in, because every such earlier turn stays open-ended. U9 limit 5 then shows the wrong turn’s “Knowledge used” strip, or the same passages on two turns.

Reproduce: load or finish a turn whose assistant messages have no `duration`, then send a later question that injects knowledge. The earlier turn’s last bubble still satisfies `injectedAt >= startTs` with `to === null`.

A store test that builds two turns, leaves the first with `settledEndTs === null` after it is no longer live, and injects during the second turn would catch this. Minimal fix: pass `null` as `to` only while that turn is live; otherwise close the window at the settled end, or at the next turn’s start when duration is missing. Keep `from === null` as “no strip”.

### 2. Inclusive turn bounds can put one injection on two turns, and a gap puts it on none  — libs/frontend/chat/src/lib/services/knowledge-injection.store.ts:110
`forTurn` keeps a record when `injectedAt >= from && (to === null || injectedAt <= to)`. The store spec pins both boundaries as included (`knowledge-injection.store.spec.ts:134-138`). If turn N’s `settledEndTs` equals turn N+1’s `startTs`, an injection at that millisecond matches both turns. Each turn’s last bubble renders its own strip (`message-bubble.component.html:176-180`), so the same passages appear twice.

The opposite gap is also real. After a turn settles, an injection that arrives before the next user message’s timestamp matches neither window. The store comment claims a gap injection is shown on the turn that was open (`knowledge-injection.store.ts:39-41`); a settled turn’s closed window does not do that.

Reproduce: call `forTurn('s1', 1000, 2000)` and `forTurn('s1', 2000, 3000)` after an injection at `2000`. Both return it. An injection at `2500` with those same windows and no live turn returns neither.

Minimal fix: use a half-open window (`>= from` and `< to`) and, for a settled turn, extend `to` to the next turn’s start so the gap belongs to the turn that just ended. Do not leave a live turn’s window open after it is no longer live (defect 1).

### 3. Closed tabs are never forgotten, and session eviction can drop the open chat  — libs/frontend/chat/src/lib/services/knowledge-injection.store.ts:81
`forgetSession` is documented as the closed-tab cleanup (`knowledge-injection.store.ts:116`) and is covered only by the store spec. No production caller exists. `MAX_SESSIONS = 32` bounds the map, so this is not an unbounded leak, but closed sessions keep their slots.

Eviction deletes `next.keys().next().value`, the first inserted key (`knowledge-injection.store.ts:81-83`). Updating an existing session with `Map.set` does not move that key, so the order is first-seen, not last-used. After 32 other sessions have received an injection, the session that received knowledge first is deleted even if its tab is still open. `knowledgeFor` then returns nothing and the U9 strip disappears for the chat the user is looking at.

Reproduce: inject into `s0`, inject into `s1`…`s32`, then read `forSession('s0')`. The spec only checks that `s0` is gone after 40 fresh session ids (`knowledge-injection.store.spec.ts:162-169`); it never re-injects into the first session and never checks a still-open tab.

Minimal fix: call `forgetSession` when a chat tab closes, and on each injection delete-and-reinsert that session so the 32-session cap drops the least recently used session.

### 4. Changing the decision state can hide a base that is still on  — libs/frontend/memory-curator-ui/src/lib/services/knowledge-state.service.ts:519
`setDecisionBranch` sends `enabled: this._bindingEnabled() && this._boundBaseId() === baseId`. The selector always offers the decision control, and the base `<select>` can move `chosenBaseId` away from the base that is on (`knowledge-base-selector.component.ts:263-276`). If base A is on and the user selects B, then changes the decision, the call is `setBinding({ baseId: B, enabled: false, decisionBranch })`. The host updates only B’s row (`knowledge.store.ts:755-770`). `applyBinding` then sets `bindingEnabled` false and `boundBaseId` null (`knowledge-state.service.ts:544-547`). The Setup Hub shows A as off while retrieval still uses A.

The same method is also how a decision is saved while no base is on. `knowledge:getBinding` reads only `enabledBinding` (`knowledge-rpc.handlers.ts:297-302`), so the next `refreshBinding` — including Setup Hub init (`knowledge-base-selector.component.ts:254-256`) — writes `decisionBranch: null` back into the UI (`knowledge-state.service.ts:475`). The wire type says `decisionBranch` is the state the user set for the project (`rpc-knowledge.types.ts:294-303`). The selector then shows “Not set” after a successful save.

Reproduce: turn A on, select B, change “How far are your technical decisions?”, and read the on-state. Or set a decision while the base is off, leave the page, and come back.

Minimal fix: record the decision without sending `enabled: false` for a different base, and make `getBinding` return the project’s stored branch even when no base is enabled. `refreshBinding` must not treat a missing enabled row as “not set”.

### 5. A late `listSources` response can replace the newly selected base’s sources  — libs/frontend/memory-curator-ui/src/lib/services/knowledge-state.service.ts:292
`refreshSources` captures `baseId`, awaits `listSources`, then writes `_sources` with no check that `_selectedBaseId` is still that base. `selectBase` starts a new refresh immediately (`knowledge-state.service.ts:272-276`). If the first response arrives last, the pane lists the previous base’s sources under the new selection. Prepare, Review, and Delete then act on those source ids.

Reproduce: delay `listSources('b1')`, select `b2`, let `b2` resolve, then let `b1` resolve. The list shows `b1`’s sources while `selectedBaseId` is `b2`. The state spec never overlaps two refreshes.

Minimal fix: ignore the result when `_selectedBaseId()` is no longer the `baseId` that was requested. Apply the same generation check to `openReview` and `refreshBases`.

### 6. The progress bar is never cleared after store, or after a run that ends without a review tick  — libs/frontend/memory-curator-ui/src/lib/services/knowledge-state.service.ts:442
`_progress` is cleared on the review tick, on cancel, and on base change (`knowledge-state.service.ts:205-217`, `275`, `354`). `commitSource` does not clear it. Commit runs the embed stage, which publishes `knowledge:progress` ticks (`knowledge-pipeline.ts:505-513`). The pane shows the bar whenever `progressLabel()` is non-null (`knowledge-library-pane.component.ts:199-211`). After a successful store, the last “Building the local index” tick stays on screen.

A prepare that ends in `ready` or `error` without a `review` tick has the same stuck bar: `handleMessage` stores every tick for the selected base and clears only for `stage === 'review'` (`knowledge-state.service.ts:202-207`). `clearProgress` exists and nothing in the pane or `commitSource` calls it.

Reproduce: feed an `embed` tick, complete `commitSource`, and read `progress()`. The commit spec checks the receipt and the closed review (`knowledge-state.service.spec.ts:423-452`) and never asserts that progress is null.

Minimal fix: clear progress when commit finishes, when the source leaves `running`, and when a tick’s source is no longer running.

### 7. Prepare never stops for review, so the library pane’s Review step cannot appear  — libs/frontend/memory-curator-ui/src/lib/components/knowledge-library-pane.component.ts:278
The pane offers Review only when `source.syncState === 'review'`, and the state service opens review only on a `review` progress tick (`knowledge-state.service.ts:205-213`). On this branch the pipeline sets `running`, then `ready` or `error` (`knowledge-pipeline.ts:149`, `209`, `213`). The only `review` state write is the cancel path (`knowledge-rpc.handlers.ts:376`). `prepare()` continues through chunk, classify, and embed (`knowledge-pipeline.ts:189-209`) instead of stopping at the review boundary the pipeline comment describes (`knowledge-pipeline.ts:6`).

After Prepare, the source becomes Stored. The user never gets the keep/exclude list before the first embed. `commitSource` then restarts the same pipeline (`knowledge-rpc.handlers.ts:260-263`). The pane tests stub `syncState: 'review'` (`knowledge-library-pane.component.spec.ts:333-347`) and never run against the host state machine.

This is the version 1 journey the pane is for: review and exclude, then store. Minimal fix: stop prepare at review, publish the `review` tick, and set `syncState` to `review` until the user stores. The pane can stay as it is once the host actually enters that state.

## Non-blocking findings

### 1. Kept count includes rejected documents  — libs/frontend/memory-curator-ui/src/lib/services/knowledge-state.service.ts:181
`keptCount` counts every document whose decision is not `exclude`, including `qualityStatus: 'rejected'`. The host keeps a rejected document only when the user explicitly chose `keep` (`knowledge-pipeline.ts:227-232`). The Store button can say more documents than the commit will embed. Count the same rule the host uses.

### 2. Setup Hub copy overclaims what turning a base on does  — libs/frontend/onboarding/src/lib/home/knowledge-base-selector.component.ts:99
The section description says Ptah answers from the user’s documents “instead of from general knowledge.” The strip correctly avoids a refusal claim. This sentence still tells the user the model will not use general knowledge. Say that matching passages are added to the prompt.

### 3. Optimistic review rollback can undo a later successful verdict  — libs/frontend/memory-curator-ui/src/lib/services/knowledge-state.service.ts:423
`setDecision` snapshots the whole list, then restores that snapshot if its own RPC fails. A second click on another document that succeeds in between is wiped by the first failure. Roll back only the document that failed, or ignore a stale failure.

### 4. Home spec never checks that the selector is mounted  — libs/frontend/onboarding/src/lib/home/onboarding-home.component.ts:283
The selector suite stubs `KnowledgeStateService` and proves the disclosure gate. `onboarding-home.component.spec.ts` does not look for `ptah-knowledge-base-selector`. A template drop would leave that suite green.

### 5. Disclosure checkbox is not described by the U8 sentence  — libs/frontend/onboarding/src/lib/home/knowledge-base-selector.component.ts:154
The sentence and the checkbox are separate nodes. The checkbox label is the short acknowledgement, which is enough to turn the base on. Pointing `aria-describedby` at the disclosure paragraph would make the longer U8 sentence available to the same control. The strip’s `aria-expanded`, `aria-controls`, and panel id are present and tested (`knowledge-used-strip.component.ts:52-74`).

## What I checked and found correct

- U8: `KNOWLEDGE_DISCLOSURE_SENTENCE` is rendered before enable, the turn-on button stays disabled until the checkbox is ticked, and `setBinding` sends `disclosureAcknowledged: true` (`knowledge-base-selector.component.ts:154-175`, `279-282`; `knowledge-state.service.ts:494-498`).
- U11: with no workspace the selector shows the open-a-folder message and hides the on/off control (`knowledge-base-selector.component.ts:108-112`; `knowledge-state.service.ts:149-151`).
- U9 limit 5: the strip is on the last bubble of the turn, lists heading, excerpt, and source, and the chat handlers are registered in `app.config.ts:333-337` and `450-454`.
- D31: a passage with two or more vendors is shown and labelled `compares X and Y` (`knowledge-used-strip.component.ts:83-86`, `161-165`).
- The strip copy does not claim that Ptah can refuse to answer (`knowledge-used-strip.component.ts:134-141`; spec `248-257`).
- `from === null` returns no injections (`knowledge-injection.store.ts:109`). A live turn with a known start and `settledEndTs === null` correctly keeps an open window until defect 1’s duration-less settled case.
- Per-session injection cap of 100 drops the oldest records (`knowledge-injection.store.ts:77-78`).
- The fourteen `knowledge:*` RPC methods, payloads, and timeouts match the shared registry (`knowledge-rpc.service.ts:67-218`; `rpc-knowledge.types.ts:441-497`).
- Injected passages are read as `KnowledgeInjectedPassageWire`, including `vendors` and `citation` (`rpc-knowledge.types.ts:529-544`).
- Library pane states that preparation stays on the machine; turning a base on stays in the Setup Hub.
- Memory tab mounts the library pane on the Knowledge library chip (`memory-curator-tab.component.ts:191-192`).
- Skills loaded: `angular-frontend-patterns`, `ui-ux-designer`, and the three review commands. None of those skill files were missing.

## Checks I ran

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/knowledge-injection.store.spec.ts libs/frontend/chat/src/lib/components/molecules/turn/knowledge-used-strip.component.spec.ts` — 2 suites, 30 tests, passed.
- `npx jest --config libs/frontend/memory-curator-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/memory-curator-ui/src/lib/services/knowledge-rpc.service.spec.ts libs/frontend/memory-curator-ui/src/lib/services/knowledge-state.service.spec.ts libs/frontend/memory-curator-ui/src/lib/components/knowledge-library-pane.component.spec.ts libs/frontend/memory-curator-ui/src/lib/components/knowledge-review-list.component.spec.ts` — 4 suites, 118 tests, passed.
- `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/home/knowledge-base-selector.component.spec.ts` — 1 suite, 13 tests, passed.

Those suites do not cover the blocking defects above.
