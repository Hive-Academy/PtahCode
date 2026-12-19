# Task Context - TASK_2026_2466_f5f4

## Relation

Phase P2 of program TASK_2026_2458_c54c ("Remote browser access to Ptah over Tailscale").
Full program context, decisions D1-D34, and requirements R-P1-*/R-P2-* live in
`.ptah/specs/TASK_2026_2458_c54c/` (`task-description.md`, `implementation-plan.md`,
`decisions.md`, `context.md`). This folder holds P2-specific planning and batch records only.

## Starting state

- Branch `feat/remote-access-p2-capabilities` from integration branch
  `feat/remote-browser-access` at `03792444a8` (P1 PR #1792 merged, main-sync PR #1804 merged).
- Worktree: `.claude-worktrees/feat-remote-access-p2-capabilities-939c5ef6d097`.
- Requirements for P2 (R-P2-01..06) are already written and APPROVED at the program level
  (`task-description.md` section 6.2, `task-description-review.md` verdict APPROVED). No new
  requirements phase is needed; P2 starts at the architecture phase.

## P2 scope (handoff from the parent session)

1. Replace `REMOTE_HOST_ONLY_METHODS`, the admin-prefix rule and the `codexAutoApprove` special
   case (`remote-rpc-gate.ts`, plan 4.11.1-4.11.2) with the capability registry (plan section 8,
   R-P2-01..03). Keep every R-P1-21 test passing.
2. D31: remote `always_allow` — map to `allow`, or add rule creation to the remote ceiling.
   Decide with evidence and record in this task's decisions.
3. D34 M2: fix the agent-discovery symlink that can walk out of the workspace root.
4. Scoped remote variants for desktop-only methods (deferred from P1, R-P2-05).
5. New test: no remote-allowed method's response may contain a `keyHint`, key, token, or other
   secret field. Background: `auth:getEffectiveRoute` (remote-allowed) leaked a Gemini key hint
   after a main merge (sync PR #1804); fixed ad hoc in `4287b84e28`. This test is a registry-level
   guard against the next leak of this kind.
6. Fix the Preview badge glyph (`.ra-glyph` in
   `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.css`),
   a thin bar in the dark theme (`visual-review-p1.md`).
7. OPEN USER DECISION (do not implement without approval): defense-in-depth that refuses the
   loopback authority class when Tailscale Serve forwarding headers are present. This conflicts
   with SEC-02/D-44 ("never read `X-Forwarded-*`/`Tailscale-*` for the Host check"). Record as an
   open question in the architecture plan; escalate to the user before any implementation of it.

## Measured fact carried into P2

`tailscale serve` preserves the `Host` header, port included (`SERVE_HOST_HEADER = 'preserved'`,
measured on ports 443 and 47812). Relevant to D-44 and to item 7 above.

## Hard rules (repeated from the parent session's brief)

- Bind `127.0.0.1` only. Never `tailscale funnel`. A remote client can never select yolo.
- Electron first; visual checks run in Electron only, under `node scripts/verify.mjs --exec`.
- Scoped verify only (`npm run verify -- --related -p <projects>`, then
  `-t lint,typecheck -p <projects>`, plus `typecheck-templates -p ptah-extension-webview` after
  template changes). Never workspace-wide or e2e. CLI lanes never run `nx`/`verify` and never
  commit.
- PR targets `feat/remote-browser-access`, never `main`. The parent merges after green CI and
  clean review. This session never merges.
