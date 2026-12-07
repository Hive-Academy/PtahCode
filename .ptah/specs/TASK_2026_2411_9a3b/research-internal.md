# research-internal.md - TASK_2026_2411_9a3b

Scope: how the file-based task system works today and where a `TaskSource` seam fits. Read-only; worktree `C:\projects\PtahCode\.claude-worktrees\task-sources-research`.
Labels: **[V]** verified by reading the cited code; **[I]** inferred, not run. Paths are relative to the worktree. Line numbers come from `ptah_read_symbol` or `Read` output.

Not covered (budget): `task-doctor.service.ts` internals, `close-curate.step.ts` / `harvest.step.ts` inputs, `registry-generator` body, `task-folder.store.ts`, the VS Code host wiring, whether `IFileSystemProvider.writeFile` is atomic.

---

## 1. Data model and contract

- **Carrier**: `.ptah/specs/<TASK_ID>/task.md`. YAML frontmatter plus a body. `CARRIER_FILE='task.md'` (`libs/shared/src/lib/types/task-spec.contract.ts:39`), `SPEC_ROOT_SEGMENTS=['.ptah','specs']` (:33), `CONTEXT_FILE='context.md'` (:58). [V]
- **Frontmatter fields** (`libs/backend/task-specs/src/lib/task-frontmatter.ts:34-69`) [V]. All are `nullish` except `status` and `title`:
  - `id`, `status`, `type`, `title`, `description`, `assignee`, `depends_on[]`, `executor`
  - `labels[]`, `estimate`, `parent`, `duplicates[]`, `relates_to[]`, `claim`, `created`, `updated`, `status_inferred`
- **Enums** (`libs/shared/src/lib/types/task-spec.types.ts:15-22`): `backlog | in_progress | in_review | blocked | done | cancelled`. `TASK_TYPES` is defined at :25. [V]
- **Validation** (`task-frontmatter.ts:150-240`): `parseTaskFile` never throws. [V]
  - Only `status` and `title` are essential. A bad value gives `excluded` with a reason (`no_frontmatter`, `yaml_unparseable`, `invalid_status`, `missing_title`).
  - Everything else degrades to a `validationIssue` warning and the task stays included.
  - The folder name wins over a frontmatter `id` (`id_mismatch` warning, :216-224).
  - `status` and `type` are narrowed case-insensitively by `task-enum-narrowing.ts`, shared with the doctor.
  - Relation arrays are kept even when dangling. A dangling reference is a warning, not a removal.
- **Write splice**: `updateFrontmatter` splices only the frontmatter block. The body stays byte-for-byte, including CRLF (`task-frontmatter.ts` header, :10-12). [V]
- **ID allocation** (`id-allocator.ts:18-44`): `TASK_<year>_<max(NNN)+1 padded>_<4-hex suffix>`. The max is taken over all visible folder names. A fresh random suffix is drawn per attempt. [V]
- **Who may write the carrier** [V]:
  - `TaskWriterService` (RPC `tasks:*`, MCP `ptah_task_create/update`) writes it with the byte-preserving splice and a conflict check.
  - Agents also edit it directly with `Edit`. The writer's conflict check exists for that case (`task-writer.service.ts:1329-1343`).
  - The writer note says the carrier is "metadata-only". Narrative goes in `context.md` (`tasks-namespace.builder.ts:1166-1169`).
- **"Never rewrite the carrier" rule**: The CLAUDE.md rule is that merge/close-out must not rewrite the carrier. `done` is derived by an overlay, not written (`task-status-overlay.ts:8-12`: `in_progress` or `in_review` plus merged gives `done`). [V]
  - Practical result: the carrier can say `in_review` forever while every overlay-aware reader says `done`. See D2.
- **Transition registry** (`task-status-transition.registry.ts:1-30`): a pure in-memory pub/sub of `{sessionId, taskId, workspaceRoot, from, to}`. [V]
  - MCP `update` fires it only for `backlog|blocked -> in_progress` with a caller session (`tasks-namespace.builder.ts:1215-1217`).
  - It is not a persisted event log.
- **Document set**: `DOC_FILES` is a closed list of 17 names (`task-spec.contract.ts:132-150`) [V]:
  - `context.md`, `task-description.md`, `implementation-plan.md`, `batches.md`, `test-report.md`, `testing-infrastructure-escalation.md`
  - `code-style-review.md`, `code-logic-review.md`, `visual-review.md`, `visual-design-specification.md`, `design-spec.md`, `design-handoff.md`
  - `design-assets-inventory.md`, `content-specification.md`, `research-report.md`, `future-enhancements.md`
  - plus legacy `tasks.md`

