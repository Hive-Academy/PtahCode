# Implementation Plan: Delegate-First Mode (`TASK_2026_2604_e0c2`)

**Goal.** Ptah refuses larger direct edits by the main agent and sends that work to a lane that the router picks. When no lane can do the work, direct edits open. Child sessions first, normal chats opt-in.

**Approach.** A `PreToolUse` gate in new files of `agent-sdk`. One host service, `DelegateFirstService`, owns the mode and the state of each session.

Short names: BUILDER = `$AS/src/lib/helpers/sdk-query-options-builder.ts`; CHAT = `$RH/src/lib/chat/session/chat-session.service.ts`; NOTIFIER, APM = `lane-completion-notifier.service.ts`, `agent-process-manager.service.ts` in `$CA/`; RESOLVER, DISPATCHER = `spawn-route-resolver.ts`, `protocol-dispatcher.ts` in `$CE/mcp-core/`; The `$` variables are defined in section 8.

## 1. Session entry paths and the role

The role is a backend record, `{ kind: 'child' | 'chat', override? }`. It is **not** a `ChatSessionRole` value (D18). `params.sessionRole` stays `undefined` for these sessions, so the comparison at CHAT 4104-4112 never sees a difference and never restarts a query. The effective mode is computed on each tool call: `override`, else the setting for `kind`. So the setting is also a live off switch.

The record is keyed by tab id, with the SDK session id as an alias. The alias comes from `SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY` (`{ tabId, realSessionId, previousSessionId }`). When the SDK id is known, the record is saved in `PLATFORM_TOKENS.STATE_STORAGE`.

Rules for a resolve event `{ tabId, realSessionId }`:
- The tab record has no session id yet, or `isNewSession` is `true`, or `previousSessionId` equals the session id of the tab record: keep the tab record and move the alias.
- The tab record already has `realSessionId`: no change.
- Else the tab changed to another session: detach the old record from the tab (its saved copy does not change) and use the saved record of `realSessionId`. Without a saved record, the session is not gated.
- A lookup with both ids uses the session id first. It uses the tab record only when that record has no session id or has the same one.

| Entry path | Code | Source of the role |
| --- | --- | --- |
| Start, child | `startAgentChildSession`, CHAT 1753 | `begin(tabId, 'child')` before `launchSdkSession` |
| Start, normal chat | `chat:start`, CHAT 1463-1482 | `begin(tabId, 'chat')`; this also clears the record of a reused tab |
| Continue, live query | CHAT 2229 | Record in memory. A message without `sessionRole` changes nothing |
| Continue, idle or dead query; slash-command relaunch | `autoResumeIfInactive`, CHAT 4095-4160; 2565-2598 | Same record; the new query reads it on the first tool call |
| Resume (`chat:resume`), also after an app restart | CHAT 3113-3128 | Record from state storage, by SDK session id |
| Recovery: watchdog, cancelled continuation, parent delivery | CHAT 3833-3841, 3769, 3567-3572 | Same record or state storage. `recoveryRoles` is not used |
| Handoff | `startHandoffSession`, CHAT 1889 | `inherit(source, target)`. Records outlive the query and the tab, so teardown order does not matter |
| Succession | `startOnHost`, `session-spawner.service.ts:1663` | A new child start: `begin(tabId, 'child')`. Pull request 2 also copies `override` |
| Fork | `session-rpc.handlers.ts:1930` | `inherit({ sessionId }, { sessionId: newSessionId })` |
| Rewind | `ensureSessionActiveForRewind`, CHAT 3431 | Same SDK session id, so the same record |

`metadata.isChildSession` is not a source: Ptah CLI lanes and imported subagents also set it (`session-metadata-store.ts:3503`), and `SessionChildRegistry` lives only as long as the process.

**Who is never gated.** Calls with `agent_id` (subagents). Lanes (they never get a record). Command Center sessions. Sessions without the Ptah MCP server, with `mcpToolProfile: 'apps'`, or with `ptah_agent_spawn` in the phase denials. Codex and provider-session chats (no Claude hooks). Ptah CLI chats (they return before `begin`, CHAT 1393-1406) and chats that a gateway starts (`gateway-chat-bridge.ts`): they never get a record. A gateway message that continues a gated session does not reset the small edit.

## 2. The gate as a state machine

One state per session, in the host service, not in the `build()` closure. Small edit = 1 file, 2 edit calls, 40 lines (D10); repair window = 3 files, 120 lines (D13).

| State | Meaning | Direct edit |
| --- | --- | --- |
| BUDGET | Only the small edit is available | Allowed inside the small edit |
| REPAIR | One or more repair windows are left | Small edit first, then the current window, then the next window |
| OPEN | A lane or a spawn could not do the work | Allowed, no limit |

| Event | Source | Transition |
| --- | --- | --- |
| USER_MESSAGE | `UserLaneSubmissionRecorder.note` (D19) | Small edit reset, reservations released, commit window available again. State kept |
| LANE_ENDED, success | NOTIFIER | Any state to REPAIR: one more window, small edit reset. Closes OPEN; the only other exit is LANE_CHANGES |
| LANE_ENDED, no result | NOTIFIER | Any state to OPEN |
| LANE_ENDED, stopped, text or unproven | NOTIFIER | One more window, small edit reset. OPEN stays OPEN |
| LANE_CHANGES | `LaneOutcomeRecorder` | Only for verdict `unverified`, not a text lane (also with 0 tool calls: real changed files are proof of work). 0 files: to OPEN. 1 or more files: close OPEN, but only when the session settled no direct edit since the lane started. It never adds a window (the lane got one at LANE_ENDED). `null` changes nothing |
| SPAWN_FAILED (cause in section 5) | DISPATCHER, or a denied permission | Any state to OPEN |
| COMMIT_OK | `PostToolUse`, foreground `git commit` | Small edit reset |
| COMMIT_FAILED | `PostToolUseFailure` with a `git commit` segment | One more window, at most once until a COMMIT_OK or a USER_MESSAGE |
| EDIT_REQUESTED | `PreToolUse` | Reserve by `tool_use_id` and allow, or refuse |
| EDIT_DONE / EDIT_FAILED | `PostToolUse` / `PostToolUseFailure` | Settle / release the reservation. EDIT_DONE also stores the time of the last direct edit. The hook sends it for every main-thread write in the repository outside `.ptah/`, also in OPEN and for unparsed, formatter and conflict-file writes |
| TURN_ENDED | `Stop` hook, main thread | Release reservations with no result (a denied call, review M1) |

