# Ptah Electron onboarding revamp

## Context

The user wants to start with a project sooner, clone or create on GitHub, stop seeing Providers twice and have Ptah run supported installers. The request of record is in [context.md](context.md#user-request). [D1–D7](decisions.md) govern scope. The [parity inventory](parity-inventory.md) is part of acceptance. Short source names follow the inventory’s path key. The PR reader lives in `libs/backend/vscode-core/src/services/git/`.

Today `onboarding.routes.ts:40–60` goes from connection to shared settings to Home. `ready/ready-settings-step.page.ts:59–62,165–205,293` opens Providers first. `home/onboarding-home.component.ts:113–137` handles a missing folder. `ready/provider-panel.component.ts:243–258,349–354` separates the visible help button from assisted installation. The host already runs catalog installs. `github-pr-status.reader.ts:634–652` invokes gh for PR status, with no project setup API there.

## Classification

**FEATURE, estimate L**, from `task.md:4–10`. D1 selects Full depth because navigation, stored state, shared settings and new local process operations change together. Priority is unassigned. The carrier supplies no priority or applicable priority scale.

## Scope

- Include local Electron Get ready, Home integration, backward navigation and restoration, provider and lane setup, GitHub CLI readiness, authentication, repository selection, clone, creation and workspace activation. Preserve shared Settings and existing host behavior. New Settings work includes direct entry to Claude Accounts, a setup-only “Back to setup” control and Install in the shared lane matrix.
- Exclude redesign of standalone Settings, project analysis, proposal, team builder and new-project flows. Creating a GitHub repository does not start a proposal, upload existing files, push an initial commit or change remotes on an existing workspace. No repository deletion or general Git client. No automatic Git installation or new unsupported lane installers.
- Target GitHub.com for this release. Enterprise host trust, arbitrary Git remotes and remote execution need independent authorization and validation. No administrator escalation. Keep route/header changes small around PR #1985 and leave `lib/proposal/**` untouched (context.md:38–44).
- This phase specifies observable outcomes. Architecture owns process transport, storage schema, version support, package verification and final route integration. No product change or runtime verification in this phase.

## Requirements

Each numbered area names the actor and expected outcome. N, I and F identify normal, invalid or interrupted, and dependency-failure checks.

### 1. Navigation and progress

**N1** On an eligible local Electron launch, show Connect → Project → CLI tools → Choose a path in that order. Use `/onboarding/ready`, proposed `/onboarding/ready/project`, existing `/onboarding/ready/settings` and Home `/onboarding` respectively. Mark exactly the current step. Preserve direct review links for other setup steps and a non-link Home item. Connect displays the saved connection’s live status. Project shows the current workspace or no folder. CLI completion means reviewed, never proof of installation.

**N2** Continue advances one step after confirmed connection readiness, settled project selection or CLI review respectively. Each step always offers one Skip control, including when ready. On Connect it replaces Continue anyway. Skip advances without recording success. Back from Home, CLI tools and Project visits the preceding step. Connect has no preceding step and retains the Home breadcrumb. Home’s path actions enter the chosen flow. Home’s Skip to chat dismisses setup. Setup reopens Home and Review reopens Connect. A visit, Back or a strip link alone records no completion.

**I1** Discard unconfirmed setup choices silently on departure. Only during a running clone or create, offer cancellation on departure and keep navigation possible after detaching safely. Never switch workspace on a late result after departure. Keep already committed effects visible on return. Provider installs can be revisited in progress.

**F1** If routing fails, retain the current page, show retry and do not credit the failed transition. If readiness is unavailable, show unknown and allow Skip. On CLI tools, Home and Project after a choice show the existing chosen-provider warning and return link when actionable. Suppress it during checks or with no chosen provider. Clear it on recovery.

### 2. First run, compatibility and restored links

**N1** Preserve `ptah.onboarding.v1` semantics (`first-run/onboarding-flag.service.ts:17–31,104–136,191–207`, `onboarding-first-run.guard.ts:22–36`). Store new fields inside `ready` because the top-level schema is strict. Distinguish new records by explicit per-step progress fields under `ready`, never by `connectionAt` alone. For a boot subject to the guard, apply the following in order. Repeat the migration and reload to prove idempotence.

| Input | Observable outcome |
| --- | --- |
| Non-Electron, already shown, dismissed or completed | Keep the normal landing or restored destination. Never force Project or reset timestamps. |
| Eligible with new per-step progress, even alongside legacy timestamps | Resume the first step without a completion or skip, or Home if all three are settled. Preserve migrated legacy landing decisions on reload. |
| Eligible legacy record with ready.claudeAt, connectionAt or skippedAt | Keep the old Home landing. Project remains reviewable. Never infer a folder or an individual skipped step from the global skip. |
| Eligible legacy record with only settingsAt | Preserve the old Connect landing and CLI review history. |
| Eligible without progress | Start Connect. |

Commit `shownAt` only when the tracked redirect lands (`onboarding-first-run.tracker.ts:76–113`).

**N2** Keep old connection and settings evidence. For legacy CLI status, settingsAt at least as recent as skippedAt means Done, otherwise a skip shows Skipped on Home as today (`ready/ready-strip-state.ts:11–19`). Record new skips and completions independently by step. Later Continue supersedes that step’s skip. Never let skipping Project change CLI review. Never derive live readiness from history. Preserve unrelated fields on updates.

**N3** Explicit links and restored valid routes reach their intended destination without replaying side effects or inserting prerequisites. Bare old settings and `area=cli` open lanes. Hold restored Settings requests until connected and loaded. `area=providers` reaches full Settings → Providers. `open=claude-accounts` alone or with Providers reaches Claude subscription → Accounts once via the new direct entry. Preserve explicit CLI precedence for conflicting `area=cli` and Accounts as today. Only Settings opened by setup shows “Back to setup”. It restores the invoking step without reopening a consumed drawer. Keep the app-state entry, Home review, banners and strip links usable. See core `onboarding-routes.ts:44–81` and the caller map in the inventory.

**I1** Ignore unknown query values, default an unspecified area to CLI unless a valid Accounts request applies, and route unknown onboarding paths safely to Home. A malformed nested ready record cannot erase valid top-level suppression. Cancelled or unrelated navigations do not mark shown.

**F1** With unreadable or unavailable storage, avoid an unexpected first-run takeover, allow manual setup and keep session progress where possible. A failed write cannot trap the user. If Settings, the account or its host capability is unavailable, show a recoverable destination with retry or a route back. Never silently show a blank tab or substitute another connection.

### 3. Local Project and later folder changes

**N1** The first Project view shows only the current folder or no-folder state, Open folder, Clone from GitHub, Create repository and step navigation. Only after Clone or Create is chosen, check and show gh and Git status. Show one stage at a time with one primary action, including installation and sign-in. Local open works without a provider, gh, Git or network. A resolved active folder enables Continue without a picker and can be replaced.

**N2** After any successful open, clone or create, open and activate that folder through the existing workspace lifecycle, wait for resolution, show its identity and allow Continue. Reuse an already registered path. Never register the destination parent merely to pick it. Returning from CLI tools or Home reflects the actual active folder.

**N3** Home retains the missing-folder prompt, open-folder switcher, Open folder, New folder, Project review and Analyze another project. New folder is local only. Analyze another project enters analysis only after a different successful selection. Rebind scan, runs and wizard context, preserve live work and clear stale idle state (`shell/onboarding-workspace.store.ts:57–88,105–149`). With no folder disable dependent paths with a reason. Keep chat and review available.

**I1** Picker cancellation, duplicate actions, invalid index, superseded switch or a stale result cannot launch analysis, duplicate a folder or mark Project done. Do not read old results as belonging to the new path.

**F1** Require an explicit activation result. `ElectronLayoutService.addFolderByPath` currently only logs failures. On permission, registration or switch failure, show the actual active folder, retain or recover the prior selection where possible and offer Retry or Choose another. If local checkout succeeded, retry opening that checkout without cloning or creating again. A status read failure leaves usable paths and a separate Retry.

### 4. GitHub and Git readiness

**N1** On a GitHub action, check Git independently from gh and report the active GitHub.com identity only when verified. Re-check after setup and on explicit request. Exercise each outcome with host fixtures.

| Host result | User-visible next action |
| --- | --- |
| gh absent | Install in user scope with progress, Cancel, Retry and manual instructions. Verify the installed executable before offering sign-in. |
| gh too old for the required features | Explain incompatibility, offer a compatible user-local update or manual upgrade and recheck. Preserve the existing installation. |
| Compatible and signed out | Sign in from Ptah, complete GitHub’s browser/device approval, return to Ptah and recheck. Keep manual terminal login and Re-check available. |
| Signed in | Show verified account and enable repository operations once Git is available. Reuse that login. |
| Check failed, timed out or inconclusive | Distinguish from missing and signed out. Explain the failed check and retry without changing credentials. |
| Git absent or unsupported | Explain the separate Git dependency, link to [Git downloads](https://git-scm.com/downloads) and offer Re-check. Block clone and remote creation until local prerequisites pass. |

**N2** Setup and the PR status reader use one gh resolver. Ptah agents and lanes can also find the installed gh. After clone or create, verify HTTPS fetch and push access for a private GitHub.com repository in the opened project. A successful clone alone proves neither. Ask before changing any Git credential configuration. Preserve existing helpers. If consent is declined, leave configuration unchanged and offer manual setup and Re-check.

**N3** After sign-in, report where gh stored credentials. Detect and warn about plaintext fallback and offer sign-out. Report unknown storage as unverified. During implementation acceptance, check secure storage, fallback handling, prompts and cancellation on Windows, macOS and Linux. Record untested platforms.

**I1** Refused, expired or cancelled login never counts as success. End pending UI, allow retry and ignore obsolete completions. If identity changes, invalidate previous lists, owner selection and creation confirmation. Never request a pasted token or silently select another account.

**F1** When download, integrity, platform policy, browser launch, credential storage or network fails, show the affected stage and safe recovery. Never run unverified downloads. Keep manual setup, local open and Skip usable. Verify by running the checks again, independent of process exit.

#### Research and architecture options

[Official releases](https://github.com/cli/cli/releases) and [GitHub CLI’s archive definitions](https://github.com/cli/cli/blob/trunk/.goreleaser.yml#L59-L80) provide standalone assets. The paths below are proposed user-writable destinations. Select the matching CPU and OS, validate provenance and integrity before use, extract safely and resolve the executable directly. No global PATH change is needed.

| OS | Administrator-free assisted option | Manual alternative |
| --- | --- | --- |
| Windows | Extract the Windows ZIP and place gh.exe under the user’s LocalAppData Ptah tools folder | Unzip under the user profile and expose its binary on the user PATH. |
| macOS | Extract the macOS ZIP into the user’s Application Support area, respecting platform security checks | Install the binary in a user bin directory or use an existing user-writable Homebrew installation. |
| Linux | Extract the Linux tar.gz under the user’s local data directory | Install gh into ~/.local/bin on the user PATH. See [Linux installation options](https://github.com/cli/cli/blob/trunk/docs/install_linux.md). |

Recommend verified per-user archives for Install and existing compatible gh first. Package managers vary in availability, ownership and elevation needs. A bundled binary would avoid first download but adds distribution and update responsibilities. Architecture decides acquisition, trusted version policy, integrity checks, rollback and shared discovery. A Ptah-private binary may be unavailable in a terminal, so manual instructions must identify the usable executable.

[gh auth login](https://cli.github.com/manual/gh_auth_login) documents browser flow with `--web` and optional `--clipboard` for the one-time code. Candidate invocation is `gh auth login --hostname github.com --web --git-protocol https`. This selects GitHub.com and HTTPS, which affects host Git protocol preferences. Explain that effect before consent. Do not assume a noninteractive process can answer prompts. Prefer an in-app card like Codex for the one-time code and verification URL. Copy only on explicit request. Keep terminal login as a fallback. Never request token output. Verify the active identity with [gh auth status](https://cli.github.com/manual/gh_auth_status) using `--hostname github.com --active` or equivalent supported checks. Do not interpret a generic nonzero exit as signed out.

### 5. Clone from GitHub

**N1** A signed-in user can browse accessible repositories including permitted private and organization entries, distinguish owners, search or load further results, or paste `owner/name` or a canonical `https://github.com/owner/name` URL with optional `.git` suffix. Show loading, empty, no match and retry states. Preserve paste when listing fails. Resolve the intended repository before checkout. See [authenticated user repositories](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user) and [gh repo clone](https://cli.github.com/manual/gh_repo_clone).

**N2** Choose a local parent with the native picker, preview the final child path and repository, and start only on Clone. Show stages for resolving, cloning and opening with Cancel during work. A valid empty repository can still become the workspace. Use area 3 for activation.

**I1** Reject invalid sources and unsafe destinations per area 9 before work. If any target already exists, even if empty or created during the operation, leave it untouched. Offer another destination or explicit local Open. Never merge or overwrite.

**I2** On cancel, stop the owned work and confirm termination. Remove only an incomplete directory proven exclusively created and still owned by this operation. Preserve existing, changed, ambiguous or completed contents. Report any retained partial path for manual cleanup. Do not activate a cancelled checkout. Never report cancellation while the process may still be writing.

**F1** Distinguish offline, unavailable or inaccessible repository, expired auth, disk failure and failure to stop. Do not infer private repository existence from ambiguous responses. Offer stage-appropriate reconnect, sign-in, retry or reselection. Apply the same partial cleanup policy on failure. Preserve the prior workspace.

### 6. Create a repository

**N1** Default to the signed-in account. Keep authorized organization selection and optional description secondary. Enter a name, choose a destination and review owner/name, visibility and local target. Start each new draft private. Only an explicit public selection permits public creation. Confirm using a clearly labeled Create action after validating Git, identity, destination and permissions. No remote write on entry, preview or Skip.

**N2** Show creation, clone and opening as distinct stages. After [remote creation](https://cli.github.com/manual/gh_repo_create), identify the created repository and follow areas 5 and 3. Repeated activation during a pending request produces at most one creation. Open the empty repository and explain on completion that features such as Git worktrees need a first commit.

**I1** A taken name, invalid input, stale owner, forbidden visibility or existing target gives an actionable field error. Keep the rest of the draft. Never clone an existing namesake as if just created, silently rename, change owner or downgrade privacy. Cancel before dispatch produces no remote change.

**F1** If organization loading fails, keep a verified personal option and retry. If creation is denied, show access guidance. On an ambiguous timeout, tell the user creation may have happened and reconcile with GitHub before any new attempt. Never replay automatically. If the remote exists and clone fails or is cancelled, retain its safe link and identity, explain the local outcome and offer Clone again, another destination or leave. If only opening failed, offer Open again. **Never automatically delete a remote repository.** On return after interruption, allow recovery through the repository picker or paste without a second create.

### 7. Connect and one-click provider setup

**N1** Present the saved main connection, choice and confirmation separately from installation. Preserve the five catalog options, independent checks, expanded facts, named Claude account access, bundled Codex handling, provider session verification and scoped save warnings. Changing a radio, opening help or installing never changes the main connection. Confirm reports saved, partial, blocked, unconfirmed and refresh outcomes distinctly.

**N2** For a missing supported provider, one press of Install on the collapsed card starts the existing host operation without expanding, copying or finding a second button. Show progress there, cancellation and final status, including on revisit. After verified detection offer Sign in as the single next primary action if needed. Use existing Codex in-app sign-in and terminal alternatives, and supported terminal launches for other catalog providers. Recheck after sign-in. A terminal opening alone is never proof. If already ready, show readiness and enable Continue for the saved choice.

**N3** A secondary disclosure retains platform and shell guidance, copyable install and login commands where available, official documentation, account prerequisites, troubleshooting, PATH/restart advice, the bounded, filtered catalog installer log with expandable lines and Re-check. Clipboard denial leaves selectable text. Preserve the same information when no assisted action is supported.

**I1** No Install for present, bundled-ready or uncertain states. Reject duplicate starts and cross-provider cancellation. Cancelling an install must leave a truthful final detection state and a safe retry. Never uninstall automatically. Distinguish stale, unverified and unreadable sign-in from missing software.

**F1** If installer unavailable, launch refused, timeout, nonzero exit, failed stop, late result or detection incomplete, display the specific safe outcome and appropriate Retry, Re-check or manual help. Block duplicate installs while the old process may run. A failed save or sign-in keeps recovery available without changing the reported saved identity. Other cards and Skip remain usable.

Evidence includes `cli-setup-rpc.handlers.ts:53–56,73–90,129–135`, `cli-install-runner.ts:188–212,515–560` and `cli-setup-guide.component.ts:68–151,314–370`.

### 8. CLI tools without the duplicate Providers page

**N1** Opening CLI tools directly or from Project shows the lane matrix immediately as its only settings area. Do not mount the Providers page, a Providers tab or a hidden copy. Keep lane controls and Settings feedback in the inventory. Credentials and advanced configuration links must reach a functioning destination and allow return. Verify standalone Settings independently.

**N2** In Electron, the shared matrix offers Install in both CLI tools and Settings. Hosts without `cliSetup` retain the manual guide only. For a missing executable with a supported catalog mapping, expose the same one-action install lifecycle as Connect, share pending state and re-detect before moving it into installed rows. Keep guides secondary. An SDK, key requirement or user-configured instance must lead to its actual prerequisite. CLI Continue records review even if no lanes are installed.

**I1** A mismatched identity, unknown CLI, unsupported OS, missing dependency or guide-only row cannot trigger a guessed installer. A bundled runtime never proves a separate CLI exists. No installer is promised solely from a vendor URL.

**F1** With partial or failed lane reads preserve readable rows, flag stale data and retry missing reads. Never show an empty inventory from a failed read. Keep failed detection help open. Preserve focus, failure feedback, save guards and undo where supported. On chunk failure provide reload and a way past the step.

#### Lane coverage and official sources

Basis is `libs/shared/src/lib/types/agent-process.types.ts:98–116`, `ptah-ai/cli-matrix-rows.ts:236–298`, `cli-orchestration-matrix.component.ts:57–109` and `libs/shared/src/lib/providers/cli-setup-catalog.ts:118–446,465–469`. Yes means an existing host mapping for Windows, macOS and Linux subject to platform checks. The current matrix itself only offers guidance. Vendor links document available methods, not a guarantee of Ptah runtime compatibility.

| Lane | One-click catalog support today | Required behavior and remaining gap |
| --- | --- | --- |
| Codex | Yes, openai-codex | [OpenAI](https://github.com/openai/codex#installation). Respect usable bundled detection, sign in when required. |
| Codex (API) | Shared openai-codex executable only | [Same CLI](https://github.com/openai/codex). No separate catalog entry. Check the matrix’s supported version and route to Settings → Providers → Codex (API) for key setup. OAuth cannot satisfy this lane. |
| Copilot | Yes, copilot-cli | [GitHub](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). Windows requires winget for this mapping. Copilot auth is distinct from Project gh. |
| Antigravity | Yes, antigravity-cli | [Google](https://antigravity.google/docs/getting-started/?tab=cli). Detect agy and verify the relevant session. |
| Kimi | Yes, kimi-cli | [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started). Recheck after terminal sign-in. |
| Claude | [Claude Code](https://code.claude.com/docs/en/setup) has a Connect installer, SDK lane needs no separate install | Show SDK availability and Claude account recovery. Do not map SDK failure directly to CLI installation. |
| Cursor | No, bundled SDK | Provide the existing API key recovery and re-detect. No executable installer needed. |
| OpenCode | No | [Official instructions](https://opencode.ai/docs/) list @opencode/cli for v2 while the matrix suggests opencode-ai. Verify adapter compatibility before changing guidance. Use official help pending verification. |
| Pi | No | [Pi quickstart](https://docs.pi.dev/latest/quickstart) documents the installer and @earendil-works/pi-coding-agent with script restrictions. Retain manual help and re-detect. |
| Grok | No | [Grok terminal UI](https://docs.grok.com/build/overview) documents a unified installer. Verify executable, authentication and OS support before automation. Retain manual guidance and re-detect. |
| Ptah CLI instances | No system catalog mapping | Keep user-defined compatible providers, credentials, tiers and tests. Session lane names such as Llama Code and Unsloth Intern are absent from SYSTEM_CLI_TYPES. Do not infer independent product installers. |

For each of OpenCode, Pi and Grok, automation still needs an approved platform-specific catalog entry, safe unattended user-scope execution, executable discovery after install, sign-in handling and cancellation, failure and detection coverage. Until then use manual help only.

### 9. Host authorization, validation and confidentiality

**N1** Only the local Electron client may start, observe or cancel new host work. Require host authorization and operation ownership for each method and progress delivery. Bind actions to validated structured arguments, a trusted executable, fixed operation and controlled environment. Renderer input never becomes a shell string, executable, installer URL, option list or script. Preserve spaces and punctuation in valid descriptions and paths as data.

**I1** Reject malformed requests before process or filesystem effects. Validate on the host even if UI validation passes. Use a GitHub login or authorized organization and a single valid repository segment containing letters, digits, dot, hyphen or underscore. Reject blank, dot segments, leading option forms, control characters, extra separators and ambiguous normalization. Require exact HTTPS github.com repository URLs or the shorthand in area 5. Reject credentials, other hosts, custom ports, unexpected paths, queries, fragments, traversal and encoded separators. Display the normalized target before submission.

**I2** Require an explicitly chosen, writable local directory. Recheck canonical containment and nonexistence of the child at use time. Reject path escapes, reserved filesystem names, unsafe links or junction substitutions, collisions and arbitrary renderer-supplied paths. A valid name on GitHub may still be invalid locally. Allow destination reselection. Reject forged calls from remote clients, unsupported hosts and other operation owners even with a valid-looking request. Cover HOST_ONLY and cli-engine expected absence (context.md:38–41).

**F1** Fail closed on authorization, validation, executable trust or integrity failures. Keep credentials, including access and refresh tokens, out of renderer state, progress, URLs, arguments, logs, analytics, crash reports and onboarding storage. Only the active sign-in attempt may hold its one-time user code and verification URL in transient renderer state. Clear both when it ends. Never log, persist or include them in analytics or crash reports.

For gh authentication and repository operations, expose only safe structured facts and vetted messages. Never forward raw output. Keep the bounded catalog installer log behind a disclosure and filter it before transport. Drop payloads on parsing or filtering failure. Check synthetic secrets in success, error, stderr, cancellation and installer fixtures.

### 10. Accessibility, focus and responsive presentation

**N1** Keyboard-only users can navigate every step, radio group, disclosure, picker, list, owner choice, visibility choice, dialog, cancel and retry action with visible focus. Use named controls, a single focusable page heading, ordered progress with current-step semantics, text status independent of color, and live announcements for meaningful changes. Dialogs contain focus and return it on close.

**N2** After navigation focus the heading. For user-initiated work follow this map when focus remains with the action or its removed control. Never steal focus from someone who has moved on.

| Completion | Focus and announcement |
| --- | --- |
| Probe, install or login | Announce the provider or GitHub result. Focus the next available action, Sign in, repository choice or Continue as applicable. |
| Repository or owner load | Keep search input focus or focus the requested list. Announce empty, results or failure. |
| Folder picker, create, clone, activation | Return to the invoker on dismissal. Announce each stage and the settled workspace. Focus Continue after activation. |
| Lane re-detect, provider save, account return | Focus the recovered row or region, confirmation or originating link. Announce the actual saved or detected state. |
| Cancellation, retry or failure | Announce outcome once. Focus restored action, invalid field or actionable error. Keep Retry focused if still present. |

**I1** Invalid fields have associated reasons. Escape dismisses transient UI without committing, losing a running operation silently or trapping focus. Repeated pending actions have no duplicate effect.

**F1** With failed reads, long paths, missing icons, unavailable clipboard or delayed updates, controls remain named, readable and operable. Review each step in light and dark at narrow and wide harness widths, including progress, error, manual disclosure and reduced transparency. No clipped actions, overlapping content or page-wide horizontal scrolling. Compact progress keeps accessible labels. Preserve existing contrast checks (`onboarding-ready-visual.e2e.spec.ts:240–304,451–459,508–575`).

## Non-functional requirements

Use existing Electron workspace isolation and shared Settings contracts. Verify no duplicate process, late cross-workspace update or credential exposure under retries, concurrent views, navigation and interruption. Reuse existing host timeout and detection policies unless architecture justifies a change. Check keyboard, focus, themes and contrast against area 10. No new latency, size or version thresholds are assumed.

## Stakeholders

First-time and returning Electron users need resumable setup. Organization administrators and repository owners need intentional visibility and creation. Keyboard and assistive technology users need reliable feedback. Settings, workspace, runtime and shared-host maintainers need compatible routes, scoped saves and bounded local privileges.

## Risks

| Risk | Owner | Action and evidence to require |
| --- | --- | --- |
| Old skips accidentally force setup or suppress review | Routing owner | Exercise the migration table, direct links, canceled navigation and reload. |
| A picker switches too early or cleanup destroys unrelated data | Workspace owner | Separate destination choice from activation. Simulate collision, path replacement, supersession and failed cleanup. |
| Lost response creates duplicate or public repositories | GitHub integration owner | Test explicit visibility, account drift, ambiguous success and clone-only recovery. |
| Authentication or process output leaks credentials | Host security owner | Verify trusted downloads, secure login, denial matrix and synthetic marker filtering before rollout. |
| Shared controls regress or a settings link becomes inert | Settings owner | Replay inventory cases in both contexts, including Accounts, Codex credentials and save feedback. |
| Parallel route edits and inaccessible layouts | Onboarding owner | Coordinate with PR #1985, isolate route changes and review narrow keyboard and theme captures. |

## Open questions

No unresolved user-intent or removal decisions. Architecture must settle the following implementation choices.

- **How should Electron acquire and trust gh?** Compare verified per-user archives with bundling or available package managers. Prefer archives for the documented OS coverage and reversible updates. Retain a known-good executable on failed validation.
- **How should Ptah broker browser approval?** Prefer a host-managed browser flow with an in-app device card and terminal fallback. Architecture selects the mechanism. Implementation verifies storage and cancellation per OS (area 4).

## Handoff

**Requirements ready for design review.** Document review should check D1–D7, legacy links and every disposition in the parity inventory before design. Design and prototype should cover the state and focus transitions, including remote-created/local-failed recovery, then return for document review. Architecture owns the open choices, capability checks, safe workspace handoff and compatibility mapping. Later implementation and QA should extend the named unit, visual and Electron scenarios. Use controlled doubles for network and mutation failures. No live repository creation is required to validate this plan.

### Evidence outside the requested read set

Additional reads were limited to task.md, root CLAUDE.md, skill availability listings, the shared system CLI type, and the following sources or focused spec excerpts needed to trace delegation. Under `libs/frontend/chat/src/lib/settings` these were `providers/{providers-settings,connection-detail-drawer,embedding-key,main-agent-reassign-popover,provider-setup-wizard,accounts/accounts-tab,connection-drawer/credentials-tab,connection-drawer/models-tiers-tab,connection-drawer/advanced-tab}.component`, `ptah-ai/cli-matrix-rows.ts`, `ptah-ai/{agent-orchestration-config,cli-provider-grid,lanes-max-concurrent}.component` and matrix and add-more specs. Also inspected `libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.ts`. The core routing barrel and target specs appeared in the requested caller search. External sources are linked where used. No product code was changed. No account commands, installers, builds or tests ran.
