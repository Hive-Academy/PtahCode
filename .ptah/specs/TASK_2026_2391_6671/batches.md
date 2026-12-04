# Batches (file-disjoint; run in parallel as codex lanes)

| Batch | Scope | Project | Lane | State |
|---|---|---|---|---|
| B1 | Kimi credential + attachment diagnostics | cli-agent-runtime | codex 63bd4b25 | COMPLETE (jest 383 pass, tsc ok, eslint 0 errors) |
| B2 | Agy declaration budget + schema projection (+ gateway tools) | vscode-lm-tools | codex 416330ff | COMPLETE (jest 464 pass, tsc ok, eslint 0 errors; all 80 host tools <= 1,400 B) |
| B3 | Lane instructions: server alias, single reporting block, verification rule, tool rows, decide-don't-ask | cli-agent-runtime, shared, vscode-lm-tools specs | codex 967f8e8f | COMPLETE (jest 132+261+81 pass, tsc x3 ok, eslint 0 errors) |
| B4 | Cross-lane parity tests (host tool set, gateway, instruction blocks) | cli-agent-runtime, vscode-lm-tools | codex 5c8b933c + fix lanes | COMPLETE |
| Deferred | Pi MCP extension, Copilot stdio bridge | - | follow-up task | deferred (decision 10) |
