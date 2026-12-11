# TASK_2026_2427_53c6 — Task cleanup screens (P2.B4 + P3.B4)

Program: TASK_2026_2412_64ac (task sources). This task delivers the renderer halves left open
after phase 0 merged (#1703, #1704, #1692, #1691, #1698).

## User request

> "lets focus on cleaning up and getting p2 and p3 items done next , then its not only about
> github issues, but we need away to also support other like clickup, jira or plane , anything,
> and i'm thinking we can have away to sync/link with our file system based tasks same as we
> planned"

## Scope

- **P2.B4 (remainder)** — the card "merged (git)" badge (design-spec §3.4). The RPC half and the
  store overlay routing (`deltaFolderNames` / `refreshRows`) already shipped in #1703 / P1.
- **P3.B4** — `TaskDoctorBatchDialogComponent` ("Review stale tasks…") with the **Fix task files**
  group only (repairs/adoptions), the Manage menu entry, and TasksStore methods for
  `tasks:hygienePlan|Apply|Undo|Diff` plus the `tasks:hygieneProgress` push (design-spec §3.1,
  batches.md P3.B4). The retirement groups (Merged on main / Replaced / Work complete) are P4.

Out of scope: P4 retirement, phase 1+ sync.

## Provider-neutral requirement (recorded for phase 1+)

The phase 1 `TaskSource` port must stay provider-neutral: GitHub Issues is only the first
adapter. ClickUp, Jira, Plane, Linear and others plug in behind the same port, `external:`
frontmatter link, sidecar/outbox and mapping config. File-system task carriers remain the
canonical content; external trackers sync/link through per-field ownership (U1–U10).

## Gate 0.1

- Preference: none stored for this workspace (memory search: ranking boost and auto-routing only).
- Lanes: codex at weekly limit; kimi, grok at limit; antigravity Claude exhausted until ~21:29 UTC;
  antigravity Gemini available; opencode installed (usage unknown); Anubis Code available;
  claude CLI disabled.
- Mode: `enabled`. Approval: `lane-review` (no document gates in this task; design-spec and
  batches already approved in the program).
- Executor: `frontend-developer` subagent (Angular template + store; lanes either at limit or
  unproven for this stack). Review: a different-family lane when available, else a same-family
  `code-logic-reviewer` with a weaker-evidence label.