## 2. Read path

```
fs events (.ptah/specs/** per root)
  -> TaskIndexService.onWatchEvent (task-index.service.ts:639)
  -> debounce 300 ms, max wait 1000 ms (:121-122, :664)
  -> flush (:703): per-folder SHA-256 fingerprint of every file (<=128 entries, <=1 MiB each) (:1032-1050)
  -> only folders whose fingerprint changed (or writer-flagged) go to scheduleRebuild (:737-740)
  -> TaskIndexRebuildQueue (task-index-rebuild-queue.ts): per-root coalescing,
     2 concurrent roots, 64 waiting max
  -> rebuild (:851): scanner.scanFolders (<=64 folders) or full scan
  -> SqliteTaskIndexStore (table task_specs, migration 0029) or InMemory store
  -> fireChange -> TasksRpcHandlers ctor subscribes onDidChangeIndex (tasks-rpc.handlers.ts:316)
  -> webviewManager.broadcastMessage('tasks:changed', {workspaceRoot, reason, folderNames}) (:1512-1518)
  -> renderer TasksChangedFeed / TasksStore.handleMessage (tasks-store.service.ts:1185)
  -> refreshActiveFromPush -> tasks:board RPC (full board) (:2622, :2486)
```

- **Detection** [V]: a file watcher only, via `fs.createFileWatcher('.ptah/specs/**', {cwd: root})` (`task-index.service.ts:615-629`). It is one watcher per root, created in `ensureStarted`.
  - A host without a watcher degrades to reindex-on-RPC (:630-636).
  - There is no polling in the index.
  - The renderer adds a focus/visibility refetch (`tasks-store.service.ts:2566-2619`).
- **Echo suppression** [V]: the fingerprint is compared with the stored one. Our own writes or no-op touches do not rebuild (`task-index.service.ts:726-736`, "watcher echoes suppressed" :746). Writer-flagged folders (`writerFolders`) always rebuild (:729).
- **Retry on failure** [V]: backoff 1 s, 5 s, 30 s (:125, :754-771).
- **Initial warm-up** [V]: `ensureStarted` (:226-286) does a silent full reindex plus README write.
  - If the SQLite store is not ready, `indexWritten:false` un-latches it and the next caller (or the `onDidOpen` re-warm in `di/start-index.ts`) redoes it (:266-278).
  - Rebuild scans a missing specs dir as empty.
- **What the index stores** [V]: summaries only, not the body (`task-index.store.ts:361-367` columns).
  - `claim` is written as `null` ("reserved, phase 2", :423).
  - Excluded folders are persisted as a count only. After restart a full scan is forced until the rows are reloaded (`task-index.service.ts:886-894`).
  - `tasks:get` reads the carrier and the folder listing from disk each time (`getDetail`, :437-470 per AST).
- **RPC surface**: `tasks:list|get|getDigest|getArtifact|readFolderMarkdown|listFolderEntries|create|sweepFinished|updateStatus|updateMetadata|bulkUpdate*|generateRegistry|board|reindex|adopt|doctorPlan|get/saveViews` (`tasks-rpc.handlers.ts:320-340`).
  - Every method goes through `resolveRoot` (:1466-1480), which checks `isAuthorizedWorkspace` for a caller-supplied root.
- **Renderer** [V]:
  - `TasksStore` keeps a per-root LRU board cache, a request-sequence guard, and a coalesced `refreshBoard` (:1243-1260, :2486-2554).
  - It ignores `tasks:changed` when no surface is mounted (:1193) or while a bulk run is in flight (:1188-1191, set `missedPush`).
  - After every write it reloads the full board (`writeMetadata` -> `loadBoard`, :2372-2400).
  - A per-task write queue serialises UI edits (:2309-2321).
- **Latency**: about 0.3-1.0 s debounce plus a scan plus an RPC. This is a design property from the constants; no measurement was done. [I]

## 3. Worktrees

