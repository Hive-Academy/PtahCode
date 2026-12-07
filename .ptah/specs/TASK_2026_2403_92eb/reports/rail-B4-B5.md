# Rail B4 + B5 report

Root: `libs/frontend/command-center/src/lib/`

## B4: work node identity keys

- MODIFIED `model/command-center.store.ts`: `CommandWorkNode` gains optional `agentId` and `parentSessionId`. Both are set only on agent nodes.
- MODIFIED `model/work-projection.ts`: `projectOwnedWork` sets `agentId` on every agent node. It sets `parentSessionId` only on SDK agent nodes. The `node.id` format is unchanged.
- MODIFIED `model/work-projection.spec.ts`: new case. Agent nodes carry the keys, root and child nodes do not, and the ids are unchanged.
- MODIFIED `components/command-center-projection.source.spec.ts`: new case. SDK nodes use `agentId` and fall back to `parentToolUseId`. CLI nodes get no `parentSessionId`.
- `components/command-center-projection.source.ts` is NOT modified. It already maps `agentId: agent.agentId ?? agent.parentToolUseId` and `parentSessionId` into `OwnedAgent`, so no change was needed.

## B5: presentational header, stats grid and state label

- MODIFIED `components/command-state-icon.ts`: adds `stateLabel(state)` with the sentence-case mapping, and returns `Unknown` for any value outside the union. `stateBorder` stays exported and byte-identical.
- CREATED `components/command-state-icon.spec.ts`: covers all labels, the fallback, and the existing icon, color and border mappings.
- CREATED `components/command-rail-header.component.ts`: selector `ptah-command-rail-header`.
  - Inputs: `node: CommandWorkNode | null` (default null), `delegatedCount` (default 0), `runningCount` (default 0), `now` (required), `reducedMotion` (default false). It has no outputs.
  - Layout: a fixed 7rem `<header aria-label="Selected work">` with 12px padding. Row 1 is a caption with the kind label and "Updated <relative>". Row 2 is the `h2` label, truncated with a `title`, and `aria-describedby` points at the kind and state. The state shows an icon and a word in `stateColor`, and the icon spins only for running or starting when `reducedMotion` is false. Row 3 is a `<dl>` with Provider (mark, or a monogram fallback) and Elapsed (live time / `Ran <d>` / missing). Row 4 is a `<dl>` with Task: the first line, capped at 160 characters, ellipsis plus `title`. For the root, row 4 is "Work" and shows "N delegated, M running" or "None delegated".
  - A missing value shows a muted `—` (aria-hidden) plus a sr-only "not available". With no node, the header shows "No agent selected" at the same height.
- CREATED `components/command-rail-header.component.spec.ts`: covers the kind labels, empty state, known/unknown/null provider, task truncation, running/finished/no-start elapsed, missing updated time, root counts, spin and reduced motion, and the describedby wiring.
- CREATED `components/command-node-stats.component.ts`: selector `ptah-command-node-stats`.
  - Input: `vm: CommandNodeStatsVm` (required), where `CommandNodeStatsVm` is `{ kind: 'session'|'subagent'|'lane'|'child'|'empty'; rows: { label; value; provisional? }[] }`. The file also exports `CommandNodeStatsRow`. It has no outputs.
  - Kind `empty` shows "Stats appear after the first turn." Any other kind shows a "This node" group title (`h3`, labelling the section), then a 2-column `<dl>` grid (gap 8px 16px, tabular numbers). Provisional values get a `~` prefix and a sr-only "estimated". With no rows, it shows "No session data for this agent."
- CREATED `components/command-node-stats.component.spec.ts`.

The page was not touched (that is B9). Neither was `command-session-stats.component.ts` or `command-node-detail`. The new components are not added to the lib barrel, because the page imports them locally.

## Decisions

- **Elapsed for idle, queued or awaiting-input nodes that have a `startedAt`:** shows `—`. The spec defines only live (running/starting) and terminal states. Easy to reverse.
- **Kind label for an agent node without an `agentKind`:** "Subagent" (only `cli` maps to "CLI lane"). Easy to reverse.

## Checks (all run in the worktree)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <work-projection.spec, command-center-projection.source.spec, command-rail-header.component.spec, command-node-stats.component.spec, command-state-icon.spec>`: 5 suites and 34 tests passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx eslint <the 10 changed files>`: exit 0, no errors. The `@nx/enforce-module-boundaries` rule was skipped ("No cached ProjectGraph"), so the boundary check is unverified locally. The imports are `@ptah-extension/chat-ui` and `@ptah-extension/ui`, the same ones `command-node-detail` already uses.
- Not run (forbidden for this lane): `typecheck-templates`. The templates were compiled by jest-preset-angular in the specs.
