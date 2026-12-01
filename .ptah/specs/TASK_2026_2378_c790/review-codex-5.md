**Verdict** changes-needed

## Findings

- **Merge gate: The diff against local `main` exceeds the agreed three-file scope.** `git diff main` shows 98 tracked files, 95 outside the requested scope. Examples include `.claude/skills/agent-lanes/SKILL.md:142` and `.github/workflows/publish-electron.yml:227`. Branch HEAD `801b825b94` is 17 commits behind local `main` at `f72a06887d`, with zero branch-only commits. The tracked working-tree diff against HEAD contains exactly the three expected files. Bring the branch onto the intended `main` base and confirm the three-file diff before merging.

## Coverage and verification

- The core fix passes code review. `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:544` defines a clearly named 1,000-turn default that raises the ceiling for long queries while keeping a finite cap. The helper at line 2701 passes through the explicit value or the default without arithmetic or a `maxTokens` dependency. Its sole production call at line 1929 still assigns that result directly to the SDK option. The three-file patch leaves the direct `maxTurns` call sites intact.
- `libs/shared/src/lib/types/ai-provider.types.ts:217` documents the per-query cap and fallback. The optional, readonly numeric field at line 222 follows the adjacent `maxTokens` declaration.
- The three cases at `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts:1612` exercise the real builder with an unset cap, a token budget alone, and an explicit 42-turn cap alongside the token budget. The old implementation would yield 200 in all three cases. The default cases use the named constant, with its value verified by source inspection.
- The requested scoped Jest command exited 0. One suite passed with all 144 tests, including the three new cases. Jest reported 52.514 seconds.