- **Each worktree is its own root.** The index key is `normalizeWorkspaceRoot(root)` (`libs/platform-core` re-exported by `normalize-workspace-root.ts:19`). The watcher, store rows, fingerprints and README are all per root. [V]
- **Worktree specs are not merged into the board.** `ITaskFolderVisibility.listBeyondWorkspace` returns folder names only, and only the writer's `create` uses them to allocate an id (`task-folder-visibility.port.ts:1-25`). [V]
  - Sources (`git-task-folder-visibility.service.ts:1-37`): `git worktree list --porcelain` followed by a `readDirectory` of each sibling's `.ptah/specs`, plus `git fetch origin main` and `git ls-tree origin/main .ptah/specs/` (:429-561).
  - Fetch budget is 5 s (:86). The result is cached per root for 60 s (:60, :273-276). Sibling reads run with concurrency 8 (:61).
  - The file comment says `.ptah/**` is gitignored (:9-11), but that is out of date: `.gitignore` re-includes `.ptah/specs/` and `.ptah/specs/**` (lines 115-116), so committed specs are tracked. Uncommitted edits in a sibling worktree still exist only on that worktree's disk.
- **Which copy wins**: there is no merge, so no winner. The UI shows the open folder's `.ptah/specs`. A task in a feature worktree shows only when that worktree is the open workspace or the caller passes `worktreePath`. [V]
- **MCP path** (`tasks-namespace.builder.ts:913-1022`) [V]:
  - `worktreePath` (optional) is canonicalised with `realpath`, lower-cased on Windows, and validated against `git worktree list --porcelain -z`.
  - Then `root = worktreePath` and `index.ensureStarted(root)` is called.
  - Without `worktreePath`, writes go to `deps.getWorkspaceRoot()`.
  - This is the only cross-worktree addressing. It is per call and not discoverable by the UI.
- **Overlay is keyed by repository id**: `mergedTaskIds(root)` uses `detector.cachedRepoId(root)`, so worktrees of one repo share the merged set (`task-end-hook/src/lib/di/register.ts:54-87`). [V]
  - For an unseen root it returns an empty set once, kicks an async identity probe, then calls `notifyStatusOverlayChanged(root)` (:63-83). First paint can therefore show un-overlaid status.
- **Contained folder**: `contained-task-folder.ts` is the path-containment helper used by `readFolderMarkdown` and `listFolderEntries` (AST import, `task-index.service.ts:10-12`). Not read in detail.

## 4. Write path

- **Create** (`task-writer.service.ts:454-870`) [V]:
  1. Allocate from local names, sibling worktrees and `origin/main` (`claimAndCreate`, :789-799).
  2. Claim with an exclusive `mkdir` (`createDirectoryExclusive`, :807) and retry on `EEXIST` with a fresh suffix (:810-821). `MAX_CREATE_ATTEMPTS` bounds the loop.
  3. `renderTaskMd` and `writeFile` of the carrier, then a `parseTaskFile` round trip (`writeCarrierFile`, :1019-1038).
  4. `notify` calls `indexNotifier.applyFolderChange` (`ITaskIndexNotifier`, `task-index.port.ts:18-26`).
     - A create waits at most `CREATE_NOTIFY_WAIT_MS` (:1003-1015) and otherwise returns `indexPending:true`.
     - Deadlines: pre-claim budget and response budget, with request-id idempotency (`tasks-namespace.builder.ts:1111-1119`).
- **Update** (`updateMetadata` -> `applyFrontmatterPatch` -> `patchCarrier`, :1221-1392) [V]:
  - A process-wide `carrierMutations` promise chain per canonical carrier path (:1233-1247).
  - Read, parse, optional `expectLabels` precondition (`TASK_CONFLICT`, :1304-1321), build `nextRaw`, **re-read and whole-file compare** (`current !== raw` gives `TASK_CONFLICT`, :1358-1369), then `fs.writeFile` (:1372).
  - The writer says outright that an external edit can still land between the re-read and the write (:1341-1343).
  - It stamps `updated` on every write (:1325).
- **Index handshake** [V]: `applyFolderChange` registers a `writerWaiter`, marks `writerFolders`, and arms the debounced flush. The write call resolves after the rebuild (`task-index.service.ts:380-398`). The result may be `false` if the store is offline.
- **UI edits** go through `tasks:updateMetadata` / `tasks:updateStatus` / `bulkUpdate*`; the same writer handles them. The renderer sends `expectLabels` to detect label conflicts (`tasks-store.service.ts:2342-2349`). [V]
- **MCP** (`ptah_task_create/update/get/list/check`) [V]:
  - Built by `buildTasksNamespace` (`tasks-namespace.builder.ts:855-1417`).
  - Zod schemas `TaskCreateArgsSchema`, `TaskUpdateArgsSchema`, `TaskGetArgsSchema`, `TaskListArgsSchema`.
  - `get` reads the index detail plus a derived relation block from the same `buildTaskGraph` as the board (:1223-1265).
  - `list` supports signed cursors and size caps.
  - Caller policy: `get` and `list` are read-class, `create` and `update` are write-class (`mcp-caller-policy.ts:68-69, 117-118`).

