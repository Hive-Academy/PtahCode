# TASK_2026_2695_12f6: agent bot proposals and team builder bots

Program: TASK_2026_2261_63e3, Phase 4 ("Designer output and controlled transition").
Worktree: `.claude-worktrees/feat-agent-bot-proposals-c2f1cd9deee8`.

## User request

"For bots, can we have a way to allow our agent to create them, so we fix our AI team builder to
utilize bots?"

## State

- Design: approved (see `design.md` section 5c).
  - `design.md`: rule, tool contract, flows, safety (5a: acceptance requirements, 5b: design
    review changes, 5c: approval changes).
  - Mock-up `design/bot-proposals-mockup.html`, published as artifact
    05f4e2fd-3b62-4faf-93b2-eeb23d838764.
  - Review summary: `review-summary.md`.
- Implementation: see `implementation-plan.md`. Contract, draft domain, draft repository, MCP
  tools, review card, docs page and program phase table are done. Wiring (B5) starts after PR
  #2084 (bots phase 2b) merges.

## Facts used by the design (main at 65f77be9f5)

- `bots:*` RPC: `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts`. Create takes
  an optional `source` of kind `wizard-generated` (`libs/shared/src/lib/types/rpc-bots.schemas.ts`).
- Bot defaults: private memory, approval mode `ask`. Approval modes are `ask | auto | deny`.
- Remote clients: `bots:create` and `bots:update` are `HOST_ONLY`
  (`libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`).
- PR #2084 adds `bots:start|message|stop|status|rollover|runs`, a bot session ownership guard and
  the bot conversation panel. It edits `bots-rpc.handlers.ts`, `rpc-bots.schemas.ts`,
  `rpc.types.ts` and `libs/frontend/bots-ui/**`. Do not edit these files before it merges.

## Requirements from the parent

- An accepted draft creates the bot off unless the user selects "Turn it on". A duplicate name
  shows before accept. Every later agent update needs a new approval with a diff.
- Implementation starts from `main` after PR #2084 merges.

## 2026-12-29: docs ahead of wiring

- Docs: user page `apps/ptah-docs/src/content/docs/agents/agent-proposed-bots.md` and the program
  phase table.
- Agent guidance: the rule stays in the five MCP tool descriptions (`bot-draft-tools.ts`).
  `PTAH_CORE_SYSTEM_PROMPT` is not changed: it is sent on every turn and has a budget of 8,800
  characters (`ptah-core-prompt.spec.ts`).
- Every B5 file (`rpc.types.ts`, `rpc-bots.schemas.ts`, `bots-rpc.handlers.ts`,
  `remote-capability-registry.ts`, `bots-ui` client and store) is in #2084, so B5 starts only
  after #2084 merges.

## 2026-12-29: decisions for the wiring (parent accepted)

- G13-D1: while the setting `ptah.desktopControl.enabled` is on, the host refuses
  `bots:draft-accept` and `bots:draft-enable`. A read failure counts as on. The check sits behind
  one DI binding (`BOT_DRAFT_TOKENS.DESKTOP_CONTROL`).
  - **Follow-up for the desktop control task (G4):** replace that binding with the check for an
    ACTIVE desktop grant, and put `bots:draft-accept` and `bots:draft-enable` on its approval guard
    list. "Setting on" is not the permanent rule, because it blocks users too much.
- G13-D2: new HOST_ONLY RPC `bots:draft-enable` for "Turn on and talk". It is in the RPC table of
  `design.md`.
- G13-D3: no new origin kind in the bot record. A bot from a draft is saved with the existing
  origin `{ kind: 'wizard-generated', generationId: draftId }`, so an older app version reads it as
  a normal bot and does not drop it. The draft row keeps the surface and the inactive notes.
- Migration `0107_bot_drafts` is reserved for this task (`0106` stays planned by #1880). Check the
  real highest number on `main` after each merge; never reuse one.
- Required test: the five `ptah_bot_*` tools are listed in the real Electron composition. A missing
  wiring must fail a test, not only hide the tools.
- B5 to B7 start after the parent's message "#2084 is on main". Merge order: #2084, the skill
  drafts PR, then this PR. Commit locally after each batch.
