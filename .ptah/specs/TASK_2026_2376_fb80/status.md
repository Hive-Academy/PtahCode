# Status — TASK_2026_2376_fb80

Worktree: /home/amun/ptah-extension/.claude-worktrees/machine-security-profiles
Branch: feat/machine-security-profiles (from main 801b825b94). node_modules symlinked. Nothing committed.

## Phase state (updated 2026-12-01 ~16:40Z)
| Phase | State | Artifact |
|---|---|---|
| plan (Codex) + Gate 1 (Claude review) | APPROVED after 1 round | task-description.md, parity-inventory.md, review-gate1.md |
| design (Claude ui-ux-designer) | round 0 + revision 1 (3 parts) delivered; 27 screenshots | design-spec.md §1-14, prototype/, revision-1-evidence.md |
| design cross-side review (Codex) | REVISE x2 | review-design.md (+ "## Re-review") |
| Gate 1.7 | USER APPROVED design direction (D14); carry-over GA1-GA20 binding (design-spec §14.8) | decisions.md D14 |
| architecture (Codex) + Gate 2 (Claude) | APPROVED after 1 round (D21) | implementation-plan.md, review-gate2.md |
| Gate 2 cross-side review (Claude), batches, implement, review, PR | not started | — |

All subagent handoff records for the design are consumed/resolved.

## Program
Step 0 = TASK_2026_2375_45be, PR #1590 (worktree .claude-worktrees/worker-allow-autopilot) — CI watcher
was running; read `gh pr checks 1590`. Steps 2 and 3 are not created yet.

## Handoff notes for later batch briefs (from B10 lane interim report, 2026-12-01)
- Helper protocol: `--version` prints `1\n`; `install`/`remove` silent on success; stdin is
  `JSON.stringify({operationId,tag,publicKey}) + '\n'`.
- B11: stage executable `ptah-tunnel-key` AND `tunnel-key-core.cjs` together under `/opt/Ptah/resources/bin/`.
- B19 Docker sshd fixture: `/usr/sbin/sshd -D -e`, default `/etc/ssh/sshd_config` (no -f/-o/-p), early global
  `Include /etc/ssh/sshd_config.d/*.conf`, default `/run/sshd.pid`, `UsePAM yes`, plus an unrelated local account.
  PID fallback must verify a real listener re-exec, not only signal delivery.
- B15 MUST migrate MachinesService.pairViaSsh (and status calls) to the pinned invocation; until then they reject with pin-required at runtime (tests mock the runner, so they do not show it). Remove the D23 test-only casts in machines-service.spec.ts. (B08, 2026-12-01)
- B13/B15 MUST migrate MachinesService enrollment (machines-service.ts:245-265) from token-store set() to preflight + stage(machineId, freshSlotId, token, effectivePolicy, acknowledgePlaintext), commit only the slot ID, and deletePending on rollback; today it deletes the legacy credential on any commit failure. (B07 interim report, 2026-12-01)
- Later cleanup (max-lines warnings): rpc-machines.types.ts 777, ssh-host-trust.ts 730, ssh-tunnel-key.ts 949 lines (limit 700).
- B17 input (from B16): new RPC names in registry order: machines:draft.create, machines:draft.update, machines:draft.cancel, machines:draft.save, machines:hostKey.observe, machines:hostKey.confirm, machines:tunnel.install, machines:tunnel.cleanup, machines:inventory, machines:storage.preflight, machines:profile.apply.
