# Decisions

1. **The Antigravity home is resolved from `HOME` first, then `USERPROFILE`, then
   `os.homedir()`.** Evidence: `HOME` is the variable every isolation harness overrides;
   on Windows the OS and Node read `USERPROFILE` (`tray-home.ts:11`). A POSIX-style
   `HOME` on Windows (Git Bash's `/c/Users/me`) is not a path Windows APIs can use, so it
   falls back to `USERPROFILE`. Reversible: yes, one function.

2. **The CLI-store owner key uses the same resolver.** `cliStorePath('antigravity')`
   was the only provider branch that read bare `homedir()` with no env override
   (`provider-owner.resolver.ts:744-751`), while its quota child resolved the profile
   independently. One resolver keeps the owner, the child and the credential check on
   the same profile. Reversible: yes.

3. **The agy child environment is pinned to that home.** `HOME`, `USERPROFILE`,
   `HOMEDRIVE` and `HOMEPATH` are rewritten to the effective home; `ANTIGRAVITY_HOME`
   and `XDG_{CONFIG,DATA,CACHE,STATE}_HOME` are dropped only when they point outside it.
   `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, `APPDATA` and `LOCALAPPDATA` are left
   alone: the first two are the keyring transport, the last two are OS install/runtime
   locations, not the CLI profile. Reversible: yes.

4. **The usage probe is refused when the effective profile holds no account material.**
   This is the core mitigation. The OS keyring is per OS user and is not scoped by
   `HOME`, `XDG_*` or `--app-data-dir` (TASK_2026_2444_0645 `r2-antigravity-probe.md`,
   probe #9-#11: with an empty `HOME`, `agy login --status` still reported the real
   account and `agy acp` logged `authenticated via keyring`). No Ptah-side env can
   isolate that, so the only way an isolated profile can avoid showing the real quota
   is to not ask the CLI at all. `antigravityAccountEvidence` looks for
   `google_accounts.json`, `oauth_creds.json` or `antigravity-acp/acp_token.json` under
   the effective profile. Config, cache and project files are deliberately excluded:
   a plain agy run creates those in a fresh home.
   - Options considered for the keyring itself:
     - **A. Do not probe when the profile has no account (chosen).** Hides quota when a
       user is signed in only through the keyring and has none of those files. This host's
       real profile has `google_accounts.json` and `oauth_creds.json`, so the common
       case is covered; a false negative hides quota and never shows another profile's.
     - B. Call `agy logout` before an isolated run. Rejected: it clears the real user's
       sign-in for every profile.
     - C. Add an undocumented keyring/account flag. Rejected: the CLI documents none
       (`agy help`, probe #3-#5), and the task says not to invent one.
     - D. Separate OS user or container for isolated reviews. Only a harness concern;
       documented as the complete isolation option, not implemented here.
   Reversible: yes (the check is one function).

5. **Do not change the ACP lane's shared-profile behaviour (D10).** The lane keeps the
   user's signed-in profile by design; this issue is about quota being attributed to an
   isolated profile. Reversible: yes.
