# B3 guidance fix

Updated `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts`
and `.claude/skills/agent-lanes/SKILL.md`. Both distinguish prompts in the owner's tab from
the unattended policy for new ownerless Claude `auto-edit` lanes. D11 records that resumed
ownerless lanes still prompt. Both texts list the allowed commands, working-directory write
scope, default 60-second monitor approval window and denial on expiry. Both prohibit
`git add`, `git commit` and `git push`. D9 full-auto wording is unchanged.

No spec or snapshot asserted the replaced wording in searches across `libs/` and `.claude/`.

- Focused Jest passed all 232 tests in `tool-description.builder.spec.ts`,
  `agent-spawn-surface-parity.spec.ts` and `agent-spawn-args.schema.spec.ts`.
  Node emitted a module warning for the Jest config.
- ESLint exited 0 with two warnings. The builder exceeds the line limit and Markdown
  has no matching configuration. Manually checked both edited passages.
