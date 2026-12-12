# B2b — Command Center badges

## Files changed

- [Session organization chips](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/libs/frontend/chat/src/lib/components/atoms/session-organization-chips/session-organization-chips.component.ts) display the Command Center chip on Command Center roots in Previous sessions.
- [Canvas rail card](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts) displays the badge on expanded and collapsed cards. Both surfaces suppress it for children. This batch adds no session filtering.
- [Chat spec](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/libs/frontend/chat/src/lib/components/atoms/session-organization-chips/session-organization-chips.component.spec.ts) and [canvas spec](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts) cover the badge behavior.

## Tests added

- Chat covers Command Center origin, chat origin, and both child indicators with stale Command Center origin.
- Canvas covers cached origin in expanded and collapsed cards, with and without workflow metadata. The tests compare the host height binding and data attribute names before and after the badge appears.
- Canvas also covers the local marker while origin is unknown, a marked draft without a cache lookup, persisted chat origin overriding the marker, invalid markers, both persisted child indicators, and an agent tab with stale local origin.

## Checks run

- Focused chat Jest passed, 8 tests. [Log](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/b2b-chat-jest.log)
- Focused canvas Jest passed, 64 tests. The first run caught a workflow-only markup regression. The final run passed after the original workflow-only markup was restored. [Final log](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/b2b-canvas-jest-final.log)
- `tsc --noEmit` passed for both `tsconfig.lib.json` projects. [Chat log](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/b2b-chat-tsc.log) · [Canvas log](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/b2b-canvas-tsc-final.log)
- ESLint passed for all four changed files with 0 errors and 19 existing non-null assertion warnings in the rail spec. [Log](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/b2b-eslint-final.log)
- Scoped Ptah diagnostics found no errors in the four changed files. [Log](/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/b2b-diagnostics.log)
- No rendered check ran. Ptah Browser had no active session and there was no live renderer for the worktree. The lane used the requested focused commands under the repository's memory lock.

## Decisions

- Reuse the organization cache through the public Chat barrel. The webview feature tags allow this dependency, and the focused TypeScript and ESLint checks passed. A local-marker-only implementation would lose the persisted result for restored sessions. The dependency is reversible.
- Use the public Chat State `commandCenterPersonaFor` helper for the local marker, since it calls `validCommandCenterOrigin` and the validator itself is internal to `tab-persistence.ts`. This preserves one validation rule within the file scope. The call can switch directly to the validator if that API becomes public.
- Use the existing workflow row when present and reserve horizontal space on the existing compact title row otherwise. On the 56 px collapsed rail, the badge reads “CC” and the button's accessible name and tooltip say “Command Center.” A new row would change card geometry. These presentation choices are reversible.

## Deviations from plan

- The public persona helper provides the required marker validation because Chat State does not directly export the validator.

## Open issues

- Pixel-level placement is unverified without a rendered check. The focused canvas tests verify the DOM and host geometry bindings.
- Other worktree changes belong to existing or parallel work, including backend and shared origin changes, Chat fixtures, Chat State, the Command Center coordinator, the Chat adapter, app configuration, and task artifacts. This batch left those changes in place.
