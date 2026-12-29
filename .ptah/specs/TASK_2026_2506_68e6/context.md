# Context — TASK_2026_2506_68e6 (P1: contracts and Electron host adapter)

Parent epic: TASK_2026_2505_6fb7. Requirements: `task-description.md` in this folder.

## Session record

- Request (user, 2026-12-28, relayed by the parent session): continue the "remote desktop
  connection" work. The user then clarified that they meant **computer use**, which is the epic
  TASK_2026_2505_6fb7. All phases were in `backlog` with no code. This session starts at P1.
- Branch `feat/remote-desktop-connection`, one worktree. One pull request for P1.
- Type FEATURE, depth Full. The requirements in `task-description.md` came from the epic and stay
  as written. Gate 1 is satisfied by the user's instruction to continue this epic.
- Gate 0.1: lanes `enabled` (no stored preference; codex shows confirmed room, 0% weekly).
  Approval mode for Gate 2: `lane-review` (cross-side reviewer = codex lane).

## Findings from the code map (2026-12-28)

- Agent MCP tools live in `libs/backend/vscode-lm-tools/src/lib/code-execution/`:
  schemas in `mcp-core/tool-description.builder.ts`, list in `mcp-core/effective-tool-list.ts`
  (per-namespace toggle, `browser` block at about L245), handlers in
  `mcp-core/protocol-dispatcher.ts`, namespace interface in `types.ts`, namespace builders in
  `namespace-builders/`, caller policy in `mcp-core/mcp-caller-policy.ts`.
- Host-port pattern to copy: interface `IBrowserCapabilities`
  (`namespace-builders/browser-namespace.builder.ts`), DI token `BROWSER_CAPABILITIES_TOKEN`
  (`ptah-api-builder.service.ts`), Electron implementation in
  `apps/ptah-electron/src/services/`, registration in `apps/ptah-electron/src/di/`
  (`phase-3-storage.ts` plus a `*-composition.ts` helper). An absent token gives stubs.
- Contract libs use tags `scope:extension` + `type:core`. Template: `libs/backend/memory-contracts`
  (jest + `typecheck-spec`) and `libs/backend/voice-contracts`. Path aliases are in
  `tsconfig.base.json`.
- `validate-deps` only scans the built Electron bundles for external imports. A new workspace
  lib adds none. P1 adds no npm or native dependency.
- No existing code touches portals, `desktopCapturer`, nut.js or robotjs.

## Design decisions (see `decisions.md`)

1. `libs/backend/desktop-control-contracts` holds types and interfaces only.
2. Coordinate conversion, the null backend and the capability-checked service live in a second
   lib so that the contract lib stays free of runtime code.
3. Every operation takes an opaque `sessionHandle`. P2 gives it meaning.
4. MCP tools go behind a new `desktop` toggle that is off by default. P1 ships no real backend,
   so no agent can capture or inject input before P2 adds consent.

## Phase table of this task

| Step | State |
|---|---|
| Architecture plan (`implementation-plan.md`) | approved (2 cross-side reviews) |
| Cross-side plan review | done (`plan-review-1.md`, `plan-review-2.md`) |
| Batches B1-B4 and 2 fix rounds | done |
| Code review, verification, PR | PR #2082 open, CI pending (`code-review-1..3.md`) |

## P2 entry gate (orchestrator decision on PR #2082)

- Do not grant the `desktopControl` flag in any production path until redaction of typed text from SDK history is done and tested.
- This covers `ptah_desktop_type_text` input in live, replay and curation history events (decision 16).
- The P2 task must name the test that proves the redaction. The P2 pull request must not merge without it.

## Follow-ups for P2 (record in the P2 task when it starts)

- Redact `ptah_desktop_type_text` input before it enters live, replay and curation history events (decision 16).
- Grant `desktopControl` only on a positive main-interactive-tab marker, with consent (decisions 9, 10).
- Prove that SDK persistence and replay never keep a capture image, then set `DESKTOP_CAPTURE_DELIVERY_VERIFIED` (decision 13).
