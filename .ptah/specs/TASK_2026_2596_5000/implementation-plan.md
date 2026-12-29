# Implementation plan: Ptah Electron onboarding revamp

TASK_2026_2596_5000 · Architecture · Final plan revision 2. Planning only. [V] includes cited prior review evidence. New experiments appear in §4.7.

Marks used in this file:

- **[V]** Verified. I read the named source, or I ran the named read-only check.
- **[A]** Assumption, not verified. The text names the check and the batch that does it. `unproven-items.md` lists the items that stay open.
- Text with no mark is a design decision.

Path short forms: `CAR` = `libs/backend/cli-agent-runtime/src/lib`, `RH` = `libs/backend/rpc-handlers/src/lib`, `EL` = `apps/ptah-electron/src`, `ONB` = `libs/frontend/onboarding/src/lib`, `CORE` = `libs/frontend/core/src/lib`, `SET` = `libs/frontend/chat/src/lib/settings`, `RA` = `libs/backend/remote-access/src/lib`, `SH` = `libs/shared/src/lib/types`, `E2E` = `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding`.

---

## 1. Inputs and constraints

| Input | Effect on the plan |
| --- | --- |
| D1-D7, R1-R7, G1-G8, H1-H3 (`decisions.md`) | Binding. This plan does not reopen them |
| C1-C9 | Release requirements. Section 13.3 maps each one to a batch |
| A1-A12 (Gate 2, round 1) | Settle each choice from the plan review |
| B1–B9 (Gate 2, round 2) | Binding refinements. Batch IDs below refer to §11 |
| `task-description.md` sections 1-10 | Acceptance source. "T4 N2" means section 4, item N2 |
| `design-spec.md` revision 2 and `prototype/` | Approved and frozen. D:302-305 wins over the entry at D:64 |
| `parity-inventory.md` | Part of acceptance. "I77" means line 77 |
| Merge order: PR 1974, PR 1985, this task | Section 12 gives the blocker of each file |

Excluded: other Git hosts, GitHub Enterprise Server for setup, SSH setup, `gh` extensions, remote deletion, one-click install for OpenCode, Pi and Grok, all files in `ONB/proposal/**`.

---

## 2. Codebase evidence

| Fact | Evidence |
| --- | --- |
| A guided installer with one run for each provider, tree kill and quit handling exists | [V] `CAR/cli-setup/cli-install-runner.ts:177-260` |
| The installer environment is an allowlist without tokens. Proxy values can contain credentials | [V] `CAR/cli-setup/cli-install-env.ts:17-84` |
| The installer cuts the start of a long unfinished line before any filter can see it | [V] `cli-install-runner.ts:450-453` |
| `addPathDirectories` appends existing directories and keeps empty `PATH` entries | [V] `CAR/cli-agents/cli-adapters/fix-path.ts:207-222` |
| `runProcessToCompletion` returns at the timeout before `close`. `killProcessTree` reports errors through a callback and can return right after SIGKILL | [V] `libs/backend/platform-core/src/utils/run-process-to-completion.ts:64-110`, `process-tree-reaper.ts:94-172` |
| A spawn can carry file identities that are checked again at process creation | [V] `platform-core/src/interfaces/process-spawner.interface.ts:25-59`. The Electron spawner applies it: `agent-sdk/src/lib/helpers/off-thread-process-spawner.ts:405,1136` |
| The PR status reader starts `gh` by name with the full `process.env` | [V] `libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts:627-650` |
| Each RPC call already has a trusted source: `desktop` or `remote`. It has no window ID | [V] `RH/remote-access/rpc-caller-context.ts:4-28`, `EL/ipc/ipc-bridge.ts:624-629` |
| Electron has one main window. The Display and Git windows can call only the methods in their allowlist | [V] `EL/main.ts:83,494-498`, `EL/ipc/ipc-bridge.ts:148-157,600`, `EL/windows/child-window-registry.ts:127-146` |
| A renderer reload keeps `webContents.id`. A new main window on macOS has a new one | [V] `EL/main.ts:494-498` creates a window. [A] for the reload. Check: B6b spec and B16 run |
| **Each push to the main window also goes to paired remote clients.** Only the `remoteAccess:` prefix is removed | [V] `ipc-bridge.ts:290-299,435`; `RA/ws/remote-client-hub.ts:13-34,176`; `EL/remote-access/register-remote-access.ts:45`. This replaces the earlier claim that no relay exists |
| The replay recorder uses the same prefix rule. The scenario sanitizer drops each RPC method and push type that is not in its allowlist | [V] `EL/replay/replay-recorder.ts:11-37`, `scenario-sanitizer.ts:94,868-873` |
| The remote registry must list each RPC method. A spec counts 181 `HOST_ONLY` methods | [V] `RA/policy/remote-capability-registry.ts`, `remote-rpc-gate.spec.ts:217-233` |
| `workspace:addFolder` changes host state before it returns. The first registered folder becomes active immediately | [V] `RH/handlers/workspace-rpc.handlers.ts:210-300`; `libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:125-141` |
| `workspace:switch` can return `success: false` in its data. The renderer checks only `isSuccess()` | [V] `workspace-rpc.handlers.ts:372-459`; `CORE/services/electron-layout.service.ts:578` |
| A remote client can call `workspace:switch` for a registered folder | [V] registry line 689; `EL/remote-access/remote-workspace-admission.ts:26-27` |
| Remote clients also report `isElectron: true` | [V] `CORE/services/vscode.service.ts:36-41,198-207`. `CliSetupService.available` checks only `isElectron` (`cli-setup.service.ts:129`) |
| Settings waits for connection data, but reports completion only for Gemini. A missing Claude connection does nothing | [V] `SET/providers/providers-settings.component.ts:1558-1590` |
| `parseOnboardingReadyArea` is exported from the routing barrel | [V] `CORE/routing/index.ts:34` |
| `SH/rpc/rpc-workspace.types.ts` is exported from `libs/shared/src/index.ts:106`. No open PR changes that file | [V] PR file lists |
| The CI job `git-real-git` runs `*real-git*` specs of `ptah-electron` on Linux, Windows and macOS. A new spec needs no workflow edit | [V] `.github/workflows/ci.yml:374-546` |

### External facts

