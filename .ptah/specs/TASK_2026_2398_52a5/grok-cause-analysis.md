# Grok same-build MCP and guidance analysis

The fixture at build `297d9ecca5` proved that Grok received built-in Ptah tools but did not discover `parity_echo` or the project marker. Those observations are distinct from a failed MCP connection (`codex-live-fixture/.ptah/live-parity-fixture/evidence.md:26-35`, `followup-grok.md:5-35`).

## Connector

- **Confirmed:** the fixture installer requested target `claude` (`setup.md:7-17`), but gateway intent discovery uses `intents.listFor(root)` and servability/config, without filtering by CLI target (`server-sources.ts:329-365`). The end-to-end test serves a workspace install with `targets: ['claude']` to a privileged session caller (`gateway-stdio-intent.spec.ts:119-184`). Target choice alone does not explain Grok's omission.
- **Confirmed:** the common manager mints Grok a privileged agent credential bound to its `workingDirectory` (`lane-mcp-token-rule.ts:11-25`, `lane-mcp-credentials.ts:64-99`, `agent-process-manager.service.ts:1543-1553`). Its Ptah attachment uses that root and token (`lane-mcp-attachments.ts:13-30` at the smoke build).
- **Inference:** passing Codex and Claude lanes saw the qualified name `ptah_parity_fixture__parity_echo` (`result-codex.md:3-4`, `result-claude.md:7-8`); Grok saw host tools but did not discover that name (`result-grok.md:7-20`, `followup-grok.md:5-15`). The old gateway forwarded names with `__` unchanged. The follow-up code encodes Grok-facing aliases and reverses them at call routing (`gateway-tool-bridge.ts:137-205`). This supports a Grok separator incompatibility. Direct same-token HTTP `tools/list` evidence is still needed to prove that precise cause.
- **New-build live result:** Grok listed `ptah__ptah_uparity_ufixture_u_uparity_uecho`, called it with its advertised empty schema, and received `quartz-bridge-824` (`followup-newbuild-grok.md:7-15`). Its built-in `ptah_task_list` also worked (`:17-22`). The alias change resolves the observed connector omission in the live lane without changing scope or permissions. The exact old-build parser rejection remains an inference because no same-token HTTP catalog capture exists from that build.

## Guidance

The fixture root `AGENTS.md` contains the marker (`AGENTS.md:3-4`), and the Grok lane did not receive it (`result-grok.md:30-34`). The smoke build's ACP first-turn prompt used `options.projectGuidance`; the follow-up code reads the root-to-cwd `AGENTS.md` chain explicitly for Grok (`provider-session-lane-handle.ts:100-128,517-524`). A new-build live call must verify the marker reaches the Grok prompt.

The new-build lane reported `copper-orchard-619` from the fixture guidance (`followup-newbuild-grok.md:24-31`). Its role marker was absent because this follow-up spawn did not assign a role; that is not a guidance failure.

## Narrow live proof

For the same privileged Grok caller and fixture root, compare the sanitized HTTP `tools/list` gateway alias with Grok's discovered tool list, call the alias, and require `quartz-bridge-824`. Separately require the first-turn guidance marker `copper-orchard-619`. Keep model/sign-in failures distinct from MCP failures. Do not broaden permissions to compensate for a missing catalog.
