# Context

## Source

GitHub issue #1795 (upstream Hive-Academy/PtahCode), filed from the visual review of
TASK_2026_2459_fd52 (PR #1791 follow-up):

> Antigravity CLI may read credentials from outside HOME, leaking real quota into
> isolated profiles.

An isolated Electron profile with a clean, empty `HOME` still showed live Antigravity
quota numbers instead of a first-run / not-signed-in state.

## What the code does today

- The Settings card's Antigravity quota comes from one reader only:
  `createAntigravityCliUsageReader` -> `readAntigravityCliUsage` ->
  `agy -p /usage --output-format json` (`libs/backend/auth-providers/src/lib/quota/
  readers/antigravity-cli-usage.source.ts`). The old OAuth/token-scraping readers were
  removed in commit `6f2dad4c4e` ("official CLI usage for Antigravity/Grok").
- The child env is `antigravityCliEnv(process.env)`: an allow-list that keeps
  `home`, `userprofile`, `appdata`, `localappdata`, `homedrive`, `homepath`, `xdg_*`,
  `antigravity_home`, proxies and certificates.
- The CLI-store owner key is `antigravity#cli-store:<hash>` over
  `~/.gemini` resolved by `homedir()` (`provider-owner.resolver.ts:744-751`).

## Evidence gathered

1. **The profile is `~/.gemini`.** Ptah writes Antigravity MCP config to
   `~/.gemini/config/mcp_config.json` (`libs/backend/harness-sync/.../mcp-facet.registry.ts`,
   `antigravity-acp-profile.ts`), and the removed OAuth reader read
   `$ANTIGRAVITY_HOME/antigravity-acp/acp_token.json` falling back to
   `$HOME/.gemini/antigravity-acp/acp_token.json` (git history of
   `antigravity-oauth-plan-usage.reader.ts`).
2. **On Windows `~` is `USERPROFILE`, not `HOME`.** `os.homedir()` and Windows APIs use
   `USERPROFILE`; an isolation harness that overrides only `HOME` leaves the real
   profile reachable. The repository already encodes this in
   `HOME_ENV_KEYS = ['USERPROFILE', 'HOME']` (`apps/ptah-electron-e2e/src/support/tray-home.ts:11`).
3. **The CLI authenticates from the OS keyring, which no home variable scopes.**
   TASK_2026_2444_0645 R2 probe (Linux, agy 1.5.30): with an empty `HOME` and all
   `XDG_*` dirs redirected, `agy login --status` still reported the real account, and a
   fresh `agy acp` data dir logged `ChainedAuth: authenticated via keyring`. `agy
   --app-data-dir` does not isolate sign-in either. The probe's options for Ptah are
   recorded in `decisions.md`.
4. **A real signed-in profile has account files.** On the development host,
   `%USERPROFILE%\.gemini` contains `google_accounts.json` and `oauth_creds.json`
   (names only were listed; no credential content was read), while a fresh home gets
   only `config/` and cache files after an agy run (probe #12 of the same report).

## Scope of this task

- One shared resolver for the effective Antigravity home, used by the owner key and the
  agy child environment.
- The agy child environment is pinned to that home (`HOME`, `USERPROFILE`,
  `HOMEDRIVE`, `HOMEPATH`); config/data directories outside it are dropped.
- The keyring-backed usage probe is refused (reported as "not signed in") when the
  effective profile holds no account material of its own.
- Out of scope: changing the OS keyring, calling `agy logout` (it would clear the real
  user's sign-in), or adding an undocumented vendor flag.

## Acceptance criteria

- An isolated home with no Antigravity account files yields a not-signed-in reading and
  starts no agy process.
- A profile with account files keeps today's guarded probe.
- The agy child cannot be pointed at a home other than the one the profile was read
  from.
- The CLI-store owner key follows the same home as the child.
- Focused Jest, lint and typecheck for `@ptah-extension/auth-providers` pass.
