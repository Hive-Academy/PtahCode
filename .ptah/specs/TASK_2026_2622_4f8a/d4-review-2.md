B5: REVISE
B4: REVISE

B5 can ship separately after the corrections below and the B1/B2 handoff. B5 can execute a different command from the one offered. B4 still loses steer content in tabs without a queue entry. Neither issue requires combining the batches.

Static review of implementation-plan.md (“Plan”) against decisions.md:11–20,23–24 and the current worktree. All predicted runtime failures and compatibility outcomes below are **unverified at runtime**. Probe measurements are coordinator evidence, **unverified independently**. No tests, builds or probes were run.

## Disposition of the nine findings

| # | Status | Revised section and assessment |
|---|---|---|
| 1 | Resolved | B4 §§2.1, 4.1 (Plan:112–117,150) keeps one outer turn, promotes the active call before settlement, bounds older replies and finalizes once. |
| 2 | Partly resolved | B4 §§2.1–2.2, 4.1–4.2 (114–121,150–151) covers readiness, queue ownership, bounded Stop and healthy reuse. The new event precedes successful dispatch. See D. |
| 3 | Partly resolved | B4 §§1, 2.3, 4.2 (96–97,123–125,151) fixes IDs, history and root rotation. The live projection loses the content needed in another tab. See D. |
| 4 | Partly resolved | B5 §§1, 2.1–2.3, 4.1–4.2 (24–25,37–52,75–76) scopes discovery and listens while idle. Initial installation and removal still need invalidation. See E. |
| 5 | Resolved | B4 §§2.1, 4.1 and B5 §§2.1, 2.4, 4.3 (38,60,77,116–117,150) sum 12,001 + 25,866 once and complete text-only /usage without inventing a charge. Preserve the existing failure-usage path. |
| 6 | Partly resolved | B5 §§2.4, 4.3 (54–60,77) fixes the typed gates and retains one marker owner. Raw instruction refusal happens too late and a template can trigger manual compaction handling. See A and C. |
| 7 | Resolved | B4 §§1, 2.4, 4.3 (98–106,127–132,152) covers valid tiles, separate agent display, revisioned state, strict schemas and cleanup. |
| 8 | Resolved | B4 §§2.4, 4.3 (128–136,152) covers admitted start time, pending clock, live gaps, noninteractive disclosure and advisory timers. |
| 9 | Partly resolved | B5 §§2.2, 2.4, 3 and B4 §3 (44–48,56–58,62–72,138–147) honor the binding template ruling and exclude skill expansion. Safe file selection and write-set corrections remain. See B and the release boundary below. |

## Blocking defects

### A. B5 can run a template in place of an advertised command and report false compaction

Plan:37,44–48,56–58 uses seeds for an unknown snapshot in the menu but uses the lane getter at dispatch. That getter also returns [] before the first update. A cold /usage collision can select the file. An advertisement arriving during the file read or manual-mode switch can also lose to an already selected file (acp-session-runtime.ts:772–785,2038–2046,2075–2084,2444, antigravity-acp-profile.ts:429–430). This violates decisions.md:19–20.

Conversely, after an authoritative [] a project compact.md can legitimately win. chat-slash-command-router.service.ts:362–378,445–462 can coalesce it before lookup. provider-session-turn-stream.ts:378–386 passes the original spelling to antigravity-compaction.ts:51–71, which treats every successful /compact as manual even without a drop. That can suppress the template or produce a false marker and clear the prior fill. Use one resolved command kind for admission, dispatch and completion. Keep original text for display and history.

### B. B5 discovery cannot safely identify the selected file

Plan:47,56–58 relies on discoverCommands plus last-listed names. command-discovery.service.ts:258–305,488–526,530–545 can return success after partial failure. Project reads check the workspace boundary, while user scans follow file symlinks and can read their targets directly (:551–578,592–601). A workspace-only check also excludes legitimate home commands. Recursive discovery reduces paths to basenames (:615–623). Losing project/foo.md can silently select user/foo.md or another nested foo.md. Filtering the result after discovery is too late to prevent reading a linked target.

The menu accepts basenames such as review.v2 while pi-command.ts:8–13 rejects the dot. slash-command-interceptor.ts:37–39,58–64,91–102 accepts that spelling on continue and compares clear case-sensitively. A listed file can become raw model input or a case variant can evade the reserved name. Use the same validated name and precedence at both ends. The callback replacement and append rule in pi-command.ts:47–49 are suitable. Its skill lookup at :39–41 is outside the ruling.

### C. B5 asynchronous work crosses the admission boundary

Plan:54–59 places file I/O after provider-session-turn-stream.ts:240–260 checks permission, Stop and dispatch eligibility. Stop during lookup can lead to a send followed by an interrupt (:275–282). acp-provider-session-runtime.ts:281–308 starts acp.prompt without awaiting it and returns a receipt. toAcpPromptContent strips the typed flag (acp-prompt-content.ts:23–37). Throwing at acp-session-runtime.ts:2075–2084 runs inside the turn failure handler (:2155–2180), too late for the requested RPC refusal. Preflight raw slash eligibility before receipt and revalidate after preparation. Preserve pending instructions on refusal.

