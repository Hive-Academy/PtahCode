# State audit: remote browser client continuity

Scope: renderer `apps/ptah-extension-webview` and `libs/frontend/*` when `ptahConfig.isRemoteClient = true`.
The bridge sets `isElectron: true` and `panelId: 'ptah.panel.remote'` (`apps/ptah-electron/src/assets/remote-access/bridge.js:599-609`).
So every Electron code path also runs in the remote browser. All `localStorage` below is the remote browser origin.

Terms:
- "Bridge state" = `VSCodeService.setState` -> `bridge.js:215-231` -> `localStorage['ptah.remote.webviewState.v1']`.
- "Reconnect" = socket drop, page stays alive, renderer gets `remote:reconnected`.
- "Host restart" = desktop app restarts, page stays open and reconnects. If the user also reloads, use the Reload column.

## State table

| State | Lives today | Read/write file:line | Short reconnect | Reload | Browser reopen | Host restart | Should live | Privacy |
|---|---|---|---|---|---|---|---|---|
| Open tabs, active tab, tab order | Direct `localStorage`, key `ptah.tabs.ws.<encodedPath>.ptah.panel.remote` (legacy `ptah.tabs.ptah.panel.remote`) | write `libs/frontend/chat-state/src/lib/tab-manager.service.ts:3512`; read `:3547`, `tab-workspace-partition.service.ts:639`; key `tab-workspace-partition.service.ts:626` | Yes | Yes | Yes | Yes (tabs). The live SDK session is gone. | Device. Optional: follow the user. | Holds full `messages` (chat text, tool inputs, file paths). The key name holds the encoded workspace path. |
| Messages in a tab | Same tab blob, plus host `session:load` | `tab-persistence.ts:122-143` (drops only `streamingState` and other live fields) | Yes. Resync can rebuild it. | Yes (stale copy). Refreshed by `session:load` when the tab is resynced or opened. | Yes (stale) | Yes, from the host transcript | Host (source of truth). The local copy is a cache. | Chat content at rest in the browser |
| Active route/view (chat, settings, thoth, ...) | Bridge state key `ptahRoute` | write `libs/frontend/core/src/lib/routing/surface-route-persistence.ts:107`; read `apps/ptah-extension-webview/src/app/initial-navigation.ts:106,207` | Yes (in memory) | Yes. Inferred: the host `initialView` defaults to `'chat'` (`bridge.js:612-615`) and is equal to the saved seed, so the saved route wins. | Yes (inferred, same reason) | Yes (inferred) | Device | Route text. `/chat/<tabId>` has only an ID. |
| Layout: sidebar, editor panel, git rail, apps split | Bridge state key `electron-layout` | write `libs/frontend/core/src/lib/services/electron-layout.service.ts:1342`; read `:1355` | Yes | Yes | Yes | Yes | Device | None |
| Inspector dock width, limit view | `localStorage` `ptah.inspector-dock-width.v1`, `ptah.inspector-limit-view.v1` | `libs/frontend/chat/src/lib/services/session-inspector/inspector-dock-width.store.ts:67,86`; `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.ts:37,46` | Yes | Yes | Yes | Yes | Device | None |
| Canvas tile layout | `localStorage`, key per workspace | `libs/frontend/canvas/src/lib/canvas-layout-persistence.service.ts:233,385` | Yes | Yes | Yes | Yes | Device | Workspace path in key (inferred) |
| Theme, accent, scene, motion, glass | Bridge state (`theme-v2`, `ptah-accent`, `ptah-scene`, `ptah-motion-style`, `ptah-glass-effects`), plus a direct `localStorage` hint (`ptah-theme-v2`, ...) | `libs/frontend/core/src/lib/services/theme.service.ts:310-311,398-399,412-413,435-444,491,571` | Yes | Yes | Yes | Yes | Device. Does not follow the desktop theme. | None |
| Composer draft text and attachments, per tab | Angular signal `ComposerDraftStore.drafts` (a Map keyed by tab ID) | `libs/frontend/chat/src/lib/services/composer-draft.store.ts:24,39`; save/restore `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts:1703-1758` | Yes | **No** | **No** | Yes, if the page is not reloaded. Remote image uploads (`uploadId`) can point to a host upload that is gone (unconfirmed). | Device, in session storage or `localStorage` | Draft text, file paths, image data URLs |
| Queued follow-up (sent during streaming) | Host queue (`chat:queued-list`) and tab `queuedContent` (persisted) | `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:1105-1129` | Yes. Re-pulled. | Partial. Tab field restored. Host list is re-pulled only on reconnect (unconfirmed for reload). | Partial | Host queue is in memory (unconfirmed) | Host | Prompt text |
| Manual wrap-up notice flag | `sessionStorage` `manualWrapUpKey(sessionId)` | `follow-up-queue.service.ts:72-81` | Yes | Yes (same browser tab) | No | Yes | Device | Session ID only |
| Undelivered prompt IDs | `localStorage` `ptah.undeliveredPrompts.v1` | `libs/frontend/chat/src/lib/services/prompt-delivery.store.ts:52,68-69` | Yes | Yes | Yes | Yes | Device | IDs only |
| Scroll position in the message list | Component field `savedScrollTop` | `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts:442,1565,1613-1632` | Yes, unless a resync rebuilds the list (unconfirmed) | No. Goes to the bottom (inferred). | No | Same as reconnect | Device, per tab | None |
| Expanded/collapsed tool cards, diffs, chips | Component signals, for example `expanded = signal(false)` | `libs/frontend/chat-ui/src/lib/molecules/tool-execution/code-output.component.ts:257`; `file-change-diff.component.ts:62`; `turn-recap/turn-summary-chip.component.ts:200` | Yes, unless the resync re-creates the components (unconfirmed) | No | No | Same as reconnect | Device, low value | None |
| Session list query, filter, search text | Memory in `SessionLoaderService` (`setListQuery`) | `libs/frontend/chat/src/lib/services/chat.store.ts:238-240` | Yes. The list is re-pulled with `session:list`. | No (unconfirmed. No storage write found.) | No | Same | Device | Search text |
| Model selection | Host config RPC | `libs/frontend/core/src/lib/services/model-state.service.ts:225` (`config:model-switch`), `:296` (`config:models-list`); per-tab override `overrideModel` in the tab blob | Yes. Not re-pulled on reconnect. | Yes, loaded from the host | Yes | Yes | User (host) | None |
| Effort | Host config RPC | `libs/frontend/core/src/lib/services/effort-state.service.ts:55,96` | Yes. Not re-pulled. | Yes | Yes | Yes | User (host) | None |
| Permission level / autopilot | Host config RPC | `libs/frontend/core/src/lib/services/autopilot-state.service.ts:186,305,365` | Yes. Not re-pulled. | Yes | Yes | Yes | User (host) | None |
| Open AskUserQuestion card | Push `ask-user-question:request`, then memory. Host holds the parked request. | push `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts:235-236`; re-pull `:1402-1432` (`chat:pending-questions`) | Yes. Re-pulled. | **No caller found** | **No** | No. The host request dies. | Host | Question text |
| Open tool-permission card (main chat) | Push `permission:request`, then memory | `chat-message-handler.service.ts:220-221` | **No list RPC.** A request that came while the client was away is lost. A card already shown stays. | **No** | **No** | No | Host | Tool input (commands, file paths) |
| Lane (CLI agent) permission card | Push `agent-monitor:permission-request`; list `agent:pendingPermissions` | `libs/frontend/chat/src/lib/services/agent-monitor-message-handler.service.ts:198`; `libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts:2043,2049-2063,2941`; `libs/frontend/chat/src/lib/services/agent-permission-responder.ts:111` | Partial. Re-pulled on agent spawn/reparent and lane reconcile, not on `remote:reconnected` (unconfirmed). | Partial (unconfirmed) | Partial | No | Host | Tool input |
| Streamed reply in progress | Tab `streamingState` (memory only). Host stream coordinator. | dropped at `tab-persistence.ts:134`; catch-up `stream-viewport-controller.service.ts:79-116`, `chat.store.ts:250-270` | Yes. Snapshot or `session:load` replay. | Partial. Turn phase comes from `session:status`. Partial text comes only when the tab is resynced or re-opened (unconfirmed). | Partial | No live stream. Transcript up to the restart. | Host | Chat content |
| Attention / unread markers | Host snapshot `attention:getSnapshot` plus `attention:changed` pushes | `libs/frontend/chat/src/lib/services/chat-attention-host-message-handler.service.ts:101-106,145-165,175-229` | Yes. Re-pulled. | Yes, if pulled at boot (unconfirmed) | Same as reload | Host registry is in memory (unconfirmed) | Host | Notice titles |
| Boot readiness | `boot:getReadiness` | `libs/frontend/core/src/lib/services/boot-status.service.ts:236-242,277` | Re-pulled only while booting or unsettled | Yes | Yes | Yes | Host | None |
| Toasts, status messages | Memory (`AppStateManager.setStatusMessage`) | `chat-attention-host-message-handler.service.ts:94` (one example) | Yes | No | No | Same | Transient | Message text |
| Git review "viewed" files, recent branches | Bridge state `gitReview.viewed.v1`, `gitBranches.recentBranchesByWorkspace` | `libs/frontend/git-ui/src/lib/services/git-review.service.ts:95,199`; `git-branches.service.ts:786`. Read site unconfirmed. | Yes | Yes | Yes | Yes | Device or user | File paths, branch names |
| Workflow session index | `localStorage` `ptah.workflow-sessions.v1` | `libs/frontend/chat-state/src/lib/workflow-session-index.service.ts:115,140` | Yes | Yes | Yes | Yes | Device | Session IDs |
| Device token | `localStorage` `ptah.remote.deviceToken.v1` | `bridge.js:170-183` | Yes | Yes | Yes | Yes, unless revoked | Device | **Secret.** `setState` refuses a state that contains it (`bridge.js:223-225`). |

