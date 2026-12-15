# Brief N1 — consistent connection display names (TASK_2026_2443_4054, #1732, D-65)

Binding user requirement (D-65). Not open for debate.

## Names (display only)

| Provider id | Display name |
|---|---|
| `claude-cli` | Claude (subscription) |
| `anthropic` | Claude (API) |
| `openai-codex` | Codex (subscription) |
| `codex-api` | Codex (API) |
| `antigravity-cli` | Antigravity (subscription) |
| `gemini-api` | Antigravity (API) |

## Rules

1. One shared source. Add one exported map (for example `CONNECTION_DISPLAY_NAMES` with a typed lookup) in `libs/shared/src/lib/providers/` and export it from the shared index. The provider catalogue entries (`claude-cli-provider-entry.ts`, `anthropic-api-lane-entry.ts`, `codex-provider-entry.ts` and the new `codex-api` entry, `provider-session-provider-entries.ts`) read their `name` from it. `credentialLabels()` (`libs/frontend/core/src/lib/services/connection-credential-labels.ts`) reads the same map. No string copies of the six names anywhere else in source; specs may use literals to assert the result.
2. Everywhere a user reads the connection name, show the display name: Settings cards and the pair grouping, detail drawers (heading), confirm dialogs, sibling hints and alerts, main-agent picker, lane matrix payer choices, agent cards and run headers, the chat auth banner, plan-limit rows, usage and dashboard rows, the setup wizard. Find them with `git grep -n` for the old names: `'Antigravity'`, `Antigravity ·`, `'Gemini API'`, `Gemini API ·`, `'OpenAI Codex'`, `OpenAI Codex ·`, `'Claude (Subscription)'`, `'Claude API'`, `Claude subscription`, and the `credentialLabels` fields `name`, `pickerOption`, `usedBy`, `route`, `drawerHeading`, `dashboardTitle`.
3. Do not duplicate the credential kind next to the new name. "Antigravity (subscription) · CLI sign-in" is redundant; use the display name alone where the old text was name + credential kind. A separate factual descriptor (badge "CLI" / "API key", auth mode, billing line) may stay.
4. Keep factual body text where it is needed. Example: the Antigravity (API) key field may still say that it takes a Gemini API key from Google AI Studio; the agy CLI is still "the Antigravity CLI"; "ChatGPT sign-in" as a credential descriptor stays.
5. Do NOT change provider ids, storage keys, settings keys, RPC values, telemetry names or event names. Do not change model names.
6. Update specs and snapshots that assert the old names. Keep each assertion; change the expected text. Never delete a test to make it pass.
7. If the MCP tool descriptions or `ptah.agent` help name these connections by display name, check the byte budget specs in `vscode-lm-tools` before changing them; prefer leaving ids there.

## Write set

Files under `libs/shared`, `libs/frontend/core`, `libs/frontend/chat`, `libs/frontend/chat-streaming`, `libs/frontend/dashboard` and `libs/frontend/*` that show a connection name, with their specs and snapshots; backend files only where a backend builds user-visible connection-name text (list them in the report). No other lane runs during N1.

## Report

List every changed file, the shared source, any place you left an old name on purpose (with the reason), and the focused checks with exact results.

## Added scope (D-66, parent decision)

8. `ptah.agent` help text: the `execute_code` namespace (`libs/backend/vscode-lm-tools/.../agent-namespace.builder.ts`) has no help string for `nativeConnectionId`. Add a short one: "cli antigravity only: 'antigravity-cli' (default, Antigravity (subscription), agy CLI sign-in) or 'gemini-api' (Antigravity (API), saved Gemini API key)". Ids stay the values; display names only in the prose. Update the help/snapshot specs and keep every byte budget spec green (`effective-tool-list` snapshot, Antigravity declaration budget). If the MCP tool description (`tool-description.builder.ts`, nativeConnectionId property) can name the display names within its byte budget, align it; if the budget does not allow it, leave it and say so.