| Fact | Source |
| --- | --- |
| `gh` v2.108.0: all six sizes and SHA-256 values of section 4.1 match the release API | [V] Plan review, finding 9 |
| Archive members: `gh_<v>_<os>_<arch>/bin/gh`, and `bin/gh.exe` on Windows | [V] linux_amd64, macOS_arm64, windows_amd64. [A] for the other three. Check: B2b artifact record |
| The release address answers 302 to `release-assets.githubusercontent.com` | [V] HTTP request during this phase |
| `gh auth login --web` without a terminal: code and URL on stderr, no Enter, no browser start, no change of protocol or helper | [V] v2.108.0 source, plan review "Pinned login evidence". [A] on a real account. Check: B3 spike |
| `gh api` uses the configured default host if `--hostname` is absent | [V] v2.108.0 `pkg/cmd/api/api.go:424-428` |
| `gh repo clone` can fetch a fork parent through SSH | [V] v2.108.0 `clone.go:166-238`. This plan does not use it |
| `gh auth setup-git` resets the helper chain of github.com and gist.github.com in more than one write | [V] v2.108.0 `helper_config.go:20-59` |
| Git can recursively remove foreign files placed inside its worktree during failure | [V] Git 2.53 source linked in §4.7. Use private staging |
| A full-length self-rewrite beats a shorter rule but loses to an earlier equal-length rule | [V] §4.7 offline test with Git 2.53. [A] Git 2.24 and other systems |
| `git remote get-url --all` and `--push --all` show the addresses after user rewrites | [V] Local test |
| POSIX `rename` replaces a different empty folder. `mkdir` without `recursive` fails with `EEXIST` | [V] Local test |
| `tar -xO` writes one member to stdout. A link member gives no bytes | [V] Local test, GNU tar. [A] on Windows and macOS. Check: CI spec in B5b |
| `gh repo clone` before 2.63.0 could leak a token to a submodule host | [V] [CVE-2024-53858](https://nvd.nist.gov/vuln/detail/CVE-2024-53858) |
| `git push --dry-run` sends no update | [V] [git-push](https://git-scm.com/docs/git-push) |

---

## 3. Architecture decision

**Decision.** The Electron host owns all GitHub work. A new folder `CAR/github-cli/` holds the installer, resolver, sign-in, repository work and Git access. One RPC family with the prefix `github:` gives the renderer one versioned snapshot. The renderer activates a folder with one host commit.

| Topic | Chosen | Rejected, with reason |
| --- | --- | --- |
| Library | Folder in `cli-agent-runtime` | New library: edits `nx.json` and `tsconfig.base.json`, which PR 1985 changes |
| `gh` source | Official archive, version and hash pinned in Ptah source | Bundled binary: about 40 MB for each platform. Package manager: can need elevation |
| Extraction | System `tar` writes one member to stdout. Ptah writes the file | Extraction to disk: needs traversal and link checks. New ZIP package: a new dependency |
| Sign-in | Piped `gh auth login --web` | PTY: not necessary. Own OAuth app: Ptah would hold tokens |
| Clone | `git clone` over HTTPS with `gh` as the helper of that one process | `gh repo clone`: implicit fork-parent fetch |
| Publication of a clone | Private sibling, then reserve and rename (§4.7; no reservation on Windows) | Git can delete foreign files. A rename without a reservation can replace a foreign empty directory |
| State | Host memory, one snapshot with one revision | Database, operation push stream, tombstones |
| Activation | Prepare, then synchronously commit under a host generation and ID | Timeout and active-path equality cannot prove settlement |

No parent sweep, age heuristic, resolver TTL, operation database, migration, extra disclosure store, new dependency, library or PTY.

---

## 4. Component specifications: host

All files are new and in `CAR/github-cli/` if no other path is given. Each file has a spec, except the catalog and the type files.

### 4.1 `gh` release catalog and installer (topic 1)

**Responsibility.** Put one verified `gh` file in a private user folder, or change nothing.

**Files.** `gh-release-catalog.ts`, `gh-paths.ts`, `gh-download.ts`, `gh-installer.ts`.

**Version source.** Constants in Ptah source. A Ptah release updates them. Version 2.108.0, start address `https://github.com/cli/cli/releases/download/v2.108.0/<asset>`.

| Asset | Bytes | SHA-256 |
| --- | --- | --- |
| `gh_2.108.0_windows_amd64.zip` | 15420133 | `fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7` |
| `gh_2.108.0_windows_arm64.zip` | 13839077 | `b5c83ab9c836e89ebbe779902495565903b9eddf98688c7bf4af8898693c087e` |
| `gh_2.108.0_macOS_amd64.zip` | 15944025 | `6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4` |
| `gh_2.108.0_macOS_arm64.zip` | 14320655 | `1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509` |
| `gh_2.108.0_linux_amd64.tar.gz` | 15257291 | `09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e` |
| `gh_2.108.0_linux_arm64.tar.gz` | 13866349 | `46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02` |

Other CPUs return `unsupported-platform`, and the view shows the manual help.

**Artifact record.** The coordinator, not the B2b lane, downloads the six archives, compares size and hash, lists the members, and runs `gh release verify-asset`. The result goes in the B2b report. This is separate from the B2b specs, which use fakes only.

**Location.**

| OS | Root |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Ptah\tools\gh` |
| macOS | `~/Library/Application Support/Ptah/tools/gh` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/ptah/tools/gh`. Ignore a relative `XDG_DATA_HOME` |

The executable is always `<root>/bin/gh` or `<root>\bin\gh.exe`. `gh auth setup-git` stores this path, so it must not change.

**Steps.**

1. Create `<root>` and `<root>/bin` with mode 0700. Refuse a root or `bin` that is a link or a junction. On POSIX, refuse another owner.
2. Download to `<root>/download-<uuid>` with the exclusive flag. One request function returns status, `location` and body, and never follows a redirect. `gh-download.ts` checks each hop: `https:`, default port, no credentials, and host `github.com` with the exact release path, or host `release-assets.githubusercontent.com`. The limit is 3 redirects.
3. Send no cookies and no credentials. Do not log a redirect address, because it is signed. Stop at the pinned byte count, after 30 s without data, or after 10 minutes.
4. Compare size and SHA-256. No process reads the file before this step passes. A difference returns `integrity`.
5. Run `tar -xOf <archive> <member>` (`-xzOf` on Linux). Use `%SystemRoot%\System32\tar.exe`, `/usr/bin/tar`, or on Linux the first of `/usr/bin/tar` and `/bin/tar`. Ptah writes stdout to `<root>/bin/gh-<uuid>` with the exclusive flag, mode 0700, and a limit of 120 MB. Zero bytes, a missing `tar` or a nonzero exit returns `extract`.
6. On macOS run `/usr/bin/codesign --verify --strict <file>`. A failure returns `integrity`.
7. Run `<new file> --version` with the environment of section 4.3. The version must equal the pin.
8. Take exclusive use lock through recovery and final validation. Recheck root, bin, live file and any backup by lstat and open-handle identity. Require private ownership, regular single-link files and no symlink, reparse point or junction. On uncertainty stop. Recover outstanding backups first. Verify old executable, copy to exclusively created `gh.previous` in the private root, flush, compare bytes and recheck identities before replacement. Never truncate an existing backup.
9. Rename the new file over the final path. This is one step on the same volume, so there is no moment without an executable. Try again for at most 2 s on `EPERM`, `EACCES` or `EBUSY`. If it still fails, keep the old file and return `policy-blocked`.
10. Require final pinned version probe. On failure block the path in resolver and boot PATH setup. Restore only a verified backup with one same-volume rename after rechecking identities, then probe it. On failed rename preserve backup and block use. On failed restored probe preserve restored bytes and block. On first install without backup isolate rejected file by identity in the private root or leave it blocked if isolation fails. Return failure in each case. Delete only a verified redundant backup after success.
11. Append `<root>/bin` to `PATH` with `addPathDirectories`. Clear the resolver result.

- **Interrupted update.** Before adding to PATH or resolving even via PATH, validate private paths as in step 8. Create an exclusive private pending marker before replacement (also on first install). Clear it only after successful validation or verified recovery. On restart under the lock, revalidate a pending live file against the pin or restore a verified prior copy. Ambiguous, partial or unsafe backups stay untouched. Refuse use until recovery. Offer official instructions on unproven systems (C9).
- **Never** delete the live file to get past a lock. Never remove a quarantine attribute. Never go around a policy error.
- **Old `gh` of the user.** Ptah never changes it. Ptah adds its own copy after the user presses Update (C3).
- **Old private copy.** The user must press Update. A newer pin alone starts nothing.
- **Error codes on Windows.** The system gives the same error for a policy and for a file that a lane uses. Both return `policy-blocked`, which the design shows as "blocked".
- **Cancel.** Abort the download, or stop the process and wait for the confirmed stop. After step 9 starts, finish or restore.

### 4.2 Resolver and use lock (topic 2)

**File.** `gh-executable-resolver.ts`.

```ts
export type GhResolution =
  | { kind: 'ready'; path: string; version: string; origin: 'user' | 'ptah'; guard: SpawnLaunchGuard }
  | { kind: 'too-old'; path: string; version: string; guard: SpawnLaunchGuard }
  | { kind: 'missing' }
  | { kind: 'failed'; reason: 'timeout' | 'spawn-failed' | 'unparseable' };
```

1. Find `gh` in the absolute entries of `PATH`. Ignore relative and empty entries. On Windows accept only `gh.exe`.
2. Use it if its version is 2.63.0 or later. Otherwise use `<root>/bin/gh` if it passes the same check.
3. Otherwise return `too-old`, `failed` or `missing`, in that order of evidence.

- The minimum is 2.63.0. Each command in this plan must work in 2.63.0.
- Keep one result until an install, "Check again", or a launch-guard refusal. There is no time limit. Each launch passes `guard` (real path, size, modification time, device and inode). If the spawner refuses with `ELAUNCHGUARD`, resolve one more time.
- **Use lock.** Acquire a shared lease before resolution and keep through actual child close, including probes and Git using the helper. Release once on confirmed non-start or close, never on timeout alone. An unconfirmed stop also fences updates (§4.3). Installer steps 8–11 and recovery use exclusive access with internal probes under that lock. No install during sign-in or repository work.
- `git-executable.ts` resolves Git in the same way: absolute path, `git.exe` on Windows, version 2.24 or later, and a guard.

**Consumers.**

| Consumer | How it finds `gh` |
| --- | --- |
| Setup, sign-in, repository work, Git access | Injected resolver |
| `GitHubPrStatusReader` in Electron | New option `resolveGh` (B6a). A `too-old` result is also used, because the reader works with it today |
| VS Code and CLI hosts | Option absent. No change |
| Agents and lanes | `<root>/bin` is at the end of `process.env.PATH` at boot and after an install |

**Stated limits.** An old user `gh` earlier on `PATH` still wins for agents and lanes. Lanes that already run do not see a new install.

### 4.3 Process rules for all `gh` and `git` calls

**Files.** `gh-environment.ts`, `gh-process.ts`. They use `IProcessSpawner` and `killProcessTree`. They do not use `runProcessToCompletion`, because it returns before the process ends.

```ts
export interface OwnedProcess {
  readonly end: Promise<{ kind: 'closed'; code: number | null } | { kind: 'not-started' }>;
  stop(): Promise<'confirmed' | 'unconfirmed'>;
}
```

- **Confirmed stop.** `close` arrived, the tree kill reported no error, and on POSIX the process group no longer exists (ESRCH). On Windows, `close` plus a tree kill without a reported error is the confirmation (exit code 128 means that the process already ended). When the process ends without a stop request, `close` is enough, and on POSIX also ESRCH for the group. Without all of these within 10 s the result is `unconfirmed`.
- `stop-failed` keeps the running slot, use fence and retained path. Late `close`, timeout, a sent signal or a resolved reaper promise alone changes none of them. Only full confirmation above, including confirmed tree stop on Windows, can release the block. Retry stop only against the same owned tree. If identity or termination cannot be proved, retain everything. Apply to install, login, clone, create and shutdown. Preserve uncertainty of an already dispatched mutation independently.
- Start POSIX processes with `detached: true`. Wait for `whenSpawned` before a kill. Call `preloadProcessTreeKill` before the first start.
- Register each handle before its first await. `terminateAll()` kills all handles in the same tick and sets a flag that refuses each new stage.
- **Arguments.** Arrays only, `shell: false`, absolute executable path. Put `--` or a fixed prefix before each user value.
- **Folder.** Use `<root>` or the folder that this run created as the working folder.
- **Environment.** Start from `installerEnvironment(process.env)`. Keep only absolute `PATH` entries. Add `GH_CONFIG_DIR` and `DBUS_SESSION_BUS_ADDRESS` if present. Set `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `GH_TELEMETRY=false`, `GH_PAGER=cat`, `NO_COLOR=1`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `GIT_ASKPASS=` (empty). `GH_TOKEN`, `GITHUB_TOKEN`, `GH_HOST`, `GH_REPO`, `GH_DEBUG` and each `GIT_*` value of the user do not pass.
- **Limits.** API reads and `POST`: 60 s. Sign-in: 16 minutes. Clone: no limit, because the user has Cancel.
- **Output.** Raw output stays in the function that parses it. Logs contain operation ID, stage, exit code and error code only. Never log the environment.

### 4.4 Readiness and sign-in (topic 3)

**Files.** `github-readiness.ts`, `github-sign-in.ts`.

**Readiness.** Run it only after a GitHub choice (R7). Check Git and `gh` independently.

1. `git --version`. The minimum is 2.24, the same as `GIT_TOO_OLD_MESSAGE`.
2. The resolver.
3. `gh api --hostname github.com --include user`. Status 200 gives the login. Status 401 gives `signed-out`. A network error or 5xx gives `check-failed`.
4. `gh auth status --hostname github.com --active` gives the storage kind. If step 3 has no HTTP status and this text says that no account is signed in, the result is `signed-out`. A generic nonzero exit is never `signed-out`.

**Before the sign-in (C4).** The signed-out view tells the user, before the Sign in button: "GitHub CLI saves your sign-in in your system credential store. If that is not available, it uses a plain text file." Keep this existing plan requirement before assisted and manual sign-in, with the approved post-login warning unchanged (§15).

**Invocation.** `[ghPath, 'auth', 'login', '--hostname', 'github.com', '--web']`, piped stdio, closed stdin. Omit `--git-protocol` and `--clipboard`.

**Parse.** Remove ANSI codes from stderr. Buffer at most 64 KiB. Accept only:

- Code: `/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/`
- Address: the exact text `https://github.com/login/device`

If both do not arrive in 30 s, stop the attempt, clear its data, and return `prompt-not-recognized` with the terminal command. Ptah opens the constant address only after the user clicks Open GitHub.

**End states.**

| End | Rule |
| --- | --- |
| `signed-in` | Exit code 0 **and** a new `user` read returns a login. An earlier account that still works does not count after a failed exit |
| `cancelled` | Confirmed stop. If GitHub approved at the same time, the next readiness check shows it |
| `stop-failed` | Stop not confirmed |
| `expired` / `denied` | stderr contains `expired_token` or 16 minutes passed / `access_denied` |
| `network` / `failed` | Known network text / all other ends |

**Departure and reload.** The renderer cancels a waiting attempt on departure. The host removes code and address at each end. `github:getState` never returns them, so a reload cannot show an old code. The renderer cancels such an attempt after a reload.

**Account changes.** Sign-in, sign-out, installation and repository work exclude one another. The host advances `accountGeneration` on auth transitions, observed login or node-ID changes and lost verification. Invalidate owner confirmations, lists, drafts and retry permissions even on observed A→B→A. Capture generation before async reads, compare it and verified actor at completion and again at dispatch. An external switch between reads can escape observation. §4.7 binds the owner at the server.

**Terminal path.** The host builds the full command. POSIX: single quotes, and each `'` becomes `'\''`. PowerShell: `& '<path>'`, and each `'` becomes `''`. The manual view warns that this command can ask about Git settings.

**Storage.** `keyring` gives `system`. A `hosts.yml` path or `saved in plain text` gives `plain-text`. Other text gives `unknown`.

**Sign out.** `gh auth logout --hostname github.com --user <login>`. The login comes from the host.

**Spike (A11).** Early in B3 the coordinator runs the real spawner against the pinned `gh` with an isolated `GH_CONFIG_DIR` and a test account that the user authorizes. Record outcomes only: split stderr, no browser start, expiry, denial, cancel, storage, unchanged protocol and helper. Until then the parser uses fixtures from the v2.108.0 source, and the item stays in `unproven-items.md`. B14a does not wait for it.

### 4.5 Repository reads

**File.** `github-api.ts`. Each call has `--hostname github.com` and `--include`.

| Read | Path |
| --- | --- |
| Identity | `user` |
| Repositories | `user/repos?sort=pushed&per_page=50&page=N&affiliation=owner,collaborator,organization_member` |
| One repository | `repos/<owner>/<name>` with `node_id`, or GraphQL `node(id: $id)` as Repository for ID recovery. Never treat a node ID as a REST number |
| Owners | `user/memberships/orgs?state=active&per_page=100&page=N`, all pages |

- Parse the status line, the headers and the JSON body. Validate with zod. Send only the listed fields.
- Continue while `Link` has `rel="next"`. There is no page limit for repositories. "Load more" reads one page.
- 404 gives `no-access`. Never say that a private repository exists.
- `user.node_id` and `organization.node_id` identify owners. Return login and account generation with each list. Issue an opaque, window-bound `ownerChoiceId` per verified personal or active organization option. Keep node ID, kind, login, actor ID and generation in the host. Include personal even on organization read failure. Reject stale responses on both sides.

### 4.6 Destination and names (topic 4)

**Files.** `repository-target.ts`, `clone-destination.ts`.

**Address.** Check the raw text before `new URL`. Accept `owner/name` or `https://github.com/owner/name` with optional `.git` or one final `/`. Reject each `:` after the host (also `:443`), credentials, query, fragment, `%`, `\`, control characters, dot segments, a leading hyphen and other hosts.

- Owner: `/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/`.
- Name: `/^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/`. Reject `.`, `..`, and a final `.git` for a new name.
- Apply the same rules to the canonical owner and name that GitHub returns. If they are not one safe segment, stop.

**Local name.** On Windows, reject `CON PRN AUX NUL COM1-COM9 LPT1-LPT9`, with or without an extension, and a final dot or space. There is no path limit in Ptah. `ENAMETOOLONG`, or the Git text `Filename too long`, returns `path-too-long`.

**Grant.** `github:chooseDestination` opens the native picker. The host keeps, in memory: grant ID, owner window, real path, and device and inode of the parent. The renderer gets the ID and the parent path. A new pick replaces the old grant. A reload or an app end makes it useless.

**Check at use.** Same window, same real path, same device and inode, a folder, and writable. The renderer sends the child path that it displayed. The host compares it with its own result and never uses the text as a path. If the canonical repository or the child path differs, return `target-changed` with the new values. The form shows them, and the user must press the button again.

### 4.7 Clone and create runner (topics 4 and 6)

**Files.** `clone-workspace.ts` (folder and Git), `repository-operation-runner.ts` (stages and records).

#### Private checkout and publication

1. Check window, generation, actor, target and grant. Require `lstat(final)` to report ENOENT before starting, before any create dispatch and immediately before publication. Even an empty existing folder or dangling link returns `target-exists`. Never pass the final path to Git.
2. Under the verified real parent create a random private sibling with `mkdtemp` (0700, equivalent restricted ACL on Windows). Pin the parent and stage with directory handles, verify direct child, real path, device, inode, ownership and privacy before use and after awaits. Refuse links, junctions, ambiguous identity or substitution. Use an empty staging directory as cwd. Keep its exact path in the owner record. Parent and stage are user-controlled. Permissions isolate other users but cannot exclude another process of the same user.
3. Read canonical repository ID, owner, name, visibility and push permission. Require the confirmed target. Build one argv prefix and one child environment for both commands below. Resolve Git and the leased gh helper absolutely. Use slash paths and shell-quote the helper path for Git. Ptah itself never invokes a shell.

```
git -c credential.helper= -c credential.https://github.com.helper=
    -c "credential.https://github.com.helper=!'<gh path>' auth git-credential"
    -c url.<address>.insteadOf=<address> -c http.followRedirects=false
```

4. Set `GIT_ALLOW_PROTOCOL=https` over §4.3. Address is exactly `https://github.com/<owner>/<name>.git`. Append `ls-remote --get-url -- <address>`. Require success and one exact address (strip only its line ending). Reject malformed, extra, rewritten or foreign output offline. Append `clone --progress --origin origin -- <address> .` to the same prefix only after success, same cwd, config sources, env and guard. No recursive submodules or fork fetch. Disallow inherited repository context (`GIT_CEILING_DIRECTORIES` at parent) and changing configuration. Refuse detected changes and rerun validation on a fresh attempt. This checks effective configuration at preflight, with a residual interval for concurrent edits. Never log resolved URLs.
5. After successful close verify identities, real .git directory, single raw origin, and the effective **fetch** address under the same configuration prefix. The push address and the addresses without the prefix belong to §4.8 only: `pushInsteadOf` or `insteadOf` to SSH must not stop publication. Distinguish empty repositories using refs. Stop on cancellation or unexpected modifications. On POSIX set the stage mode to `0777 & ~umask` directly before the rename, so the project has the normal mode of the user. Publish by **reserve and rename** (step 6). Recheck the published identity before `succeeded` or opening. No copy, merge or second rename. Refusal, policy error or collision leaves the completed checkout in staging. Report `retainedPath` with the approved folder action and stop. Keep any confirmed remote. No automatic activation on failure.
6. Publication uses Node only, no native binding. On POSIX: `mkdir(final)` without `recursive` reserves the path. `EEXIST` means that another party made it, also when it is empty: leave it untouched and stop. Then `rename(stage, final)` replaces only the reservation of this run. A file that another process puts there first gives `ENOTEMPTY`: keep both folders and stop. After a failed rename, remove the reservation only with nonrecursive `rmdir`, which fails when it is not empty. On Windows a rename onto an existing folder fails, so there is no reservation: check that the final path is absent, then rename. Retry for a short, bounded time on `EPERM`, `EACCES` or `EBUSY` (virus scanners), and check before each try that the final path is absent. An existing target gives an error and stays untouched. Residual on both: a foreign folder that is empty and appears between the check and the rename. It holds no data. CI proves the Windows result (B5b). An error from the rename keeps the finished checkout in staging and reports its path. If the reservation cannot be removed, the result names both paths.

**Cancellation and failure.** Enter cancelling, request stop and wait for §4.3. While unconfirmed keep `stop-failed`, path and block. After confirmed stop or proven non-start, Ptah removes the incomplete private directory of this run, with its content, when the pinned parent and stage identities still match. The random name and mode 0700 make the content the scratch data of this run. The removal does not follow links. Recheck immediately before removal and retain on doubt or error. Never remove a completed or published tree, the final path (only exception: `rmdir` of the own empty reservation, step 6), or a stage with another identity. Git can itself recursively clean its worktree on failure ([clone.c](https://github.com/git/git/blob/v2.53.0/builtin/clone.c#L366-L395)). Keeping Git inside private staging protects the final path, without promising preservation of data injected into Git's own scratch space.

**Review corrections (round 3), binding for B4.** Stage name `.ptah-clone-<random>`. Check parent and stage with `lstat` device and inode before use, publication and removal; no directory handles. Windows uses the inherited ACL of the parent. No watch on configuration changes during the clone. One block record for each owner/name with its attempts.

**Quit and restart.** Shutdown calls `terminateAll()` and deletes nothing. Show retained paths before exit where possible. No parent scan or automatic cleanup after restart. In-memory identities are gone. Show the exact leftover path when explicitly selected again through the picker. Never infer ownership from a prefix. Recovery is by picker or paste.

#### Create dispatch and evidence

- Use the verified personal default or selected active organization. Validate the preview, grant, stage, private default or explicit public choice, generation and host-issued option. Acquire the running slot synchronously and check the lower-case canonical owner/name block across accounts before any dispatch. Release a preflight reservation on definitive refusal without clearing prior uncertainty. Preflight `GET repos/<owner>/<name>`. A hit routes to name conflict or candidate review. Only a missing result permits proceeding, without proving absence. Recheck actor ID, owner ID, permissions and active organization membership at dispatch. Reject stale or changed choices. Cancel before dispatch writes nothing.
- One explicit press, one window-scoped request ID, one dispatch. Deduplicate through app lifetime including timeout. Use `gh api graphql --hostname github.com --include --method POST --input -` with fixed document and JSON variables on stdin. Never use `user/repos` for creation, change the active account, extract credentials or let Ptah read a token. No retries of mutations, including after guard or transport errors once dispatch is possible.

```graphql
mutation Create($input: CreateRepositoryInput!) {
  createRepository(input: $input) {
    clientMutationId
    repository {
      id name nameWithOwner visibility url
      owner { id login __typename ... on User { isViewer } }
    }
  }
}
```

The owner node ID binds the write to the confirmed owner. For a personal owner, `owner.isViewer: true` in the same response also proves the actor. For an organization, read the actor again directly after the response. If the actor changed, or the read fails, the repository is still in the confirmed organization: record it, do not clone, and ask for the candidate review.

[V] [GitHub repository schema](https://docs.github.com/en/graphql/reference/repos#createrepositoryinput) documents `ownerId: ID` (optional in schema, mandatory here, from the host), `name: String!`, `visibility: RepositoryVisibility!` (send PRIVATE or PUBLIC), optional `description: String` and `clientMutationId: String` (request ID for correlation only). The [mutation](https://docs.github.com/en/graphql/reference/repos#createrepository) returns nullable clientMutationId and repository, with no actor or viewer field on the payload. [Repository](https://docs.github.com/en/graphql/reference/repos#repository) supports the selected fields and assignableUsers query. [User.isViewer](https://docs.github.com/en/graphql/reference/users#user) identifies the viewing user.

[A] [GitHub creation guidance](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository) permits one's own personal account and authorized organizations. The public schema does not state the error for the ID of another personal user. **Personal dispatch is allowed** (decisions.md B10): the identity read directly before the write, the mandatory `ownerId`, and the check of owner and `isViewer` in the response limit the residual risk to an account change in a terminal in the same second. A mismatch gives no credit and no clone, and Ptah shows the owner and name that GitHub returned. The account spike tests this case (`unproven-items.md`). No fallback to an implicit owner and no token handling.

| Evidence | Outcome |
| --- | --- |
| HTTP 200, valid data, no GraphQL errors, matching correlation, actor check, owner kind/ID/login, name, visibility, canonical URL and repository node ID | Record confirmed remote, then clone by verified identity unless cancelled |
| Definitive rejection before execution or explicit no-write validation/permission error | Map to signed-out, rate-limited, owner-denied, visibility-forbidden, invalid-name or create-rejected. Name conflict leads to candidate review |
| Partial data, mismatched fields, uncertain GraphQL error even on 200, unreadable body, redirect, timeout, stop or uncertain transport | unconfirmed. Retain trusted evidence and mismatch flags. No clone or credit |

After dispatch on Cancel await classification within the API deadline, stop if necessary, preserve the confirmed remote or uncertainty and suppress clone. Never delete a remote. Empty clone succeeds with `empty: true`.

#### Reconciliation

Keep the owner/name block separately from visible records through dismissal, window loss, account changes and other operations for host lifetime. Retain per-attempt actor ID/login, owner ID/name, visibility, request and repository node IDs when known, same-response proof and contradictions. Never combine evidence across attempts. Only the owning window can check its operation. Re-present dismissed unresolved work to that owner on conflict. Other windows receive a generic refusal without identifiers.

| Check GitHub evidence | Action |
| --- | --- |
| Original verified actor (personal: `isViewer` in the response; organization: the actor read directly after it), trusted mutation node ID, fresh read matching that ID, owner ID/login, name and visibility with no contradiction | `created`, release that uncertainty and offer Clone again. Recheck all fields on clone-only retry with a fresh valid destination. Never dispatch create |
| Same name without proof, name exists on explicit retry, ID conflict or visibility mismatch | `namesake` for accessible candidate only. Retain block. Review via ordinary clone form with fresh confirmation. Never credit a rejected mismatch later |
| Successful recheck by original actor for unchanged owner returns no visible match, no conflicting positive evidence and no active process | `retry-allowed` maps to the approved Back to the form state. Keep uncertainty. Issue one single-use retry ID scoped to owner window, actor, generation, key and unchanged visibility. Require fresh preview and explicit Create with new request ID. Consume atomically and preflight again. GitHub name uniqueness handles a late winner. A conflict opens candidate review |
| Other actor, lost access, ambiguous failure or unresolved evidence | `unknown`. Keep blocked |

No absence verdict from a 404, scopes, repeated reads or elapsed time. No automatic replay. A different account cannot obtain or consume the retry exception. Restart loses the in-memory block and never resumes a write.

#### Linux experiments [V]

Fresh /tmp sandbox outside the worktree, Node v26.15.0 and Git 2.53.0. No external remote or account. Windows, macOS and Git 2.24 remain unproven.

- Node fs/promises.rename with a populated source succeeded for absent and empty destinations. The empty directory inode changed from 1498809 to 1498807. Non-empty returned ENOTEMPTY, regular file and symlink to a directory returned ENOTDIR. On all refusals source content, destination identity and foreign content survived. A rename without a reservation cannot meet T5 I1. With `mkdir` first (coordinator test, same Node): absent target published; empty foreign folder `EEXIST`, inode unchanged; dangling link `EEXIST`; file added after the reservation `ENOTEMPTY`, both folders intact. In another temporary directory strace showed GNU mv 9.7 `--no-copy -T --update=none-fail` used renameat2 with NOREPLACE (EEXIST for empty, success for absent), but injected ENOSYS fell back to replacing-capable renameat.
- Empty cwd, isolated HOME/global config, system config disabled, HTTPS only, prompts disabled. With the exact five -c pairs above, fake helper path containing a space and `ls-remote --get-url -- https://github.com/Owner/Test.git`, baseline and shorter prefix mirror returned the requested URL. Adding an earlier global full-length rule returned `https://tie.invalid/` despite the command-line self-rule. No contact. Reject that output.
- Cloned a committed local bare file:// origin into empty private staging, renamed it to absent final, checked new top level, unchanged absolute origin, clean porcelain status, matching file bytes, full fsck and fetch. Local and remote HEAD matched (dba486da7149, repeated with parent ceiling at 3098178b02fb). This verifies relocation of a normal completed checkout only.

### 4.8 Git access (topic 5)

**File.** `git-access.ts`. It runs in the opened checkout with `git -C <path>`. The active workspace folder must be this checkout.

| Order | Check | Result |
| --- | --- | --- |
| 1 | Folder identity is the stored one. `git remote get-url --all origin` and `--push --all origin` each give one value: the expected HTTPS address | else `inconclusive`, with no network contact |
| 2 | `git ls-remote origin` | authentication failure gives `needs-setup`. Network failure gives `inconclusive` |
| 3 | No ref in the output | `empty`. Not a failure |
| 4 | `permissions.push` is false | `read-only`. Not a failure |
| 5 | `git push --dry-run --no-verify origin HEAD:refs/heads/ptah-access-check-<random>` | success gives `verified`. Authentication failure gives `needs-setup`. Other gives `inconclusive` |

- The check never writes to the remote (N14). A spec compares all remote refs before and after.
- The check uses `GIT_ALLOW_PROTOCOL=https`, the user's own helpers, and a total limit of 60 s.
- `verified` means that authentication works now. It does not promise that a branch rule accepts a later push.

**Consent.** Only `github:answerGitAccess` with `allow` changes a setting. The host accepts it only if this operation has an open question, the window is the owner, a new identity read gives the same login, and the checkout is still the active folder.

1. Inspect ordered configuration using `git -C <path> config --includes --show-origin --null --get-regexp '^credential\.'`. Account for system, global, conditional includes, local and worktree scopes, both inside the checkout and the global configuration setup-git would edit.
2. For both github.com and gist.github.com evaluate generic `credential.helper` and all matching URL, port, path and user scopes in order, including empty resets. Permit only proven empty or recognized gh-only chains. A generic-only, mixed, foreign or ambiguous applicable helper on failed access means `foreign-helper`. Preserve bytes, omit setup-git command, offer manual guidance and Check again. Never reset a foreign chain. Recheck immediately before consent execution.
3. Run `gh auth setup-git --hostname github.com`. Read the chain again and run the check again.
4. If the command fails, compare the chain with the first read. Only an equal chain permits the text "Git settings were not changed." Otherwise the result is `inconclusive`.

The consent text names the scope: github.com and gist.github.com for this user. "Not now" stores `declined`. "Check again" only reads, and it keeps `declined` if access still needs setup.

### 4.9 Installer log filter (R2, C4)

**New** `CAR/cli-setup/install-log-filter.ts`. **Change** `cli-install-runner.ts` (`onOutput`, `appendLines`, `flushPartialLines`).

- The filter holds one state for each stream. It joins chunks to full lines. LF, CR and CRLF end a line.
- If a line is longer than 4096 characters before its end, drop all of it up to the next end, and add `[long line removed]`. Never keep a cut part.
- Order: remove ANSI codes, remove secrets, then cut to the display length.
- Replace known token shapes (`gh*_`, `github_pat_`, `sk-`, JWT, `Bearer`), URL credentials, `key=value` secrets and URL query strings with `[removed]`.
- At the end of a stream the same rules apply to the last part. If the filter throws, drop the line. Error text from an exception never enters the log.
- `gh` output never uses this log.

### 4.10 Window identity and pushes (A4)

- **`RpcSource`** (`RH/remote-access/rpc-caller-context.ts`): `{ kind: 'desktop'; windowId?: number }`. `IpcBridge` sets `event.sender.id` for each main-window call. `IpcBridge.mainWindowId()` returns the current ID or `null`.
- **Handler rule.** Each `github:` method needs `kind: 'desktop'` and `windowId === mainWindowId()`. All others, also the internal source, get `REMOTE_FORBIDDEN` before any effect. This includes `getState`.
- **Owner.** Bind every resource and request to the creating main webContents lifetime. Verify record owner on every read, cancel, open, dismiss, check, reveal and answer, including delayed callbacks. Same-window reload reattaches detached records and unsettled questions. Expire picker grants and codes on reload.
- **Destruction.** Revoke grants, confirmations, codes, questions, activation keys and queued deliveries. Stop sign-in. An owned operation can finish without activation. Never transfer ownership. Drop orphan results from delivery and release the slot only on settlement. A successor sees only global `busy` during work. No identifiers, old pushes, paths or answers. Preserve the host uncertainty block. The checkout stays on disk. The successor may pick it explicitly and start a fresh review without inheriting consent.
- **Push.** The host sends `github:setupChanged` only if the owner is the current main window at actual send, rechecking the captured sender and document lifetime even for queued or nested batches. A new shared function `isDesktopOnlyMessageType` covers `remoteAccess:` and `github:`. The remote client hub and the replay recorder use it. The recorder also excludes each `github:` call, for success and error.
- **Provider install.** `agent:cliInstallProgress` keeps its present remote behavior. The filter of section 4.9 protects its text. The Install controls are hidden for a remote client (B8a).

---

## 5. Operation, activation and result model (topic 6)

```
startOperation -> running(resolve -> create? -> clone) -> succeeded -> opened -> access settled
                     |-> cancelling -> cancelled | stop-failed
                     |-> failed | unconfirmed
```

| Rule | Detail |
| --- | --- |
| Snapshot | Per owner send full code-free state at increasing revision. Replace only on a higher revision. Dismissed records disappear. Process transient sign-in delivery independently (§6) |
| Running slot | One. `running`, `cancelling` and `stop-failed` return `busy` for a new start |
| Records (A5) | Map by immutable window owner and operation ID. Retain repository, checkout path and identity, remote, opened, access and question across starts within that window |
| End of a record | Owner destruction per §4.10, Dismiss, or: opened and access is settled, and a later start occurs. Access is settled with `verified`, `read-only`, `empty` or `declined`. Dismiss is refused for a running operation and an open question of an opened folder |
| Separate facts | `state` is the copy result. `opened` is true after the host sees this checkout as the active folder. `access` is the Git result. The renderer alone knows "opening" and "browser opened" |
| Attached | A renderer signal: this Project page started the operation and did not leave. After a reload each operation is detached |
| Activation | Only an attached operation activates its folder. If the active folder changed after the start, the operation becomes detached |
| Detached end | Project shows "copied, not open" with Open it and Dismiss. A failed open keeps the record and shows Open again |
| Each open path | The attached finish, Open it, Open again, Retry opening and the clone-only retry all call `activateFolder`, then `github:checkGitAccess` |
| Continue | Hidden while access is `checking` **and** while the question has no answer (D:302-305). Skip, Back, strip and chat stay available. None of them answers the question |
| Review | Project and Home show an open question as "Git access is not settled" with Review |

### 5.1 Activation protocol (A6)

[V] CORE/services/claude-rpc.service.ts:189–202 drops the callback on timeout. RH/handlers/workspace-rpc.handlers.ts:381–392 awaits WorkspaceContextManager.switchWorkspace, which awaits readiness and activates storage itself (libs/backend/vscode-core/src/services/workspace-context-manager.ts:126–141). Split those steps in B6c.

```ts
// SH/rpc/rpc-workspace.types.ts
export type ActivationKey = { readonly activationId: string; readonly generation: number };
export type WorkspaceActivationRequest =
  | { action: 'begin'; activationId: string }
  | ({ action: 'commit'; expectedActive: string | null; register: boolean } & ActivationKey)
  | ({ action: 'status' | 'invalidate' } & ActivationKey);
export type ActivationResult = ActivationKey & {
  state: 'pending' | 'active' | 'failed' | 'superseded' | 'invalidated';
  activePath: string | null;
};
```

- Extend `workspace:switch` with a desktop-main-only activation branch and optional result detail. Require path only on commit. Validate source and key before touching state. A unique activation ID identifies one open attempt, including retries for the same checkout. Begin before picker or attached work captures the host generation and active path. A timed-out begin cannot commit on its own. `workspace:addFolder {mode, pickOnly:true}` picks only.
- Host owns a monotonic generation and pending key bound to sender. Every competing begin, ordinary switch (including remote), registration, removal or active change supersedes earlier work, including away and back. Observe lifecycle changes and manager switches. Preserve ordinary callers' signatures and results. Deduplicate begin and commit by ID. Keep terminal answers until observed. Reject stale or unknown commits even after invalidation.
- Commit checks key, generation, expected active path and caller, then awaits `prepareWorkspace`. Create or reuse inactive storage, await readiness without switching storage or registering a visible folder. Track shared preparations and remove only a newly created unused context on abandonment. Keep existing switchWorkspace as a compatibility wrapper.
- Recheck ownership, pending ID, generation, readiness, cancellation and active path at the synchronous commit in the manager. In one turn set prepared storage active and invoke the synchronous lifecycle registration/selection callback. Deduplicate registered paths. Suppress self-invalidation and reentrant switches while committing, record terminal outcome before returning and only then schedule import/index work. Restore previous storage and lifecycle selection on synchronous failure, undo only additions owned by this attempt and report actual state. First registration can itself activate (electron-workspace-provider.ts:129–143).
- Status and invalidation bypass slow preparation. Invalidate atomically fences a pending key before acknowledging it, or returns its existing terminal outcome if commit won. Duplicate and reordered requests cannot reopen a fenced key. Window destruction invalidates outstanding activations.

**Renderer** (B8b, `electron-layout.service.ts`).

```ts
export type FolderActivation =
  | { kind: 'active'; path: string }
  | { kind: 'cancelled' }
  | { kind: 'superseded' }
  | { kind: 'failed'; stage: 'pick' | 'switch'; path?: string; activePath: string | null };

activateFolder(path: string, stillWanted: () => boolean): Promise<FolderActivation>;
pickAndActivateFolder(mode: 'open' | 'create', stillWanted: () => boolean): Promise<FolderActivation>;
whenCommitSettled(): Promise<void>;
```

1. Use local `_switchId` to correlate picker, debounce, removal, host sync and open. Carry the same host key across picker, preparation and registration. Recheck local ID and stillWanted after awaits. Invalidate on detach, supersession or departure. Keep running detaches the clone and fences activation.
2. A successful open requires RPC success, data.success, matching key and terminal active result. Update list, index and coordinator only after confirmation. Retain addFolder and addFolderByPath signatures. Fix debouncedWorkspaceSwitch to honor data.success.
3. On timeout or lost reply query status by key and invalidate pending work. Retry reconciliation on reconnect. Never resend commit. Keep whenCommitSettled pending until a matching terminal result or acknowledged invalidation. A second timeout, unknown key or workspace:getInfo alone proves nothing. Reconcile actual state after settlement. If commit won, show the committed effect before leaving. Otherwise no late activation can follow departure.

---

## 6. RPC contracts (topic 7)

**File.** `SH/rpc/rpc-github-setup.types.ts`. Types only, without zod (`index.zod-free.spec.ts`). B1 creates it without an export (C2). B5c exports it.

```ts
export type GithubFailureCode =
  | 'network' | 'timeout' | 'signed-out' | 'no-access' | 'rate-limited'
  | 'git-missing' | 'gh-missing' | 'busy' | 'invalid-target' | 'invalid-name'
  | 'destination-expired' | 'destination-not-writable' | 'target-exists' | 'target-changed'
  | 'path-too-long' | 'disk-full' | 'identity-changed' | 'name-taken' | 'owner-denied'
  | 'visibility-forbidden' | 'create-rejected' | 'create-unconfirmed' | 'clone-failed'
  | 'stop-failed' | 'unexpected';

export interface GithubRepositoryRef { readonly owner: string; readonly name: string }

export interface GithubFailure {
  readonly code: GithubFailureCode;
  /** `target-changed` and `create-unconfirmed`: the values that the user must see before a new start. */
  readonly repository?: GithubRepositoryRef;
  readonly childPath?: string;
  /** Only when the affected operation belongs to this window. */
  readonly operationId?: string;
}

/** Expected refusals are data. RpcUserError is only for malformed params and a wrong caller. */
export type GithubResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: GithubFailure };

export interface GithubReadiness {
  readonly accountGeneration: number;
  readonly checkedAt: string;
  readonly git: { readonly state: 'ready' | 'missing' | 'too-old' | 'check-failed'; readonly version?: string };
  readonly cli: {
    readonly state: 'ready' | 'missing' | 'too-old' | 'check-failed';
    readonly version?: string;
    readonly origin?: 'user' | 'ptah';
    /** Quoted commands for "Do it myself". Built by the host. */
    readonly manualSignIn?: { readonly posix?: string; readonly powershell?: string };
    readonly installSupported: boolean;
  };
  readonly account:
    | { readonly state: 'signed-in'; readonly login: string; readonly storage: 'system' | 'plain-text' | 'unknown' }
    | { readonly state: 'signed-out' | 'check-failed' | 'not-checked' };
}

export interface GithubCliInstallState {
  readonly installId: string;
  readonly state: 'running' | 'cancelling' | 'stop-failed' | 'succeeded' | 'failed' | 'cancelled';
  readonly stage: 'download' | 'verify' | 'extract' | 'activate';
  readonly error?: 'download' | 'integrity' | 'extract' | 'policy-blocked' | 'network'
    | 'not-found-after-install' | 'unsupported-platform';
}

export interface GithubSignInState {
  readonly attemptId: string;
  readonly state: 'starting' | 'waiting' | 'verifying' | 'cancelling' | 'stop-failed' | 'signed-in'
    | 'cancelled' | 'expired' | 'denied' | 'network' | 'prompt-not-recognized' | 'failed';
}

export type GithubSetupPush = {
  readonly state: GithubSetupState;
  readonly prompt?: { readonly attemptId: string; readonly userCode: string;
    readonly verificationUrl: 'https://github.com/login/device' };
};

export interface GithubOwnerChoice {
  readonly ownerChoiceId: string;
  readonly login: string;
  readonly kind: 'user' | 'organization';
}

export interface GithubRepositorySummary extends GithubRepositoryRef {
  readonly visibility: 'private' | 'public' | 'internal';
  readonly canPush: boolean;
  readonly pushedAt: string | null;
}

export interface GithubDestination { readonly destinationId: string; readonly parentPath: string }

export type GitAccessState =
  | 'not-checked' | 'checking' | 'verified' | 'read-only' | 'empty'
  | 'needs-setup' | 'declined' | 'foreign-helper' | 'inconclusive';

export interface GithubOperationSnapshot {
  readonly operationId: string;
  readonly kind: 'clone' | 'create' | 'clone-created';
  readonly state: 'running' | 'cancelling' | 'stop-failed' | 'succeeded' | 'cancelled' | 'failed' | 'unconfirmed';
  readonly stage: 'resolve' | 'create' | 'clone';
  readonly repository: GithubRepositoryRef;
  readonly childPath: string;
  /** Set when the host proved that the repository exists on GitHub. */
  readonly remote?: { readonly url: string; readonly createdByPtah: boolean };
  readonly retainedPath?: string;
  readonly failure?: GithubFailure;
  readonly empty?: boolean;
  readonly createCheck?: 'created' | 'namesake' | 'retry-allowed' | 'unknown';
  readonly retryId?: string;
  readonly opened: boolean;
  readonly access: GitAccessState;
  /** Absent for `foreign-helper`. */
  readonly manualGitCommand?: string;
}

export interface GithubSetupState {
  readonly busy: boolean;
  readonly revision: number;
  readonly readiness: GithubReadiness | null;
  readonly install: GithubCliInstallState | null;
  readonly signIn: GithubSignInState | null;
  readonly operations: readonly GithubOperationSnapshot[];
}

export type GithubStartOperationParams = {
  readonly requestId: string;
  readonly expectedLogin: string;
  readonly accountGeneration: number;
  readonly destinationId: string;
  /** The path on the screen. The host only compares it. */
  readonly expectedChildPath: string;
} & (
  | { readonly kind: 'clone'; readonly repository: string }
  | { readonly kind: 'create'; readonly owner: string; readonly ownerChoiceId: string;
      readonly retryId?: string; readonly name: string;
      readonly description?: string; readonly visibility: 'private' | 'public' }
  | { readonly kind: 'clone-created'; readonly operationId: string }
);

export type GithubPageTarget =
  | { readonly target: 'sign-in' | 'git-downloads' }
  | { readonly target: 'repository'; readonly operationId: string };
```

| Method | Params | Result |
| --- | --- | --- |
| `github:getState` | `{}` | `GithubSetupState` without code and address. Starts no check (R7) |
| `github:getReadiness` | `{ refresh?: boolean }` | `GithubReadiness` |
| `github:installCli` | `{}` | `GithubResult<GithubCliInstallState>` |
| `github:cancelInstall` | `{ installId }` | `GithubResult<GithubCliInstallState>` |
| `github:startSignIn` | `{}` | `GithubResult<GithubSignInState>` |
| `github:cancelSignIn` | `{ attemptId }` | `GithubResult<GithubSignInState>` |
| `github:signOut` | `{ expectedLogin, accountGeneration }` | `GithubResult<GithubReadiness>` |
| `github:openPage` | `GithubPageTarget` | `{ opened: boolean }` |
| `github:listRepositories` | `{ page: number, accountGeneration }` (page ≥ 1) | `GithubResult<{ login; accountGeneration; repositories: GithubRepositorySummary[]; nextPage: number \| null }>` |
| `github:listOwners` | `{ accountGeneration }` | `GithubResult<{ login; accountGeneration; owners: GithubOwnerChoice[]; organizationsFailed: boolean }>` |
| `github:chooseDestination` | `{}` | `GithubResult<GithubDestination \| null>`. `null` is a dismissed picker |
| `github:startOperation` | `GithubStartOperationParams` | `GithubResult<GithubOperationSnapshot>` |
| `github:cancelOperation` | `{ operationId }` | `GithubResult<GithubOperationSnapshot>` |
| `github:dismissOperation` | `{ operationId }` | `{ dismissed: boolean }` |
| `github:checkCreated` | `{ operationId }` | `GithubResult<GithubOperationSnapshot>` |
| `github:checkGitAccess` | `{ operationId }` | `GithubResult<GithubOperationSnapshot>` |
| `github:answerGitAccess` | `{ operationId, answer: 'allow' \| 'not-now' }` | `GithubResult<GithubOperationSnapshot>` |
| `github:showFolder` | `{ operationId }` | `{ shown: boolean }` |

These are 18 methods. The only push is `github:setupChanged` with `GithubSetupPush`. The host includes prompt only on waiting delivery to the initiating document. Never store it in snapshots, RPC replies or replay. Bind delivery to the local sign-in action and attempt ID. If it beats start acknowledgment, hold it transiently until IDs agree. Merge state first, then independently accept a matching prompt while the current attempt is waiting, even when a code-free read of that revision arrived first. A read cannot erase a live prompt. Clear on departure, cancellation, replacement, terminal state, reload or destruction. Reject delayed prompts for any other attempt. No second persistent store.

**Rules.**

- **Zod.** `RH/handlers/github-setup-rpc.schema.ts` holds one strict schema for each method. Limits: UUID IDs, name 100, description 350 characters without control characters, repository text 300. A failed parse throws `RpcUserError(..., 'INVALID_PARAMS')` before any effect.
- **Remote.** All 18 methods are `HOST_ONLY`. Recount merged main after both merges and assert that baseline plus 18 (C2).
- **Remote test (C6).** One spec takes each `github:` name from `RPC_METHOD_NAMES` and expects a refusal from the remote gate. A second spec sends each name through the handler with a remote source and with another window ID.
- **Hosts.** New capability `githubSetup`: true only in Electron. In other hosts the methods do not exist, and `expected-absent.ts` and `worker.md` list them.
- **Logs.** Allowed: method, IDs, stage, code, duration. Not allowed: output, code, address, login, repository name, path, description.

**Host types.** B1 keeps private records and inert ports separate from unexported shared types. Derive transport unions from the shared shapes where possible. B5c projects exhaustively with never checks in the handler, omitting secrets and internal evidence. No early barrel import.

---

## 7. Onboarding flag (topic 8)

**Change** `ONB/first-run/onboarding-flag.service.ts`, `onboarding-first-run.guard.ts`. **Create** `ONB/first-run/onboarding-progress.derive.ts`, `ONB/ready/ready-steps.ts`.

```ts
// CORE/routing/onboarding-routes.ts
export type OnboardingReadyStep = 'connect' | 'project' | 'cli';

// onboarding-flag.service.ts
export interface ReadyStepRecord { readonly doneAt?: string; readonly skippedAt?: string }
// ready = { claudeAt?, connectionAt?, settingsAt?, skippedAt?, steps?: Partial<Record<OnboardingReadyStep, ReadyStepRecord>> }
markStep(step: OnboardingReadyStep, outcome: 'done' | 'skipped'): void;

// onboarding-progress.derive.ts
export function isStepSettled(ready: OnboardingReadyFlag, step: OnboardingReadyStep): boolean;
export function stripHistory(ready: OnboardingReadyFlag, step: OnboardingReadyStep, onHome: boolean): 'done' | 'skipped' | 'open';
export function firstRunTarget(ready: OnboardingReadyFlag, order: readonly OnboardingReadyStep[]): OnboardingReadyStep | 'home';

// ready-steps.ts
export const READY_STEP_ORDER: readonly OnboardingReadyStep[] = ['connect', 'cli']; // B16: ['connect', 'project', 'cli']
```

- **One switch for the new route.** Strip, Back, Continue, Skip and the first-run guard use `READY_STEP_ORDER`. Until B16 no link and no redirect goes to the absent Project route. B16 adds the route and changes this constant in the same commit. The specs of the pure functions use both orders.
- Parse `steps` separately, and each step separately. A bad step does not erase other steps or the legacy fields.
- `steps` exists only inside `ready`, because the top-level schema is strict.
- In one step, the later timestamp wins. Done wins if they are equal. `markStep` changes only its own step.
- `markStep('connect','done')` also writes `connectionAt`. `markStep('cli','done')` also writes `settingsAt`. A skip never writes the global `skippedAt`.
- No migration write occurs. The derivation is pure.
- `markStep` runs only after the route change succeeded. A failed write keeps the progress for this session.
- **Older versions.** [A] An older Ptah reads `ready` without `steps`, because `z.object` removes unknown keys, and it writes the record without them. Then the legacy rules apply. Check: B12a runs a copy of the present reader and writer schema on a new record, and expects that `shownAt`, `dismissedAt`, `completedAt` and the four legacy fields stay.

**Resume is separate from the Home words.**

| Function | Rule |
| --- | --- |
| `isStepSettled` (resume) | A valid `steps` entry settles its step. `connectionAt` or `claudeAt` settles `connect`. `settingsAt` settles `cli`. **The global `skippedAt` settles nothing** |
| `stripHistory` (display) | The same, plus the present rule for CLI tools: `settingsAt` at least as recent as `skippedAt` is Done. A newer `skippedAt` shows Skipped, **only on Home** |

**Landing rules, in order (N16).**

| # | Record | Landing |
| --- | --- | --- |
| 1 | Not Electron, unreadable, no storage, `shownAt`, `dismissedAt` or `completedAt` | No redirect |
| 2 | `steps` has one valid entry or more | First step of the order that is not settled, else Home |
| 3 | `claudeAt`, `connectionAt` or `skippedAt` | Home |
| 4 | Only `settingsAt`, or nothing | Connect |

**Test cases** (order with Project).

| Record | Expect |
| --- | --- |
| `{}` | Connect |
| `{ready:{settingsAt}}` | Connect. CLI history Done, and its review link stays |
| `{ready:{connectionAt}}`, `{ready:{claudeAt}}`, `{ready:{skippedAt}}`, each alone | Home. Project open. Only the last shows CLI tools as Skipped, and only on Home |
| `{ready:{skippedAt, steps:{connect:{doneAt}, project:{doneAt}}}}` | **CLI tools** |
| `{ready:{skippedAt, steps:{connect:{skippedAt}}}}` | Project |
| `{ready:{connectionAt, steps:{connect:{doneAt}}}}` | Project |
| `steps` connect done, project skipped | CLI tools |
| All three settled | Home |
| `steps:{project:{doneAt}}` with legacy `connectionAt` | CLI tools |
| Skip, then Done later, and the reverse | Later outcome |
| `steps` is text, `connectionAt` valid | Home. Other fields stay |
| One bad step, one good step | Good step used |
| `shownAt` with bad `ready`, or with partial `steps` | No redirect |
| Same record, derived two times | Same result, no storage write |
| Storage write throws | Session progress stays, no redirect loop |
| Failed, cancelled or unrelated navigation | No step credit, no `shownAt` |

`shownAt` is still written only when the tracked redirect lands. After that, Ptah does not resume by itself. The user opens setup from the menu.

---

## 8. Renderer structure (topic 9)

### 8.1 Routes and links

| Address | Page |
| --- | --- |
| `/onboarding/ready` | Connect |
| `/onboarding/ready/project` | Project (new, B16) |
| `/onboarding/ready/settings` | CLI tools |
| `/onboarding` | Home |

`ready/settings` gets the new guard `ONB/ready/ready-link.guard.ts`. It uses the pure function `resolveReadyLink(query)` in `CORE/routing/onboarding-routes.ts`. The route sets `runGuardsAndResolvers: 'paramsOrQueryParamsChange'`, so a query change on the same route also runs it.

| Query | Result |
| --- | --- |
| none, unknown `area`, `area=cli`, `area=cli` with `open` | CLI tools |
| `area=providers` | Settings, Providers |
| `open=claude-accounts`, alone, with an unknown `area`, or with `area=providers` | Settings, Providers, Claude subscription, Accounts, once |

- For CLI tools the guard returns `true`. It does not redirect to itself.
- For Settings the guard writes one pending request in `AppStateManager`, then returns the address of Settings with `replaceUrl`. If that navigation fails or is cancelled, it removes its own request.
- If the host is not connected yet, the request stays until Settings can apply it.

**Settings completion signal (B11).**

- `PendingSettingsTab` gets `drawer?: 'claude-accounts'`.
- `ProvidersSettingsComponent` gets the output `requestedDrawerSettled: 'opened' | 'unavailable'`. It fires once for each request, when the drawer opened, or when the list is ready and has no Claude connection, or when the list failed. A Claude request is consumed once after `opened`.
- For `unavailable`, Settings shows Retry and Back to setup. Retry reads the connections again and repeats the request.
- `AppStateManager.settingsReturn: { step: OnboardingReadyStep; focusKey: string | null } | null` is in memory only. Only a link from setup or the ready link guard sets it. Back to setup clears it and restores step and focus. Each other way to open or leave Settings clears it. A return never opens the drawer again.

### 8.2 Leave gate

**Create** `ONB/project/leave-operation.guard.ts` and `leave-operation-dialog.component.ts`.

- One `canDeactivate` on `ready/project`. It covers the strip, Home breadcrumb, Back, Skip, Back to chat, Settings links and a surface change by the host.
- [A] Each of these exits uses the router. Check: B12b proves each exit with test routes. B16 proves each exit in the real shell. A control that does not use the router must call the same guard service.
- Mark navigation pending to suppress new automatic opens. If a commit is in flight wait for terminal outcome or fence it per §5.1. Keep an attached clone pending through Stay. On actual departure invalidate any unused key, await `whenCommitSettled()`, then clear drafts and prompt. Keep running never cancels the checkout.
- Stay or Escape returns `false`. Keep running detaches, then returns `true`. Cancel waits for the host and shows the settled result in the dialog. `stop-failed` offers Stay, Try to stop again and Keep running.
- If the work ends while the dialog is open, the dialog closes and the user stays on the result.
- The strip, breadcrumb and footer use one function, `SetupProgressStore.goToStep` (B12a). It records Done or Skip only after the navigation succeeded, and it shows "Couldn't open this step." with Retry after a failure.

### 8.3 Stores

| Store | Scope | Holds |
| --- | --- | --- |
| `GithubSetupService` (create, `CORE/services/github-setup.service.ts`) | root, `MessageHandler` | Newest `GithubSetupState`, attached operation ID, RPC calls. `available` is true only for Electron, not for a remote client, and only after `github:getState` answered |
| `CliSetupService` (change) | root | The one provider install state for Connect, CLI tools and Settings (R6). `available` requires local Electron and a successful read-only `agent:getCliInstallState` capability probe. Probe once on connection independently of the availability guard, reset on disconnect and retry after failed reads. Missing method or remote means Guide only |
| `OnboardingWorkspaceStore` (change) | existing | Active folder, opening path, failed path, `retryOpen` |
| `SetupProgressStore` (create, `ONB/ready/setup-progress.store.ts`) | onboarding | Strip items from flag history, live connection and folder. `goToStep(target, outcome?)` |
| `ProjectStepStore` (create, `ONB/project/project-step.store.ts`) | Project page | View, search, draft, field errors, repository pages, request sequence |

The open manual view of each provider is one signal in the Connect page (H3). A new store is not necessary.

**One submit path (G2).** `ProjectStepStore.submit()` is the only caller of `startOperation`. Click, Enter and Retry use it. It needs a verified login, a valid target, a grant and no running operation. Otherwise it sets field errors and focuses the first one. After `target-changed` it shows the new target and waits for a new press. A new draft resets owner, description and visibility to private. Preview binds generation, ownerChoiceId, name, visibility and destination. Dispatch repeats those comparisons. Only an explicit return from Check GitHub carries the current retryId.

**Late results.** Each async read has a sequence number. Departure, a changed account generation and a new view increase it. The store ignores an older reply.

### 8.4 Components

| Design part | Component | Tokens |
| --- | --- | --- |
| Four-step strip | Create `ONB/ready/setup-strip.component.ts`. B16 deletes the old strip | `--p` ring, `--ptah-state-*` |
| Heading, pane, sticky bar | Create `ONB/ready/ready-step-frame.component.ts` | roles `bar`, `overlay`; heading 20/28 600 |
| Connect rows | Change `ConnectionChoiceComponent`, `ProviderPanelComponent` | role `tile`, `--glass-sel` |
| Install, Cancel, Retry, Sign in | Create `SET/providers/cli-setup/cli-setup-action.component.ts` | `ptahButton` |
| "Do it myself" and log | Change `CliSetupGuideComponent`: input `mode: 'full' \| 'manual'` | role `content`, mono 12/16 |
| Choice row, GitHub setup, destination, forms, progress, Git question | Create the seven leaf panels of B14a | body 14/20 (H1), code 20/28 mono |
| Leave dialog | Create `leave-operation-dialog.component.ts` with `ptah-native-modal` | role `overlay` |
| Lanes | Change `CliOrchestrationMatrixComponent`, `LanesAddMoreStripComponent` | role `content`, `tile` |
| Banner | Change `ConnectionReadinessBannerComponent`: placement `project` | existing |

- Exactly one item says "Next" if a later incomplete step exists. If none exists, no item says "Next".
- `CliSetupGuideComponent` keeps `full` as its default, so `ProviderSetupWizardComponent` does not change.
- B13 deletes `InstallGuideModalComponent`. Its content moves to the manual view.
- Sentences that explain an action, a consent or a consequence use 14/20. Labels and hints use 12/16 (H1).
- Do not add a glass rule or a color. Use the existing accessibility overrides and the shared tooltip.

**Lanes Install map.**

| Lane | Control |
| --- | --- |
| Codex, Copilot, Antigravity, Kimi | Install through `CliSetupService`, plus Guide |
| Codex (API) | Uses the Codex install. Below 0.177.3 show the version guidance first. Show the key action only for `needs-key` |
| Copilot on Windows without winget | Guide only |
| Cursor | Existing key recovery |
| Claude | "Check Claude account" to Settings |
| OpenCode, Pi, Grok, instances | Guide only |
| Each lane for a remote client or a host without `cliSetup` | Guide only |

The empty text comes from the refreshed rows, not from the first read.

---

## 9. Library boundaries (topic 10)

| Item | Rule |
| --- | --- |
| New Nx project | None. No edit of `nx.json`, `tsconfig.base.json`, `package.json` or a workflow file |
| `cli-agent-runtime` | Uses `platform-core` and `shared`. It must not import Electron, `rpc-handlers` or `vscode-core` Git classes |
| `rpc-handlers` | Uses the barrel of `cli-agent-runtime` |
| `vscode-core` | Gets a function, not a class. No new import, thus no cycle |
| `apps/ptah-electron` | The only place with `net.request`, `shell` and the dialog |
| `core` (frontend) | `shared` only. It owns `OnboardingReadyStep` |
| Onboarding | Uses chat parts only through `@ptah-extension/chat/settings-embed`, and only from `ONB/ready/` |
| Lazy chunk | `src/services.ts` exports no page, store or guard from `ONB/project`. The new Install action is not an eager chat export |

**DI.** New tokens in `CAR/di/tokens.ts`: `GH_RESOLVER`, `GITHUB_SETUP_SERVICE`. `EL/di/github-setup-composition.ts` exports `registerElectronGithubSetup(container, logger, ports)` with `instanceCachingFactory`, as in `cli-setup-composition.ts`. Phase 2 calls it.

`CAR/github-cli/github-setup.service.ts` is the facade: records, revision, running slot, owner window, account generation and `terminateAll()`. The other files do the work.

**Boot.** `wire-runtime.ts` captures the service before the RPC surface starts, like `captureCliInstallRunner`. `bootstrap.ts` after installer recovery appends only a validated `<root>/bin` to `PATH`. `shutdown.ts` calls `terminateAll()` through `nonFatal`. A failed capture logs a warning, and the `github:` handler then refuses each start.

---

## 10. Integration architecture and quality

**Data flow.** Renderer control -> store -> `GithubSetupService` -> caller check -> strict zod -> facade -> one part -> snapshot -> owner window -> higher revision wins.

| Trust boundary | Control |
| --- | --- |
| Renderer to host | Window identity, strict schema, `HOST_ONLY`, host-made IDs, no path or URL that the host uses |
| Internet to disk | Fixed hosts, pinned size and hash before extraction and execution |
| `gh` and `git` output to Ptah | Exact patterns and zod. Unknown gives an unknown state |
| Host to logs, replay, remote | Codes and IDs only. The push prefix is desktop-only |

**Rollback.** Set the `githubSetup` capability to false. The methods then disappear, `GithubSetupService.available` is false, and Project shows only Open a folder. The flag change needs no data rollback.

**Without GitHub (C7).** Open a folder, New folder, each Skip and all other steps work with no `gh`, no Git, no sign-in and no network.

**Quality requirements.**

- No token, code or address in logs, replay, remote frames, `localStorage` or crash data. Specs use synthetic secrets for success, error, stderr, cancel and exception text.
- One process at most for each of install, sign-in and repository operation.
- No product text claims a result that the host did not verify.
- Keyboard use, focus and contrast as in design sections 7-9.

---

## 11. Batches

**Rules for each brief.**

- The lane edits only its write set. It does not commit, push, change a pull request, build, or run `nx` or `npm run verify`. Spawn it with `permission: 'yolo'`.
- No spec starts a real `gh`, installer, download or remote write. Fakes replace the spawner, the request function, the dialog and `openExternal`. Git specs use a local bare repository in a temporary folder.
- **JEST** = `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`. For `cli-engine` the file is `jest.config.cjs`.
- **TSC** = `npx tsc --noEmit --project <project>/tsconfig.lib.json`. For `apps/ptah-electron` use `tsconfig.app.json`. **NGC** = `npx ngc --noEmit --project <project>/tsconfig.lib.json`, for chat and onboarding templates.
- **LINT** = `npx eslint <changed files>`. Each batch runs it.
- "Specs" gives the files for JEST. A spec has the name of its source file plus `.spec.ts` if no other name is given.
- **Required Skills** for host batches: none. For UI batches: `ui-ux-designer`, `angular-frontend-patterns`. If a skill is not available, the lane reports it.
- `CORE`, `SET` and `ONB` components change the renderer only. The coordinator commits each green batch.

**Order.** A batch starts when its dependencies are done and its blocker is on this branch.

| Wave | Blocker | Parallel batches | Dependencies by batch |
| --- | --- | --- | --- |
| 1 | none | B1, B6a, B6b, B7, B8a | Independent |
| 2 | none | B2a, B9, B12a | B2a ← B1. B9 and B12a ← B8a |
| 3 | none | B2b, B3, B4, B10, B13 | Host three ← B2a. B10 ← B9. B13 ← B9 and B12a |
| 4 | none | B5a | B2b, B3, B4 |
| 5 | PR 1974 | B5b, B11 | B5b ← B5a, B6a, B6b. B11 ← B8a |
| 6 | PR 1974 and PR 1985 | B6c | B6b |
| 7 | PR 1974 and PR 1985 | B5c | B5b, B6b, B6c |
| 8 | PR 1974 and PR 1985 | B8b, B14a | B8b ← B5c, B6c, B8a. B14a ← B5c, B9, B12a |
| 9 | PR 1974 and PR 1985 | B12b | B8b, B12a |
| 10 | PR 1974 and PR 1985 | B14b | B12b, B14a |
| 11 | PR 1974 and PR 1985 | B15 | B10, B11, B13, B14b |
| 12 | PR 1974 and PR 1985 | B16 alone | All |

- **Isolation.** Test each batch against only completed dependencies, one heavy check at a time. Require focused specs, scoped type/template checks and lint green before integration. Never import a same-wave sibling. B2b, B3 and B4 use B1 ports and independent fakes. B9 and B12a use only prior exports. B13 uses the B9 action and existing navigation, without B10 or B11 APIs. B9 runs the unchanged wizard spec read-only. Maintain current live routes through B15.
- **Integration.** Coordinator keeps page changes together for onboarding scenario CI at B16. Intermediate batches retain live links and pass their own scoped checks. A later cutover never excuses a broken batch.
- **Merge gates.** Check full paginated paths at each changed PR head and merge. Hold newly overlapping writes. Require the supplied commits on this branch in order. After both merges recount HOST_ONLY, implement B5c atomically and run its specs again at B16.

### B1. Types and ports

- **Blocker** none. **Depends on** nothing.
- **Write.** `SH/rpc/rpc-github-setup.types.ts`, `CAR/github-cli/github-ports.ts`.
- **Read.** Section 6, `SH/rpc/rpc-cli-setup.types.ts`, `platform-core/src/interfaces/process-spawner.interface.ts`.
- **Contract.** Section 6 types, not exported. The host file defines records and ports without an import of the shared file:

```ts
export interface GithubApiPort {
  identity(signal: AbortSignal): Promise<GhApiResult<{ login: string; nodeId: string }>>;
  repository(ref: { owner: string; name: string } | { nodeId: string }, signal: AbortSignal): Promise<GhApiResult<GhRepository>>;
  activeMembership(org: string, signal: AbortSignal): Promise<GhApiResult<{ active: boolean; ownerId: string }>>;
  createRepository(input: GhCreateInput): Promise<GhCreateOutcome>;
}
export type GhApiResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'http'; status: number }
  | { kind: 'network' | 'timeout' | 'cancelled' | 'unreadable' };
export interface GhCreateInput {
  actorId: string; login: string; accountGeneration: number; ownerId: string;
  owner: string; ownerKind: 'user' | 'organization'; requestId: string;
  name: string; description?: string; visibility: 'private' | 'public';
}
export type GhCreateOutcome =
  | { kind: 'created'; repository: Pick<GhRepository, 'nodeId' | 'ownerId' | 'owner' | 'name' | 'visibility' | 'url'>; verifiedActorId: string }
  | { kind: 'refused'; code: 'invalid-name' | 'signed-out' | 'rate-limited' | 'owner-denied' | 'name-taken' | 'visibility-forbidden' | 'create-rejected' }
  | { kind: 'unconfirmed'; repositoryId?: string; verifiedActorId?: string; observed?: { owner: string; name: string; url: string; visibility: 'private' | 'public' | 'internal' }; contradiction: boolean };
export interface GhRepository { nodeId: string; ownerId: string; url: string; owner: string; name: string; visibility: 'private' | 'public' | 'internal'; canPush: boolean; empty: boolean; pushedAt: string | null }
```

  Also: `OwnedProcess`, `GhProcessPort`, `GhRequestPort` (one request, no redirect), `FolderPickerPort`, `ExternalPagePort`, `MainWindowPort`, `OperationRecord`. Define the §4.7 per-attempt evidence, account-generation and grant types, delivery and stop contracts here. Derive shared discriminants once. No B3 imports in B4.
- **Checks.** TSC for `libs/shared` and `cli-agent-runtime`. LINT.
- **Accept.** Types only. No import of zod, Electron or Node effects. No live RPC name.

### B2a. Process rules and resolvers

- **Blocker** none. **Depends on** B1.
- **Write.** `CAR/github-cli/`: `gh-paths.ts`, `gh-environment.ts`, `gh-process.ts`, `gh-executable-resolver.ts`, `git-executable.ts`, and a spec for each.
- **Read.** `CAR/cli-setup/{cli-install-env,cli-install-runner}.ts`, `fix-path.ts`, `platform-core` process helpers, `off-thread-process-spawner.ts`.
- **Contract.** Sections 4.2, 4.3 and the locations of 4.1.
- **Specs.** The five spec files. **Checks.** JEST, TSC for `cli-agent-runtime`.
- **Accept.** Poisoned `PATH` (relative, empty, `gh.cmd`). A changed binary is refused, then resolved again. Old user `gh`. Token and `GIT_*` values do not pass. Timeout followed by more output. Late process ID. Stop failure blocks a new start. A new stage is refused after `terminateAll()`. The use lock lets readers finish first. Late close with surviving writer, tree-kill error, group still present and subsequent full confirmation. No cleanup or lease release on timeout.

### B2b. Download and installer

- **Blocker** none. **Depends on** B2a.
- **Write.** `CAR/github-cli/`: `gh-release-catalog.ts`, `gh-download.ts` + spec, `gh-installer.ts` + spec.
- **Read.** Section 4.1, `EL/services/update/update-manager.ts:300-345`.
- **Contract.** Section 4.1. Port `GhRequestPort`.
- **Specs.** `gh-download.spec.ts`, `gh-installer.spec.ts`. **Checks.** JEST, TSC.
- **Accept.** Unexpected host, HTTP hop, fourth hop, port, credentials in the address. No cookie. No signed address in a log. Wrong size and hash stop before `tar`. Link member, missing member, missing `tar`. Failed `codesign`. Version difference. Sharing violation keeps the old file. Interrupt before and after each file change. Bad new file with a good backup. First install without an old file. Failed last probe. Install refused during an operation. Reject wrong owner, hard link, symlink, junction and backup collision. Exercise first-probe failure without backup, failed restore, retained good backup and restart with blocked live path.
- **Coordinator work.** Artifact record for all six archives: size, hash, members, attestation. Record the version of the system `tar` on the three CI systems. Record macOS quarantine and Windows policy behavior in the acceptance record, or leave them in `unproven-items.md`.

### B3. Reads, readiness, sign-in, Git access

- **Blocker** none. **Depends on** B2a.
- **Write.** `CAR/github-cli/`: `github-api.ts`, `github-readiness.ts`, `github-sign-in.ts`, `git-access.ts`, and a spec for each. New fixtures in `CAR/github-cli/__fixtures__/gh-sign-in.fixtures.ts`.
- **Read.** Sections 4.4, 4.5, 4.8.
- **Contract.** Implements `GithubApiPort`. States of section 6.
- **Specs.** The four spec files. `git-access.spec.ts` uses real Git with a local bare repository. **Checks.** JEST, TSC.
- **Accept.**
  - Pin each gh API call. Assert literal mutation, stdin variables, explicit owner node ID, owner or `isViewer` mismatch, organization actor drift after the response, partial GraphQL data and errors with HTTP 200. Check generation on stale reads.
  - Organizations beyond 100. 401 is different from a network error.
  - Split stderr parts, changed prompt, another address, cancel, stop failure, late approval, expiry and denial fixtures, failed exit with an earlier valid account.
  - Storage: keyring for GNOME Keyring and KWallet text, plain-text fallback, unknown text.
  - Quote rules for a path with a space and an apostrophe, POSIX and PowerShell.
  - Git access: rewritten fetch address, second push address, no contact in these cases. Foreign helper in the global file, an included file and the local file. Gist chain. Failure of `setup-git` with a changed chain. Configuration bytes equal before consent. Decline, then repeated Check. Remote refs equal before and after. Generic-only helper, URL scopes, includes, mixed chains and empty resets on both hosts. Check again and foreign helper leave bytes unchanged.
- **Coordinator work (A11).** The sign-in spike, when the user authorizes a test account. B14a does not wait for it. The spike also tries a create with the owner ID of another personal account. No live mutation in tests.

### B4. Destination, clone, operation runner

- **Blocker** none. **Depends on** B2a. Uses the port of B1, not the files of B3.
- **Write.** `CAR/github-cli/`: `repository-target.ts`, `clone-destination.ts`, `clone-workspace.ts`, `repository-operation-runner.ts`, and a spec for each.
- **Read.** Sections 4.6, 4.7, 5.
- **Contract.** `OperationRecord`, port `GithubApiPort`.
- **Specs.** The four spec files. `clone-workspace.spec.ts` uses real Git with a local bare repository through a test-only address map. **Checks.** JEST, TSC.
- **Accept.**
  - Raw address: `:443`, dot segments, `%`, `\`, hyphen, another host, credentials.
  - Parent or private child substitution, junctions, changed .git, a foreign file in the reserved final folder stays (a file in the stage goes with the stage), empty and non-empty final collisions at dispatch and publication. Git only sees private staging. Refusal retains the path. Exercise all five Linux destination types and relocation.
  - Equal-length earlier rewrite fails before clone. Compare both commands' exact prefixes, cwd and env. HTTPS only, no fork or submodule. Local file transport confined to relocation fixture.
  - Each §4.7 outcome. Drift after final identity read, stale A→B→A, lost membership. Same org/name across two accounts, dismissal, same ID wrong visibility, missing proof, candidate, delayed server success after negative reads and one-shot explicit retry losing the name race. No automatic second write or clone.
  - Cancel each stage and quit. Late close with surviving writer preserves block and tree. An incomplete stage is removed only after the confirmed stop and only with its own identity. A link in the stage is not followed. Finished checkouts survive.

### B5a. Facade

- **Blocker** none. **Depends on** B2b, B3, B4.
- **Write.** `CAR/github-cli/github-setup.service.ts` + spec, `CAR/github-cli/index.ts`.
- **Read.** Sections 4.10, 5, 9.
- **Contract.** One method for each host action, an owner window ID on each call, `onChange(listener)`, `terminateAll()`.
- **Specs.** `github-setup.service.spec.ts`. **Checks.** JEST, TSC.
- **Accept.** Revisions and retention A across B, dismissal rules, generation invalidation, mutual exclusion, request deduplication and per-owner projections. Code-free reads and same-revision prompt in both orders. Reload vs destruction during each stage. Revoke questions and queued pushes. Successor sees busy only, cannot answer or inherit results. Preserve unresolved keys. Stop all handles together and block after late close with surviving writer. No synthetic secrets in logs or results.

### B5b. Composition and boot

- **Blocker** PR 1974. **Depends on** B5a, B6a, B6b.
- **Write.** `libs/backend/cli-agent-runtime/src/index.ts`, `CAR/di/tokens.ts`. New `EL/di/github-setup-composition.ts` + spec. `EL/di/{phase-2-libraries,phase-4-handlers,expected-resolvable}.ts`, `EL/di/container.smoke.spec.ts`. `EL/activation/{bootstrap,wire-runtime,boot-coordinator,shutdown}.ts`, `EL/activation/{wire-runtime,wire-runtime.boot-order,shutdown}.spec.ts`. New `EL/di/github-cli.real-git.spec.ts`.
- **Read.** `EL/di/cli-setup-composition.ts`, `EL/activation/bootstrap.ts:301`, `wire-runtime.ts:406`.
- **Contract.** Section 9. The `net.request` port uses `redirect: 'manual'` and `credentials: 'omit'`, so no cookie or stored login goes out, and the system proxy still applies.
- **Specs.** The five named specs and the new two. **Checks.** JEST for `apps/ptah-electron`. TSC for `cli-agent-runtime` and `apps/ptah-electron`.
- **Accept.** Phase 4, the RPC layer and shutdown get the same instance. A failed capture logs a warning, and boot continues. `PATH` has the validated private folder at boot. PR status uses the resolver. Nothing is reachable from the renderer yet. Inject lease release on close and isolate the four B6a variables to the reader child. Prove boot recovery excludes rejected executables and bind window destruction callbacks.
- **CI proof (C9).** `github-cli.real-git.spec.ts` runs on three systems without a workflow edit. It makes a small archive with the system tool, extracts one member, replaces a file while a process runs it, checks private staging, relocation, reserve and rename with the five target types (Windows: rename onto each type), equal-length rewrite rejection and OS path handling, and runs the credential helper text of section 4.7 with a fake `gh` in a path with a space. The spec name must not contain `[slow]`.

### B5c. Live registration (one commit)

- **Blocker** PR 1974 and PR 1985. **Depends on** B5b, B6b, B6c.
- **Write.**
  - `SH/rpc.types.ts` (export, 18 names in both maps, additions of section 5.1), `SH/messages/{message-constants,payload-map}.ts`.
  - `libs/backend/vscode-core/src/messaging/rpc-handler.ts` (prefix).
  - `RA/policy/{remote-capability-registry.ts,remote-capability-registry.spec.ts,remote-rpc-gate.spec.ts}`, `RA/ws/{remote-client-hub.ts,remote-client-hub.spec.ts}`.
  - `EL/replay/{replay-recorder.ts,replay-recorder.spec.ts,scenario-sanitizer.spec.ts}`.
  - New `RH/handlers/github-setup-rpc.{schema,handlers,handlers.spec}.ts`. `RH/handlers/index.ts`, `libs/backend/rpc-handlers/src/index.ts`, `RH/register-shared-rpc-handlers.ts`.
  - `RH/host-profile/{capabilities,host-profile,manifest,manifest.spec}.ts`, `EL/rpc-host-profile.ts`, `EL/di/rpc-surface.spec.ts`.
  - `libs/backend/cli-engine/src/lib/rpc/{expected-absent,rpc-surface.spec}.ts`, `libs/backend/worker-host/docs/worker.md`.
  - `EL/remote-access/remote-response-secrets.fixtures.ts`, only if its spec fails.
- **Read.** `RH/handlers/browser-profile-rpc.handlers.ts:80-100`, commit `f93197b201`.
- **Contract.** Sections 4.10 and 6. The name list, both maps, policy, counts, manifest, handlers and host lists land together (A9).
- **Specs.** Each spec in the write set, `index.zod-free.spec.ts`, `host-source-registry.contract.spec.ts` ([V] it reads no `github:` name). **Checks.** JEST in each project. TSC for `libs/shared`, `vscode-core`, `remote-access`, `rpc-handlers`, `cli-engine`, `apps/ptah-electron`.
- **Accept.** Electron has 18 methods, and VS Code, CLI and worker have none. Each method is refused for a remote source, another window and an internal source, before any effect. Bad params have no effect. A `github:setupChanged` push reaches the main window, and it does not reach the remote hub or the recorder. Recorded RPC results, success and error, have no `github:` entry. Exhaustively project private records. Test nested batches, queued delivery after destruction, stale sender, reload and successor denial, including IDs guessed by the new main window.
- **Gate.** Recount against both merged commits before editing shared maps, registry or gate specs. No intermediate named method without policy.

### B6a. PR status reader option

- **Blocker** none. **Depends on** nothing.
- **Write.** `libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts` + spec, `libs/backend/vscode-core/src/services/git-info.service.ts` + spec.
- **Contract.** Optional last `resolveGh?: () => Promise<{ command: string; env: NodeJS.ProcessEnv; launchGuard?: SpawnLaunchGuard; release(): void } | null>`. Null preserves unavailable behavior. Acquire before spawn, release exactly once on proven non-start or actual close even after timeout. Only this reader child inherits `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GH_HOST` for compatibility (reader:632–646). Exclude from setup, shared cache and diagnostics.
- **Checks.** JEST, TSC for `vscode-core`.
- **Accept.** Without the option, arguments and environment do not change. With it, the guard and the absolute path arrive at the spawner. Assert release ordering for synchronous throw, timeout, late close and update contention. No environment values in error text.

### B6b. Window identity

- **Blocker** none. **Depends on** nothing.
- **Write.** `RH/remote-access/rpc-caller-context.ts` + spec, `EL/ipc/ipc-bridge.ts`, new `EL/ipc/ipc-bridge.window-identity.spec.ts`.
- **Contract.** §4.10 sender and lifetime only. Expose a destruction callback and guarded sender-specific send, without live GitHub names.
- **Specs.** `rpc-caller-context.spec.ts`, the new spec, and unchanged `ipc-bridge.remote-sink.spec.ts`, `ipc-bridge.window-availability.spec.ts`. **Checks.** JEST, TSC for `rpc-handlers` and `apps/ptah-electron`.
- **Accept.** Two windows give different IDs. A remote call has no window ID. A renderer value cannot set it. A new main window changes `mainWindowId()`. Same-window reload retains identity. Destroy invalidates queued sends even if a successor exists.

### B6c. Host commit for activation

- **Blocker** PR 1974 and PR 1985. **Depends on** B6b.
- **Write.** `SH/rpc/rpc-workspace.types.ts` + spec, new `RH/handlers/workspace-activation.ts` + spec, `RH/handlers/workspace-rpc.handlers.ts` + spec. `libs/backend/vscode-core/src/services/workspace-context-manager.ts` + spec.
- **Contract.** §5.1 host protocol. Shared workspace types already flow through the shared index. Keep compatible handler signatures and parse optional fields from unknown until B5c adds the map entries.
- **Checks.** JEST, TSC for `libs/shared`, `vscode-core` and `rpc-handlers`.
- **Accept.** No earlier active folder. Two calls at the same time. Active folder changed during preparation. Router failure. Folder already registered. Context creation failure. Dialog cancelled. `activation` from a remote call refused. Calls without the new fields give the same results as today. Delay readiness beyond timeout. Invalidate during prepare, commit before invalidation, repeated status and lost acknowledgments, competing A→B→A, storage rollback and zero late registration.

### B7. Installer log filter

- **Blocker** none. **Depends on** nothing.
- **Write.** `CAR/cli-setup/install-log-filter.ts` + spec, `CAR/cli-setup/cli-install-runner.ts` + spec.
- **Contract.** Section 4.9. **Checks.** JEST, TSC for `cli-agent-runtime`.
- **Accept.** Long secret across parts and across the 4096 limit, both streams, ANSI inside a secret, CR progress, end without a line end, exception text, cancel and failure. No secret enters the state or the push.

### B8a. Frontend core without the new RPC names

- **Blocker** none. **Depends on** nothing.
- **Write.** `CORE/routing/onboarding-routes.ts` + spec, `CORE/routing/index.ts`, `CORE/services/app-state.service.ts` + spec, `CORE/services/cli-setup.service.ts` + spec.
- **Contract.** `OnboardingReadyStep`, `resolveReadyLink`, `drawer`, `settingsReturn`, `CliSetupService.available`. Additions only. `parseOnboardingReadyArea` stays exported. No function gives an address for the Project step to a live link before B16.
- **Checks.** JEST, TSC for `libs/frontend/core`.
- **Accept.** Each query order and each unknown value of section 8.1. A cancelled request is removed. A remote client with `isElectron: true` has no Install. Present callers compile without edits. Use the single service check in §8.3. Missing cliSetup, disconnect and remote Electron give false. A valid null install snapshot still proves capability.

### B8b. GitHub service and activation

- **Blocker** PR 1974 and PR 1985. **Depends on** B5c, B6c, B8a.
- **Write.** `CORE/services/github-setup.service.ts` + spec, `CORE/services/electron-layout.service.ts` + spec, `CORE/services/index.ts`, `libs/frontend/core/src/index.ts`.
- **Contract.** Sections 5.1 and 8.3.
- **Checks.** JEST, TSC for `libs/frontend/core`.
- **Accept.**
  - Reorder getState and waiting push at equal revision both ways. Reject stale attempt, delayed code after departure, stale full state and redelivery after reload.
  - Remote Electron client, worker and CLI: `available` is false.
  - **First folder:** with no folder open, a pick that the user left activates nothing.
  - Departure at each await, a dialog that ends late, a debounced switch, a duplicate path, an invalid index, `success: false`, and an RPC timeout with a later read of the real state. Timeout is unsettled until terminal or fenced. Exercise both races and A→B→A.

### B9. Guide split and Install action

- **Blocker** none. **Depends on** B8a.
- **Write.** `SET/providers/cli-setup/cli-setup-guide.component.ts` + spec, new `cli-setup-action.component.ts` + spec in the same folder, `libs/frontend/chat/src/settings-embed.ts`.
- **Contract.** Section 8.4. **Required Skills:** `ui-ux-designer`, `angular-frontend-patterns`.
- **Specs.** The two specs, and unchanged `provider-setup-wizard.component.spec.ts`. **Checks.** JEST, NGC for `libs/frontend/chat`.
- **Accept.** `full` mode is as today. `manual` mode has no Install. Unique IDs with two hosts of the same provider. Cancel acts on its own run. Clipboard denial shows its text. Hidden for a remote client. Guide and action consume only CliSetupService.available. Missing cliSetup hides Install even on Electron.

### B10. Lanes Install

- **Blocker** none. **Depends on** B9.
- **Write.** `SET/ptah-ai/cli-orchestration-matrix.component.ts` + `.spec.ts`, `lanes-add-more-strip.component.ts` + spec, `cli-matrix-rows.ts` + spec.
- **Contract.** Lanes Install map. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/chat`. Also unchanged `cli-orchestration-matrix.writes.spec.ts`.
- **Accept.** Each row of the map, by version, key, winget and host. A shared double of `CliSetupService` shows one run in two places. B13 proves the real Connect page. After success the row is a lane, and Test gets focus. Order, undo, permissions and instances stay (I68-83, I108-139). An old partial read and a failed read are not an empty list. Reuse the B8a check for remote Electron and absent cliSetup.

### B11. Settings handoff

- **Blocker** PR 1974 (`providers-settings.component.*`). **Depends on** B8a.
- **Write.** `SET/settings.component.{ts,html,spec.ts}`, `SET/providers/providers-settings.component.ts` + spec.
- **Contract.** Section 8.1, completion signal. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/chat`.
- **Accept.** The drawer opens one time, also before the data arrives and after a disconnected restore. No Claude connection: Retry and Back to setup. Focus goes back to the control that opened Settings. Standalone Settings has no return control. A return does not open the drawer again.

### B12a. Onboarding base

- **Blocker** none. **Depends on** B8a.
- **Write.** `ONB/first-run/{onboarding-flag.service,onboarding-first-run.guard}.ts` + specs, `onboarding-first-run.tracker.spec.ts`, new `onboarding-progress.derive.ts` + spec. `ONB/ready/`: new `ready-steps.ts` + spec, `setup-strip.component.ts` + spec, `setup-progress.store.ts` + spec, `ready-step-frame.component.ts` + spec; change `connection-readiness-banner.component.ts` + spec. `ONB/shell/onboarding-shell.component.ts` + spec.
- **Contract.** Section 7, and `goToStep` of section 8.2. The old flag methods and the old strip stay for the present pages until B16. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/onboarding`.
- **Accept.** All rows of section 7, with both step orders. **Downgrade:** the copied old reader and writer keep `shownAt`, `dismissedAt`, `completedAt` and the legacy fields. No redirect to Project. One "Next", or none if no later step is open. `goToStep` records nothing after a failed or cancelled navigation, and shows Retry. Banner suppression and recovery. Compact form at 720 px.

### B12b. Project logic and leave gate

- **Blocker** PR 1974 and PR 1985. **Depends on** B8b, B12a.
- **Write.** `ONB/project/{project-step.store,leave-operation.guard,leave-operation-dialog.component}.ts` + specs, `ONB/shell/onboarding-workspace.store.ts` + spec.
- **Contract.** Sections 5, 8.2, 8.3. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/onboarding`. Test routes are local to the specs.
- **Accept.**
  - **Exits:** strip, breadcrumb, Back, Skip, Back to chat, Settings link and host surface change, each with Stay, Keep running and Cancel. Dialog open when the work ends. Stop failure. Hold each exit past RPC timeout until committed or invalidated. Exercise stale generation after switching back.
  - A and B: the question of A stays after B starts. Failed Open again keeps the record. Open it also starts the access check. Continue is hidden during the check and while the question is open. Skip does not answer it.
  - One submit path. `target-changed` needs a new press. A login change clears lists. Visibility goes back to private in a new draft. Skip and preview send no write. Invalidate stale owner preview on any generation change. Retry token consumed once on explicit Create only.
  - Workspace change rebinds scan, runs and wizard, and live work of the old folder stays. Failed open keeps the exact path. "Analyze another project" acts only after a different confirmed path.

### B13. Connect page

- **Blocker** none. **Depends on** B9, B12a.
- **Write.** `ONB/ready/{connection-choice.component,provider-panel.component,ready-connection-step.page}.ts` + specs, `ONB/ready/connection-options.ts`. Delete `ONB/ready/install-guide-modal.component.ts`.
- **Contract.** Sections 8.3, 8.4. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/onboarding`. Specs render the page without the router configuration.
- **Accept.** One press installs on the closed row. The real page and a second consumer show one run. One manual view for each provider. Radio change saves nothing. Partial save, scope, uncertain install, terminal session against verified session, reattach after a return, no credit after a failed Continue (I42-60). Clipboard denial.

### B14a. Project panels

- **Blocker** PR 1974 and PR 1985 (types). **Depends on** B5c, B9, B12a.
- **Write.** `ONB/project/`: `project-choice-row`, `github-setup-panel`, `clone-panel`, `create-panel`, `destination-field`, `operation-panel`, `git-access-panel`, each `.component.ts` + spec.
- **Contract.** Inputs and outputs only. No store, RPC or router. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/onboarding`.
- **Accept.** One spec row for each state of design section 5B. All readiness combinations, with Git independent of `gh`. Storage sentence before Sign in. Text sizes of H1. Unique names and IDs. Long paths. Radio keys. Text "copied, not open" with repository and path. `foreign-helper` shows the declined view without a command.

### B14b. Project page

- **Blocker** PR 1974 and PR 1985. **Depends on** B12b, B14a.
- **Write.** `ONB/project/ready-project-step.page.ts` + spec.
- **Contract.** Sections 5, 8. **Required Skills:** as B9.
- **Checks.** JEST, NGC for `libs/frontend/onboarding`.
- **Accept.** The first view starts no Git or GitHub check. `available` false shows only Open a folder. Search, Load more, paste after a list failure, private and organization counts. Departure cancels a waiting sign-in and removes the code. Focus after each state change, one `h1`, one announcement. The page has no route yet.

### B15. Additive CLI tools component, Home and link guard

- **Blocker** PR 1974 and PR 1985. **Depends on** B10, B11, B13, B14b.
- **Write.** New `ONB/ready/ready-cli-tools.component.ts` and `ONB/ready/ready-link.guard.ts` with specs. Extend `ONB/home/onboarding-home.component.ts` + spec with review capability gated by step order. No live settings page, route changes or deletions.
- **Contract.** §§7–8.1. Standalone CLI content tested with existing `READY_SETTINGS_PROVIDERS`, toast, deferred load with Reload and `(codexSettingsRequested)` handoff. Keep legacy page and embedded Providers destination live for all existing callers. **Required Skills** as B9.
- **Checks.** JEST, NGC for `libs/frontend/onboarding`.
- **Accept.** Test guard separately including same-route query changes and failed navigation. Run unchanged ready-settings-step page specs for pre-cutover Providers and Accounts links. Preserve Home Back to chat, Skip, legacy Skipped and question Review when Project is enabled.

### B16. Integration and visual proof

- **Blocker** PR 1974 and PR 1985. **Depends on** all. Runs alone.
- **Write.** `ONB/onboarding.routes.ts` + spec, `ONB/ready/ready-steps.ts` + spec, `ONB/shell/workspace-header.component.ts`, new `ONB/shell/workspace-header.component.spec.ts`, `apps/ptah-extension-webview/src/app/app.config.ts`, `CORE/routing/{onboarding-routes.ts,onboarding-routes.spec.ts,index.ts}` (remove `parseOnboardingReadyArea`), `E2E/{onboarding-ready.fixtures,onboarding-ready-capture,onboarding-ready-visual.e2e.spec}.ts`, new `E2E/onboarding-project-visual.e2e.spec.ts`, `apps/ptah-electron-e2e/src/specs/onboarding/onboarding.spec.ts`. Change `ONB/ready/ready-settings-step.page.ts` + spec to host the B15 component with existing page providers, toast and deferred behavior. Remove obsolete methods from `ONB/first-run/onboarding-flag.service.ts` + spec after migrating callers. Delete `ONB/ready/{ready-strip.component,ready-strip-state}.ts` and their specs.
- **Contract.** Route `project` with the leave guard, the link guard on `settings`, the step order with Project, and `GithubSetupService` in `MESSAGE_HANDLERS`, together with the settings page cutover and dependent deletions in one commit. Keep the PR 1985 routes. **Required Skills:** as B9.
- **Checks.** JEST and NGC for onboarding, JEST for `core`. Then the coordinator runs `npm run verify -- -t typecheck-templates -p ptah-extension-webview` and only the onboarding scenarios through `node scripts/verify.mjs --exec`.
- **Accept.**
  - Four steps in Electron with fakes. All exits of B12b in the real shell. Reload during a sign-in and during a clone. Re-run every §8.1 link on live routes, including same-route changes, explicit CLI precedence, one-shot Accounts and return. No embedded Providers. Check Codex handoff and deferred Retry. Distinguish same-window reload from macOS destruction. Verify timeout fences.
  - The relay check of B5c again on the merged code.
  - Both themes at 1280 and 480 wide. Standalone Settings and lanes.
  - **Measure** the items that design section 9 did not measure (D:378-408): disabled controls, option lists, dialog, tooltips, hover, focus, control edges and progress bars. Also measure size, sticky bar and long paths. An image alone is not a proof.
  - Keyboard path, focus return, reduced motion, reduced transparency. Verify C4 warning before any sign-in. Repeat §13.4 no-hook dry run and ref comparison under authorized acceptance. Require C8 independent final review.

---

## 12. Files that an open pull request also changes

[V] `implementation-plan-review-2.md` verified paginated lists against changedFiles at 417 files for 1974 (`75fdc1b540`) and 231 for 1985 (`15e9438376`). A 100-entry preview is insufficient. Waves 1–4 are a subset of those cleared write sets, with no new paths. B6c now includes the context manager and waits for both merges. B9 only reads the wizard spec touched by 1974. No live PR read or account use for this revision.

| File | PR 1974 | PR 1985 | Batch |
| --- | --- | --- | --- |
| `SH/rpc.types.ts` | yes | yes | B5c |
| `RA/policy/remote-capability-registry.ts`, `remote-rpc-gate.spec.ts` | yes | yes | B5c |
| `RA/policy/remote-capability-registry.spec.ts` | yes | - | B5c |
| `cli-agent-runtime/src/index.ts`, `CAR/di/tokens.ts` | yes | - | B5b |
| `EL/activation/bootstrap.ts`, `EL/di/phase-4-handlers.ts` | yes | - | B5b |
| `EL/di/rpc-surface.spec.ts`, `EL/rpc-host-profile.ts`, `EL/remote-access/remote-response-secrets.fixtures.ts` | yes | - | B5c |
| `RH/host-profile/{capabilities,host-profile,manifest,manifest.spec}.ts` | yes | - | B5c |
| `cli-engine/src/lib/rpc/{expected-absent,rpc-surface.spec}.ts`, `worker-host/docs/worker.md` | yes | - | B5c |
| `SET/providers/providers-settings.component.ts` + spec | yes | - | B11 |
| `ONB/onboarding.routes.ts` + spec, `ONB/shell/workspace-header.component.ts` | - | yes | B16 |
| `apps/ptah-extension-webview/src/app/app.config.ts` | - | yes | B16 |

Not changed by this task: `libs/shared/src/index.ts`, `nx.json`, `tsconfig.base.json`, `package.json`, `.github/workflows/**`, `styles.css`, `ONB/proposal/**`.

`rpc.types.ts` is already exported from the shared index, so it can export the new type file ([V] `libs/shared/src/index.ts`).

---

## 13. Test plan (topic 11)

### 13.1 Levels

| Level | Content |
| --- | --- |
| Host unit | Fake spawner with scripted output, fake request port, temporary folders, fake clock, three platforms by injection |
| Git | Real `git` with a local bare repository. Remote refs compared before and after |
| CI on three systems | `github-cli.real-git.spec.ts` (B5b) |
| Contract | Names, policy, hosts, strict params, synthetic secrets on RPC, push, log, replay and remote |
| Renderer unit | Stores, guards, flag table, focus keys, each state. Fake snapshots and pushes, local test routes |
| Harness | Fixtures answer `github:` calls and send pushes |
| Electron e2e | First run through four steps with fakes |

**Harness scenarios.** First run with all skips; open failure and Retry; `gh` missing, install, sign-in, code, expired; plain-text storage; clone with Keep running, return and Open it; cancel (nothing kept); failed stop or failed removal with a kept folder; create private; unconfirmed; namesake; Git question with Not now and Allow; lane install; deep links; reduced motion; reduced transparency.

**Images for the PR.** Connect missing, installing, ready. Project first view, sign-in code, clone form, create form, running, Git question, leave dialog. CLI tools default and none. Home with and without a folder. Settings with lanes. Before and after where a screen exists today.

### 13.2 Checks added from the review trace

| Area | Added check | Spec or run |
| --- | --- | --- |
| 1 Flow | Live and historical words, all exits, no credit after a failed Continue or Skip, Retry | B12a `setup-strip`, `setup-progress.store`; B12b `leave-operation.guard`; B16 |
| 1 Flow | Banner suppression and recovery; drafts discarded; installs reattached | B12a `connection-readiness-banner`; B12b `project-step.store`; B13 `ready-connection-step.page` |
| 2 Links and records | Query permutations, unknown path, explicit links, old aliases, reload, damaged storage | B8a `onboarding-routes`; B12a derive table; B15 `ready-link.guard`; B16 routes |
| 3 Folder | Picker cancel, invalid index, first folder, timeout before readiness, acknowledged invalidation and A→B→A | B6c manager and handler, B8b layout, B12b leave guard and B16 |
| 3 Folder | New folder is local only; rebind scan, runs and wizard; live work stays; status Retry; reasons for disabled paths | B12b `onboarding-workspace.store`; B15 `onboarding-home`; B16 `workspace-header` |
| 4 Setup of `gh` | Early spike, readiness combinations, browser failure, old account, storage warning, sign-out | B3 specs and spike; B14a `github-setup-panel` |
| 4 Setup of `gh` | A new lane finds the private `gh` on `PATH` | B5b composition spec; manual acceptance 1 |
| 5 Clone | Search, Load more, private and organization counts, paste after a list failure | B3 `github-api`; B14b page |
| 5 Clone | Empty checkout, cancel after the copy, fork, folder collision, offline, login and disk errors | B4 `clone-workspace`, `repository-operation-runner`; B16 |
| 5 Clone | Private staging, reserve and rename or retention, full stop, equal rewrite and generic helper | B2a, B3, B4, B5a and B5b |
| 6 Create | Public then private again; no write on preview or Skip; lost owner; organization failure | B12b store; B4 runner; B14a `create-panel` |
| 6 Create | Remote kept after a local failure; clone-only and open-only retry | B4 runner; B12b store; B16 |
| 6 Create | Owner and actor evidence, stale generations, contradictory ID/visibility, cross-account block, late success after explicit retry | B1 contracts, B3, B4, B5a, B12b |
| 7 Connect | I42-60, partial save, uncertain install, wrong-run cancel, reattach, clipboard denial | B9, B13 specs; B16 images |
| 8 CLI tools | I68-83 and I108-139, SDK, key, version, winget, unsupported host, old partial reads, deferred Reload and Skip | B10 matrix specs; B15 page; B16 |
| 9 Security | Hostile window and source, malformed input, command and environment snapshots, secrets on each transport | B2a, B3, B4, B5a, B5c, B6b, B7 |
| 10 Access | Keyboard path, radio keys, modal focus and Escape, one `h1`, one live text, no focus theft, unique IDs, long paths, missing icons, compact and sticky controls, motion, transparency, contrast | B9-B15 component specs; B16 measurements |

### 13.3 Release requirements

| # | Batch and proof |
| --- | --- |
| C1 | "none" batches use only new files or files outside both PR lists (section 12) |
| C2 | B1 file without an export; B5c export, names and count |
| C3 | B2b specs and artifact record |
| C4 | B14a sentence before Sign in; B3 storage; secret specs of B5a, B5c, B7 |
| C5 | B2a process rules, B3 owner and access checks, B4 staging specs, B5b OS proof |
| C6 | B5c: the spec over all `github:` names |
| C7 | B12b, B14b, B16: skips and Open a folder without `gh`, Git, sign-in and network |
| C8 | Before the PR is ready: one security review of the complete final diff by a vendor other than the author |
| C9 | `unproven-items.md`; B5b CI spec; fallback text with the official install instructions |

### 13.4 Manual acceptance (R5)

**Owner: the coordinator, before the release.** Each run needs a person and a test account. Record system, version, `gh` version, result and date in the task folder. A system without a record stays in `unproven-items.md`, and Ptah shows the official install instructions there.

1. Install the private `gh`. Check signature, quarantine attribute, version and system `tar`. Start a new lane and find `gh`.
2. Update it while a lane uses it.
3. Sign in, cancel, deny, and let one code expire. Check where the sign-in is stored.
4. On Linux, do step 3 with GNOME Keyring, with KWallet and without a keyring.
5. Clone a private repository. Compare config before consent. After Allow, verify fetch and run only `git push --dry-run --no-verify origin HEAD:refs/heads/ptah-access-check-<random>` for a writable nonempty repository. Compare all remote refs before and after. No update or hook. Empty and read-only are valid outcomes.
6. Quit during a clone. Check private path retention and explicit picker recovery, no sweep or overwrite. Attempt publication against racing targets on each system.

---

## 14. Risks (topic 12)

| Risk | Mitigation |
| --- | --- |
| `gh` changes its sign-in text | The private version is pinned. Unknown text gives the terminal path. Fixtures hold 2.63.0 and 2.108.0 text |
| The pinned `gh` gets a security defect | A Ptah release updates the pin and, if necessary, the minimum version |
| The Git helper points to a private copy that a user deleted | The path is stable. "Check again" shows the setup question |
| Publication refused | Show exact path, keep remote and allow explicit Open. No second attempt and no overwrite |
| Git cleanup can remove injected files | Private random 0700 staging only. Never expose final to Git cleanup. Same-user tampering remains a risk. Retain on a changed identity. Ptah does not compare the content of an incomplete stage |
| Reaper resolves while descendants survive | Keep stop-failed, block and folder until full confirmation |
| User rewrites or helper resets | Offline validation under matching configuration, manual fallback for foreign chains, preserve config. Concurrent config edits remain possible |
| A proxy works for the download but not for `gh` | Network text and the manual path |
| Windows blocks the replacement | 2 s retry, old file stays |
| Account drift and uncertain creation | Owner ID, generation, response checks (personal) or an actor read after the response (organization). No attribution on disagreement. Block across accounts, no replay, explicit recheck and candidate review |
| Folder switch after departure | Synchronous manager commit with generation and operation ID. Leave waits for terminal result or invalidation acknowledgment even across reconnect |
| Host commit order changes other callers of `workspace:switch` | Same results without the new fields, checked by the present spec without edits to its cases |
| PR 1974 or PR 1985 moves code or changes files | Small additive edits. Read the lists again before each blocked wave |
| B5c is wide | It is registration only. All logic is in B2a-B5a before it |

---

## 15. Items for the coordinator and the user

No user decision blocks waves 1–4 once the review gate clears. The §4.7 open proofs are in `unproven-items.md` and do not block these waves.

1. **C4.** Keep §4.4 advance storage notice from revision 1. The approved design details the after-login warning. Do not silently substitute that later warning for advance disclosure. Coordinate any necessary visible change under the frozen design rule.
2. **Test account (A11).** The spike needs an account that the user authorizes.
3. **Information for the user.** Ptah turns off `gh` telemetry for its own `gh` processes. Ptah does not replace another Git credential helper.

---

## 16. Handoff

- **First wave after review clears:** B1, B6a, B6b, B7, B8a in parallel. Follow §11 for subsequent waves.
- **Complexity.** High: B2a, B2b, B3, B4, B6c, B8b, B12b. Medium: B5a, B5b, B5c, B9, B10, B13, B14a, B14b, B15, B16. Low: B1, B6a, B6b, B7, B8a, B11, B12a.
- **Files with two edits.** `onboarding-routes.ts` and `routing/index.ts` (B8a, B16), `onboarding-flag.service.ts` (B12a, B16), `ready-steps.ts` (B12a, B16). The batches are never parallel.
- **Security review.** B2b, B3, B4 and B5c after each batch. The complete diff at the end (C8).
- **Unproven.** The `[A]` items of this file and `unproven-items.md`. None of them has a claim in the product text.
- **Full gate.** Pull-request CI, after the coordinator pushes.