### D. B4 an accepted steer needs content and a real dispatch

Plan:96–97,115,120,123–125 emits steerInjected before conn.prompt and projects only an ID and boundary. A definite synchronous pre-send failure can display a message that the queue then resends (provider-session-follow-up-queue.ts:318–334). Even on success, MessageStartEvent has no text or file summary (libs/shared/src/lib/types/execution/stream.ts:97–122). The strict worker member has no such fields either (chat-profile.ts:215–241). chat-message-handler.service.ts:656–681 calls handleConsumedPrompt once before fan-out. follow-up-queue.service.ts:995–1009,1756–1779 requires a local entry and targets its originating tab. A second tab cannot reconstruct the text from that boundary. agy supplied no echo in probe-results.md:10.

## Serious defect

### E. B5 an open menu can miss the first or last change

Plan:37,41–42,52,75 subscribes after open. acp-session-runtime.ts:772–785 can receive the only list during load before provider-session-pool.ts:548–555,568–585 installs the entry. A menu already displaying seeds receives no change notification. Comparing only arrays also misses the first [] and ignoring path-only changes when storing the lane list leaves stale metadata (acp-session-runtime.ts:349–375). Removal at provider-session-pool.ts:703–709 needs to invalidate the old menu too.

## B5 write set and release boundary

Plan:3–5,62–72 is independent of B4’s events, projectors, worker schemas and renderer changes. Add **libs/backend/provider-session-contracts/src/index.ts** for the named ProviderAvailableCommand export. Its explicit list at :6–29 does not expose new types automatically. The controller path is libs/frontend/chat/src/lib/services/composer-input.controller.ts:116.

Use the already listed pool and composition files for the expansion callback. provider-session-composition.ts:776–787 selects both runtime paths. provider-session-open-request.ts:449–476 supplies policy.cwd and consumer. Inject the callback through ProviderSessionPoolDeps and attach it at provider-session-pool.ts:151–158,548–553 only for Antigravity chat, bound to that request’s cwd. This avoids editing the request factory. Keep dispatch through session.prompt because provider-live-history.ts:37–64 wraps only that method. If using guardedPrompt instead, add **provider-live-history.ts and its spec** to B5 and wrap both paths exactly once. No B4 dependency is needed for either approach.

## Binding amendments

### B5

1. Use the chat snapshot throughout. Reserve /clear case-insensitively on start and continue. While unknown, protect the displayed seeds. Once known, including [], use advertised names, then project, then user. Recheck at dispatch after asynchronous work. If precedence changed, re-resolve or decline before sending. Never expand an advertised name.
2. Add a command-only contained scan for both listing and reading. Anchor each directory to its trusted project or home root and confine files to its commands subtree. Reject escaping links, traversal and ambiguous same-scope names. Resolve validated names through discovered entries, never by joining slash input to a path. Track the listed winner by scope, root, folded name and file identity internally. Reject missing, unreadable, blank or failed known selections with the specified pathless RpcUserError. Never fall through to a different file, skill or raw prompt on those errors.
3. Share a name grammar across listing and dispatch, including dotted basenames. Preserve multiline arguments and literal dollar sequences, replace all $ARGUMENTS via callback or append once when absent. Reject empty expansion. Never recursively expand or invoke Pi skill resolution.
4. Resolve Antigravity command kind before manual reservation or coalescing. Apply those only to native compact. Pass the resolved kind through the optional receipt metadata in provider-session.types.ts:296–298. Feed finish the manual trigger only for native compact, retaining genuine automatic drop detection for other turns. Keep the original user text in history and echo.
5. Complete cancellable lookup and raw-instruction preflight before admission. Recheck the current session, Stop, closing, permission and dispatch guard after awaits. Reject before starting ACP on failure. Apply the export and pool wiring above. Include both credential paths, Stop during lookup, load-time advertisement races, template collisions, deletion with a lower-priority duplicate, escaping links and literal arguments in B5 specs.
6. Always store the full ACP list for lanes. Compare only the pathless chat snapshot for notification, including unknown → []. Subscribe then invalidate from the installed snapshot, invalidate on removal/replacement and ignore stale callbacks. Verify with a menu already open before load.

### B4

1. Promote the sequence atomically, invoke conn.prompt and publish the accepted boundary before asynchronous replies are processed. Restore the previous sequence without a bubble on definite pre-send failure. Never requeue an indeterminate send.
2. Add **libs/shared/src/lib/types/execution/stream.ts** to B4 §3. Carry optional steer text and a display-only attachment summary on message_start and validate them in chat-profile.ts. Deduplicate per bound tab and clientMessageId, preferring local attachments. In B1 history still run projector.project for segment rotation and replace only the boundary with full rows (provider-live-history.ts:93–109). Verify a second tab with no queue entry receives actual content.
3. Count a final AcpTurnFailure.usage once when available (acp-session-runtime.ts:2155–2179). Preserve terminal-only delivery on failure or interruption. Keep new steering, timers and display behavior scoped to Antigravity chat.
