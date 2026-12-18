# Context — Codex (API) needs its own account home

Priority: high. Raised by the user during the credential test (TASK_2026_2475_6884).

## Problem

A user cannot hold a Codex subscription and a Codex API key at the same time. Activating the
API key signs the shared Codex home out of ChatGPT. The product states the rule in its own
confirmation dialog:

> Switch this Codex home to the API key? Codex keeps one account per home. This signs the home
> out of ChatGPT. Codex (subscription) stops working until you sign in with ChatGPT again, and
> OpenAI bills every Codex request from Ptah to this key's API account. Affected now: Codex CLI.

The home in question is the ambient `~/.codex`, which the user's production app and the real
`codex` command-line tool also use. The two Codex connections therefore compete for one
directory, and the user must choose one.

## Goal

The Codex (API) connection runs from its **own** account home. Codex (subscription) and
Codex (API) stay usable at the same time, with separate credentials, separate activation state
and separate usage attribution.

## What already exists (do not rebuild)

| Capability | Location | State |
| --- | --- | --- |
| `codex-api` is a first-class account provider | `libs/shared/src/lib/types/provider-account.types.ts:12-16` | Present |
| Ptah creates a managed, per-account directory `<storageRoot>/provider-accounts/<provider>/<profileId>`, mode 0700, with `O_NOFOLLOW` parent pinning, never adopting an existing directory | `libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:90-125` | Present |
| Canonical route resolution with a filesystem fingerprint, plus revalidation before each launch | `provider-account-route.ts:31-60` | Present |
| Registry of named and ambient Codex homes, one account per home | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:21-39` | Present |
| Activation state keyed per home digest | `codex-activation-state.ts:10-37` | Present |
| Auth service that takes a `home` argument for every action (save, activate, delete, logout) | `codex-home-auth.service.ts:150-218` | Present |
| Accounts tab with an inline "Add account" form (name only) | `libs/frontend/chat/src/lib/settings/providers/accounts/` | Present |
| The same pattern wired end to end for Claude: a named route supplies `canonicalConfigDir` and `accountDataDir` to the run | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:137-174` | Present, use as the model |

## The gap

One line collapses both Codex connections onto the ambient home:

```ts
// libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:309
const home = resolveCodexHome();
```

Every Codex key command (save, activate, delete, logout) resolves the single ambient home. It
accepts no account and no connection id, so the API credential is written into the directory the
ChatGPT sign-in uses. The layers below are already home-parameterized; only the caller is not.

## Scope to settle in the plan

1. **Home selection.** Resolve the home for a `codex-api` command from its account route, with
   the ambient home as the fallback for the subscription connection. Claude's
   `admitClaudeRoute` is the model.
2. **Provisioning.** Decide whether the Codex (API) home is created automatically on the first
   key save, or whether the user adds a named account first in the Accounts tab. The user's
   request ("the official way to add a second Codex account") favors the Accounts tab as the
   visible mechanism, with automatic provisioning as the convenient default.
3. **Launch path.** Pass `CODEX_HOME` of the bound route to every Codex process started for the
   API connection: chat sessions, CLI lanes and probes.
4. **Usage and plan limits.** Keep the attribution per home. `CodexUsageRoot` already carries
   `canonicalPath`, `routeFingerprint`, `profileId` and `registered`.
5. **UI.** The activation confirmation must stop warning about a ChatGPT sign-out when the key
   targets its own home. The Codex group shows two independent connections. The Accounts tab
   shows the Codex API account next to the ambient one.
6. **Migration.** A user who already activated the API key in the ambient home needs a defined
   path back to a separate home.

## Out of scope

- Several ChatGPT subscription accounts. That is the same mechanism, but a separate decision.
- Any change to the Claude account model.

## Notes for the implementing session

- This task needs its own worktree branched from `main`
  (`git worktree add -b feat/codex-api-home ...`), with `node_modules` linked to the primary
  checkout. The task folder was created inside the credential-test worktree only to register the
  task; move or recreate it in the implementation worktree if the workflow requires it.
- It is a multi-boundary change (shared types, backend auth, RPC handlers, CLI launch, usage
  attribution, renderer UI), so it needs the architecture gate of the orchestration flow.
- Verification stays scoped: `npm run verify -- --related -p <changed projects>`, then the
  pull-request CI.
