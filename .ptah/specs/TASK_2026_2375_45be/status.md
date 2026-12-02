# Status — TASK_2026_2375_45be (handoff 2026-12-01 ~14:31Z)

Worktree: /home/amun/ptah-extension/.claude-worktrees/worker-allow-autopilot
Branch: feat/worker-allow-autopilot (from main at 2026-12-01 fetch). node_modules symlinked to primary checkout.
Nothing committed yet.

## Running lanes (check with ptah_agent_status / ptah_agent_read)
| Lane | CLI | Purpose | Deliverable | CLI session (resume) |
|---|---|---|---|---|
| 1d9f68d5-3b6e-4f1e-8bbb-12dce5df34ba | codex | Part A implement | implement-report.md | 01a23202-823d-7170-bcb9-f16d82d6c8dc |
| 13a6523a-dc58-4fbe-be1f-f6c10a4ef43a | codex | Part B hardening design | hardening-design.md | 01a23202-9ed6-7172-bd3f-a51f73e72c79 |

Failed lanes (antigravity a564a6e9, 856ebc54): toolbox build error, see decisions.md D6.

## Update 2026-12-01 ~15:15Z
- Committed cd4fc6f99e, pushed, PR #1590 open, task.md set to in_review (that edit is uncommitted).
- Review: Claude REVISE → Codex fix round → APPROVED. Related tests: 2 serve.spec.ts startup tests timed
  out under machine load; same file alone 5/5 pass in 10 s.
- CI final (~15:20Z): 16 pass, 4 skipping, 1 FAIL `git-real-git (macos-latest)`. Log not read (GitHub API i/o timeout). Likely unrelated (no git code changed) — confirm with `gh run view <id> --log-failed`; if flaky, `gh run rerun <id> --failed`. Review: REVIEW_REQUIRED, merge BLOCKED.
- After merge: rebuild local-production .deb, install on gatsby (re-apply sqlite patch) + horus, add
  Gatsby token grants for marketing + ptah-videos.

## Remaining work (original list)
1. DONE (14:36Z): lane 1d9f68d5 delivered. Coordinator read implement-report.md and the diff
   (5 files, +6/-76): guard + start/per-turn calls removed, `--auto-approve` refusal kept, serve.spec
   startup test now uses yolo settings, worker.md updated. Lane focused checks passed (jest 11+5,
   tsc both libs, eslint; nx module-boundary rule skipped — no cached graph). No other callers.
   Uncommitted in the worktree.
2. Inner loop: `npm run verify -- --related -p worker-runtime,worker-host` then
   `npm run verify -- -t lint,typecheck -p worker-runtime,worker-host` (check exact Nx project names).
3. Independent code-logic review by a Claude subagent (implementer was codex).
4. Commit (scope from .commitlintrc.json), push in background, open PR against main, set task.md to in_review,
   watch CI.
5. DONE (14:37Z): lane 13a6523a delivered hardening-design.md (273 lines, file:line evidence). Coordinator
   read it; summary given to user. Phases: P1 (SSH host-key pinning, restricted forwarding key, no plaintext
   token fallback, explicit pairing scope, recovery drill), P2 (5-min access leases + rotating device-bound
   refresh, read/drive/approve scopes, per-session policy chosen by controller, live revoke aborts turns),
   P3 (`ptah-worker tokens list|revoke|rotate`, fleet rotation from desktop, 30-day audit log).
   Not cross-side reviewed yet (Claude review pending). User decides phases; no Part B implementation
   without approval.
6. Follow-up task (separate): ptah_inspect `base.pattern` lookahead breaks Antigravity lanes.

## Fleet state (outside the repository)
- gatsby: new .deb installed; better-sqlite3 binary patched (glibc 2.35, Mint 21.3; originals saved as
  *.glibc238.bak). Worker blocked by autopilot yolo until this fix ships. Registered workspaces added:
  ~/projects/marketing (ws_8953d6ce6ac2), ~/projects/ptah-videos (ws_8eae8a9fa95a). The Electron token
  Y6WXXB5TMTYP grants only ws_72e3f871194b (~/projects); add grants for the two new workspaces once the
  worker serves (`ptah-worker grants` needs a running service).
- horus: new .deb installed, no patch needed (glibc 2.39). Worker blocked by autopilot yolo.
- chappie: new .deb installed (was removed before). Autopilot off; worker listens on 41873.
- After merge: rebuild local-production .deb, reinstall on gatsby (re-apply sqlite patch) and horus.
- 16:20Z: `git-real-git (macos-latest)` is CANCELLED (not a test failure) on both attempts, ~15 min, no failed step.
  Same job was cancelled on 3 other recent branches (provider-settings-overlay-glass, chat-links-display-popup,
  pricing-dashboard-v2) and passed on others: known macOS runner flake, unrelated to this diff. 3rd attempt started.
