# Context — Codex (API) needs its own account home

Priority: high. The user raised it during the credential test and called it important.
Implementation carrier of the analysis task `TASK_2026_2478_3042` (`relatesTo`). The analysis task
folder is committed only on branch `chore/credential-test-main` and stays read-only.

- Worktree: `/home/<user>/projects/PtahCode/.claude-worktrees/feat-codex-api-own-home-605ed41765e1`
- Branch: `feat/codex-api-own-home`
- Task folder: `.ptah/specs/TASK_2026_2479_bef6/`

## Problem

A user cannot hold a Codex subscription and a Codex API key at the same time. Activation of the
API key signs the shared Codex home out of ChatGPT. The product states the rule in its own
confirmation dialog:

> Switch this Codex home to the API key? Codex keeps one account per home. This signs the home
> out of ChatGPT. Codex (subscription) stops working until you sign in with ChatGPT again, and
> OpenAI bills every Codex request from Ptah to this key's API account. Affected now: Codex CLI.

The home is the ambient `~/.codex`. The user's production app and the real `codex` command-line
tool also use that directory. The two Codex connections compete for one directory, so the user
must choose one.

## Goal

The Codex (API) connection runs from its own account home. Codex (subscription) and Codex (API)
stay usable at the same time, with separate credentials, separate activation state and separate
usage attribution.

## What already exists (do not rebuild)

| Capability | Location | State |
| --- | --- | --- |
| `codex-api` is a first-class account provider | `libs/shared/src/lib/types/provider-account.types.ts:12-16` | Present |
| Ptah creates a managed per-account directory `<storageRoot>/provider-accounts/<provider>/<profileId>`, mode 0700, with `O_NOFOLLOW` parent pinning, never adopting an existing directory | `libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:90-125` | Present |
| Canonical route resolution with a filesystem fingerprint, plus revalidation before each launch | `provider-account-route.ts:31-60` | Present |
| Registry of named and ambient Codex homes, one account per home | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:21-39` | Present |
| Activation state keyed per home digest | `codex-activation-state.ts:10-37` | Present |
| Auth service that takes a `home` argument for every action (save, activate, delete, logout) | `codex-home-auth.service.ts:150-218` | Present |
| Accounts tab with an inline "Add account" form (name only) | `libs/frontend/chat/src/lib/settings/providers/accounts/` | Present |
| The same pattern wired end to end for Claude: a named route supplies `canonicalConfigDir` and `accountDataDir` to the run | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:137-174`, `admitClaudeRoute` | Present, use as the model |

## The gap

One line collapses both Codex connections onto the ambient home:

```ts
// libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:309
const home = resolveCodexHome();
```

Every Codex key command (save, activate, delete, logout) resolves the single ambient home. It
accepts no account and no connection id, so the API credential goes into the directory the
ChatGPT sign-in uses. The layers below are already home-parameterized. Only the caller is not.

## Scope to settle in the plan

1. **Home selection.** Resolve the home of a `codex-api` command from its account route. The
   ambient home stays the fallback of the subscription connection. `admitClaudeRoute` is the model.
2. **Provisioning.** Decide between automatic creation on the first key save and an explicit
   named account in the Accounts tab first.
3. **Launch path.** Pass `CODEX_HOME` of the bound route to every Codex process of the API
   connection: chat sessions, CLI lanes and probes.
4. **Usage and plan limits.** Keep the attribution per home. Plan-limit cards must not mix the
   API home and the ChatGPT home. `CodexUsageRoot` already carries `canonicalPath`,
   `routeFingerprint`, `profileId` and `registered`.
5. **UI.** The activation confirmation stops warning about a ChatGPT sign-out when the key targets
   its own home. The Codex group shows two independent connections. The Accounts tab shows the
   Codex API account next to the ambient one.
6. **Migration.** A user who already activated the API key in the ambient home needs a defined
   path to a separate home.

## Out of scope

- Several ChatGPT subscription accounts. Same mechanism, separate decision.
- Any change to the Claude account model.

## Credential-test evidence (F3)

The credential test cancelled the activation, because `~/.codex` is shared with the production app
and the real Codex command-line tool. The report states that the supported way to hold two Codex
accounts is a second Codex **home**, not a second credential in one home. Default recommendation
of the test: a Ptah-managed home under the storage root.

## Security rules for every agent and lane

- Never read, print, copy or log an API key, a token file or a keyring entry.
- Never read another tool's token files. The user enters every credential.
- No account name may appear in a home path inside a committed file.

## Gate 0.1 record

- Lane preference: `ptah_memory_search` returned no stored preference. No-preference default
  applies.
- Lane mode: `enabled`. Approval mode for document Gates 1, 1.7 and 2: `lane-review`.
- `ptah_agent_list` rows at 2026-12-14T16:10Z: `codex` installed, confirmed room (weekly 72%);
  `claude` installed, limits not tracked; `grok` installed, no usage source; `antigravity`
  installed, Claude and GPT models AT LIMIT (resets 16:29 UTC), Gemini models 9% unconfirmed;
  `kimi` installed, monthly AT LIMIT; `llama code` ptah-cli available, confirmed room;
  `copilot`, `cursor`, `opencode`, `pi` not installed.
- Route id `0df823d2-5a79-4088-9570-ad8402d8aa1c`, issued 16:10:45Z, expires 16:40:45Z.

## Lane exhaustion log

| Lane | Family | Cause | Reset | Recorded |
| --- | --- | --- | --- | --- |
| kimi | kimi | monthly limit reached | 2026-12-25T00:00Z | Gate 0.1 |
| antigravity (Claude and GPT models) | antigravity | weekly limit reached | 2026-12-14T16:29Z | Gate 0.1 |

## Gate 2 decisions (2026-12-18)

- **D38 (Q4):** ALLOW the two guard-only `-c` flags on `codex-api` children only. Provider config never uses `-c`. Fail closed before key injection if Codex < 0.177.3 or the guard probe fails.
- **D39 (Q1):** Retire the `activeAccountConfirmed` consent. Obsolete RPCs return a safe refusal.
- **D40 (Q2):** No Ptah logout button.
- **D41 (Q3):** Cut over chat, background and lane together.
- **D42:** Gate 2 passed. Implementer lane family `codex`. Reviewer lane family `antigravity`.
