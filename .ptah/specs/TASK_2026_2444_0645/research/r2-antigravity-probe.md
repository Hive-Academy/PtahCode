# R2 — Can `agy --app-data-dir` isolate several Google accounts?

Issue #1733, research item R2. Probe date: 2026-12-12. Host: Linux. agy version: `1.5.30` (`agy --version`).

## Summary

**Verdict: shared. Confidence: high (verified on Linux, agy 1.5.30).**

`--app-data-dir` does not isolate the sign-in. agy reads the Google OAuth token from the OS keyring. The keyring does not depend on `--app-data-dir` or on `HOME`.

The key evidence comes from a fresh `agy acp` process. That process used an empty `HOME` and a new `--app-data-dir`, and no sign-in occurred. `session/new` succeeded, and the agy log said:

```
keyring.go:60] keyringAuth: loaded token, expiry=<redacted> expired=false
auth.go:187] ChainedAuth: authenticated via keyring (effective: keyring)
server_oauth.go:327] OAuth: authenticated successfully as <email>
```

Also, `agy login --status` reported the same signed-in account with an empty `HOME`, with `DBUS_SESSION_BUS_ADDRESS` and `XDG_RUNTIME_DIR` unset. The output was byte-identical (same SHA-256) to the default run.

Thus, all agy data dirs on one OS user share one Google sign-in. Multi-account for agy through `--app-data-dir` is not possible with the documented surface.

## Documented surface

Source: agy 1.5.30 built-in help. The web documentation search failed: `ptah_web_search` returned "No API key configured for tavily". No official web page was read. All quotes below come from the CLI help text.

| Surface | Documented text (quoted) |
| --- | --- |
| `agy --help` (top level) | No `--app-data-dir` flag. Subcommands include `login  Sign in to your account`, `logout  Sign out and clear saved credentials`, `usage  Show account quota usage`, `acp  Start the Agent Client Protocol (ACP) stdio server`. |
| `agy help acp` | `--app-data-dir  Path where application data is stored (default antigravity-cli)` (also `--app_data_dir`). `--cli_dir_name  Subdirectory under app_data_dir for CLI settings and logs`. `--gemini-dir  Path where Gemini files are stored (default .gemini)`. `--login  Log in with Google interactively, then exit (ACP terminal auth)`. `--log-file  Override ACP log file path`. |
| `agy help login` | `--status  Check current authentication status and exit (0 if signed in, 1 otherwise)`. `--no-browser  Print the sign-in URL and paste the authorization code instead of opening a browser`. |
| `agy help logout` | `Sign out and clear saved credentials`. No flags except help. |
| `agy help usage` | `--json`, `--output-format`. No data-dir flag. |
| ACP `initialize` result | `authMethods`: `oauth-personal` ("Continue with Google"), `gemini-api-key`, `agent-platform` (ADC). `agentCapabilities.auth`: `{"logout":{}}`. |

Notes:

- `--app-data-dir` is documented only on `agy acp`. `agy login`, `agy usage` and the top-level command reject it: `flags provided but not defined: -app-data-dir` (exit 2).
- No documented env var or flag selects a keyring entry, a keyring service name, or an account.
- `--app-data-dir` must be a relative path. An absolute path fails in `session/new` with `language server failed to start: must not be absolute: <path>`. The relative path resolves under `$HOME/.gemini/` (observed: `--app-data-dir probe-a` created `$HOME/.gemini/probe-a/`).

## How Ptah launches agy today

