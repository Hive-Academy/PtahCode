# Context — TASK_2026_2376_fb80 (Step 1 of machine security profiles)

Parent design: `hardening-design.md` in this folder (copied from TASK_2026_2375_45be, branch
feat/worker-allow-autopilot). Read the section "Machine security profiles (user-approved 2026-12-01)".
The user approved all recommended defaults (TASK_2026_2375_45be decisions.md D7).

## Program
| Step | Task | PR | State |
|---|---|---|---|
| 0 | TASK_2026_2375_45be — remove worker autopilot refusal + design | pending | in progress |
| 1 | TASK_2026_2376_fb80 — profiles + Add-machine settings | — | planning |
| 2 | (not created) leases, refresh, per-grant ceiling, per-session level, scopes | — | backlog |
| 3 | (not created) rotate/revoke UI, tokens CLI, Rotate all, audit | — | backlog |

## Step 1 scope (from the approved design)
- Profile model (Trusted LAN / Remote-VPS / Strict) with per-machine overrides, stored in the machine registry.
- Add-machine settings UI (machines-ui `add-machine-pane`) — a redesigned UI surface: needs parity inventory,
  design, prototype, Gate 1.7.
- SSH host-key pinning with fingerprint show / confirm / paste-expected.
- Tunnel-only SSH key install (one setup connection with the user's full key; per-machine key; restricted
  `authorized_keys` line; verify forward works and shell is refused).
- Explicit workspace selection at pairing (SSH pairing currently passes no subset).
- Token storage: keyring required for Remote/Strict; warn on plaintext fallback for Trusted LAN.
- Out of Step 1: token leases/refresh, permission ceiling enforcement, scopes, audit (Steps 2-3). The profile
  model stores those settings now so later steps enforce them.

## Gate 0.1
Lanes enabled; approval mode lane-review. Antigravity lanes currently fail at toolbox build (ptah_inspect
lookahead regex); use codex for plan/implement and Claude subagents for cross-side review.
Electron first. Worktree: /home/amun/ptah-extension/.claude-worktrees/machine-security-profiles.
