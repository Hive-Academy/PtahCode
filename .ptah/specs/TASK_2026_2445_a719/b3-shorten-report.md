# B3 shortened permission guidance

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts` now uses 292 ASCII characters for the provider-neutral `permission` description. The budget and agent-lanes skill are unchanged.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap` changed only on lines 45, 128 and 210. Each `ptah_agent_spawn` hash changed from `c14fab3714c4da8e` to `87719d94b5ce48fb`.

The first five-spec run failed only on those three hashes. Ran Jest with `-u` only for `effective-tool-list.spec.ts` and compared all 260 snapshot lines before and after.

The final focused run passed all 223 tests and 4 snapshots across the five requested suites, including the eager budget and vendor checks. ESLint on the builder passed with one existing file-length warning.