## 1. What `REMOTE_RECONNECTED` re-pulls

Handler: `chat-message-handler.service.ts:337-338` -> `handleRemoteReconnected` (`:1228-1386`).

It calls:
1. `session:list`, through `chatStore.loadSessions()` (`:1273`) -> `session-loader.service.ts:819`.
2. `chat:agent-sessions`, through `adoptLiveChildren` (`:1282`) -> `agent-session-adoption.service.ts:360-363`.
3. `chat:queued-list` for each bound tab (`:1284-1288`) -> `follow-up-queue.service.ts:1110`.
4. `chat:pending-questions` for each unique session (`:1289`, `:1416`).
5. `session:status` for each bound tab, through `SessionLivenessReconcilerService.reconcileRestoredTabs` (`:1297`) -> `session-liveness-reconciler.service.ts:128`. It applies `turnState` as an unordered event.
6. `chat:setStreamViewport` with `protocolVersion: 2` and `resyncTabIds` (`:1343-1346`) -> `stream-viewport-controller.service.ts:92`. If the host accepts v2, the host pushes `chat:streamSnapshot`, which goes to `handleStreamSnapshot` (`chat-message-handler.service.ts:768-799`).
7. If v2 is refused: `session:load` for each tab that needs a resync (`:1365`) -> `chat.store.ts:259` -> `session-loader.service.ts:1298` (`reason: 'resync'`).

