# Research report — TASK_2026_2444_0645 (issue #1733)

Multiple Codex accounts via one `CODEX_HOME` each. This report merges three research items. The
detailed evidence is in `research/`:

| Item | Question | Executor | File |
| --- | --- | --- | --- |
| R1 | One `CODEX_HOME` per account: official surface, single-home code inventory, named Claude account model | codex lane `597913fd` | `research/r1-codex-homes.md` |
| R2 | Does `agy --app-data-dir` isolate Google accounts? | claude lane `27905dc3` | `research/r2-antigravity-probe.md` |
| R3 | Vendor plan terms for several accounts | subagent `researcher-expert` (host lane cap fallback) | `research/r3-vendor-terms.md` |

The orchestrator spot-checked R1 (`plan-usage.service.ts:257`, `rival-targets.ts:19-28`,
`provider-account.service.ts:225-245`) and the R2 probe log. The claims matched.

## 1. Answers

### 1.1 One `CODEX_HOME` per account works on official surfaces (R1)

- OpenAI documents `CODEX_HOME` as the location of all local Codex state ("Codex stores its local
  state under `CODEX_HOME` (defaults to `~/.codex`)", developers.openai.com/codex/config-advanced).
- Credentials follow the home. `cli_auth_credentials_store` (`file` / `keyring` / `auto`) is set in
  the home's `config.toml`. In file mode the credential is under the home. In keyring mode the
  upstream source keys the entry by a hash of the home path (`Codex Auth`, `cli|<sha256(home)[:16]>`,
  `codex-rs/login/src/auth/storage.rs`). So two real homes have two entries. Two aliases of one
  path can share one entry. This is upstream source, not a protocol guarantee.
- The App Server takes the home from the process env only; no request selects a home. Ptah already
  verifies the server's home in the `initialize` reply (`codex-app-server-process.ts:273`,
  `codex-account-login-client.ts`). One process = one home = one account.
- Sign-in per home: `account/login/start` with `type: chatgpt` (returns `authUrl` + `loginId`,
  completes by `account/login/completed`, cancel by `account/login/cancel`) or `type: apiKey`.
  `account/read`, `account/logout` and `account/rateLimits/read` act on that server's home.
- `account/rateLimits/read` gives ChatGPT plan limits only. API-key spend has no plan read.

### 1.2 Today the code assumes ONE Codex home (R1 inventory)

About 25 call sites resolve one home. The important groups:

| Group | Main files | Gap |
| --- | --- | --- |
| Home resolution + DI | `codex-home-resolver.ts`, `register-providers.ts:75-113` (`SDK_CODEX_HOME_RESOLVER` singleton) | One path captured once. |
| Sign-in | `codex-login.service.ts` (one attempt; ChatGPT sign-in still spawns the CLI login, not RPC), `interactive-login-methods.ts`, `api-key-methods.ts:232-243` | Must become `account/login/start` per home, one attempt per account. |
| Account reader / readiness | `codex-home-auth.service.ts` (already per home), `codex-auth.service.ts` (singleton), `codex-readiness.reader.ts` | Bind each read to an account. |
| Usage probe / quota | `codex-account-usage.service.ts`, `codex-plan-usage.reader.ts`, `plan-usage.service.ts:257` (home `undefined`), `provider-owner.resolver.ts`, Electron `codex-runtime-composition.ts:491-497` (throws for an idle home) | Probe every registered home, also when idle. Owner key per account. |
| Chat route / resume / history | `workspace-provider-profile-resolver.ts:252-386`, Electron `codex-runtime-composition.ts` history and background | Pick the selected account for a new run; check the stored binding on resume. |
| Lanes | `codex-lane-runtime-composition.ts` (cli-engine), Electron `codex-lane-composition.ts`, `codex-app-server-lane.adapter.ts` | Lane selection must carry the account in both hosts. |
| Harness / config | `harness-sync/targets/mcp/codex-home.ts`, `codex-toml-mcp-facet.ts`, `codex-project-trust.ts`, `codex-user-mcp-servers.ts`, `mcp-install.service.ts` | Read each home's `config.toml` (user MCP servers, project trust). |
| Analytics | `usage-analytics/sources/codex.source.ts`, `codex-rollout-usage.reader.ts` | Enumerate distinct homes' `sessions/`. |

Lower-level clients (`codex-account-probe.ts`, `codex-account-usage-client.ts`) already key their
state by normalized home. Reuse them.

### 1.3 "Harness sync covers every home" means read, not write

Harness sync writes no MCP config for any target (`rival-targets.ts:19-28`, TASK_2026_979). A Ptah
lane gets the Ptah MCP gateway inline at launch (`codex-lane-config.builder.ts:138-153`). So per
home, Ptah must:

1. read that home's `config.toml` for user MCP server names and project trust before it builds the
   launch overrides (`codex-user-mcp-servers.ts`);
