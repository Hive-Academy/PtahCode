# Report G8e — G-VIEW · TASK_2026_2443_4054

## Result

G8e is implemented in its write set. Nothing is committed. The drawer is not complete until G8f binds two drawer members (open issue 1).

## Changed files

All paths are under `libs/frontend/chat/src/lib/settings/providers/`.

| File | Change |
|---|---|
| `connection-drawer/connection-kind.ts` | A native API id is always `api-key` (no Accounts, Advanced or Claude defaults). New `geminiApiCardInput()` and `GeminiApiCardContext`: the one mapping to `resolveGeminiApiCardState` (D-45 rules). |
| `connection-drawer/overview-tab.component.ts` | New inputs `nativeState`, `billingLine`, `siblingLink` and output `openSiblingRequested`. A native state supplies status, dot or warning icon, "Credential", "Last check" and the check button label. The masked-hint row does not override it. A failed check request still reads "Check failed". |
| `connection-drawer/overview-tab.component.spec.ts` | New cases for the native state, the mapping, the tab set, the billing line and the sibling link. Sentinel check. |
| `connection-drawer/models-tiers-tab.component.ts` | Tier read, write and undo use `toCatalogueProviderId`. The picker and the labels keep the connection id and name. An API connection shows "Same models as Antigravity. Usage and limits are tracked separately." |
| `connection-detail-drawer.component.ts` | Builds the `gemini-api` native state. API ids get the auth mode and billing line from `credentialLabels`, and an "Open Antigravity" link. New input `siblingKeyHint` and output `openSiblingRequested`. The §8.2 alert shows on Overview and Credentials, and `showingSiblingHint` goes to the credentials tab. For an unreadable or unavailable key, "Retry check" emits `keyRetryRequested`. |

CLI wording and the "Provider sign-in" strings did not change.

## Checks

| Check | Result |
|---|---|
| Jest chat: overview, models-tiers, connection-kind, drawer, drawer-write, credentials specs, plus one temporary drawer spec | 7 suites, 179 tests passed. This run was before the last type fixes in the overview spec. |
| Jest chat: `overview-tab.component.spec.ts`, final | 65 passed |
| `tsc` `chat/tsconfig.lib.json` | pass |
| `tsc` `chat/tsconfig.spec.json` | FAIL: 395 errors, the known count. None is in a G8e file. |
| `eslint` on the five files | pass |

The temporary spec `zz-g8e-tmp.component.spec.ts` checked the `gemini-api` drawer and the `antigravity-cli` alert. I removed it, because it is not in the write set.

The template type check and the Electron visual review did not run (coordinator). `npm run verify` and `nx` did not run.

## Open issues for the coordinator

1. **G8f must bind the drawer in `providers-settings.component.ts`.** The G8f brief does not list these bindings.
   - `[siblingKeyHint]`: the same value that the card gets (include the Setup pin, G8b issue 4). Without it, the drawer shows no alert.
   - `(openSiblingRequested)="openDrawer($event, 'credentials')"`. The drawer applies `initialTab` when the connection changes. Make sure that focus return still goes to the original opener.
2. **G8f card input.** Use `geminiApiCardInput()` from `connection-drawer/connection-kind.ts` for the card, so the card and the Overview agree. The drawer reads `connections().status` itself. It passes `usedByCount = null` until Used By is complete.
3. **Test coverage.** `connection-detail-drawer.component.spec.ts` and `models-tiers-tab.component.spec.ts` are not in the write set. Permanent cases are still necessary for: `gemini-api` tiers on `antigravity-cli`, the shared-models note, the drawer alert and `keyRetryRequested`.
4. **"Unsupported tiers" (plan row :149).** The design spec defines no state or copy for it. I added nothing. Confirm if C-VIEW owns it.
5. **§7 CLI labels in the drawer.** The `antigravity-cli` drawer still shows "CLI subscription". Assign this to C6a or a later batch if §7 applies to it.
6. **`codex-api`.** The drawer uses `isNativeApiProviderId`, so auth mode, billing line, tab set and shared catalogue apply only after C-ID and C-VIEW add the id and its catalogue row. The native state is `gemini-api` only.
