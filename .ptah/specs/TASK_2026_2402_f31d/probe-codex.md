# Read-only repository probe

`PTAH_LANE_POLICY` is declared in `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:477`. The text itself specifies the effective repository search/read preference: use the matching Ptah tool first for workspace reads, searches, and listings; use native read/view-file, search/grep, or list/glob only if that Ptah tool errors or returns zero hits, and name the failed tool (`cli-adapter.utils.ts:482-484`). It further says to use `ptah_inspect` for read-only git status/diff/log and native git for state changes (`:487`).

The shared prompt path appends this policy to task text in `buildTaskPrompt` (`cli-adapter.utils.ts:616-618`). One provider-specific delivery difference: Codex sends the policy in `developerInstructions`, joined with the optional role (`codex-app-server-lane.adapter.ts:553-558`); Pi configures `lanePolicyDelivery: 'system-prompt'` (`pi-cli.adapter.ts:538-545`).

**Ptah repository tools:** none were visible in my tool list, and I called none. Tool-list inspection returned no `ptah_*` tools, so I used scoped native `rg`/`sed` reads as fallback. The exposed deferred namespace indicated `mcp__ptah`, but listed no callable Ptah tools.