2. never copy a trust decision from one home to another;
3. show each home's config path in the MCP directory UI.

A persistent write into each home is NOT needed and would change the current policy.

### 1.4 Named Claude accounts give a reusable model (R1)

| Part | Claude today | Reuse for Codex |
| --- | --- | --- |
| Store | SQLite `provider-account.store.ts`; rows with profile id, label, revision, state; filter on `claude` | Reuse ids, revisions, leases, private dir allocation `<db parent>/provider-accounts/<provider>/<profileId>` (`provider-account.service.ts:225-245`, dir mode 0700, no symlink). Remove the hard-coded `claude` filters. |
| Select | Per workspace + provider + scope (main / lane) | Reuse as is; this is the "user picks per chat / lane" guard. |
| Admit / route | Resolve dir, lease revision, certify identity, canonical route (`provider-account-route.ts:32-55`) | Reuse; replace the Claude certifier with a Codex check (`initialize` home + `account/read`). |
| Sign-in | Terminal console + status command | Replace with App Server `account/login/start`. |
| Launch env | `CLAUDE_CONFIG_DIR` + `CLAUDE_SECURESTORAGE_CONFIG_DIR` | `CODEX_HOME` in the App Server profile. |
| Bind / resume | Run ↔ lease, SDK session ↔ run, mismatch fails (`claude-named-account-persistence.ts`) | Same, with Codex thread id and home. |
| Usage | Profile roots and idle probe per dir | Same, with `sessions/` and `account/rateLimits/read`. |

### 1.5 Antigravity cannot isolate accounts by data dir (R2)

Verdict: **shared**, high confidence (Linux, agy 1.5.30). `--app-data-dir` exists only on
`agy acp`, must be relative, and lands under `$HOME/.gemini/`. A fresh `agy acp` with an empty
`HOME`, a new data dir and no D-Bus still signed in as the default account ("ChainedAuth:
authenticated via keyring"). `agy logout` clears the token for every profile. One dir per
account does not work for Antigravity OAuth.

### 1.6 Vendor terms (R3; not legal advice)

| Account type | Risk | Key clause |
| --- | --- | --- |
| OpenAI ChatGPT sign-in (Codex) | Medium | No ban on several accounts. Terms of Use ban credential sharing and "circumvent any rate limits or restrictions". |
| OpenAI API keys | Low | Designed for programmatic use; limits per org / project. |
| Google consumer sign-in (Antigravity / Gemini CLI) | High | Antigravity Terms cl. 6 ban OAuth token use outside the official runtime and pooling; a forum reply says parallel consumer accounts and rotation are not supported. |
| Gemini API keys | Low | Google's recommended route for tools. |

## 2. User decisions (2026-12-12)

- **U-1** Codex: ship multi-account with guards — several ChatGPT sign-ins (`openai-codex`) and
  several API keys (`codex-api`), one `CODEX_HOME` each. Guards are acceptance criteria: the user
  picks the account per chat / lane; no automatic rotation; no failover to another account on a
  limit; no pooling of limits or usage; each account has a user label.
- **U-2** Antigravity: skip consumer multi-account; one consumer sign-in. Several Google identities
  only through `gemini-api` keys (#1732).

## 3. Constraints for the plan

- One provider id per connection (#1758 D-2..D-5). Ids from #1732: `openai-codex` (ChatGPT
  sign-in), `codex-api` (API key). An account = a connection instance (own home) under one of them.
- Secret-store slot `codex` stays unchanged (#1732). Several `codex-api` instances need a per-instance
  key location (decision D-6, architecture).
- The existing ambient home (`$CODEX_HOME` or `~/.codex`) stays the default instance. No data
  migration of the ambient home.
- Electron first; keep CLI lanes, `platform-cli` and `cli-engine` working (CLAUDE.md).
- Protocol rule: App Server JSON-RPC only; never read `auth.json` or the keyring.

## 4. Risks

1. Concurrent processes on one home (sign-in vs. probe vs. chat): serialize credential changes per
   physical home; reject stale completions by epoch.
2. Path aliases: two paths to one real dir share a keyring entry. Canonicalize and reject aliases
   and changed physical identity; never fall back to ambient silently.
3. Idle accounts: the Electron usage profile factory throws for a home with no live session.
4. Owner keys: two homes with one subscription give two owners. Never add them as capacity (guard
   "no pooling").
5. API-key spend: key the spend ledger by a stable, non-secret connection reference, not by the key.
6. Upstream keyring key scheme can change between Codex versions (floor 0.165.0).

## 5. Open questions (for architecture)

- D-6: where each `codex-api` instance keeps its key (secret store per instance vs. only in the home).
- Removal: does removing an account delete its Ptah-owned home? History of a removed account?
- #1732 migration of mixed `openai-codex` records (owned by #1732).
- Antigravity follow-up (not this task): `gemini-api` multi-key, ADC probe.