## 5. Lifecycle and close-out

- **Transition detection**: `TaskEndTransitionDetector` (`libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts`, 600 lines) watches `onDidChangeIndex` events and the in-memory transition registry. Not read in detail. [I]
- **PR reconcile** (Electron only: wired in `apps/ptah-electron/src/activation/task-end-hook.activation.ts:100-192`; no other host wires it) [V]:
  - `reconcileSubscription = index.onDidChangeIndex(e => schedule(e.workspaceRoot))` (:187), plus a scan at start for every workspace folder (:188-192).
  - `reconcileScanPass` (`task-pr-reconcile-scan.ts:47-128`): for each carrier row with `frontmatterValid` and `status in {in_progress, in_review, done}` (:93-101), take the latest session link that has both `worktreePath` and `branch` (:102-107), then call `reconcile` with the repo id and main root.
  - `TaskPrReconcilerService.reconcileTask` (`task-pr-reconciler.service.ts:61-103`): a lookup with a 15 s timeout, then branch on the PR state.
    - Open: keep watching, poll every 5 min.
    - Merged: call `closeOut.run`.
    - Closed-unmerged: stop watching.
    - Unknown: exponential backoff up to 60 min.
  - The Electron PR adapter maps `GitInfoService.readPrStatus`. Merged counts only when `baseRefName === 'main'` (`task-end-hook-composition.ts:554-583`).
  - `readPrStatus` goes through `GitHubPrStatusReader`, which spawns the **`gh` CLI** (`libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts:636-642`). Its failures are classified as `not-authenticated`, `gh-missing` or `failed` (:360-374).
- **Overlay** [V]: `TaskStatusOverlay.mergedTaskIds(root)` is backed by the SQLite task-end store (`register.ts:54-62`; `SqliteTaskEndStore.mergedTaskIds`, `sqlite-task-end.store.ts:279`).
  - The index applies `effectiveTaskStatus` in `list` and `getDetail` (`task-index.service.ts:~411-415`, :497-503; `task-status-overlay.ts:8`).
  - It retires only tasks whose carrier is `in_progress` or `in_review`. A `backlog` or `blocked` task is never overlaid.
  - `notifyStatusOverlayChanged` fires `tasks:changed` with `reason:'write'` without a rebuild (:211-214).
- **Close-out pipeline** (`task-close-out.service.ts`, `steps/*`): census, curation, harvest, index request and dispose-evaluate steps, persisted in `sqlite-task-end.store.ts`. Learning waits for "awaiting-main-update" (`task-pr-reconciler.service.ts:105-125`). Dispose never auto-removes unless `taskCloseOut.autoRemoveMergedWorktreeAndBranch` is true (`task-pr-reconcile-scan.ts:65`). [V for the wait/opt-in; the rest not read.]
- **Sweep** (`task-sweep.service.ts`) [V]:
  - Candidates are tasks with `done` or `cancelled` status (:111) and an `updated` stamp at least N days old (:112-113).
  - The RPC passes tasks from `index.list(root)`, so the status is the overlay-effective one (`tasks-rpc.handlers.ts:770`).
  - It deletes the folder recursively (`fs.delete(folder,{recursive:true})`, `task-sweep.service.ts:149`). Task specs are tracked (`.gitignore` re-includes `.ptah/specs/**`), so a committed folder can be restored from git; the sweep requires the carrier to exist in HEAD for that reason (`task-sweep.service.ts:68`). Uncommitted edits have no git undo.
  - It then calls `index.reindex`.
- **Doctor** (`task-doctor.service.ts:368/467/577`): `plan`, `apply`, `undo` of adoption fixes. `adopt` writes carriers and `status_inferred`. Not read beyond signatures.

## 6. Consumers that depend on files (the contract a new source must keep)