Other handlers:
- `chat-attention-host-message-handler.service.ts:101-106`: `attention:getSnapshot` (`:147`), with back-off retry up to 5 tries (`:186-201`).
- `boot-status.service.ts:236-242`: `boot:getReadiness` (`:277`), only while booting or with unsettled steps.

It does NOT re-pull:
- Pending tool-permission requests of the main chat. There is no list RPC.
- Lane permission requests (`agent:pendingPermissions`). They are pulled only on agent spawn/reparent (`agent-monitor.store.ts:2043,2941`).
- Model, effort and autopilot config (`config:*-get`).
- Hidden tabs that were not in flight. `tabsToResync` keeps only visible tabs (`:1323-1336`). Others stay marked in `pendingReconnectResyncTabs`.
- Session stats, MCP status, git stats, settings pages, notification state (no call found).
- Any push the client missed that has no snapshot: for example `permission:auto-resolved`, `session:turnEnded` payloads, toasts.

## 2. URL use and deep links

- The router uses `MemoryPlatformLocation` (`apps/ptah-extension-webview/src/app/app.config.ts:224`) and `withDisabledInitialNavigation()` (`:230-236`). The router never reads or writes `window.location` or `history`. The browser address bar does not change.
- Routes: `apps/ptah-extension-webview/src/app/app.routes.ts:84-200`. Chat is `chat` with optional `:tabId` (`:93-104`). The segment is a **tab ID**, not a session ID. `TabManagerService` owns it, and `ChatTabRouteSync` keeps it in step (comment `:90-92`).
- The logical route persists in bridge state `ptahRoute` (`surface-route-persistence.ts:107`). Boot reads it in `initial-navigation.ts:100-111`.
- Boot precedence (`initial-navigation.ts:49-51`): DevTools override, then a host `initialView` that differs from the saved seed, then the saved route, then the host value. The bridge sets `initialView` from the host config, default `'chat'` (`bridge.js:612-615`). Source of the host config value: unconfirmed.
- Answer: a deep link `/chat/<sessionId>` in the browser URL does **not** work today. The URL is not read, and the route takes a tab ID. To support it, the bridge must read `location` (path, query or hash) and give it as `initialView`, or a new resolver must map a session ID to a tab (for example open or create a tab with `chatStore.switchSession`).

