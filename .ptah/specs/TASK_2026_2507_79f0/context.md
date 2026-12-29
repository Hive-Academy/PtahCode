# Context — TASK_2026_2507_79f0 (P2)

Phase P2 of epic TASK_2026_2505_6fb7. P1 is on main (PR #2082). The requirements are in
[task-description.md](./task-description.md).

## Pull request split

- **PR-A** (branch `feat/desktop-control-redaction-3`): masks the text that the desktop
  text tools type, everywhere Ptah stores or shows tool input. It changes nothing else about
  desktop control: the feature stays off by default, and nothing grants the `desktopControl`
  flag.
- **PR-B** (own branch from main, after PR-A): consent, one agent at a time, stop control,
  user takeover and the audit log, as `task-description.md` describes. It stays a draft until
  PR-A is on main.

## What PR-A masks

- The `text` argument of `ptah_desktop_type_text`, and each single printable character in
  the `keys` argument of `ptah_desktop_press_keys`.
- The mask is applied where each event source enters Ptah: the Claude SDK stream and history
  readers, the provider lane translators (Codex, ACP, Cursor, OpenCode, Ptah CLI, Pi), the tool
  hooks, permission cards and stored permission rules, the memory observation queue, skill
  synthesis, lane output journals and the chat tool card.
- Text that a model writes into a tool call stays in the local session file of the Claude SDK.
  Ptah does not rewrite that file. The tool description says so, and the consent text of PR-B
  will say it too.
- Two P1 follow-ups: the `MonitorInfo.id` doc, and the duplicate monitor id check now runs
  before the 16 monitor cap.

## Phase table

| Phase | Content | State |
|---|---|---|
| plan | plan and plan review | done |
| PR-A | masking of typed desktop text | in review |
| PR-B | consent, lease, stop control, takeover, audit log, renderer | planned |
| final | visual check and CI | per pull request |
