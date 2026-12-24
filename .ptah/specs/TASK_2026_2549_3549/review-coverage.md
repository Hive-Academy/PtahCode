# Audit of existing reviews, PR 1974 (audit only, no new review)

Tree state read: working tree with the staged merge of origin/main; branch head 6e7c2deea3.
CLOSED = a later report says fixed, or current code read in this audit removes the failure (nothing was run).
Fix reports and coordinator responses were not used as proof. "High" is counted as Major.
`ns` = scope not stated in the header lines read (long reports were not always read whole). C/M = Critical+Blocker / Major+Serious+High.
Paths: S = .ptah/specs/TASK_2026_2549_3549, T = .ptah/tmp, E = apps/ptah-electron/src/di/pi.

## A. Coverage

| Report | What it read | Final verdict | C/M |
|---|---|---|---|
| S/requirements-review | requirements (context.md, task-description.md) | REVISE | 1/6 |
| S/requirements-review-2 | revised requirements | APPROVED | 0/0 |
| S/architecture-review | plan, prompt, scorecard vs task-description rev 4 | REVISE | 3/5 |
| S/architecture-review-2 | revised plan docs, decisions 17-21 | APPROVED | 0/0 |
| S/review-1a | commit 552028cd61 | APPROVED | 0/0 |
| S/review-1bcf | uncommitted 1B, 1C, 1F | 1C REVISE, others approved | 0/1 |
| S/review-1de-2b | uncommitted 1D, 1E, 2B files | REVISE | 0/4 |
| S/rereview-phase1 | phase 1 fix round | all APPROVED | 0/0 |
| S/review-2a | native bridge and first prompt (ns) | REVISE | 0/2 |
| S/rereview-2a | ccc32c90fc / 0078bffd60 | APPROVED | 0/0 |
| S/review-2c | uncommitted `git diff HEAD`, lane policy | REVISE | 0/2 |
| S/review-2dh | uncommitted tree, Electron host | REVISE | 0/2 |
| S/review-2dw | tree, worker, bridge, pins | REVISE | 0/1 |
| S/rereview-2d | 2D fix round files and diffs | APPROVED | 0/0 |
| S/review-3a-2cfix | tree, pi-connection and 2C fixes | 3A REVISE, 2C APPROVED | 0/1 |
| S/review-live-2d | 2D runtime fixes and live e2e (ns) | A APPROVED, B REVISE | 0/0 (moderates) |
| S/review-live-fixes-codex | live-test fixes (ns) | Request changes | 0/1 |
| S/review-live-fixes-codex-2 | revised test | Approve | 0/0 |
| S/review-renderer-codex | renderer changes (ns) | Request changes | 0/2 |
| S/review-renderer-codex-2 | renderer fix round (ns) | Request changes (Medium/Low only) | 0/0 |
| S/review-renderer-codex-3 | renderer and host fixes (ns) | Approve | 0/0 |
| S/review-resume-claude | uncommitted resume diff | APPROVED | 0/0 |
| S/review-resume-codex | 20 files, uncommitted HEAD diff | REVISE | 0/2 |
| S/review-small-codex | scoped HEAD diff | REVISE | 0/4 |
| S/rereview-small-codex | HEAD diff and callers | REVISE | 0/2 |
| S/final-small-codex | follow-up of the above (ns) | REVISE | 0/2 |
| S/review-parse5-codex | 7e3fac4a06 | Approve | 0/0 |
| S/review-dilint-fix-codex | 16b38efddf | Approve | 0/0 |
| S/review-epipe-codex | a diff (ns) | Approve | 0/0 |
| S/review-error-event-codex | Pi failed-turn error (ns) | Approve after two Pi-only fixes | 0/0 |
| S/review-git-settings | rounds up to a234e04a09 | approved (round three) | 0/0 |
| S/review-pi-banner-cache-codex | banner and auth cache (ns) | one low finding | 0/0 |
| S/review-pi-native-tools-codex | fab80b71cd..a89464e3b4 | fix before shipping | 0/3 |
| S/review-pi-switch-codex | uncommitted switch-removal diff | Request changes | 0/3 |
| S/review-unsloth-codex | b03788e25b..22932a3372 (8 commits) | Request changes | 2/3 |
| S/review-tab-fixround-claude | tab routing and history fix round (ns) | APPROVED | 0/0 |
| S/review-r2-a-claude | round 2 lane A (ns) | REVISE | 1/1 |
| S/review-r2-approval-cards | 7d1897fede..HEAD, then diff from c7a1e9353d, then Windows rewind | Approve (third round) | 0/1 |
| S/review-r2-b-claude | round 2 lane B, fork and rewind (ns) | NEEDS_REVISION | 0/2 |
| S/review-r2-d-claude | round 2 lane D (ns) | APPROVED after fixes | 0/2 |
| S/review-r2-mcp-hooks-codex | Pi MCP and hooks (ns) | findings, no approval | 0/2 |
| S/review-r2-plan-wiring-codex | uncommitted plan and wiring diff | findings, no approval | 0/2 |
| S/review-round1-chat | snapshot chat.diff vs 78bc0c06bb | REVISE | 0/2 |
| S/review-round1-chat2 | snapshot chat2.diff vs 78bc0c06bb | REVISE | 0/2 |
| S/review-round1-child | snapshot child.diff, base 78bc0c06bb | NEEDS_REVISION (minors) | 0/0 |
| S/review-round1-child2 | snapshot child2.diff vs 78bc0c06bb | NEEDS_REVISION | 0/1 |
| S/review-round1-childstart | session-spawner, pi-tools, pi-child.spec ranges | APPROVE | 0/0 |
| S/review-round1-final | fixed copy /tmp/pi-review-r1 vs 78bc0c06bb | NEEDS_REVISION | 1/3 |
| S/review-round1-settings | settings diff and new files (ns) | REVISE | 1/5 |
| S/review-round1-settings-2 | fix snapshot fix.diff | REVISE | 1/0 |
| S/review-lastfix | /tmp/pi-review-r2 + FIXES.diff | NEEDS_REVISION | 0/2 |
| S/review-whole | /tmp/pi-review-r2 FULL-code.diff + specs folder | NEEDS_REVISION | 1/1 |
| S/review-wholefix | /tmp/pi-review-r3/FIXES.diff (card files skipped) | APPROVE | 0/0 |
| S/review-wholefix-2 | /tmp/pi-review-r4/FIXES.diff | REVISE (1 moderate) | 0/0 |
| S/review-wholefix-3 | two fixes of wholefix-2 | Approve | 0/0 |
| T/review-effort | e3ee618d40, ab0a81f0d7 | changes needed (Medium) | 0/0 |
| T/review-pi-text | user-facing Pi text (ns) | Changes needed (Medium) | 0/0 |
| T/review-packed-pi | packed-app check (ns) | Changes needed (Medium) | 0/0 |
| T/review-packed-pi-2 | second round (ns) | Changes needed (Medium) | 0/0 |
| T/review-git-config-fix | 03ff10bb6b, work tree, a234e04a09 | approve (third round) | 1/1 |
| T/review-home | 61d10797ef | Changes needed | 0/1 |
| T/review-home-2 | 61d10797ef, c4cb9f6da2 | Approve | 0/0 |
| T/review-three-fixes | dcd7f98a08, d294f8ecce, 277ef189ae | Changes needed (Medium) | 0/0 |
| T/review-mac-timeout | b3b5f8a2 | Approve | 0/0 |
| T/review-own-fixes | uncommitted fix diff (937 lines) | Request changes | 0/2 |
| T/review-process-fix | uncommitted diff in E | NEEDS_REVISION | 0/2 |
| T/review-renderer-fix | uncommitted `git diff HEAD` | APPROVED | 0/0 |
| T/review-second | second-review.diff vs ab0a81f0d7 (40 paths) | Changes needed | 0/3 |
| T/review-third | uncommitted source over ab0a81f0d7 | Changes needed | 0/1 |
| T/review-lanes | lanes-review.diff (worktree) | Changes needed | 0/5 |
| T/review-cwd | uncommitted piCwd and deletion diff | REVISE | 0/2 |
| T/review-fourth | ns, static, no security review | Request changes (2 High, 1 Medium) | 0/2 |
| T/review-fifth | six changed suites (ns) | Request changes (Medium) | 0/0 |
| T/review-sixth | fifth fixes, 7dbab1287a | Request changes (Medium) | 0/0 |
| T/review-seventh | ac66ec188f | Approve | 0/0 |
| T/review-merge | 7dbab1287a, 507ffe24db, c56231a20e | Approve | 0/0 |
| T/review-ci-fix | uncommitted CI fix | Request changes (Medium) | 0/0 |
| T/review-ci-fix-2 | uncommitted diff | Approve | 0/0 |
| T/review-ci-fix-3 | 695f5f65df, 75fdc1b540 | Approve | 0/0 |
| T/review-rights-order | card field order (ns) | Approve | 0/0 |
| T/review-fixes | 75fdc1b540..head before 072503812c | NEEDS_REVISION | 0/4 |
| T/review-fixes-2 | 072503812c, merge 5054d3fd16, 078aa51a63 | NEEDS_REVISION | 0/2 |
| T/fresh/credentials | origin/main...HEAD (75fdc1b540), its area files | Request changes | 0/1 |
| T/fresh/lanes | same, lanes area | Request changes | 0/2 |
| T/fresh/permissions | same, permissions area | Request changes | 0/2 |
| T/fresh/process1 | same, process area part 1 | Request changes | 0/2 |
| T/fresh/process2 | same, process area part 2 | Request changes | 0/3 |
| T/fresh/rpc | same, rpc area | Request changes | 0/1 |
| T/fresh/session | same, session area | Request changes | 0/1 |
| T/fresh/ui | same, ui area | Request changes | 0/1 |
| .ptah/specs/TASK_2026_2594_6a40/approval-card-rereview.md | c151291061, the same patch as 078aa51a63 (37 focused tests passed) | APPROVED | 0/0 |
| S/review-phase1-uncovered | 44585b69ab, 652f289c8d, 2c06de0765, 6e7c2deea3; the merge conflict resolutions and safe-git.ts at d7d40e6903 (static read; parts not read are listed there) | NEEDS_REVISION | 1/0 |