| Consumer | Reads | Notes |
|---|---|---|
| `TaskScannerService` (`task-scanner.service.ts:273-304`) | `<specs>/<dir>/task.md` for every non-dot directory | Residue folders skipped (`isResidueFolder`). |
| `TaskIndexService.getDetail` | `task.md` body, plus directory listing (`listFolderEntries`) | The artifact list is the folder's file names. |
| `TaskIndexService.readArtifact` | one `DocFile` | Closed set (`DOC_FILES`); a missing doc gives `null`. |
| `TaskDigestService` (`task-digest/task-digest.service.ts:41`) | `CARRIER_FILE`, `CONTEXT_FILE`, `TASK_DESCRIPTION_FILE`, `BATCHES_FILE`, ... | Content-signature cache (:142-143). |
| `RegistryGeneratorService` (`registry-generator.service.ts:23,55-63`) | frontmatter of all carriers; writes `.ptah/specs/registry.md` | Derived output; the watcher ignores it (`GENERATED_ROOT_FILES`). |
| `SpecHarvester` / `spec-extractor` (`libs/backend/skill-synthesis/src/lib/spec-extractor.ts:2-12, 394-422`) | Whole `TASK_*` folder. Completion is resolved by `resolveCompletion(spec.taskStatus, merged, state)` (`spec-harvester.service.ts:218`, `completion/resolve-completion.ts:17`): a carrier `status` in `{done, cancelled}` **or** a merged close-out record counts as completed. The automatic close-out `harvest` step is manual-only (`TaskEndRunWorker` skips it with reason `manual-only`). Also review/verdict text in the artifacts. | RPC `skillSynthesis:harvestSpecs`. A folder without a valid `task.md` is skipped. |
| `CarrierReader` (`task-end-hook/src/lib/worker/carrier-reader.ts:27-60`) | `task.md`, bounded read, no symlink follow | Terminal = raw `done` or `cancelled`. Used to stop a run when a task is reopened. |
| `disposal-input.collector` and `task-spec.reader` | `task.md` for dispose preconditions | Not read in detail. [I] |
| `SessionAutoLinkService` (`session-organization/src/lib/session-auto-link.service.ts`) | task index events plus folder existence checks | Links sessions to tasks by worktree name and ids in responses. |
| `.claude/skills/orchestration/references/{task-tracking,checkpoints,fleet,strategies}.md` | They instruct agents to write `.ptah/specs/<ID>/...` files | The skill cites paths directly. Other skills (`tribunal`, `session-handoff`, `ui-ux-designer`, `technical-content-writer`) also cite the folder. |
| `README.md` in `.ptah/specs` | Written by `ensureSpecsReadme` (`task-index.service.ts:320-344`) | States the contract to users. |

**Minimum contract a new source must keep** (by this evidence):
- A folder `.ptah/specs/TASK_YYYY_NNN_xxxx/` per task.
- A valid `task.md` with at least `status` and `title`.
- `context.md` and the other `DOC_FILES` as free-form markdown siblings.
- For `CarrierReader`, a raw carrier `status` that reaches `done` or `cancelled`. Harvest already accepts a merged close-out record through `resolveCompletion`, so it does not need carrier write-back.
- Folder name equal to the id.

## 7. Existing GitHub integration

- `libs/backend/review-github` is **REST over `fetch` with a bot token** from `ISecretStorage` (`REVIEW_GITHUB_TOKEN_KEY`). [V]
  - Base URL `https://api.github.com`, API version header `2022-11-28` (`github-review-status.adapter.ts:11, 43-47`).
  - 15 s timeout, 1 MiB response cap, a rate-limit parser (429, or 403 with `x-ratelimit-remaining=0` / `retry-after` / `x-ratelimit-reset`, :49-57).
  - Error class `GitHubReviewError` with codes `missing-token`, `authentication`, `rate-limit`, `permission`, `http`, `timeout`, `malformed-response`.
  - `github-review.adapter.ts` (470 lines) covers pulls, files, reviews, comments, and **GraphQL** for review threads (`threadPageSchema`, :47-63). It has Link-header pagination capped at 100 pages (:88-98).
  - Its scope is PR review, not issues or Projects. It needs a bot token with PR and status permissions; those permission scopes were not checked.
- **PR status for close-out uses the `gh` CLI** (`github-pr-status.reader.ts`), with the user's own `gh` auth. [V]
- So two auth models coexist today: the user's `gh` login for the status reader, and a bot token in the secret store for review. A `GitHubTaskSource` has to choose one or add a third. Decision needed from the API-research lane.
- Review-github code does not read or write tasks. No task or issue code exists in it. [V by listing: 5 source files, none with "issue".]