## 3. `VSCodeService.getState` / `setState` callers

Implementation: `libs/frontend/core/src/lib/services/vscode.service.ts:289-356`. In remote mode (`isElectron`), `electronState()` (`:305-325`) caches one object per `workspaceRoot`. `setState` merges one key into the whole object (`:348`) and calls `window.vscode.setState(newState)` (`:349`). The bridge then does `JSON.stringify` and a synchronous `localStorage.setItem` of the whole object (`bridge.js:215-231`).

| Caller | Key | Write | Read |
|---|---|---|---|
| `SurfaceRoutePersistence` | `ptahRoute` | `surface-route-persistence.ts:107`, on every `NavigationEnd` | `initial-navigation.ts:207` |
| `ElectronLayoutService` | `electron-layout` (widths, visibility) | `electron-layout.service.ts:1342`, about 14 call sites | `:1355` |
| `ThemeService` | `theme-v2`, `ptah-accent`, `ptah-scene`, `ptah-motion-style`, `ptah-glass-effects` | `theme.service.ts:310,398,412,435,443,571` | inside `theme.service.ts` (lines not listed) |
| `GitBranchesService` | `gitBranches.recentBranchesByWorkspace` | `git-branches.service.ts:786` | unconfirmed |
| `GitReviewService` | `gitReview.viewed.v1` | `git-review.service.ts:95,199` | unconfirmed |

No caller in `apps/ptah-extension-webview` outside specs (`webview-routing.spec.ts:492` only).

- Debounce: none in `VSCodeService` or in the bridge. Each call rewrites the full object. Callers do not debounce. Layout writes happen on drag commit, not on each move (method names `commit*Width`).
- Size bound: none. A quota error is caught and dropped without a message (`bridge.js:226-230`). `ptahRoute` has a URL length cap in the shared parser (`surface-route-persistence.ts:84-87`).
- Important: most large state does **not** use `setState`. Tabs, canvas layout, inspector width and others call `localStorage` directly (see table). These writes bypass the bridge token check at `bridge.js:223-225`. The tab writer has a "skip unchanged" check and a quota back-off (`tab-manager.service.ts:3497-3537`), but no size cap.

## 4. Draft persistence

- `ComposerDraftStore` exists: `libs/frontend/chat/src/lib/services/composer-draft.store.ts:22-54`. It is a root `signal<Map<tabId, {text, files, images}>>`. It has no storage. It clears on tab close (`:29-31`).
- `ChatInputComponent` saves on each change and on tab switch, and restores on tab switch (`chat-input.component.ts:1646-1664,1703-1758`). It saves on destroy (`:1401`).
- Other users: `chat-voice-registry.service.ts:67`, `child-tab-close-blocker.service.ts:11-20`, `message-dispatch.service.ts:285` (returns a failed prompt to the composer), `composer-restore.service.ts:21,50`.
- `TabState.isDirty` (`chat-types.ts:682-683`) persists, but the text does not. After a reload a tab can show as dirty with an empty composer (inferred).
- Separate draft stores: `ReviewCommentDraftStore` (`libs/frontend/git-ui/src/lib/services/review-comment-draft.store.ts:96`), storage unconfirmed. Lane composer `LaneDeliveryController.draftText` (`lane-delivery.controller.ts:205`), memory.
- Result: drafts survive a reconnect. They are lost on reload and on browser reopen.

## 5. Permissions, questions and active streams

Push types (`libs/shared/src/lib/types/messages/message-constants.ts`):
- `permission:request` (`:71`) -> `handlePermissionRequest` (`chat-message-handler.service.ts:220-221`).
- `permission:prompt-cancelled` (`:294`), `permission:auto-resolved`, `permission:session-cleanup` (handled list `chat-message-handler.service.ts:181-183`).
- `ask-user-question:request` (`:287`) -> `handleAskUserQuestion` (`:235-236`). `ask-user-question:auto-resolved` (`:291`).
- `agent-monitor:permission-request` (`:320`) -> `agent-monitor-message-handler.service.ts:198`.