A successful lane **start** is not an event: it never closes OPEN (B4). `UserPromptSubmit` is not used.

**Lane result** (D21). It uses `LaneCompletionSignal.verdict` (`verdictOf`, NOTIFIER 1391) and never tool text:

| Verdict | Result |
| --- | --- |
| `delivered`, text lane | text |
| `delivered`, other lane | success (each declared deliverable exists, is not empty and was written after the start) |
| `failed` (includes a quota message without fresh deliverables), `no-deliverable` | no result |
| `stopped` (the caller or the user stopped it) | stopped |
| `unverified` with `toolCalls === 0` | no result |
| `unverified`, else | text lane: text. Other lane: unproven, and LANE_CHANGES decides |

A text lane has `taskKind` `review`, `research` or `plan`. It shows nothing about implementation lanes, so its success does not close OPEN, and its LANE_CHANGES is ignored.

**Order of checks for one tool call** (main thread): (1) mode off: allow. Then call `availability()` for every tool call, also reads and exempt writes; it returns at once and keeps the snapshot fresh. (2) Not a write: allow. (3) All targets exempt, or only unparsed or formatter writes: allow. (4) OPEN: allow with notice. (5) Snapshot older than 15 minutes: wait for the running refresh, at most 2 s. Then `none`: allow with notice; `unknown`: allow and log. (6) Small edit, then repair window, else refuse. Steps 1 to 5 use no budget. File reads happen before step 6, and step 6 is synchronous, so parallel calls cannot use the same budget twice.

**What survives**

| Part | New user message | Host message or notification | Resume, query restart, compaction | App restart |
| --- | --- | --- | --- | --- |
| Small-edit use | reset | kept | kept | lost (fresh) |
| Repair windows, OPEN | kept | kept | kept | lost |
| Reservations | released | kept | released at `Stop` | lost |
| `kind`, `override` | kept | kept | kept | kept (state storage) |
| Availability snapshot | kept | kept | kept | read again; `unknown` until then |

A lane that ended with the old process gives no LANE_ENDED. The session starts with a fresh small edit.

**Counted tools.** `Edit`, `MultiEdit`: larger of old and new line count, per edit. `Write`: lines of `content`. `NotebookEdit`: lines of `new_source`. `mcp__ptah__ptah_json_validate` (argument `file`): one call, one line. `Bash` and `PowerShell`: section 4.

**Exempt targets** (D9, D16). The root is the git root of the target file, found by a walk up to `.git`. Two worktrees are the same repository when they have the same git common directory (`gitdir:` line of a `.git` file).
- `<root>/.ptah/specs/**` and `<root>/.ptah/tmp/**`, after symlink resolution.
- A file with the name `HANDOFF.md`.
- A path outside the repository of the session (scratch files, `/tmp`, another repository).
- A file on disk that has conflict markers (`<<<<<<< ` and `>>>>>>> ` at line starts, first 2 MB). The hooks object keeps the set of these files and clears it on COMMIT_OK and after a successful `git merge|rebase|cherry-pick|revert --continue` or `--abort`, so a file stays exempt after the agent removes the first marker. This covers merge, rebase, cherry-pick, revert and `git stash pop` in every worktree, and it closes the `git merge --no-commit` way around the gate. Conflicts without markers (modify/delete, binary) and follow-up errors in other files use the normal budget.

**Failure detection** (D20). Only `PostToolUseFailure` is a failure. `is_interrupt: true` is ignored. `exitCode` and `success` of the existing payload are not used. A failure behind a pipe or in the background arrives as success. COMMIT_OK therefore needs: no `run_in_background`, no pipe, and only `&&` after the `git commit` segment.

**Errors.** Each hook body has `try/catch`, logs the error name at `warn` (`// degradation-audit: reported`) and returns `{}` (R7).

## 3. Availability snapshot

`LaneAvailabilitySnapshotStore` (new, in `vscode-lm-tools`) stores one finished value. The hook reads one field and does no I/O. Its only wait is the 2 s limit of check 5.

| Input | Existing source |
| --- | --- |
| Lane rows | `ptahAPI.agent.list()` (`agent-namespace.builder.ts:1331`: `detectAll()` plus the registry `listAgents()`) |
| Owners, limits, doubtful readings | `ptahAPI.agent.limits(rows, { includeLocalEvidence: true, background: true })`. It calls `LaneLimitLookupService.lookup`, which resolves the owner per row and reads through `getOwnerSnapshot`, so a doubtful cached reading is not served. It never rejects |
| Plan limit | `laneBlock(limit, now)` (`agent-limit.state.ts`) |
| Lane health and the `laneHealthBreaker` setting | `laneHealthBlock(limit, now)` (same file). Outcome rows come from `attachLaneEvidence` |

A lane counts as available when it is installed, not disabled, and both block functions return `undefined`. A lane **near its limit is available**: the router also excludes only `at-limit` (`hard-constraints.ts`, `exclusionRule`). A lane with an **unknown** limit is available: `spawnGateVerdict` does not block it either.

| Snapshot | Condition | Gate |
| --- | --- | --- |
| `available` | At least one available lane | Enforce |
| `none` | Rows were read and no lane is available | Allow, with the notice once per user message |
| `unknown` | Never read, still older than 15 minutes after the 2 s wait, or `limits` returned `undefined` | Allow, debug log only, no notice |

`read()` returns the stored value and starts a single background refresh when the value is older than 60 s. The last finished value stays in use while a refresh runs. `whenFresh(maxWaitMs)` waits for the running refresh only when the value is older than 15 minutes or absent. `begin`, LANE_ENDED and SPAWN_FAILED also start a refresh.

**Case of 2026-12-23.** The snapshot said `available` ("confirmed room") for `llama code`. The run ended after 3 minutes with ECONNREFUSED and 0 tool calls. The health breaker needs 3 failures (`DEFAULT_LANE_HEALTH_POLICY`), so the snapshot stays `available`. The gate still opens, because LANE_ENDED with verdict `failed` moves the session to OPEN, and OPEN is checked before the snapshot.