## 8. Seams

Existing ports to reuse as the pattern (token defined beside the interface, `NoOp` default):

| Port / token | File | Role |
|---|---|---|
| `ITaskIndexNotifier` / `TASK_INDEX_NOTIFIER_TOKEN` | `task-index.port.ts:18-26` | Write-order seam. The writer calls it after the file mutation. |
| `ITaskFolderVisibility` / `TASK_FOLDER_VISIBILITY_TOKEN` | `task-folder-visibility.port.ts:13-30` | Cross-checkout names for allocation. |
| `TaskStatusOverlay` / `TASK_SPECS_TOKENS.TASK_STATUS_OVERLAY` | `task-status-overlay.ts:4`, bound at `register.ts:54` | Host-side derived status. |
| `ITaskIndexStore` (SQLite or in-memory) | `task-index.store.ts:73-118` | Derived read model. |
| `TaskIndexRebuildQueue` | `task-index-rebuild-queue.ts` | Fair scheduler across roots. |
| `PrStatusPort`, `CloseOutPrStatusPort`, `CurationPort`, `HarvestPort`, `SessionLinkPort`, `ActivityPort`, `GitCleanupPort` | `task-end-hook/src/lib/ports/*` | Close-out host ports. |

**Where a `TaskSource` fits** (recommendation to the architect, not a design decision):

1. **Mirror-to-files.** A source adapter sits beside the watcher as a second event producer feeding the writer path. It materialises each external item as `.ptah/specs/<TASK_ID>/task.md` plus an optional `context.md` (via `TaskWriterService.create` / `updateMetadata` / `adopt`).
   - The external id and URL would be stored in frontmatter or in the unused `claim` field. `claim` is typed in the schema but not persisted in the index (`task-index.store.ts:423`), so it would need a column or a new frontmatter key. The writer's `TaskFrontmatter` schema has no external-ref field.
   - This keeps the scanner, index, digest, harvest and skills unchanged. It is the lowest-risk way to meet the "keep files" requirement.
   - The cost is a two-way sync problem (D8 below).
2. **Index-level source.** Add a source to `TaskIndexService.rebuild` so the index merges file rows and external rows. This breaks the contract that every row has a folder, and `getDetail`, `readFolderMarkdown` and `listFolderEntries` all assume one. It does not feed the file consumers. Not recommended for the first source. [I]
3. **Overlay-style source** for status only, like `TaskStatusOverlay`. It is cheap, but it cannot supply titles, bodies or new tasks, and file consumers would not see it.

**Source of truth for the UI**: the SQLite index (derived read model) is what the board reads (`tasks:board` -> `index.list`); files are the source of truth for content (`task-index.store.ts:1-19`). A source should write files and let the existing watcher/index path publish. The index must not become the truth: it stores no body and no claim, and the excluded rows persist only as a count. [V]

**Host differences**:
- The `InMemoryTaskIndexStore` exists for hosts without native SQLite (`task-index.store.ts:6-10`). [V]
- The PR reconciler, the overlay and the `onDidOpen` re-warm are wired for Electron (`apps/ptah-electron/src/activation/task-end-hook.activation.ts`). I found no other host wiring in my grep (grep over `mergedTaskIds` and `onDidChangeIndex` only listed Electron). [V for the grep result; [I] that VS Code has none.]
- `SDK_PROCESS_SPAWNER_TOKEN` is bound only in Electron. Other hosts run git inline (`git-task-folder-visibility.service.ts:88-103`). [V]
- Electron first: a new source and its settings UI should land in Electron, with a no-op default elsewhere.

## 9. Drift / sync defects