List RPCs:
- Questions: `chat:pending-questions` with `{ sessionId }`. Backend `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts:436-450` -> `SdkPermissionHandler.listPendingQuestions` (`libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1851-1853`). The backend comment says it is for "reload recovery". But the only renderer caller is the reconnect handler (`chat-message-handler.service.ts:1416`). No boot or reload caller was found.
- Lane permissions: `agent:pendingPermissions` (`agent-rpc.handlers.ts:1435-1460`). It returns only CLI-lane requests (`getPendingCliAgentPermissions`) for running lanes.
- Main chat tool permissions: **no list RPC exists.** A grep of `libs/backend/rpc-handlers` for pending-permission listing finds only the lane method. The SDK handler keeps `pendingRequests` in memory (`sdk-permission-handler.ts:1866`). The attention snapshot (`attention:getSnapshot`) can show a "needs you" row (inferred from `resolveHostAttention`, `:1865`). It does not rebuild the card.

Active streaming turn:
- There is no RPC that returns the partial message directly. Catch-up has two paths:
  1. `chat:setStreamViewport` with `resyncTabIds` (`stream-viewport-controller.service.ts:54-72,79-116`). The host answers by pushing `chat:streamSnapshot` with `resyncRequired`, `liveSeed` and `liveSeedBlocks` (`chat-message-handler.service.ts:768-799`).
  2. `session:load` replay (`chat.store.ts:250-270`, `session-loader.service.ts:1298`), with an optional `liveSeed`.
- `session:status` (`session-liveness-reconciler.service.ts:128`) returns `isActive` and `turnState` (phase, background tasks) only. It is not content.
- After a reload: tabs come back with `streamingState: null` (`tab-persistence.ts:134`). The liveness probe sets the phase. The partial text appears only if something requests a resync or opens the session with `session:load`. The startup viewport declaration (`stream-viewport-controller.service.ts:35,135-160`) sends no `resyncTabIds` (unconfirmed for every boot path).

## Gaps that lose user state (ranked by user impact)

1. **Tool-permission card lost while away or on reload.** No list RPC for main-chat permission requests. A `permission:request` push during an outage is dropped. A reload drops a shown card. The turn stays blocked until the host timeout. Fix: add a `chat:pending-permissions` RPC (like `chat:pending-questions`) and call it on reconnect and on boot.
2. **AskUserQuestion card lost on reload and browser reopen.** The RPC exists but only the reconnect handler calls it (`chat-message-handler.service.ts:1416`). Fix: call `reconcilePendingQuestions` at boot after tabs restore.
3. **Composer draft and attachments lost on reload and browser reopen.** Memory only (`composer-draft.store.ts:24`). Mobile browsers reload background tabs often, so this gap is common on phones. Fix: persist text per tab to `localStorage` or bridge state with a debounce and a size cap. Do not persist image data URLs.
4. **In-progress reply after reload shows no partial text until resync.** The boot does not request a stream snapshot (unconfirmed). Fix: send `resyncTabIds` for restored in-flight tabs in the first viewport declaration.
5. **Lane permission requests not re-pulled on reconnect.** `agent:pendingPermissions` runs on spawn/reparent only. Fix: call it from `handleRemoteReconnected`.
6. **Hidden tabs not resynced on reconnect.** Only visible tabs resync (`chat-message-handler.service.ts:1323-1336`). Hidden tabs stay stale until the user opens them. The code keeps the mark, so this is probably by design. Confirm that tab activation consumes `pendingReconnectResyncTabs` (unconfirmed).
7. **Config changes made on the desktop while away are not re-pulled.** Model, effort and autopilot are not read again on reconnect (whether a push covers them is unconfirmed). The composer can show a stale permission level. This has a safety impact.
8. **Chat transcripts at rest in the remote browser.** The tab blob holds full messages in `localStorage` with no expiry. Unpair or revoke deletes only the token (`bridge.js:177-183`). On a shared or lost device, the transcript stays. Fix: clear `ptah.tabs.*`, `ptah.remote.webviewState.v1` and other `ptah.*` keys on revoke and unpair, or keep only tab metadata and reload messages with `session:load`.
9. **Scroll position and expanded cards lost on reload.** Component fields only. Low to medium impact on long sessions.
10. **Session list search and filter, toasts lost on reload.** Memory only. Low impact.
11. **No deep link.** The router ignores the browser URL. A user cannot bookmark or share a session link, and browser back/forward does nothing. Medium impact for a remote client.
12. **No device-to-user sync.** Open tabs, layout and theme are per device browser. A phone does not see the desktop tab set. This is a product decision, not a defect.

## Decisions

- Decision: count the Electron code paths as active in remote mode. Evidence: `bridge.js:599` sets `isElectron: true`. Reversible: yes.
- Decision: mark the saved-route restore on reload as inferred. Evidence: seed and host `initialView` are both `'chat'` by default. I did not read `resolveBootNavigation` in full. Reversible: yes.