T/areas/*.review.md and *.security.md (12-22 area reviews) are checked in section B, "Area reviews".

## B. Findings

### Fresh reviews (13 Major)

| # | Finding | Status | Proof |
|---|---|---|---|
| F1 | credentials: pricing update blocks Anthropic chat | CLOSED | E/pi-settings.ts:196-198 and libs/shared/src/lib/utils/pricing.utils.ts:810-814 read the bundled DEFAULT_MODEL_PRICING, not the runtime map (:120-124) |
| F2 | lanes: successor loses Pi policy | CLOSED | T/review-fixes.md:69 |
| F3 | lanes: watchdog replay skips Pi approval | CLOSED | T/review-fixes.md:69 |
| F4 | permissions: plan approval keeps plan-mode tools | CLOSED | E/pi-composition.ts:754-770, :1343-1344; E/pi-runtime.ts:299-302 sends the new catalog |
| F5 | permissions: completed MCP action reported failed | CLOSED | E/pi-mcp.ts:324-337 returns the result with an advisory |
| F6 | process1: worker crash leaves command running | CLOSED | E/pi-isolation.ts:207 exit handler, :257 stopWorkerShellsAsync |
| F7 | process1: failed consent write restores approval | CLOSED | E/pi-connection.ts:897-905 revokes on a value-revision mismatch at start |
| F8 | process2: Stop leaves nested process groups | CLOSED | E/pi-worker-shells.ts:49-58, :71-73 abort calls stopWorkerShells(tag) |
| F9 | process2: abrupt exit abandons detached shell | CLOSED | E/pi-isolation.ts:207, :257 |
| F10 | process2: queued approval dispatches after Stop | CLOSED | E/pi-runtime.ts:917-933 send guard (turn, cancelling, call, abort) |
| F11 | rpc: typed slash command fails on open | CLOSED | libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-options.ts:17 |
| F12 | session: rewind/fork targets wrong prompt | CLOSED | T/review-fixes.md:21 (text-match fallback removed) |
| F13 | ui: compact mode approves unseen inputs | CLOSED | T/review-fixes.md:30 (compact card moved to needsFullApprovalCard) |

### T/review-fixes and T/review-fixes-2

| # | Finding | Status | Proof |
|---|---|---|---|
| M1 | extra OWNER variable in shells | CLOSED | T/review-fixes-2.md:30 |
| M2 | rewind fails on first prompt | CLOSED | T/review-fixes-2.md:31 |
| M3 | notification/voice grant without inputs | CLOSED | T/review-fixes-2.md:35; command center part is F2-2 below |
| M4 | Windows orphan query breaks chat | CLOSED | T/review-fixes-2.md:32 |
| F2-1 | Session Inspector allows from preview | CLOSED | libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-request-panel.component.ts:18, :204-209 |
| F2-2 | Command Center dead Approve button | CLOSED | libs/frontend/command-center: command-center-voice.service.ts:640-641 (browser approve kept), command-pending-input.component.ts:78, :182 (Open in chat) |

### The six required round reports

| Report: finding | Status | Proof |
|---|---|---|
| lastfix 1: card hides lane/tool values | CLOSED | S/review-renderer-codex-2.md (structured arguments kept as JSON); card :181 flattens options, configuredAgent; E/pi-gate.ts:192 'agent default' |
| lastfix 2: shell card cut at 40 chars | CLOSED | S/review-renderer-codex.md "Other checks" (command, cwd, timeout, rights reachable) |
| r2-a Blocking: ptah.files.* fails | CLOSED | libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts:393 returns a relative path |
| r2-a Serious: large screenshot fails call | CLOSED | E/pi-composition.ts:262, E/pi-images.ts:70 fitToolImages |
| r2-b S1: rewind stops half done | CLOSED | S/review-r2-b-claude.md:76 |
| r2-b N1: Windows 8.3 names skip card | CLOSED | E/pi-operations.ts:129-138 |
| round1-final B1: local chat fails with skills | CLOSED | S/review-lastfix.md answer 3 (fixed for 32,768 windows; 8,192 case stays a minor) |
| round1-final M1: slash command raises mode | CLOSED | S/review-lastfix.md answer 2 |
| round1-final M2: card omits resolved values | CLOSED | through lastfix 1 and 2 |
| round1-final M3: mode change misses running lanes/children | OPEN | accepted by decisions.md row 45 (running lanes keep their mode); behavior not changed |
| round1-child2 M1: registry update refuses stop | CLOSED | S/review-round1-final.md answer 1 (generation per tab ID) |
| whole B1: enforce routing drops Pi lane | CLOSED | S/review-wholefix.md:7 |
| whole M1: failed inference loses cost/coverage | CLOSED | S/review-wholefix-2.md "Fixed" item 2; wholefix-3 |

### All other reports with non-approval or Critical/Major findings

| Report: finding | Status | Proof |
|---|---|---|
| requirements-review: 1 Blocking + 6 Serious (items 1-7) | CLOSED (7) | S/requirements-review-2.md items 1-11 (4 and 6 "mostly") |
| architecture-review: B1-B3, S1-S5 | CLOSED (8) | S/architecture-review-2.md finding status table |
| 1bcf 1C S1: short key | CLOSED | S/rereview-phase1.md:24 |
| 1de-2b S1, S2, S3, S4 | CLOSED (4) | S/rereview-phase1.md:48-51 |
| 2a S1, S2 | CLOSED (2) | S/rereview-2a.md:11-12 |
| 2c S1, S2 | CLOSED (2) | S/review-3a-2cfix.md Part 2 table |
| 2dh S1, S2 | CLOSED (2) | S/rereview-2d.md:11-12 |
| 2dw S1 | CLOSED | S/rereview-2d.md:13 |
| 3a S1: unrelated secret revokes grants | CLOSED | S/review-2dh.md:49 |
| live-fixes-codex High | CLOSED | S/review-live-fixes-codex-2.md:3,7 |
| renderer-codex High 1, High 2 | CLOSED (2) | S/review-renderer-codex-2.md "other fixes hold"; -3 "Verified fixes" |
| resume-codex Major 1: live turn shown interrupted | CLOSED | E/pi-history.ts read(binding, host) at :1622 consults host writers |
| resume-codex Major 2: FIFO blocks main | CLOSED | E/pi-history.ts:928 O_NONBLOCK, NOFOLLOW |
| small-codex Major 1, 2, 4 | CLOSED (3) | S/rereview-small-codex.md items 1, 2, 4 |
| small-codex Major 3: save undoes switch-off | CLOSED | switch removed: no `ptah-pi.enabled` in E |
| rereview-small Major: refused send moves route | CLOSED | S/review-tab-fixround-claude.md:28-30 |
| rereview-small Major: lookup publishes uncommitted | CLOSED | S/final-small-codex.md item 2 |
| final-small Major: switch-off during queued writes | CLOSED | switch removed (as above) |
| final-small Major: resume without tab, refused send | CLOSED | S/review-tab-fixround-claude.md:28 (refusal leaves tab and host map unchanged) |
| pi-native High 1: Unicode space filename | CLOSED | E/pi-operations.ts:184 |
| pi-native High 2: shell survives plan switch | CLOSED | E/pi-composition.ts:829, :858-864 |
| pi-native High 3: timeout strands shell | CLOSED | E/pi-isolation.ts:257, :302 host stops tagged shells |
| pi-switch High 1: uncommitted model wins | CLOSED | E/pi-composition.ts:1549-1556 |
| pi-switch High 2: failed consent write blocks recovery | CLOSED | E/pi-settings.ts:175, E/pi-connection.ts:338 recover() |
| pi-switch High 3: malformed selection keeps grants | CLOSED | E/pi-connection.ts:301-311 (a choice that fails choiceSchema shuts Pi down), :882-889 (watcher); E/pi-composition.ts:546-554 |
| unsloth Blocker 1: model list ignores address | CLOSED | T/review-lanes.md "Security M1 and m1 fixed"; T/review-third.md item 5 |
| unsloth Blocker 2: saved key follows new address | OPEN | report's coordinator response: no change (by design); no fix |
| unsloth Major: missing Studio key looks configured | OPEN | same: no change (shared fallback rule); no fix |
| unsloth Major: context size of unloaded model | CLOSED | libs/backend/auth-providers/src/lib/models-api-parser.ts:71-77 (`loaded: false` gives no size); used by provider-models.service.ts:1029, :1789 |
| unsloth Major: failing streaming spec | CLOSED | spec now requires the start to stay (streaming-handler.service.spec.ts, STREAMING_EVENT_CAP block); matches libs/frontend/chat-types/src/lib/chat-types.ts:238-249; spec not run |
| r2-approval-cards High | CLOSED | same report, second round |
| r2-d Serious 1, 2 | CLOSED (2) | same report "Check of the fixes" |
| r2-mcp-hooks High 1: schemas retained | CLOSED | E/pi-mcp.ts:252 Ajv created per tool set |
| r2-mcp-hooks High 2: wrong SessionEnd on shutdown | CLOSED | E/pi-composition.ts:450, :934, :1510 |
| r2-plan-wiring High 1: stale plan card | CLOSED | E/pi-composition.ts:829 mode signal |
| r2-plan-wiring High 2: feedback skips redaction | CLOSED | E/pi-composition.ts:914 |
| round1-chat M1, M2 | CLOSED (2) | S/review-round1-chat2.md status table (M2 left as minor) |
| round1-chat2 MA1, MA2 | CLOSED (2) | S/review-round1-final.md answer 1 |
| round1-settings B1, M1-M5 | CLOSED (6) | S/review-round1-settings-2.md "Earlier findings" (M1 partly, remainder = its B1) |
| round1-settings-2 B1: Pi card unreachable when off | CLOSED | S/review-pi-switch-codex.md (card offers first-time setup); switch removed |
| git-config F1 Critical, F2 High | CLOSED (2) | T/review-git-config-fix.md third round |
| home High: env packing blocks worker | CLOSED | T/review-home-2.md |
| own-fixes High: refused downgrade admits prompt | CLOSED | provider-session-chat-adapter.ts:570 waits for queued changes; provider-session-session-controls.ts:420-430 throws the refusal |
| own-fixes Major: unbounded archive | CLOSED | T/review-second.md "What checked out" (80 MiB check) |
| process-fix S1: SVG tokenizer | CLOSED | E/pi-fetch.ts:113, :133 |
| process-fix S2: group skipped | CLOSED | `outsideGroups` gone; E/pi-worker-shells.ts:472 ledger-based stop |
| second Major 1: held turn starts in old mode | CLOSED | provider-session-chat-adapter.ts:662-671 (no drain during a change); provider-session-follow-up-queue.ts:133-170 refuseHeld |
| second Major 2: withdraw reports success, steer sent | CLOSED | provider-session-follow-up-queue.ts:220 (withdraw is false once submitted), :302-314 (settled steer is not sent) |
| second Major 3: stranded queue | CLOSED | T/review-third.md item 1 (settled steers drain; a minor remains) |
| third Major: held message under old permission | CLOSED | provider-session-chat-adapter.ts:662-671, provider-session-follow-up-queue.ts:133-170; spec "holds a queued message until a permission change is answered" not run |
| fourth High 1: failed delete destroys history | CLOSED | T/review-fifth.md "All three original cases are fixed" |
| fourth High 2: steer sent after refused change | CLOSED | T/review-fifth.md, same line |
| lanes Major 1: stop still checks out | CLOSED | T/review-third.md item 2 |
| lanes Major 2: checkout outside folder | OPEN | Major today (pre-existing side effect). A linked `.claude-worktrees` that leaves the workspace: child-worktree.provisioner.ts:163, :231 check the path by name only; `git worktree add` writes outside; :512-521 refuses afterwards. Fix: realpath the managed parent after the lease and in `guard`; require it inside realpath(root) |
| lanes Major 3: SDK query after stop/timeout | OPEN | Major. Stop or 120 s watchdog while a `ptahCliId` lane sets up: agent-namespace.builder.ts:1107-1110 and ptah-cli-registry.ts:836-1190 never read the ticket before the SDK query. Fix: pass a host check (ticket id, startedAt, `starting`) to spawnAgent and call it directly before the runner starts |
| lanes Major 4: started handle leaks | CLOSED | T/review-third.md item 3 |
| lanes Major 5: MCP list shows secrets | CLOSED | T/review-third.md item 4 |
| cwd Major 1: mixed realpath | CLOSED | chat-runtime-profile.service.ts:132, provider-session-chat-host-ports.ts:156-165, session-folder.ts:89 use node:fs realpathSync; chat-session.service.ts:895 compares native with native; not run on Windows or macOS |
| cwd Major 2: undeletable chat | CLOSED | a, b, d: E/pi-history.ts:1701-1723; c: pi-branch.ts:70-83 needs no valid piCwd |

Non-approval reports with only Medium/Low (no rows): renderer-codex-2 (then -3 approve), wholefix-2 (then -3), ci-fix (then -2),
fifth (then sixth), sixth (then seventh), round1-child (child2 confirms F1, F2). Without a later approving report found:
live-2d part B, effort, pi-text, packed-pi-2, three-fixes.

Note, not one of the old findings and not counted: a direct send (nothing held) on an idle live Pi or ACP chat while a
permission change is still unanswered does not wait (provider-session-chat-adapter.ts:522-525 returns the reused
process). If the provider then refuses the change, that prompt ran in the old level. Minor to Moderate; code reading only.

### Area reviews (T/areas, Critical/Major only)

No Critical or High finding. Permissions review and security 2-5-8 have Minor findings only.

| Report: finding | Status | Proof |
|---|---|---|
| 1-process: saved model ID cannot open | CLOSED | E/pi-protocol.ts:312 open.model.id allows 256 |
| 2-runtime M1: fork/rewind loads whole archive | CLOSED | E/pi-checkpoints.ts:88-90, :105-106 size ceiling |
| 2-runtime M2: preview reads large file | CLOSED | E/pi-checkpoints.ts:70-80 bounded digest |
| 4-tools 1: cannot cancel own queued message | CLOSED | agent-namespace.builder.ts:1491-1505; agent-process-manager.service.ts:4163 |
| 4-tools 2: keyed message queued twice | CLOSED | effective-tool-list.ts:370-378 removes idempotencyKey, no extra properties |
| 5-sdk 1: Stop misses cold resume turn | CLOSED | provider-session-chat-adapter.ts:456; provider-session-session-controls.ts:176-200 |
| 5-sdk 2: busy slash command runs after Stop | CLOSED | provider-session-chat-adapter.ts:372-379 refuses as busy |
| 5-sdk 3: cancelled steer is requeued | CLOSED | provider-session-follow-up-queue.ts:220, :302-314 |
| 5-sdk 4: queued command completes active turn | CLOSED | same refusal as 5-sdk 2 (no queued stream) |
| 6-lanes 1, 2, 3 | CLOSED (3) | T/review-lanes.md answer 1 (fixed for the reported cases) |
| 7-rpc 1: model list sends key to any address | CLOSED | T/review-lanes.md "Security M1 and m1" |
| 7-rpc 2: worktree child fails consent check | CLOSED | provider-session-chat-host-ports.ts:156-171 keeps piCwd |
| 7-rpc 3: deletion leaves Pi journal | CLOSED | session-rpc.handlers.ts:1120; E/pi-history.ts:1701-1723 |
| 8-renderer 1, 2 | CLOSED (2) | T/review-renderer-fix.md:11-12 |
| 1-process.security F1: HTML freezes main | CLOSED | E/pi-fetch.ts:113, :133 |
| 1-process.security F2: shells outlive worker | CLOSED | E/pi-isolation.ts:207, :257 |
| 3-permissions.security F1: UNC contacted first | CLOSED | E/pi-operations.ts:175-180 |
| 3-permissions.security F2: MCP secrets reach model | CLOSED | T/review-third.md item 4 |
| 4-tools.security F1: git lazy fetch runs program | CLOSED | libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/safe-git.ts:31; T/review-git-config-fix.md |
| 4-tools.security F2: MCP env/header values | CLOSED | T/review-third.md item 4 |
| 6-7.security M1: saved key sent to any address | CLOSED | T/review-lanes.md "Security M1 and m1" |

## C. Commit proof

- 078aa51a63: approved by approval-card-rereview.md (same patch as c151291061, now ported as 3fe677a745).
  T/review-fixes-2.md also found no Critical or Major defect in it.
- 44585b69ab, 652f289c8d, 2c06de0765, 6e7c2deea3 and the merge d7d40e6903: covered by S/review-phase1-uncovered.
  It found 1 Critical in 652f289c8d (a finished subagent stops the chat's shell processes). OPEN.

## D. Totals (section B findings)

CLOSED 141, OPEN 6, NOT PROVEN 0, of which area reviews 24. The 6th open row is the Critical of section C. Overlapping findings from two reports count twice.