| # | Where | Symptom | Hypothesis | Status |
|---|---|---|---|---|
| D1 | `task-index.service.ts:615-629`; `task-folder-visibility.port.ts:1-25`; `git-task-folder-visibility.service.ts:9-11` | A task created or edited in a feature worktree does not appear on the main checkout's board, and vice versa. | One watcher and one index root per open folder. Sibling worktrees are scanned only for names (allocation), never for display. Git carries only committed specs between worktrees; uncommitted edits stay on one worktree's disk (`.ptah/specs/**` is tracked, not gitignored). | **[V]** |
| D2 | `task-status-overlay.ts:8-12`; `spec-extractor.ts:2-12`; `carrier-reader.ts:27-34` | UI and MCP `get/list` show `done`, but `CarrierReader` and the raw carrier say `in_review`. The harvester is not affected: `resolveCompletion` accepts a merged close-out record. | The overlay is applied only in `TaskIndexService.list/getDetail`; `CarrierReader` reads the raw carrier. | **[V]** (corrected after PR #1691 review) |
| D3 | `task-pr-reconcile-scan.ts:93-107` | Tasks in `backlog` or `blocked`, or with no session link carrying both worktree and branch, are never reconciled. They stay open forever. | The scan only considers `in_progress`, `in_review` and `done`, and needs a session link with `worktreePath` and `branch`. The reasons are counted as `ineligible-status` / `no-session-link` / `no-branch` but nothing acts on them. This explains pain point (b). | **[V]** |
| D4 | `task-end-hook-composition.ts:573-575` | A PR merged to a base other than `main` is reported `unknown` and never retires the task. | Hard-coded `baseRefName === 'main'`. | **[V]** |
| D5 | `register.ts:63-83` | The first read for a root not yet seen by the detector returns un-overlaid statuses, then a push corrects it. | `cachedRepoId` miss returns an empty set and probes asynchronously. | **[V]** (self-heals) |
| D6 | `task-writer.service.ts:1341-1343, 1358-1372` | A direct edit (agent `Edit` or another process) landing between the re-read and `writeFile` is overwritten. | Check-then-write with no CAS. The module-level `carrierMutations` chain serialises only this process. | **[V]** (stated by the code); cross-process **[I]** |
| D7 | `task-writer.service.ts:807`; `id-allocator.ts:43`; `git-task-folder-visibility.service.ts:60,273-276` | Two worktrees can mint the same `NNN` with different suffixes inside the 60 s cache window. The ids differ, so nothing fails; the humans see duplicate sequence numbers. | Exclusive `mkdir` is per `.ptah/specs` directory, so it does not protect across worktrees. Cross-worktree visibility is a cached hint. | **[V]** mechanism; actual duplicates **[I]** |
| D8 | `tasks-store.service.ts:1188-1193` | Pushes during a bulk run or with no mounted surface are dropped. The board is stale until the next fetch (focus or mount). | By design (cost control). `missedPush` recovers the open detail only. | **[V]** |
| D9 | `task-index.service.ts:121-122, 639-661, 726-736` | Instant changes across worktrees are not seen at all (D1). Same-root changes take about 0.3-1 s plus a scan. Same-bytes rewrites are suppressed. | Debounce and fingerprint compare. | **[V]** |
| D10 | `tasks-store.service.ts:2622-2642` | Every push triggers a full `tasks:board` fetch, then re-reads the open task and restores the reader. A 500+ task board pays a full list per change. | The push carries `folderNames` but the renderer ignores them (`handleMessage` uses only `workspaceRoot`). | **[V]** that the payload is unused; cost **[I]** |
| D11 | `task-index.store.ts:423`; `task-index.service.ts:886-894` | `claim` is accepted by the schema but never indexed. Excluded folder names are lost across restart until a full scan. | Store gaps. | **[V]** |
| D12 | `task-sweep.service.ts:111-149`; `tasks-rpc.handlers.ts:770` | Sweep deletes by overlay-effective status. Committed folders can be restored from git; uncommitted edits cannot. A task whose PR was marked merged by mistake is deletable. | The sweep consumes `index.list` rows. | **[V]** mechanism; risk **[I]** |
| D13 | `task-index.service.ts:266-278` | If SQLite opens late, the first warm-up is skipped and the board is empty until `onDidOpen` or the next caller. | Registration and open are separate events. | **[V]** (documented, with recovery) |
| D14 | `task-end-hook.activation.ts:187` | Every index change schedules a reconcile scan, which runs `gh` PR lookups for in-flight tasks. Poll 5 min, backoff to 60 min. A missing or unauthenticated `gh` yields `lookupFailed` and a 5-min continuation. | Coupling of the file index events to the network lookups. | **[V]** wiring; load **[I]** |
| D15 | `tasks-namespace.builder.ts:1189-1198`, `913-1022` | An agent working in a worktree that omits `worktreePath` writes to the main workspace root, creating the task in the wrong checkout. | Optional parameter; default root is the open workspace. | **[V]** |

## Architecture diagram

```
                           WRITE PATHS
 UI (TasksStore)           MCP ptah_task_*              Agent Edit / editors / git checkout
   | tasks:updateMetadata    | create/update(worktreePath)        | direct file writes
   v                         v                                    |
 TasksRpcHandlers --------> TaskWriterService <-------------------+ (conflict check, whole-file compare)
                              | 1. exclusive mkdir / fs.writeFile(task.md)  (carrierMutations lock, per process)
                              | 2. ITaskIndexNotifier.applyFolderChange
                              v
 FILES (source of truth)  <root>/.ptah/specs/<TASK_ID>/{task.md, context.md, ...}
   ^   (one tree per worktree root; .ptah/specs/** tracked)
   |
   | fs watcher '.ptah/specs/**' (per root) -> debounce 300/1000 ms -> fingerprint diff
   v
 TaskIndexService --- TaskIndexRebuildQueue --- TaskScannerService --- parseTaskFile
   |  scanFolders / full scan                                    (status,title essential)
   v
 ITaskIndexStore  (SQLite task_specs | in-memory)    <- derived read model, no body, claim=null
   |  list()  + TaskStatusOverlay(mergedTaskIds) -> effectiveTaskStatus   (done derived, carrier untouched)
   v
 onDidChangeIndex --> TasksRpcHandlers.broadcastChanged --> webview 'tasks:changed'
   |                                   |
   |                                   +--> TasksChangedFeed -> TasksStore -> tasks:board (full refetch)
   +--> SessionAutoLinkService
   +--> task-end-hook activation: reconcile scan (Electron)
            |
            v
   TaskPrReconcilerService -- CloseOutPrStatusPort -- GitInfoService.readPrStatus -- `gh` CLI
            | merged
            v
   TaskCloseOutService (census, curate, harvest, dispose) -> SqliteTaskEndStore --> overlay (mergedTaskIds)

 RAW-CARRIER READERS (do not see overlay): CarrierReader, dispose collector, skills (paths in prompts)

 PROPOSED SEAM (option 1): ExternalTaskSource --(poll/webhook/gh)--> mapper --> TaskWriterService.create/updateMetadata
                           (files stay the truth; the existing watcher/index/UI path is reused)
```

## Decisions

1. **Recommend mirror-to-files as the first seam.** Options: (a) mirror into `.ptah/specs`, (b) index-level merge, (c) overlay-only. Evidence: sections 6 and 8. File consumers read `task.md` and siblings directly, and `getDetail` and `listFolderEntries` assume a folder. Reversible: yes. This is a recommendation for the architect, not a final design.
2. **Treat the SQLite index as a read model, not a source of truth.** Evidence: `task-index.store.ts:1-19`, with no body and `claim` unwritten.
3. **Pain point (b) is mostly a reconciler coverage gap (D3).** Evidence: `task-pr-reconcile-scan.ts:93-107`. It is not primarily a UI problem. The stale-task audit lane should confirm with data.
4. **Pain point (a) splits in two.** Same-root UI sync is implemented with a latency of about 1 s. Cross-worktree sync is not implemented at all (D1).

## Unknowns

- Whether `IFileSystemProvider.writeFile` writes atomically (temp file plus rename). It decides whether a reader can see a half-written `task.md` through the watcher. Smallest experiment: read the Electron `IFileSystemProvider` implementation in `libs/platform-core` / `apps/ptah-electron`.
- Whether `carrierMutations` is module-level (so shared by every `TaskWriterService` instance in the process). I saw only its use at `task-writer.service.ts:1235`; its declaration was not read.
- Whether the Electron fs watcher (chokidar-backed per the comment at `task-index.service.ts:129-133`) fires reliably for `git checkout` / worktree switches that rewrite many files. Smallest experiment: a spec or manual run that touches 100 folders and counts events. The code caps a flush at `MAX_FOLDER_REBUILD=64` and falls back to a full scan above that (:738).
- The behaviour of `TaskEndTransitionDetector`, `task-doctor` apply/undo, `close-curate` and `harvest` step inputs. Not read.
- The VS Code host's wiring of the overlay and reconciler. I found none by grep, but did not read the VS Code app's DI.
- How many tasks are stale because of D3 versus abandoned. This is the other lane's data.
- Which GitHub auth model fits (user `gh` login vs bot token). Depends on the external-API lane. The existing `review-github` token scope is for PR review/statuses only.