## 4. Shell rule

Split the command into segments at `&&`, `||`, `;`, `|`, `&` and new lines, outside quotes. Remove heredoc bodies first and keep them as content of their segment. Track `cd <literal>` for relative targets. Ignore descriptor redirects (`2>&1`) and null devices.

- **Write with a parsed target:** `>`, `>>`, `&>`, `tee`, `sed -i`, `perl -i`, `cp`, `mv`, `install`, `touch`, `truncate`, `dd of=`, `Set-Content`, `Add-Content`, `Out-File`, and a literal path in an interpreter script (`open('x','w')`, `writeFileSync('x'`, `Path('x').write_text`) given by `-c`, `-e` or a heredoc. The target rules of section 2 apply. Only targets that are not exempt count.
- **Write with an unparsed target** (variable, substitution, glob, `git apply`, `patch`, other interpreter writes): allowed, uses no budget, counted only in the numbers of pull request 3 (D16, review B3).
- **Formatter** (`prettier --write`, `eslint --fix`): allowed and counted. It cannot carry authored text.
- **All other segments:** no write. The gate never decides by a command prefix.

Lines: heredoc body lines; `sed -i` 1 per file; `mv` and `touch` 1; `cp` and `install` the line count of a readable source file; any other content 20. One command is one edit call.

| # | Command | Expected result with an unused small edit |
| --- | --- | --- |
| 1 | `git fetch origin && git merge --ff-only origin/main` | No write |
| 2 | `git worktree add -b feat/x .claude-worktrees/x main` | No write |
| 3 | `npm run verify -- --related -p A,B > .ptah/tmp/a.log 2>&1` | Exempt |
| 4 | `node scripts/verify.mjs --exec --task t -- npx jest --config libs/x/jest.config.ts --runInBand --coverage=false --runTestsByPath a.spec.ts` | No write |
| 5 | `npx tsc --noEmit --project libs/x/tsconfig.lib.json 2>&1 \| tee .ptah/tmp/t.log` | Exempt |
| 6 | `cat > /tmp/pr.md <<'EOF'` (90 lines), then `gh pr create --body-file /tmp/pr.md` | Exempt |
| 7 | `cd .claude-worktrees/x && git commit -m "fix: patch a > b"` | No write; success gives COMMIT_OK |
| 8 | `git push -u origin HEAD && gh pr create --title "a > b"` | No write |
| 9 | `cat > .ptah/specs/T/notes.md <<'EOF'` (200 lines) | Exempt |
| 10 | `cat > libs/x/a.ts <<'EOF'` (60 lines) | Refused (lines) |
| 11 | `sed -i 's/a/b/' libs/x/a.ts` | Allowed: 1 file, 1 call, 1 line |
| 12 | `sed -i 's/a/b/' libs/x/a.ts libs/x/b.ts` | Refused (second file) |
| 13 | `python3 - <<'EOF'` with `open('libs/x/a.ts','w')`, 80 lines | Refused (lines) |
| 14 | `cp /tmp/draft.ts libs/x/a.ts` (draft has 300 lines) | Refused (lines) |
| 15 | `git show HEAD:libs/x/a.ts > libs/x/a.ts` | Allowed: 20 lines |
| 16 | `git apply /tmp/x.patch` | Allowed, unparsed, counted |
| 17 | `npm test > "$LOG" 2>&1` | Allowed, unparsed, counted |
| 18 | `npx prettier --write libs/x/a.ts libs/x/b.ts` | Allowed, formatter, counted |
| 19 | `grep -rn "x > y" libs 2>/dev/null` | No write |
| 20 | `git add a.ts && git commit -m "$(cat <<'EOF' ... Co-Authored-By: X <a@b.c> ... EOF)"` (heredoc in a quoted substitution) | No write, commit `plain` |
| 21 | `git -C .claude-worktrees/x commit -m "fix: x"` | No write, commit `plain` |

## 5. Spawn errors (D15)

DISPATCHER classifies the error object in the `catch` that sets `const failure` (line 1716). It calls the service only for a caller that is not a lane (`laneSessionId === undefined`). Invalid arguments return earlier (1436-1443) and never reach it.

| Error | Evidence | Gate |
| --- | --- | --- |
| `SpawnGateRefusal`, all `LaneBlock` kinds | DISPATCHER 898; `agent-limit.state.ts` (`window`, `owner`, `cooldown`, `full-window`, `recent-failure`, `health`) | OPEN `at-limit` |
| `ranking-unavailable` | RESOLVER 119 (type); 303, 502, 582, 602, 641, 644, 650, 667, 791, 801 | OPEN `no-ranked-lane` |
| `unknown-lane` | RESOLVER 117 (type); 579, 710, 757 | OPEN `unknown-lane` |
| Process start: `code` that matches `/^E[A-Z0-9]+$/`, or a message that starts with `No CLI agent available.` or contains ` CLI is not installed.` | APM 944, 972 | OPEN `process-start` |
| Permission for `ptah_agent_spawn` denied (`behavior: 'deny'` without `interrupt`) | `canUseToolCallback`, BUILDER 1748 | OPEN `permission-denied` |
| `policy-unjustified-pin`, `non-lane-executor`, `expired-route`, `foreign-route`, `invalid-route-phase`, `missing-author-context`, `resume-record-missing`, `routing-unavailable` | RESOLVER 115-125 | Closed: the agent can correct the call |
| `AgentCapacityError`: wait for a lane | APM 464, thrown at 814-821 | Closed |
| `LaneSpawnPolicyError`, `AgentRoleError`, `CliCommandLineTooLongError`, `LaneModelBlockedError` | `lane-spawn-policy.ts:29`; `agent-role-resolver.service.ts:56`; `cli-adapter.utils.ts:201`; APM 471 | Closed |
| Any other error | | Closed, logged with the error name |

A lane that fails **after** the `starting` reply gives no tool error. `failSpawn` (APM 885) signals a failed completion, so it arrives as LANE_ENDED.

## 6. Texts

**Refusal** (`permissionDecision: 'deny'`). `<detail>` is one of: `it changes a second file`, `it adds about <n> lines and passes the line limit`, `it is a third edit call`, `the repair window is used`.

