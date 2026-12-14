# Report G8f — G-VIEW · TASK_2026_2443_4054

## Result

G8f is implemented in its write set, with the D-48 and D-51 extensions. Nothing is committed.

## Changed files

All paths are in `libs/frontend/chat/src/lib/settings/providers/`.

| File | Change |
|---|---|
| `providers-settings.component.ts` | Pairs, count, card bindings and drawer bindings (see Behavior). |
| `providers-settings.component.spec.ts` | New `describe` for G8f. `StateStub` has `setupModel`. The "leaves the Claude card off the page" case is rewritten to design §4.1 rule 4. |
| `connection-usage.ts` | New `siblingHintConsumers()`: the Used By entries of one connection plus the Setup pin. `null` while a source is incomplete. |
| `connection-usage.spec.ts` | Cases for `siblingHintConsumers()`. |
| `provider-connection-card.component.ts` | Container query under 26rem (D-48a). Full-width blocked line for native and partner cards (D-48b). |
| `provider-connection-card.component.spec.ts` | Cases for both layout items. |

## Behavior

- The grid uses `{ includePairs: true }` and `orderConnectionsByPair(list, activeId)`.
- "N configured" counts only cards that are `configured` or have an unreadable key. I used this as the "setup-only" rule of design §4.1.
- The `gemini-api` and `antigravity-cli` cards take name, badge and subtitle from `credentialLabels()`. `codexSignInLabels` did not change.
- The `gemini-api` card takes `nativeState` from `resolveGeminiApiCardState(geminiApiCardInput(...))`, with the same inputs as the drawer.
- "Check again" on the `gemini-api` card calls `refreshConnections()`. An external `cli-check` does nothing for this id.
- One `antigravityKeyHint` value goes to the card and to the drawer. It is `null` while connections, Used By or the Setup pin load or fail.
- The card hint link opens the `gemini-api` drawer on Credentials. A link inside the drawer switches the connection and keeps the original focus target.

## Checks

| Check | Result |
|---|---|
| Jest chat: page spec, usage spec, card spec | 3 suites passed, 191 tests passed |
| `tsc` `chat/tsconfig.lib.json` | pass |
| `tsc` `chat/tsconfig.spec.json` | FAIL: 395 errors, the known count. None is in a G8f file. |
| `eslint` on the six files | 0 errors, 1 warning (`max-lines` on `providers-settings.component.ts`, which was already too long) |

`npm run verify`, `nx`, the template type check and the Electron visual review did not run.

## Open issues for the coordinator

1. Run `typecheck-templates` and the Electron visual review. Jest cannot test the container query, so the card spec reads the style source only. Check a card under 26rem, with the hint and with a blocked line.
2. The "Open Antigravity" link of the `gemini-api` drawer also opens the Credentials tab, as the D-51 binding says. I did not check which tab the `antigravity-cli` drawer shows for this request. Check it in the visual review.
3. `connectedProviderIds` (wizard badges) still uses the route status for `gemini-api`, not `nativeState`. I did not change it.
4. The hint reads `state.setupModel()` from `providers-settings-state.service.ts`. G9f edits that file now. Run the inner loop after G9f is complete.
5. Four of my files were not Prettier-formatted at HEAD (page component, page spec, `connection-usage.ts` and its spec). I did not reformat them. The pre-commit `lint-staged` hook can change them.
6. `git status` also shows changes from the parallel lanes. Stage G8f files by path.
