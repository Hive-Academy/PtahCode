# Report G8c — G-VIEW · TASK_2026_2443_4054

## Result

G8c is implemented in its write set. Nothing is committed.

## Changed files

All paths are in `libs/frontend/chat/src/lib/settings/providers/`.

| File | Change |
|---|---|
| `sibling-key-hint.component.ts` | New. `ptah-sibling-key-hint` with variants `card`, `alert` and `pointer`, and the design §8.2 copy for `gemini-api` and `codex-api`. Output `openRequested` carries `targetId`. It makes no mutation. |
| `sibling-key-hint.component.spec.ts` | New. |
| `provider-connection-card.component.ts` | New inputs `nativeState` and `siblingKeyHint`. New output `siblingHintRequested`. |
| `provider-connection-card.component.spec.ts` | New cases for the native state and the hint. Existing cases did not change. |

## Behavior

- `nativeState` (a `NativeCardState`) replaces the derived status, dot, tone, spine, credential line, inline action and "Used by" count. When it is `null`, the card behaves as before.
- A blocked native main route shows on its own full-width line (design §4.2).
- The keyboard order is: details trigger, inline action, hint link, scope badge (design §13). When a card has a hint, the scope badge moves to the hint line.

## Checks

| Check | Result |
|---|---|
| Jest chat: hint spec, card spec, card state spec | 3 suites, 172 passed |
| `tsc` `chat/tsconfig.lib.json` | pass |
| `tsc` `chat/tsconfig.spec.json` | FAIL: 396 errors. None is in a G8c file. See issue 4. |
| `eslint` on the four files | pass |

The template type check and the Electron visual review did not run (coordinator). `npm run verify` and `nx` did not run.

## Open issues for the coordinator

1. **G8f must bind the new card API.** No parent passes these values yet.
   - `[nativeState]="resolveGeminiApiCardState(...)"` for `gemini-api`, with the D-45 input mapping.
   - `[siblingKeyHint]="siblingKeyHint(...)"` for `antigravity-cli`.
   - `(siblingHintRequested)`: open the drawer of the given id on Credentials.
   - The card actions use the existing outputs (`addKeyRequested`, `replaceKeyRequested`, `checkConnectionRequested`, `checkAgainRequested`, `retryRequested`, `keyRetryRequested`).
2. **G8e uses the hint in the drawer.** Use `variant="alert"` or `variant="pointer"`. G8e does not list this in its brief. Check that a batch owns the Overview and Credentials placements (G8d owns the Credentials tab).
3. **Layout not done in G8c.**
   - The action cluster does not move below the provenance line under 26 rem (plan row :147).
   - A blocked connection without `nativeState` keeps the old inline badge. Design §4.2 asks for the full-width line for a blocked partner also.
4. **One spec type error is new against the G8a and G8b count (395).** `provider-connection-card.state.spec.ts(482,27)`: `"method-unsupported"` is not assignable to the reason type. That file is not in the G8c write set. `rpc-auth.types.ts:358` has the value, so find which reason type the fixture helper uses.
