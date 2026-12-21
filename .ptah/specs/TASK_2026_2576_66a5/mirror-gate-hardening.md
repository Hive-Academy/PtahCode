# Mirror gate hardening

The repository gate **failed as expected** on `plugins/ptah-nx-saas/commands/init-saas.md`. The coordinating session owns its mirror update. I left both mirror trees and all three baseline entries and their comment untouched.

## Changes

- `scripts/validate-skill-mirrors.mjs` pairs flat Markdown commands by filename, compares bytes, and counts commands separately. Unpaired top-level skills and commands remain informational. Within paired skills, directory paths now participate in both directions, even when empty. Loose files in either skills root fail.
- The validator rejects symlinks by path before traversal or file reads. This keeps reads inside the intended trees, avoids cycles, and handles dangling links without resolving targets. It also checks root directories and scans unpaired skill trees for links.
- A baseline path leaves the unvisited set only when two files are compared. An unused entry fails with removal instructions. Identical bytes still fail for a baselined pair.
- `.github/workflows/content-manifest.yml` now includes `.claude/commands/**` in pull request paths and names both mirror types in the check. No dependencies were added.

## Focused checks

`node --check scripts/validate-skill-mirrors.mjs` and `npx eslint scripts/validate-skill-mirrors.mjs` both exited 0 without output. Ptah reported no diagnostics in the requested files and 1,131 errors in sibling files outside this task.

`npm run validate-skill-mirrors` exited 1. Combined output follows.

```text

> @ptah-extension/source@0.0.0 validate-skill-mirrors
> node scripts/validate-skill-mirrors.mjs

Known drift: plugins/ptah-core/skills/agent-lanes/SKILL.md
Known drift: plugins/ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md
Known drift: plugins/ptah-core/skills/session-handoff/SKILL.md
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-architect
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-initializer
Plugin only: plugins/ptah-dotnet/skills/nx-dotnet-workspace
Plugin only: plugins/ptah-react/skills/composition-patterns
Plugin only: plugins/ptah-react/skills/react-best-practices
Plugin only: plugins/ptah-react/skills/react-nx-patterns
Local only: .claude/skills/angular-component
Local only: .claude/skills/angular-developer
Local only: .claude/skills/execute-phase-gated-task
Local only: .claude/skills/frontend-design
Local only: .claude/skills/nx-workspace
Local only: .claude/skills/playwright-cli
Local only: .claude/skills/tailwind-css-patterns
Local only: .claude/skills/typescript-advanced-types
Command bytes differ: plugins/ptah-nx-saas/commands/init-saas.md
Checked 20 skill mirrors and 7 command mirrors.
```

## Fixture proofs

A Node harness ran each case in a fresh temporary tree. It redirected the validator's three filesystem calls to that tree in memory and added the bogus baseline only to the stale case in memory. Each tree had three differing baseline pairs and one matching command before mutation. The harness printed each child exit status and stderr, asserted the expected exit status, and checked cleanup in a finally block. The harness exited 0.

```text
control (exit 0)
command (exit 1)
Command bytes differ: plugins/ptah-core/commands/demo.md
symlink (exit 1)
Symlink not allowed: .claude/skills/agent-lanes/dangling
Symlink not allowed: plugins/ptah-core/skills/linked
Symlink not allowed: plugins/ptah-core/skills/agent-lanes/nested
Missing mirror file: .claude/skills/agent-lanes/dangling
Extra mirror directory: .claude/skills/agent-lanes/nested/
empty (exit 1)
Extra mirror directory: .claude/skills/agent-lanes/extra/
Missing mirror directory: .claude/skills/agent-lanes/outer/
Missing mirror directory: .claude/skills/agent-lanes/outer/inner/
loose (exit 1)
Loose file in skills root: .claude/skills/stray.md
Loose file in skills root: plugins/ptah-core/skills/stray.md
stale (exit 1)
Remove stale allowlist entry: plugins/ptah-core/skills/bogus/SKILL.md
identical (exit 1)
Files now match. Delete the allowlist entry for plugins/ptah-core/skills/agent-lanes/SKILL.md
All fixture directories removed.
```

## Cleanup

Git status after cleanup, via Ptah, shows the shared worktree changes and no temporary fixtures. I did not reset any existing changes.

```text
## feat/new-project-guided-setup
 M .claude/skills/angular-frontend-patterns/SKILL.md
 M .claude/skills/ddd-architecture/SKILL.md
 M .claude/skills/ddd-architecture/references/repository-pattern.md
 M .claude/skills/nestjs-backend-patterns/SKILL.md
 M .claude/skills/nestjs-deployment/SKILL.md
 M .claude/skills/nx-workspace-architect/references/workspace-setup.md
 M .claude/skills/orchestration/references/strategies.md
 M .claude/skills/resilient-nestjs-patterns/SKILL.md
 M .claude/skills/saas-platform-patterns/SKILL.md
 M .claude/skills/saas-workspace-initializer/references/stage-a-workflow.md
 M .claude/skills/webhook-architecture/SKILL.md
 M .github/workflows/content-manifest.yml
 M content-manifest.json
 M libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts
 M libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts
 M libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts
 M libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts
 M libs/shared/src/lib/constants/stack-profiles.ts
 M libs/shared/src/lib/types/stack-profile.types.ts
 M package.json
 M plugins/ptah-angular/skills/angular-frontend-patterns/SKILL.md
 M plugins/ptah-core/skills/ddd-architecture/SKILL.md
 M plugins/ptah-core/skills/ddd-architecture/references/repository-pattern.md
 M plugins/ptah-core/skills/orchestration/references/strategies.md
 M plugins/ptah-nx-saas/commands/init-saas.md
 M plugins/ptah-nx-saas/skills/nestjs-backend-patterns/SKILL.md
 M plugins/ptah-nx-saas/skills/nestjs-deployment/SKILL.md
 M plugins/ptah-nx-saas/skills/nx-workspace-architect/references/workspace-setup.md
 M plugins/ptah-nx-saas/skills/resilient-nestjs-patterns/SKILL.md
 M plugins/ptah-nx-saas/skills/saas-platform-patterns/SKILL.md
 M plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md
 M plugins/ptah-nx-saas/skills/webhook-architecture/SKILL.md
 M plugins/ptah-react/skills/react-best-practices/SKILL.md
 M plugins/ptah-react/skills/react-nx-patterns/SKILL.md
?? .ptah/specs/TASK_2026_2576_66a5/
?? scripts/validate-skill-mirrors.mjs
```

All requested proofs ran. The live command drift remains unresolved by design.
