# B3 permission guidance

Updated `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts` and
`.claude/skills/agent-lanes/SKILL.md` for D8 and D9. Both recommend omitting
`permission` for write lanes. They cover the full-auto raise on every yolo-capable CLI,
including Codex (`danger-full-access`), the Claude and Codex defaults for `auto-edit`
outside full auto, read-only `plan` without deliverables, and refusal of `ask` under full auto.

No additional mirrors changed. Searches in `libs/` and `.claude/` found no other copy,
spec assertion or snapshot of the old text. The stdio builder reuses `buildAgentSpawnTool`
and the spawn argument schema has no separate permission description.

## Focused checks

- Jest ran `tool-description.builder.spec.ts`, `agent-spawn-surface-parity.spec.ts` and
  `agent-spawn-args.schema.spec.ts`. All 232 tests passed with the final D9 wording.
  A transient TS2353 in the concurrently edited Claude adapter cleared before the final run.
  Node emitted a Jest config module warning.
- ESLint exited 0. The builder exceeds the file length limit. Markdown had no matching
  configuration and the module boundary rule skipped because no project graph was cached.
- Manually checked the final wording in both files against D9.
