# B4 — SDK lane ownership

Implemented D12. Only two code files changed in this batch, both under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

- `agent-process-manager.service.ts` — The `doSpawnSdk` call to `runSdk` conditionally includes `info.parentSessionId`. This reuses the resolved owner without repeating resolution or logging. The base interface is unchanged.
- `agent-process-manager.service.spec.ts` — Four cases cover Claude and Codex UUID forwarding, absence of the key for ownerless Claude, and Claude resume from a different owner. The resume test maps the current caller’s tab to a session and checks both the stored owner and the SDK argument.

## Adapter review

Claude reads the field for session context and routing. Codex, Cursor, OpenCode and Pi select specific fields for prompts, SDK calls and process configuration. Antigravity, Copilot, Grok and Kimi pass options internally to the shared ACP runtime, which constructs transport arguments from vendor spawn profiles and selected fields. I found no path that sends the extra field to a non-Claude process or logs it in those adapters.

## Focused checks

- Jest with the runtime config, in band, coverage off, limited to the manager service spec — 387 of 387 passed.
- TypeScript with no emit — both runtime tsconfig.lib.json and tsconfig.spec.json passed.
- ESLint on both changed files — zero errors and three existing service warnings for explicit any, file length and an empty arrow function.

## Residual risks

The tests exercise the manager with a mock SDK adapter. Live Electron prompt routing and disappearance of the two warnings were not verified. Truly ownerless lanes still omit the field and rely on existing fallback handling.