- ACP lanes and chat: `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:7-12` states "No isolation flag (D10): the lane runs on the user's shared, signed-in profile (default `--app-data-dir`)". The args builder at `antigravity-acp-profile.ts:334-354` (`buildSpawn`) sends `['acp', --dangerously-skip-permissions?, --add-dir <workingDirectory>?]`. It does not send `--app-data-dir`.
- Auth: `antigravity-acp-profile.ts:24-31` and `:329-332` (`authMethod`) choose `gemini-api-key` when a stored key exists, else `oauth-personal`. The runner retries once on auth-required.
- Quota: `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:84-88` (`ANTIGRAVITY_CLI_ARGS`) runs `agy -p /usage --output-format json --print-timeout ... --model ...`. It does not use `--app-data-dir` (the top-level command does not accept it). `antigravity-cli-usage.source.ts:90-106` (`AGY_ENV_ALLOW`) passes `home`, `xdg_*`, `dbus_session_bus_address`, `xdg_runtime_dir` and `antigravity_home` to agy "the profile and keyring location".

## Probe log

All runs used `timeout 30` (or 40), stdin from `/dev/null`, and a new temp dir `/tmp/agy-probe-dzjR` (`T`). Emails are shown as `<email>`. No sign-in, sign-out, `authenticate` call or model prompt was sent.

| # | Command | Observed result |
| --- | --- | --- |
| 1 | `agy --version` | `1.5.30` |
| 2 | `agy login --status` (default) | `Signed in as <email> (Google OAuth).` exit 0 |
| 3 | `agy login --status --app-data-dir $T/d` | `Error: flags provided but not defined: -app-data-dir` exit 2 |
| 4 | `agy --app-data-dir $T/d login --status` | `flags provided but not defined: -app-data-dir` exit 2 |
| 5 | `agy usage --app-data-dir $T/d --json` | Usage text, exit 2 (flag not defined) |
| 6 | `agy acp` (default), ACP `initialize` only | Normal result. `authMethods` = `oauth-personal`, `gemini-api-key`, `agent-platform`. No account data in the result. |
| 7 | `agy acp --app-data-dir $T/d`, `initialize` | Identical result to #6. `initialize` does not show sign-in state. |
| 8 | `agy acp --log-file /dev/stderr --app-data-dir $T/d`, `initialize` + `session/new` | `session/new` error `-32603`: `language server failed to start: must not be absolute: /tmp/agy-probe-dzjR/d`. Nothing created. |
| 9 | `HOME=$T/h XDG_CONFIG_HOME=… XDG_DATA_HOME=… XDG_STATE_HOME=… XDG_CACHE_HOME=… agy login --status` (empty HOME, before and after `mkdir`) | `Signed in as <email> (Google OAuth).` exit 0 |
| 10 | `env -u DBUS_SESSION_BUS_ADDRESS -u XDG_RUNTIME_DIR HOME=$T/h3 agy login --status` | `Signed in as <email> (Google OAuth).` exit 0. Output SHA-256 equal to #2. |
| 11 | `HOME=$T/h agy acp --log-file /dev/stderr --app-data-dir probe-a`, `initialize` + `session/new` (no `authenticate`) | `session/new` succeeded (`sessionId` plus full model list). Filtered log: `Using file-based secret storage at $T/h/.config/antigravity/plugin-secrets.json` (plugin secrets only, file not created), `You are not logged into Antigravity` (early cache refresh), then `keyringAuth: loaded token … expired=false`, `ChainedAuth: authenticated via keyring (effective: keyring)`, `OAuth: authenticated successfully as <email>`. |
| 12 | `ls -RA $T` (names only) | `h/.gemini/config/{.migrated,config.json,mcp_config.json,projects/}` and `h/.gemini/probe-a/{brain/<session-id>/,builtin/,cache,conversation_summaries.db,conversations,crashes,implicit,installation_id,jetbox_summaries_proto.pb,jetski_state.pbtxt,…}`. No `h/.config/antigravity`. No `d/`. No token file. |
| 13 | `rm -rf /tmp/agy-probe-dzjR` and the probe script dir | Removed. `ls -d /tmp/agy-probe-*`: no match. |

Interpretation of #11: the fresh data dir held no credential. agy still loaded the user's real token from the keyring and signed in as the default account. This is the "shared credential store" case in the task method.

Interpretation of #10: the token was found with no D-Bus session address and no runtime dir. Thus the keyring backend is probably not the Secret Service over the session bus. It may be the Linux kernel keyring or another per-user store (inferred, not verified; the keyring itself was not queried, by rule).

