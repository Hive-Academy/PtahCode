# TASK_2026_2451_91e5 — context

## Request

Restyle two sections of the stats sidebar (the session-inspector right rail) in the Electron
app:

1. The plan-limit items of the `PLAN LIMITS` section.
2. The `TASK` section.

Both sections become **transparent cards with block shadows**. A block shadow is a solid
offset shadow with no blur. The new style must work in the dark theme and in the light theme.

User reference screenshot: `/home/abdo/Pictures/Screenshots/Screenshot From 2026-12-12 22-13-08.png`.
It shows the two sections in their current state, one above the other, in the dark theme.

## Scope

In scope:

- The container of each plan-limit provider item in the inspector `PLAN LIMITS` section.
- The container of the `TASK` section card in the inspector.
- Dark theme and light theme.
- The shadow token or class that both containers share.

Out of scope unless the design spec states a reason:

- The content, the data flow, the RPC calls and the view models of both sections.
- The chat stats tile and the dashboard plan-limits card, except where they share the same
  component. The design spec must state the blast radius.

No capability may be removed. `parity-inventory.md` records every capability of both sections
with the decision `keep`.

## Session and worktree

- Worktree: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-task-cards-bd33e616dd4d`
- Branch: `feat/plan-limits-task-cards`
- Coordinating session: child session "plan-limit + task cards".
- The task folder was copied from the idle worktree `.claude-worktrees/plan-limits-cards-redesign`
  and verified with `diff -r`. That worktree and its branch stay untouched.

## Gate 0.1 — execution mode

| Item | Value |
| --- | --- |
| Lane preference source | memory search returned no hit; no-preference default |
| Lane mode | `enabled` |
| Approval mode | `lane-review` |
| Route id | `e2475671-3b15-475f-bc3e-8114b5879ad9` |

`ptah_agent_list` rows at Gate 0.1:

| Agent | Status | Limit state |
| --- | --- | --- |
| codex | installed | confirmed room, Weekly 23% |
| claude | installed | limits not tracked |
| grok | installed | no usage source |
| antigravity | installed | Claude and GPT models at limit; Gemini not confirmed |
| kimi | installed | Monthly at limit |
| copilot, cursor, opencode, pi | not installed | - |

## Phase plan

| Phase | Kind | Executor |
| --- | --- | --- |
| inventory | architecture, inventory only | claude lane |
| design | design + HTML prototype | `ui-ux-designer` subagent |
| design-review | document-review (Gate 1.7) | codex lane |
| implement | implement | codex lane |
| code-review | review | grok lane |
| visual | visual-review | `visual-reviewer` subagent, Electron only |
| completion | completion | this session |

## Verification rules

- Lanes run focused checks only: `npx jest --config <project>/jest.config.ts --runInBand
  --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`,
  `npx eslint <files>`.
- This session runs `npm run verify -- --related -p <projects>`, then
  `npm run verify -- -t lint,typecheck -p <projects>`, then
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview` after a template change.
- No build, serve or e2e target runs locally.
