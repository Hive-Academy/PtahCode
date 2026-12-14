# Report G8a — G-VIEW · TASK_2026_2443_4054

## Result

G8a is implemented in its write set. Nothing is committed.

## Changed files

| File | Change |
|---|---|
| `libs/frontend/core/src/lib/services/connection-credential-labels.ts` | New. `credentialLabels(providerId, details?)` with the design §7 strings for the four native ids. Returns `null` for other ids. |
| `libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts` | New. |
| `libs/frontend/core/src/index.ts` | Exports the new file. Prettier also wrapped the last export line. |
| `libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts` | New. `CONNECTION_PAIRS`, `isPairedConnection`, `orderConnectionsByPair`. |
| `libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts` | New. |
| `libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts` | New opt-in third argument `{ includePairs: true }`. The default behavior does not change. |

## Checks

| Check | Result |
|---|---|
| Jest core, `connection-credential-labels.spec.ts` | 23 passed |
| Jest chat, `connection-pairs.spec.ts` and `providers-settings.component.spec.ts` | 2 suites, 111 passed |
| `tsc` `core/tsconfig.lib.json`, `chat/tsconfig.lib.json` | pass |
| `tsc` `core/tsconfig.spec.json` | FAIL: 117 errors, none in G8a files |
| `tsc` `chat/tsconfig.spec.json` | FAIL: 395 errors, none in G8a files |
| `eslint` on the six files | pass |

I did not compare the spec `tsc` errors with `main`. `npm run verify` and `nx` did not run (lane rule).

## Open issues for the coordinator

1. **G8f must turn on the pair bypass.**
   - An always-on bypass failed one test in `providers-settings.component.spec.ts`: "leaves the Claude card off the page when accounts are unavailable". That spec is in the G8f write set.
   - G8f must pass `{ includePairs: true }` in `providers-settings.component.ts`.
   - G8f must rewrite that test, because design §4.1 rule 4 says that both cards always render.
2. **G8f must also wire these items:**
   - Replace the active-only sort with `orderConnectionsByPair(list, this.activeId())`.
   - Exclude setup-only cards from the "N configured" count.
3. **Codex pair.** `CONNECTION_PAIRS` has the Claude and Gemini pairs only. The plan (`implementation-plan.md:144`) adds `[codex-api, openai-codex]` in C-VIEW. That batch must also update the pair test.
4. **Active connection without a pair.** It moves to the top, as it does now. The design text speaks only about pairs.
5. **Interpretations of §7:**
   - The card subtitle of `openai-codex` is the literal `ChatGPT sign-in · plan`. If "plan" is a placeholder for the plan name, the label needs a new detail field.
   - Each API drawer subtitle has the `API key · ` prefix. `codex-api` also gets "No key stored" and "Stored key unreadable".
   - `drawerSubtitle` is `null` for an API id if the caller gives no `keyState`.
   - `overviewCredential` is `null` for the API ids, because §6 state text supplies it.
6. **`codexSignInLabels`** stays in place. C6a removes it.
