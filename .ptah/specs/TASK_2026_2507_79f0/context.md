# Context — TASK_2026_2507_79f0 (P2)

Phase P2 of epic TASK_2026_2505_6fb7. P1 is on main (PR #2082). The requirements are in
[task-description.md](./task-description.md).

## Pull request split

- **PR-A** (PR #2204, on main): masks the text that the desktop text tools type, everywhere Ptah
  stores or shows tool input. It changes nothing else about desktop control.
- **PR-B** (branch `feat/desktop-control-redaction-4`): hardens the grant core and the code around
  it. It adds the approval guard, the launch check for every lane start and turn, the hold of
  a message that a grant refuses, the timer and window-text rules, and more masking for ACP.
  It adds no RPC, no renderer and no real backend, so nothing can start a grant.
- **PR-C** (open): the `desktopControl:getState` and `desktopControl:revoke` RPCs with their host
  port, the renderer consent prompt and the stop control. The two RPCs exist as commit
  `3309b663f3` on the unpushed branch `feat/desktop-control-state-rpc`; the renderer part is
  not started.
- **PR-D** (open): the user handoff for `ptah_desktop_type_text`. It exists as commit
  `e34ec707e7` on the same branch, and it builds on PR-C.
- The feature stays off by default throughout, and nothing grants the `desktopControl` flag.

## What PR-A masks

- The `text` argument of `ptah_desktop_type_text`, and each single printable character in
  the `keys` argument of `ptah_desktop_press_keys`.
- The mask is applied where each event source enters Ptah: the Claude SDK stream and history
  readers, the provider lane translators (Codex, ACP, Cursor, OpenCode, Ptah CLI, Pi), the tool
  hooks, permission cards and stored permission rules, the memory observation queue, skill
  synthesis, lane output journals and the chat tool card.
- Text that a model writes into a tool call stays in the local session file of the Claude SDK.
  Ptah does not rewrite that file. The tool description says so, and the consent text of PR-C
  will say it too.
- Two P1 follow-ups: the `MonitorInfo.id` doc, and the duplicate monitor id check now runs
  before the 16 monitor cap.

## Before any grant

A grant can start only when all of these are on main with tests:

1. Masking of typed desktop text (PR-A, done).
2. The approval guard at every call site, the launch check for lane starts, follow-up messages
   and the Codex app-server start (PR-B).
3. The state and stop RPCs, so the user can end a grant (PR-C).
4. A real backend (phase P3).

Nothing can start a grant before PR-C is on main. Three places keep it off in PR-B:

- No RPC handler, renderer call or other code calls `requestChallenge` or `answerChallenge` of
  `DesktopGrantService`, the only way into the grant state machine. The approval guard lists
  `desktopControl:grant`, `desktopControl:revoke` and the others in its policy, but nothing
  registers a handler for them.
- `DesktopControlService` (`FORBIDDEN_PORT_KEYS`) keeps the challenge, revoke and handoff methods
  off the port that the desktop tools use.
- `selectDesktopBackend` in `apps/ptah-electron/src/services/electron-desktop-control.ts` returns
  `NullDesktopBackend` on every platform, so no capture or input exists before P3.

The user setting `desktopControl.enabled` defaults to `false` and only opts the tools in; it does
not start a grant. PR-C must not add a caller of the challenge methods before its stop RPC and
its visual check are in place.

## Phase table

| Phase | PR | State | Batches |
|---|---|---|---|
| PR-A | #2204 | merged | none |
| PR-B | branch `feat/desktop-control-redaction-4` | open | none |
| PR-C | none yet | open | `3309b663f3` on `feat/desktop-control-state-rpc`, then the renderer consent prompt and Stop control |
| PR-D | none yet | open | `e34ec707e7` on `feat/desktop-control-state-rpc`, after PR-C |

The plan is done and has no pull request. Each pull request runs its own checks and CI. PR-C
starts from `origin/main` after PR-B is on main, cherry-picks `3309b663f3` (the
`desktopControl:getState` and `desktopControl:revoke` RPCs and the host port), then adds the
renderer consent prompt and the visible Stop control; it needs the Electron visual check in both
themes. PR-D cherry-picks `e34ec707e7` (the user handoff for `ptah_desktop_type_text`) after PR-C,
with a fresh check against the PR-B hardening (handoff restore, timer failure, window text).