## Conclusion and implications for multi-account

1. `--app-data-dir` isolates app data only: conversations, brain, cache, builtin plugins, config. It does not isolate the Google OAuth sign-in.
2. `HOME` and `XDG_*` overrides also do not isolate the sign-in (#9, #10, #11).
3. On one OS user, every agy process signs in as the account that the keyring holds. A second `agy login` would most probably replace that one keyring token for all data dirs (inferred from #11; not tested, because sign-in is forbidden).
4. agy also exposes `agy logout` and ACP `auth.logout`. These would clear the shared token for every profile. A multi-account feature must never call them per profile.
5. Consequence for issue #1733: the "one home dir per account" model that works for Codex (`CODEX_HOME`) does not work for agy OAuth accounts. Options for Ptah:
   - **A. Single agy OAuth account (current behavior, D10).** Keep the Antigravity provider as one account. Mark it as not multi-account in the UI.
   - **B. API-key accounts.** The `gemini-api-key` auth method takes `GEMINI_API_KEY` from the env (`antigravity-acp-profile.ts:329-339` already merges `apiKeyEnv`). Several keys can coexist per process. This gives isolation for API-key users only, not for Google OAuth plan quota.
   - **C. `agent-platform` (ADC).** ADC credentials are file-based (`GOOGLE_APPLICATION_CREDENTIALS`), so per-process isolation is probably possible. Not probed.
   - **D. Separate OS users or containers.** Technically isolates the keyring, but it is heavy and outside a normal desktop flow.
6. Data-dir side effect for any future use of `--app-data-dir`: the value must be relative and lands under `$HOME/.gemini/`. It is accepted only by `agy acp`, not by `agy -p /usage`. So the quota reader cannot be pointed at a per-account data dir.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Verdict "shared", high confidence, Linux only | isolated / shared / undetermined | Probe #10 and #11 (keyring log lines, identical status output with empty HOME) | Yes; re-probe on macOS and Windows may refine it |
| Use `HOME`/`XDG_*` overrides as an extra probe | only `--app-data-dir` / also HOME | `--app-data-dir` absolute path fails (#8); a relative path writes under the real `~/.gemini`, which the rules forbid. A temp `HOME` kept all writes in the temp dir. | Yes |
| Read the agy log through `--log-file /dev/stderr`, filtered and redacted | read log / no log | The log is not a token or keyring file. Only lines that match auth words were printed, with email and token patterns redacted. No token value appeared. | Yes |
| Skip ACP `authenticate` and `agy login` | probe them / skip | `authenticate oauth-personal` may start an interactive sign-in. The rules forbid sign-in flows. #11 already answered the question without it. | Yes |
| No official web docs cited | web docs / help text only | `ptah_web_search` failed (no Tavily API key). The CLI help is the vendor's own documented surface for 1.5.30. | Yes |

## Open questions

1. **Other OS hosts (not verified).** On macOS (Keychain) and Windows (Credential Manager), the keyring is also per OS user, so the result is probably the same. A re-probe with the same read-only steps on those hosts would confirm it.
2. **Does a second `agy login` replace or add a keyring entry?** Not tested, because sign-in is forbidden. If agy keys the entry by account and has a hidden selector, isolation might exist, but no documented flag or env var selects an account.
3. **Vendor terms (user-reserved).** Use of several Google accounts with Antigravity plan quota, or a workaround such as separate OS users, may conflict with the vendor terms. This needs a user decision. I did not decide it.
4. **Shipping scope (user-reserved).** Choose between option A (agy stays single-account), B (API-key multi-account only) and C (ADC, needs a probe) for issue #1733. This changes the feature scope and needs a user decision.
5. **ADC isolation (option C).** Not probed. A follow-up read-only probe of `agent-platform` with a per-process `GOOGLE_APPLICATION_CREDENTIALS` could confirm per-process isolation.