> Delegate-first: this edit was not made, because `<detail>`. The direct limit is 1 file, 2 edit calls and 40 lines.
> Give this work to a lane. Call ptah_agent_spawn with the task and its deliverables, and do not name a lane (no cli, no ptahCliId). Ptah ranks the lanes and starts one. If you have a current route card, pass its route instead.
> If that run fails, call ptah_agent_spawn with the same route, the fallback lane of the card and a pinReason. Ptah accepts this fallback only after the first lane of the card was started. Ptah ignores any other lane that the user did not name.
> Still direct: reads, checks, commits, pushes, pull requests, files under .ptah/specs and .ptah/tmp, HANDOFF.md, files outside the repository, and files with conflict markers. A built-in subagent (Agent or Task) is not a replacement for a lane.
> After a lane ends you can fix up to 3 files and 120 lines directly. If a lane ends without a result, direct edits open.

Evidence: an unverified pin is dropped under `enforce` with the warning `pin-not-user-named` (RESOLVER 332, 746). `fallbackAllowed` accepts the recorded fallback after the primary was dispatched, and needs a `pinReason` (RESOLVER 453-466). With the policy `off`, an unnamed spawn is not ranked and starts as `native-fallback` (RESOLVER 745, review M8).

**Notice** (`additionalContext` **without** `permissionDecision`, because an explicit `allow` could skip the user's permission prompt; once per user message, only for OPEN and `none`):

> Delegate-first: direct edits are open, because `<reason>`. Prefer a lane for the next larger change.

`<reason>`: `the last lane of this session ended without a result`, `Ptah could not start a lane (<cause>)`, `no lane can take work now`.

## 7. Delegation paths and the router (R6)

`ptah_agent_spawn` reaches the router without a lane, with a route card, and with a lane that the agent chose (`enforce` drops that pin). `Agent` and `Task` do not reach it and are recorded as `subagent` (D7). For `ptah_session_start` only model and effort are routed; the child itself runs in delegate-first mode.

## 8. Pull request 1: gate, default off

Land after PR 2000, or rebase on it: it also changes BUILDER (near 1476, 2015, 2144), CHAT (1833-1857), `agent-sdk/src/index.ts` and one line of DISPATCHER. RESOLVER, `sdk-permission-handler.ts` and `session-child-contract.ts` are in no write set here.

Lanes run only the focused tests (`vj`) and `npx eslint <changed files>`. A lane runs `ts` only when no parallel lane edits that project or a project that it imports. The coordinator runs `ts` for all changed projects after each parallel group. Lanes do not run `nx` or `npm run verify`, and they do not commit.

```bash
AS=libs/backend/agent-sdk; DF=$AS/src/lib/delegate-first
CR=libs/backend/cli-agent-runtime; CA=$CR/src/lib/cli-agents
VT=libs/backend/vscode-lm-tools; CE=$VT/src/lib/code-execution
RH=libs/backend/rpc-handlers
vj() { node scripts/verify.mjs --exec --task "$1" -- npx jest --config "$2/jest.config.ts" --runInBand --coverage=false --runTestsByPath "${@:3}"; }
ts() { for c in lib app spec; do [ ! -f "$1/tsconfig.$c.json" ] || npx tsc --noEmit --project "$1/tsconfig.$c.json" || return 1; done; }
```

Order: 1.1 to 1.5 one after the other (one project), with 1.6 in parallel. Then 1.7, 1.8 and 1.10 in parallel, then 1.9. All write sets are disjoint.

### Batch 1.1 Types, state machine, setting key (about 7,000 tokens)

- Write: `$DF/delegate-first.types.ts`, `$DF/delegate-first-state.ts`, `$DF/delegate-first-state.spec.ts`, `libs/backend/platform-core/src/file-settings-keys.ts`, `libs/backend/platform-core/src/file-settings-keys.spec.ts`.
- Read: section 2; `lane-outcome.types.ts:66`; `file-settings-keys.ts:140-164, 405-425`.
- Setting: `agentOrchestration.delegateFirst.childSessions`, default `false`. It does not join `ROUTING_KEYS`.

```ts
// delegate-first.types.ts
export const SMALL_EDIT = { files: 1, calls: 2, lines: 40 } as const;
export const REPAIR_WINDOW = { files: 3, lines: 120 } as const;
export const UNKNOWN_CONTENT_LINES = 20;
export const DELEGATE_FIRST_CHILD_SETTING = 'agentOrchestration.delegateFirst.childSessions';
export type DelegateFirstKind = 'child' | 'chat';
export type DelegateFirstMode = 'delegate-first' | 'hands-on';
export interface SessionRef { readonly tabId?: string; readonly sessionId?: string }
export interface EditRequest { readonly files: readonly string[]; readonly lines: number }
export type SpawnFailureCause = 'at-limit' | 'no-ranked-lane' | 'unknown-lane' | 'process-start' | 'permission-denied';
interface LaneRunFacts {
  readonly runKey: string; // `${agentId}:${completedAt}`
  readonly parentId: string; // tab id or SDK session id
  readonly verdict: LaneCompletionVerdict;
  readonly textLane: boolean; // taskKind review, research or plan
  readonly startedAt: number; // AgentProcessInfo.startedAt, epoch ms
}
export interface LaneEndedEvent extends LaneRunFacts { readonly failureClass: LaneFailureClass | null; readonly toolCalls?: number }
export interface LaneChangesEvent extends LaneRunFacts { readonly filesChanged: number | null }
export interface LaneTerminalPort { noteLaneEnded(event: LaneEndedEvent): void; noteLaneChanges(event: LaneChangesEvent): void }
export interface LaneAvailabilitySnapshot { readonly status: 'available' | 'none' | 'unknown'; readonly checkedAt: number | null }
export interface LaneAvailabilitySource { read(): LaneAvailabilitySnapshot; whenFresh(maxWaitMs: number): Promise<LaneAvailabilitySnapshot>; refresh(): void }

// delegate-first-state.ts (pure, no I/O, no clock)
export type OpenReason = { readonly kind: 'lane-no-result' } | { readonly kind: 'spawn-failed'; readonly cause: SpawnFailureCause };
export type GateEvent =
  | { type: 'user-message' } | { type: 'turn-ended' } | { type: 'commit-ok' } | { type: 'commit-failed' }
  | { type: 'lane-ended'; result: LaneEndResult } | { type: 'spawn-failed'; cause: SpawnFailureCause }
  | { type: 'lane-changes'; result: 'success' | 'no-result'; startedAt: number }
  | { type: 'edit-done'; toolUseId: string; at: number } | { type: 'edit-failed'; toolUseId: string };
export type LaneEndResult = 'success' | 'no-result' | 'stopped' | 'text' | 'unproven';
export type EditRefusal = 'second-file' | 'lines' | 'calls' | 'repair-used';
export type EditDecision = { allow: true; via: 'small-edit' | 'repair' } | { allow: false; refusal: EditRefusal };
export function initialGateState(): GateState;
export function phaseOf(state: GateState): 'budget' | 'repair' | 'open';
export function reduceGate(state: GateState, event: GateEvent): GateState;
export function requestEdit(state: GateState, toolUseId: string, edit: EditRequest): { state: GateState; decision: EditDecision };
export function laneEndResult(event: LaneEndedEvent): LaneEndResult;
export function laneChangesResult(event: LaneChangesEvent): 'success' | 'no-result' | null; // null for a text lane, a proven verdict or an unknown count
```

- Acceptance: one test per row of the event table and of the lane-result table. Also: a third call, a second file and line 41 are refused; two parallel requests cannot both use the last call; two completed lanes give two windows; one unproven lane that changed files gives exactly one window; an unproven lane with changed files does not close OPEN when an `edit-done` came after its `startedAt`; a delivered review lane gives a window and keeps OPEN; a 121-line edit is refused in REPAIR; the setting default is `false`.
- Verify: `vj df-state $AS $DF/delegate-first-state.spec.ts`; `vj df-keys libs/backend/platform-core libs/backend/platform-core/src/file-settings-keys.spec.ts`; `ts $AS`; `ts libs/backend/platform-core`.

### Batch 1.2 Shell classifier and write targets (about 10,000 tokens)

- Write: `$DF/shell-write-classifier.ts`, `$DF/shell-write-classifier.spec.ts`, `$DF/write-target.ts`, `$DF/write-target.spec.ts`. No import from batch 1.1.
- Read: section 2 (exempt targets), section 4.

```ts
// shell-write-classifier.ts (pure)
export interface ParsedShellWrite { readonly target: string; readonly cwd: string; readonly lines: number | { readonly linesOfFile: string } }
export interface ShellClassification {
  readonly writes: readonly ParsedShellWrite[];
  readonly uncounted: 'unparsed' | 'formatter' | null; // allowed, no budget
  readonly finishesConflict: boolean; // `--continue` or `--abort` of merge, rebase, cherry-pick, revert
  readonly commit: 'none' | 'plain' | 'masked'; // masked: pipe, `;` or `||` can hide a failure
}
export function classifyShellCommand(command: string, cwd: string): ShellClassification;

// write-target.ts
export type WriteExemption = 'task-docs' | 'scratch' | 'handoff' | 'outside-repository' | 'conflict';
export interface ResolvedWriteTarget { readonly path: string; readonly exemption: WriteExemption | null }
export function resolveWriteTarget(target: string, cwd: string, sessionRoot: string): Promise<ResolvedWriteTarget>;
export function countFileLines(path: string): Promise<number | null>; // null: unreadable or over 1 MB
```

- Acceptance: a table test with the 21 commands of section 4; `>` inside quotes is not a redirect; a heredoc body with `>` or `git commit` is content; `..` and a symlink out of `.ptah/tmp` are not exempt; a worktree of the same repository counts and its own `.ptah/specs` is exempt; another repository is exempt; a folder without git uses the session root; a file with both markers is `conflict`, a file with one is not. File tests use a real temporary git layout.
- Verify: `vj df-shell $AS $DF/shell-write-classifier.spec.ts $DF/write-target.spec.ts`; `ts $AS`.

### Batch 1.3 Host service (about 8,000 tokens)

- Write: `$DF/delegate-first.service.ts`, `$DF/delegate-first.service.spec.ts`, `$AS/src/lib/di/tokens.ts` (`SDK_DELEGATE_FIRST_SERVICE: Symbol.for('SdkDelegateFirstService')`).
- Read: batch 1.1 exports; `next-turn-reminder.queue.ts:1-60`; `state-storage.interface.ts:12-30`.

```ts
@injectable()
export class DelegateFirstService implements LaneTerminalPort {
  constructor(
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY) resolved: Pick<SessionIdResolvedCallbackRegistry, 'register'>,
    @inject(TOKENS.LOGGER) logger: Logger,
    @inject(PLATFORM_TOKENS.STATE_STORAGE, { isOptional: true }) storage?: IStateStorage,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true }) workspace?: IWorkspaceProvider,
  );
  begin(tabId: string, kind: DelegateFirstKind): void; // replaces the record and state of a reused tab
  inherit(source: SessionRef, target: SessionRef): void; // copies kind and override, not the counters
  isActive(ref: SessionRef): boolean; // override, else setting for kind; `chat` is off here
  noteUserMessage(ref: SessionRef): void;
  noteLaneEnded(event: LaneEndedEvent): void; // ignores a repeated runKey
  noteLaneChanges(event: LaneChangesEvent): void;
  noteSpawnFailure(callerId: string, cause: SpawnFailureCause): void;
  connectAvailability(source: LaneAvailabilitySource): void;
  availability(): LaneAvailabilitySnapshot; // `unknown` when nothing is connected
  availabilityWhenFresh(maxWaitMs: number): Promise<LaneAvailabilitySnapshot>;
  apply(ref: SessionRef, event: GateEvent): void;
  request(ref: SessionRef, toolUseId: string, edit: EditRequest): EditDecision;
  openReason(ref: SessionRef): OpenReason | null;
  takeNotice(ref: SessionRef): boolean; // true once per user message
}
```

- Storage key `ptah.delegateFirst.sessions`: `{ version: 1, sessions: { [sessionId]: { kind, override?, at } } }`, newest 300. Damaged data reads as empty.
- Acceptance: tab id and SDK id reach the same record after the resolve event; a new service on the same storage finds the record with a fresh state; an unknown id is ignored; the setting `false` turns a running child off at once; child A then chat B in one tab, and the opposite order: each session keeps its own mode and its saved record is unchanged; the case of 2026-12-23 (snapshot `available`, then `{ verdict: 'failed', failureClass: 'infrastructure', toolCalls: 0 }`) gives OPEN; a user message after that keeps OPEN.
- Verify: `vj df-service $AS $DF/delegate-first.service.spec.ts`; `ts $AS`.

### Batch 1.4 Hooks (about 9,000 tokens)

- Write: `$DF/delegate-first-hooks.ts`, `$DF/delegate-first-hooks.spec.ts`, `$DF/delegate-first-text.ts`.
- Read: exports of 1.1 to 1.3; `command-center-tools.ts:40-73`; section 6.

```ts
export interface DelegateFirstHooks {
  readonly preToolUse: HookCallbackMatcher;
  readonly postToolUse: HookCallbackMatcher;
  readonly postToolUseFailure: HookCallbackMatcher;
  readonly stop: HookCallbackMatcher;
  /** Reports a denied ptah_agent_spawn. Returns the result unchanged. */
  watchPermission(callback: CanUseTool): CanUseTool;
}
export function createDelegateFirstHooks(deps: {
  readonly service: DelegateFirstService;
  readonly ref: () => SessionRef; // hook input `session_id` fills a missing sessionId
  readonly sessionRoot: string;
  readonly logger: Pick<Logger, 'warn' | 'debug'>;
}): DelegateFirstHooks;
export function isSpawnTool(name: string): boolean; // with or without the `mcp__ptah__` prefix
```

- Acceptance: each check of the order in section 2; read and exempt calls also call `availability()`; the first 600-line `Write` after 20 idle minutes is refused when a lane is available, and allowed when the refresh takes more than 2 s; a write in OPEN sends `edit-done`; a successful `git rebase --continue` clears the conflict set; the exact texts of section 6; the notice appears once per user message; `agent_id` calls are not counted; a spawn that starts and then fails, with its completion as a new prompt, allows the next 300-line `Write`; a failed `git commit` opens one window, a successful one does not; a background commit is not COMMIT_OK; a denied edit is released at `Stop`; a denied spawn opens the gate, an interrupted one does not; an exception allows the call and logs `warn`; a conflict file stays exempt until COMMIT_OK or a successful `--continue` or `--abort`.
- Verify: `vj df-hooks $AS $DF/delegate-first-hooks.spec.ts`; `ts $AS`.

### Batch 1.5 Wiring in agent-sdk and Electron check (about 7,000 tokens)

- Write: `$AS/src/lib/di/register.ts`, `$AS/src/index.ts`, BUILDER, `$AS/src/lib/helpers/sdk-query-options-builder.delegate-first.spec.ts` (new), `apps/ptah-electron/src/di/expected-resolvable.ts`.
- Read: BUILDER 1470-1530, 1725-1760, 1851-1895, 2095-2105; `register.ts:465-485`; `expected-resolvable.ts:135-150`.
- `register.ts`: singleton `DelegateFirstService` under the token, next to `SDK_POST_TOOL_USE_CALLBACK_REGISTRY` (476).
- `index.ts`: export `DelegateFirstService`, the types of batch 1.1 and `classifyShellCommand` (for pull request 3).
- BUILDER: (a) last optional constructor parameter `@inject(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, { isOptional: true }) delegateFirst?`. (b) Before `canUseToolCallback` (1748), create the hooks only when `mcpServerRunning`, `mcpToolProfile !== 'apps'`, `sessionRole !== 'command-center'` and the phase denials have no spawn tool; wrap the callback with `watchPermission`. (c) After the `hooks.PreToolUse` array (1885), append the four matchers to their events.
- Acceptance: hooks are present for a normal session and absent for each of the four exclusions; existing `PreToolUse` entries keep their order; a build without the service is unchanged; the Electron container resolves the token.
- Verify: `vj df-builder $AS $AS/src/lib/helpers/sdk-query-options-builder.delegate-first.spec.ts $AS/src/lib/helpers/sdk-query-options-builder.spec.ts`; `vj df-electron apps/ptah-electron apps/ptah-electron/src/di/container.smoke.spec.ts`; `ts $AS`; `ts apps/ptah-electron`.

### Batch 1.6 Changed-file count of a lane (about 6,000 tokens)

- Write: `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts`, its `.spec.ts`, `$CA/lane-completion-outcome.ts`, its `.spec.ts`.
- Read: recorder 76-79, 188-262, 336-365; `lane-completion-outcome.ts:98-120` and its `recordLaneCompletion` call.
- Contract: `LaneCompletionTransient.onChanges?: (filesChanged: number | null) => void`. `recordLaneCompletion` calls it once: with `changes.filesChanged` from `settle()`, or with `null` when there is no run, the capture failed, or `overlapped` is `true` and the count is not 0 (the files can belong to another lane; a 0 is reliable). `enqueueLaneCompletionOutcome` gets a last optional parameter `onChanges` and passes it on.
- Acceptance: 0, 2 and unknown changes give 0, 2 and `null`; an overlapped run with 5 files gives `null`, with 0 files gives 0; each completion gives one call; a throwing callback still writes the row; without a recorder the callback is not called.
- Verify: `vj df-changes libs/backend/lane-outcomes libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.spec.ts`; `vj df-outcome $CR $CA/lane-completion-outcome.spec.ts`; `ts libs/backend/lane-outcomes`; `ts $CR`.

### Batch 1.7 Lane terminal event (about 7,500 tokens; after 1.5 and 1.6)

- Write: `$CA/lane-terminal-event.ts` (new), its `.spec.ts` (new), NOTIFIER, `$CR/src/lib/di/register.ts`.
- Read: NOTIFIER 433-460, 587-650, 1391-1415; `lane-failure-class.ts:13-45`; `register.ts:370-403`.

```ts
export function laneEndedEvent(info: AgentProcessInfo, signal: LaneCompletionSignal,
  context: Pick<LaneCompletionContext, 'authMatched' | 'rateLimited' | 'infrastructureMatched' | 'toolCalls'>,
  runKey: string, parentId: string): LaneEndedEvent; // failureClass from classifyLaneFailureClass
```

- NOTIFIER: last constructor parameter `terminalPort: () => LaneTerminalPort | null = () => null`. In `signalOnce`, directly after `parentSessionId` is resolved (598) and **before** the `skipAcknowledged` check, call `noteLaneEnded` when `firstSignal` and a parent exist. Reason: a parent that already read the lane returns early at the check. Pass `onChanges` to `enqueueLaneCompletionOutcome` and call `noteLaneChanges` from it. A port error is logged and never stops the completion.
- `register.ts`: `() => c.isRegistered(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, true) ? c.resolve(...) : null`.
- Acceptance: one event per ending, none on replay; a lane acknowledged during `buildSignal` still gives the event; a connection-refused run gives `failed`, `infrastructure`, 0 tool calls; after a handoff the event names the successor; `starting` followed by a failure gives an event; no port gives today's behavior.
- Verify: `vj df-terminal $CR $CA/lane-terminal-event.spec.ts $CA/lane-completion-notifier.service.spec.ts`; `ts $CR`.

### Batch 1.8 Spawn failure causes (about 8,000 tokens; after 1.5)

- Write: `$CE/mcp-core/spawn-failure-cause.ts` (new), its `.spec.ts` (new), DISPATCHER.
- Read: DISPATCHER 420-445, 898-915, 1410-1445, 1700-1775; section 5.

```ts
export function spawnFailureCause(failure: unknown, refusedAtLimit: boolean): SpawnFailureCause | null;
```

- DISPATCHER: optional dependency `noteSpawnFailure?: (callerSessionId: string, cause: SpawnFailureCause) => void` in the handler dependencies. One call directly after `const failure` is set, with `failure instanceof SpawnGateRefusal` as the second argument, only when `laneSessionId` is `undefined` and `callerSessionId` exists.
- Acceptance: one test per row of the table in section 5, with all ten `SpawnRouteRefusalCode` values; through the handler, invalid arguments and a lane caller report nothing, and a limit refusal reports `at-limit` once.
- Verify: `vj df-spawn $VT $CE/mcp-core/spawn-failure-cause.spec.ts $CE/mcp-core/protocol-dispatcher.spec.ts`; `ts $VT`.

### Batch 1.9 Availability snapshot (about 7,000 tokens; after 1.8)

- Write: `$CE/lane-availability-snapshot.ts` (new), its `.spec.ts` (new), `$CE/mcp-http/http-mcp-server.service.ts`.
- Read: section 3; `agent-limit.state.ts` (`laneBlock`, `laneHealthBlock`); `http-mcp-server.service.ts:245-265, 330-345`.

```ts
export const SNAPSHOT_MAX_AGE_MS = 15 * 60_000;
export const SNAPSHOT_REFRESH_MS = 60_000;
export class LaneAvailabilitySnapshotStore implements LaneAvailabilitySource {
  constructor(agent: Pick<AgentNamespace, 'list' | 'limits'>, logger: Pick<Logger, 'debug'>, now?: () => number);
  read(): LaneAvailabilitySnapshot;
  whenFresh(maxWaitMs: number): Promise<LaneAvailabilitySnapshot>; // never rejects
  refresh(): void; // single flight, never throws
}
```

- `http-mcp-server.service.ts`: last optional constructor parameter `SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE`. After `this.ptahAPI = this.apiBuilder.build()` (263), call `connectAvailability(new LaneAvailabilitySnapshotStore(this.ptahAPI.agent, this.logger))`. Add `noteSpawnFailure` to the dependencies near 341. Electron registers this server in `phase-3-storage.ts:162`.
- Acceptance: all lanes blocked, unhealthy, disabled or not installed gives `none`; one lane at 97% gives `available`; an unknown limit gives `available`; a rejected `list` or an undefined `limits` gives `unknown`; a value older than 15 minutes reads as `unknown` from `read()`; `whenFresh` returns the refreshed value, or `unknown` after `maxWaitMs`; the last value stays in use during a refresh; `read()` starts at most one refresh and awaits nothing.
- Verify: `vj df-snapshot $VT $CE/lane-availability-snapshot.spec.ts $CE/mcp-http/http-mcp-server.service.spec.ts`; `ts $VT`.

### Batch 1.10 Chat wiring (about 9,000 tokens; after 1.5)

- Write: `$RH/src/lib/chat/session/user-lane-submission-recorder.ts`, its `.spec.ts`, CHAT, `$RH/src/lib/chat/session/chat-session.delegate-first.spec.ts` (new), `$RH/src/lib/handlers/session-rpc.handlers.ts`, `$RH/src/lib/handlers/session-rpc.fork-delegate-first.spec.ts` (new).
- Read: the recorder; CHAT 700-712, 1455-1482, 1785-1812, 1880-1940, 2322-2333; `session-rpc.handlers.ts:1925-1940`; section 1.
- Recorder: last optional constructor parameter, the service. In `note()`, call `noteUserMessage({ tabId, sessionId })` first, before the `registry` check, and skip a repeated `clientMessageId`. `noteChat` already ignores `origin: 'generated'`. This one place covers all user messages of gated chats (exceptions: section 1, "Who is never gated").
- CHAT: last optional constructor parameter, then three calls: `begin(tabId, 'child')`, `begin(tabId, 'chat')`, `inherit(...)` (section 1).
- `session-rpc.handlers.ts`: `inherit` after a successful fork, with the service as last optional constructor parameter.
- Acceptance: a child start records `child`; a user message to an idle or busy child does not restart the query or return `sessionRolePending`; only a user message resets the small edit, not a peer or generated message; handoff and fork copy the record; a reused tab loses it.
- Verify: `vj df-chat $RH $RH/src/lib/chat/session/user-lane-submission-recorder.spec.ts $RH/src/lib/chat/session/chat-session.delegate-first.spec.ts $RH/src/lib/handlers/session-rpc.fork-delegate-first.spec.ts $RH/src/lib/chat/session/chat-session-agent-child.spec.ts $RH/src/lib/chat/session/chat-session-persona-resume.spec.ts`; `ts $RH`.

## 9. Pull request 2: Hands-on switch, settings, default on

One RPC, `chat:delegateFirst` with `{ tabId, sessionId?, set?: DelegateFirstMode }`, returns `{ mode: 'delegate-first' | 'hands-on' | 'unavailable' }`. The renderer reads it when a tab is shown and after a click. `TabState`, `chat:start` and `chat:continue` do not change.

| Batch | Write set | Acceptance |
| --- | --- | --- |
| 2.1 Contract | `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`, `libs/shared/src/lib/types/rpc.types.ts` (near 1323 and 4006), `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts` (near 43), `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts` (near 342) | Type checks and the registry specs pass |
| 2.2 Service | `$DF/delegate-first.service.ts`, its `.spec.ts`, `$DF/delegate-first-text.ts`, `libs/backend/platform-core/src/file-settings-keys.ts` and `.spec.ts` (`...delegateFirst.normalChats`, default `false`) | `setMode(ref, mode)` works during a turn and before the first message of a tab; `chat` follows the new setting; the refusal adds "The user can select Hands-on for this chat." |
| 2.3 Succession | `child-chat-session-host.port.ts` (`continuesTabId?`), `session-spawner.service.ts`, `session-spawner.succession.spec.ts` in `$CR/src/lib/session-children/` | A successor keeps `override` |
| 2.4 Handler (after 2.1 to 2.3) | `$RH/src/lib/handlers/chat-rpc.handlers.ts`, `chat-rpc.schema.ts`, `chat-rpc.delegate-first.spec.ts` (new); in `../chat/session/`: `child-chat-session-host.adapter.ts`, its `.spec.ts`, CHAT | Codex and provider-session chats return `unavailable`; the adapter passes `continuesTabId` |
| 2.5 Composer | `libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts` and `.spec.ts`; `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts` and `.spec.ts` | One control in the existing popover (D17), hidden for `unavailable` and Command Center tabs |
| 2.6 Settings | `libs/frontend/chat/src/lib/settings/ptah-ai/`: `delegate-first-setting.component.ts` and `.spec.ts` (new), `decision-matrix-page.component.ts`, `.html`, `.spec.ts` | Two toggles in the "Routing controls" card |
| 2.7 Default on (last, D6) | `libs/backend/platform-core/src/file-settings-keys.ts`, `.spec.ts` | `childSessions` default is `true`. Decide if both settings join the export list (`settings-export.types.ts:90`) |

Verify: `vj` and `ts` for each changed project with the specs above. After template changes the coordinator runs `npm run verify -- -t typecheck-templates -p ptah-extension-webview` and the mandatory Electron visual check (composer and settings card, both themes, images in the pull request).

## 10. Pull request 3: numbers and migration

Two separate numbers, "Lane runs" and "Direct edits", not a ratio (M5). Event kinds: `direct-edit` and `delegate-refusal` only (D17). A row holds the event id, kind, session id, workspace root and time. It holds no text or path (R9).

| Batch | Write set | Acceptance |
| --- | --- | --- |
| 3.1 Schema | `libs/shared/src/lib/types/routing-bypass.types.ts`; in `libs/backend/persistence-sqlite/src/lib/migrations/`: `0105_routing_bypass_direct_work.ts`, its `.spec.ts` (new), `index.ts` | 104 is the last version on this base; read the next free number again before the merge. Rebuild with `RENAME TO` as in `0094_task_end_retired_reason.ts`; rows and both indexes stay |
| 3.2 Refusal event | `$DF/delegate-first.service.ts`, `.spec.ts` | `onRefusal(listener): () => void`, payload without paths |
| 3.3 Store and collection (after 3.1, 3.2) | `libs/backend/lane-outcomes/src/lib/bypass/`: `routing-bypass-recorder.service.ts`, `.spec.ts`, `sqlite-routing-bypass.store.ts`, `.spec.ts`, `routing-bypass-reader.service.ts`, `subscribe-routing-bypass.ts`, `subscribe-routing-bypass.direct-work.spec.ts` (new) | Main-thread writes count, with unparsed shell writes and formatters; subagent calls and `.ptah/specs/**` do not |
| 3.4 Display (after 3.1) | `$RH/src/lib/handlers/routing-evidence-rpc.handlers.spec.ts` (fixture near 265); in `libs/frontend/chat/src/lib/settings/ptah-ai/`: `decision-matrix-dashboard.model.ts`, `.model.spec.ts`, `.fixtures.ts`, `decision-matrix-page.component.html`, `.spec.ts` | Two numbers; `bypass: null` shows no numbers. Visual check in both themes |

Verify: as in section 9.

## 11. Accepted gaps

1. Built-in subagents can edit without a limit. They are recorded as `subagent` (D7).
2. Unparsed shell writes, `git apply` and scripts that write files are allowed and only counted (D16).
3. A failure behind a pipe or in the background is not seen (D20). A failed background push gives no window.
4. OPEN stays until a lane succeeds, also when the agent never starts a lane again.
5. A lane started only to fail, or with a deliverable that cannot exist, opens the gate.
6. When lanes of other sessions fill all slots, the gate stays closed until one ends (D15).
7. An adapter start error with an unknown form keeps the gate closed; the log has its name.
8. A policy refusal that arrives after the `starting` reply looks like a failed lane and opens the gate.
9. A Claude settings deny rule for `ptah_agent_spawn` does not reach `canUseTool`, so it does not open the gate.
10. Codex and provider-session chats are not gated.
11. Counters, windows and OPEN are lost at an app restart.
12. When the parent reads an unproven lane during `buildSignal`, LANE_CHANGES is lost. The session keeps the window of that lane.
13. A send that fails after the host recorded it has already reset the small edit.
14. Edits by a built-in subagent do not count as direct edits, so they can give an unproven lane credit for changed files and close OPEN.

## Decisions

| Decision | Evidence | Reversible |
| --- | --- | --- |
| The role is a backend record; the RPC schema stays closed | D18; `chat-rpc.schema.ts:83, 131, 204` accepts only `command-center` | Yes |
| The record is saved in `STATE_STORAGE` | Section 1; PR 2000 changes the metadata store | Yes |
| USER_MESSAGE comes from `UserLaneSubmissionRecorder`. For a queued follow-up it arrives a little before delivery | CHAT 2713; it is the host record of real user messages | Yes |
| Conflicts are found by markers in the file, not by `MERGE_HEAD` | Section 2 | Yes |
| A stopped lane gives a window, not OPEN | Else the agent could stop its own lane to open the gate | Yes |
| Text lanes (review, research, plan) with 0 changed files do not open the gate | D21 is about lanes that must change files | Yes |
| All limit-gate blocks count as `at-limit`, also `health` | D15 | Yes |
