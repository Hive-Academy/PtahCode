# Get ready onboarding: design specification

Task TASK_2026_2596_5000. Prototype: [prototype/index.html](prototype/index.html), notes: [prototype/README.md](prototype/README.md).
Revision 1. It applies design-spec-review.md (findings 1-14, notes 15-17) and the user's visual direction. `T n` means area n of task-description.md.
Binding inputs: context.md, decisions.md (D1-D7, R1-R7, N14-N16, G1-G8), task-description.md areas 1-10, parity-inventory.md.

## 1. Audience and goals

Developers who open the Ptah Electron app for the first time, or return to fix setup. The complaint: the flow repeats itself and is full of instructions.

Goals, in order:

1. Each screen has one purpose and at most one primary (filled gold) button.
2. Details (manual commands, logs, GitHub checks, lane settings) appear only when asked for or needed.
3. A project is open by step 2. Local open needs no provider, GitHub or network.
4. It reads as Ptah: same themes, scene, glass surfaces, pill buttons, shell.
5. User direction: "use icons and enhance the design a bit to adapt to our glass UI with smaller text and white spaces and icons where possible." The flow and step order are approved.

## 2. Evidence

| Fact | Source |
| --- | --- |
| Step 2 embeds the whole Providers page and defaults to it | `ready/ready-settings-step.page.ts:59-62,293` |
| The visible card button is "How to install", which sends the user elsewhere to install | `ready/provider-panel.component.ts:243-258`, `install-guide-modal.component.ts:41-46` |
| Install, cancel, state and sign-in calls already exist | context.md (TASK_2026_2421) |
| Folder is chosen only on Home | `home/onboarding-home.component.ts:113-137` |
| Connect intro is a four-sentence paragraph; a second paragraph explains Continue anyway | `ready/ready-connection-step.page.ts` template |
| Default themes are `ptah-glass` and `ptah-glass-light`, gold primary, pill buttons, 1.5rem boxes | `apps/ptah-extension-webview/tailwind.config.js:316-421,422` |

## 3. Layout

One shell, four steps. Order (D2): Connect, Project, CLI tools, Choose a path.

```
bar      Home / Get ready            [running work] [folder] [Back to chat]
pane     strip: 4 steps, each with an icon, a label and a state
         icon + h1 + one short line                     [icon action]
         banner (chosen connection needs attention)
         content
         sticky action bar: Back ... reason | Skip | Continue
```

- One centered pane: `min(50rem, 100vw - 1rem)`; Home `56rem` (proposed). Pane padding 16px, 12px at 720px and below. Gaps 8px inside groups, 12px between groups.
- Connect is one column of rows (G5). It replaces the current grid of at most three columns (`connection-choice.component.ts:59-76`, `connection-options.ts:241-245`), so that codes, errors and progress stay on their own row.
- The action bar is sticky at the bottom of the viewport on every step, so Continue and Skip stay reachable (G6). `scroll-padding-bottom: 6rem` keeps focus out from under it.
- Continue shows only when the step can complete (T1 N2). If not, the bar gives one short reason. There is no disabled Continue. Each step has one Skip; Home has "Skip for now" and "Back to chat" (N15).
- "All choices" sits above each GitHub view. It is hidden while work runs (Cancel is there) and after success (Continue is there).

### Primary action per view

| View | Primary |
| --- | --- |
| Connect, chosen missing / signed out / failed | that card's Install / Sign in / Retry |
| Connect, choice changed | "Use <name>" in the confirm group, directly under the chosen row. Every other button is outline, also "Open sign-in page" |
| Connect, chosen ready | Continue |
| Project, no folder | Open a folder (first choice row, filled marker and gold edge) |
| Project, opening | none; the choices are busy |
| Project, folder open | Continue; the three choices are plain rows |
| GitHub setup | Install GitHub CLI / Update GitHub CLI / Sign in to GitHub / Open GitHub / Get a new code / Check again / Get Git |
| Clone form | Clone |
| Create form | Create private repository / Create public repository |
| CLI tools | Continue |
| Home, folder open / no folder | Start analysis / Open folder |
| Git access question | Continue stays primary; Allow and Not now are secondary |
| Leave dialog | Keep running (focus starts on Stay) |

## 4. Components and tokens

### Reuse (name, where, use)

| Existing component | Use here |
| --- | --- |
| `ReadyStripComponent` (`ptah-ready-strip`) | Four items; add `skipped` marker and compact form |
| `OnboardingShellComponent`, `WorkspaceHeaderComponent` | Breadcrumb, focusable heading, Home switcher, Open folder, New folder |
| `ConnectionChoiceComponent` | Radio group and confirm group; one column. Scope text, save lock and notices stay as they are (`:133-245`) |
| `ProviderPanelComponent` | Card body: status chip, one action, facts, progress, disclosures |
| `CliSetupGuideComponent` | Split in two (finding 9). The assisted part (Install, Cancel, Retry, Sign in, status) becomes the single row action. The rest becomes a manual and log view with no Install button: method buttons, command, start command, requirements, docs, troubleshooting, PATH and restart notes, selectable command when the clipboard fails, filtered log. Each provider has one manual view and one open state. "Guide" and "Do it myself" toggle that same view and keep distinct focus keys |
| `InstallGuideModalComponent` | Retired. All content moves to "Do it myself" (D6). No content is lost |
| `ConnectionReadinessBannerComponent` | Project, CLI tools, Home |
| `CliOrchestrationMatrixComponent`, `LanesSectionHeaderComponent`, `LanesMaxConcurrentComponent`, `LanesAddMoreStripComponent` | CLI tools step; see section 5C. Missing cards gain Install (R6, also in Settings) |
| `ptah-provider-mark` | Vendor marks on Connect rows, lanes and Add more cards. `md` box on Connect, `sm` box in lanes. Unknown ids use its lucide fallback |
| `ptahTooltip` | Every icon-only button |
| `ptahBadge` | State chips and counts |
| `ptah-native-modal` | Leave dialog |
| `ptahButton` | primary, outline, ghost, link, size xs/sm/md, busy |
| `ptahSurface` / `.ptah-card` | Cards; `inset` variant for code, log, folder and Git question |
| `ptah-state-panel` | Unreadable connection, list errors |
| `OnboardingPathTileComponent`, `SetupRunsListComponent`, `KnowledgeBaseSelectorComponent` | Home, unchanged |

New, onboarding only: project choice row, GitHub setup panel, clone panel, create panel, operation progress block (label, stage, bar, Cancel). Build them from `.ptah-card`, `ptahButton` and the form-control field tokens.

### Glass roles (`apps/ptah-extension-webview/src/styles.css`)

| Role | Used on | Recipe |
| --- | --- | --- |
| `data-glass-surface="bar"` | shell bar and the main pane | `--glass-sheen`, `--glass-fill`, `--glass-under-bar`, radius `--glass-radius` 22px, shadow `--glass-elev-2` |
| `"content"` | reading blocks: folder, GitHub panel, lanes, Home tiles | `--glass-scrim-text`, `--glass-radius-inner` 14px, `--glass-elev-1` |
| `"tile"` | rows and icon tiles: connection rows, choices, Add more cards | `--glass-fill-tile`, `--glass-frame`, `--glass-raise` (`--glass-rim` and `--glass-elev-1`) |
| `"overlay"` | action bar and dialog | `--glass-fill-overlay`, `--glass-blur-overlay` 6px, `--glass-elev-3`, backdrop `--glass-scrim` |

- The pane uses `bar`, not `chrome`: with `chrome` and a selection fill that had no backing, warning ink fell to 3.2:1 over the bright beam of the scene. `bar` is the product's role for text-dense panes.
- Selected row and current step: `--glass-sel` over `--glass-scrim-text`, edge `--p`. Hover: `--glass-hover`. Separators: `--glass-divider`.
- Scene: `--glass-scene-pyramid` under `--glass-tint` (alpha 0.68 dark, 0.55 light). The ptah-glass themes set `--glass-blur: 0px`, so only overlays blur.
- Reduced transparency, more contrast, forced colors, glass effects off and software rendering: use the existing hatches (`styles.css:3146-3230`, `3394-3412`, and the block after `3850`). Panes turn solid, edges come back, the scene and the blur go away. Add no new rule.

### Tokens

| Item | Value | Source |
| --- | --- | --- |
| Theme colors | `--p --b1 --b2 --b3 --bc --bcm` of both themes; light `--bcm` on glass is `40% 0.0614 293.53` | tailwind.config.js:316-421; styles.css:3270-3283 |
| State inks | `--ptah-state-ok/warn/err/info` | ptah-tokens.css:276-279 |
| Primary fill | `--g-gold-a` to `--g-gold-b`, ink `--g-gold-ink`, glow `--g-btn-glow` | styles.css:3730-3736 |
| Link ink, focus color | `--g-ptah-link`, `--g-ptah-focus` | styles.css:3730-3731 |
| Focus ring | 2px; offset 3px on the primary button (styles.css:3741), 2px elsewhere (proposed) | |
| Glass line | effective `rgb(255 255 255 / .06)` dark, `/ .5` light; the first definitions (`.12`, `.85`) are overridden | styles.css:3791, 3806 |
| Spacing | `--ptah-space-1, 2, 3, 4` (4, 8, 12, 16px). The scale is 1, 2, 3, 4, 6, 8, 12 | ptah-tokens.css:11-17 |
| Heading | page title 20/28 600. It replaces the 27.2px step heading | ptah-tokens.css |
| Block title, row name | group title 14/20 600 | ptah-tokens.css |
| Sentences that explain an action, a consent or a consequence | body 14/20: Git question, switch confirmation, install instructions and guides, GitHub setup text, create review line, visibility descriptions, notices, leave dialog (H1) | ptah-tokens.css:57-65 |
| Labels, hints, states, metadata, buttons, step subtitle | label and hint 12/16. Nothing is smaller; the caption size (11/16) is not used | ptah-tokens.css:57-65 |
| Input text | body 14/20 | ptah-tokens.css |
| Paths, commands | `--ptah-font-mono` at 12/16 (proposed; code is 13/20) | |
| Sign-in code | `--ptah-font-mono` 20/28 600, letter-spacing 0.12em | proposed |
| Control heights | sm 32px; xs 24px inside rows. 24px is also the smallest target | ptah-tokens.css:33-34 |
| Icons | xs 12px, sm 14px in buttons and chips, md 16px; vendor mark 20px | ptah-tokens.css, provider-mark |

### Icons

Lucide, as in the product. Icons are decorative (`aria-hidden`); a name or text always carries the meaning.

| Use | Icon |
| --- | --- |
| Steps | `plug`, `folder-open`, `square-terminal`, `compass` |
| Choices | `folder-open`, `folder-git-2`, `folder-plus` |
| States | `circle-check` ready, `circle-dashed` missing or to do, `triangle-alert` needs attention, `log-in` needs sign-in, `key-round` needs key, `loader-circle` busy, `skip-forward` skipped, `check` done, `arrow-right` current or next |
| Repository | `lock` private, `globe` public, `user-round` / `building-2` owner, `folder` destination |
| Text and icon | `download` Install, `log-in` Sign in, `refresh-cw` Retry or Check again, `key-round` Allow, `external-link` opens outside Ptah |
| Icon only, with a name and a tooltip | `message-square` Back to chat at 560px and below (tooltip on hover and keyboard focus), `chevron-down/up` Details, `copy` Copy, `pencil` Change folder, `refresh-cw` Check all or Check GitHub, `play` Test, `book-open` Guide on installable cards, `arrow-up-down` Order, `folder-plus` New folder, `folder-git-2` Review project, `x` Dismiss |

Text stays on Back, Skip, Continue, Cancel, Install, Sign in, Sign out, Clone, Create, Allow and Retry.

### Strip states (G7)

| State | Icon and word |
| --- | --- |
| current | gold ring, `aria-current="step"`. Connect: "<connection>: <live state>". Project: folder name or "No folder". Others: "Current" |
| settled | Done, or Skipped (dashed ring) |
| first incomplete step after the current one | Next |
| every other incomplete step | To do |

- History and live state are separate. A folder that is open does not make Project Done; Continue does. A later Continue replaces a Skip (T2 N2).
- Connect keeps its live state when it is Done, for example "Claude Code: Needs sign-in". When it is Skipped, the live state is in the accessible name.
- Live words: Ready, Needs install, Installing, Stopping, Check install, Needs sign-in, Signing in, Checking, Could not check, Not verified, Could not read.
- At 720px and below only the current step shows words. The others keep them as accessible names. Step 4 is not a link; Home is a link in the breadcrumb at every width (finding 5).
- Skipped legacy records keep their landing (N16). Migration and landing rules: T2 table.

## 5. State map

"Focus" is the target when focus is still on the control that started the work, or was lost with it. "Says" is polite unless marked (alert).

### Leaving and returning (findings 2, 4, 5)

One gate covers strip, Home link, Back, Skip, Back to chat and Settings links.

| Situation | Result | Focus; says |
| --- | --- | --- |
| No running clone or create | Leave. Drop the unconfirmed connection choice, one-time codes, their URL and live text, form errors and the pending folder open. Late replies are ignored | h1; "Step n of 4: <name>" |
| Attached clone or create runs | Dialog "Cloning sample-app is still running". Stay, Cancel clone, Keep running | Stay |
| Stay or Escape | Nothing is committed, Skip is not recorded | the control that opened the dialog, also after a stage change |
| Keep running | Leave. The work never opens the folder (G4). The bar shows "Cloning sample-app"; Project shows the work with Cancel | "sample-app keeps running. It will not open by itself." |
| Detached work ends | Project shows "<owner/name> is copied to <path>. It is not open." with Open it, Dismiss. The result stays with its repository and destination until it opens or is dismissed; a failed open keeps it (H2) | no focus move; same text |
| Cancel | "Stopping..." until the host confirms, then "Stopped" with the kept folder or remote and See options, Leave | Stay; "Stopped" |
| Stop fails | "Ptah could not stop it. Work may still be running." Stay, Try to stop again, Keep running. New clone or create stays blocked | Stay; (alert) |
| Work ends while the dialog is open | The dialog closes. The user stays on the result | result heading |
| Route fails | The page stays. "Couldn't open this step." Retry. No credit, no skip | Retry (alert) |
| Settings opened from setup | "Back to setup" returns to the step and the link that opened it. Settings opened in any other way has no such button | the originating link, else h1 |
| Accounts unavailable | Retry, Back to setup | h1 |

Restored links, landing order, unknown queries, explicit CLI precedence, one-time Accounts opening and session-only fallback: T2 N1-F1, without change. Bare or unknown `area` opens lanes; `area=providers` opens Settings, Providers; `open=claude-accounts`, alone or with Providers, opens Claude subscription, Accounts once. Non-Electron Home shows no strip, Back or ready links (`onboarding-home.component.ts:325-330`).

### A. Connect

Row: radio, vendor mark, name and vendor line, state chip, one action, Details.

| State | Chip | Action | Under the row |
| --- | --- | --- | --- |
| checking | Checking | none | skeleton facts in Details |
| missing | Not installed | Install | |
| installing | Installing | Cancel | "Installing. This can take a few minutes.", moving bar without a percentage, Show details |
| cancelling | Stopping | none | re-detect when it stops; cancelling never proves "missing" |
| stop failed | May still be running | Check again | the existing `kill-failed` text. Retry is blocked |
| failed | Install failed | Retry | vetted cause, Show details, Do it myself. Existing texts for `spawn-failed`, `exit-nonzero`, `not-found-after-install`, `verification-incomplete`, timeout |
| signed out | Needs sign-in | Sign in | |
| signing in, terminal | Waiting for sign-in | Cancel | "Finish signing in in the terminal window.", Check again |
| signing in, Codex | Waiting for sign-in | Cancel | code, address, Copy, Open sign-in page, Use a terminal instead (R1) |
| ready | Ready | none | |
| check failed / stale | Could not check / Not verified | Check again | Details facts say "Not known", never Yes or No |

- Details holds the facts (Installed, Version with the bundled source, Signed in), Do it myself, Check again and, for Claude Code, Add a named account. Expired renewal, ambient versus named Claude and unavailable home keep the texts of `provider-panel.component.ts:383-390,477-491,658-693`.
- "Check all" in the header re-checks every connection. It replaces the global Re-check of `ready-connection-step.page.ts:119-126`.
- Install and sign-in state belongs to the provider and its run ID. Connect, CLI tools and Settings show the same run. Cancel stops only that run (finding 9).
- Confirm group: directly under the chosen row. "Use Codex as your main connection?" with the consequence, and "this workspace" or "every workspace" from the save target. If the target is not loaded: "Where to save is not loaded yet..." and the button is busy (finding 6).
- Saved = other: note with Open Providers. Unreadable: error with Try again. The saved value stays unreadable when a radio changes; nothing is guessed.
- Save outcomes: existing notices of `connection-choice.component.ts:185-245`.

### B. Project

First view: current folder and three choices. No GitHub or Git check runs (R7).

| Local folder (T3) | Content | Focus; says |
| --- | --- | --- |
| picker dismissed | no change | the button that opened it |
| opening | "Opening <path>...", choices busy, no Continue. The active folder does not change yet | block; "Opening <path>" |
| open | name, path, Open chip | Continue; "<name> is open" |
| failed | "Couldn't open <path>. <old> is still open." Retry opening, Choose another | Retry opening (alert) |
| replaced or late reply | ignored | none |

The same rules apply on Home and after a clone. Registered folders are reused; scan, runs and wizard rebind only after the open is confirmed.

| GitHub (T4) | Content | Actions; focus |
| --- | --- | --- |
| checking | "Checking Git and GitHub CLI..." | Cancel; panel heading |
| gh missing | "GitHub CLI is not installed. Ptah installs it for your user only." | Install GitHub CLI, Do it myself |
| installing | moving bar | Cancel |
| install failed | one stage: download, integrity ("Nothing was installed."), blocked by a system policy, network, or installed but not found | Retry, Do it myself |
| too old | "Ptah can add a newer copy and keep yours." Verified again after the update | Update GitHub CLI, Check again |
| signed out | "Sign in to see your repositories." | Sign in to GitHub, Do it myself |
| code / waiting | code, address, Copy | Open GitHub, Cancel |
| browser failed | "Couldn't open your browser. Open this address yourself, or sign in in a terminal." | Open GitHub again, Cancel, Do it myself |
| expired / refused | "The code expired." / "GitHub did not approve the sign-in." Both: "You are not signed in." | Get a new code |
| check failed or timed out | "This does not mean you are signed out." | Check again (alert) |
| Git missing / too old | separate from gh: "Opening a folder works without it." | Get Git or Update Git, Check again |
| signed in | name, "Saved in your system credential store" | form; first field; "Signed in as <name>" |
| plain text storage | "GitHub CLI saved your sign-in in a plain text file." | Sign out |
| unknown storage | "Couldn't verify where GitHub CLI saved your sign-in." | Sign out |

- The code, address and live text are cleared when sign-in ends in any way, and on departure. Late approvals are ignored.
- "Do it myself" shows the verified executable of the shared resolver, quoted for the shell. After a private install this is the full path.
- An identity change drops the list, owner, draft and review line.
- `gh auth login` must not change Git settings. If GitHub CLI would do that, ask the Git access question first (G3).

**One submit path (finding 1, G2).** Click and Enter call the same function. It needs a verified identity, a valid normalized target, an explicit folder choice and no running operation. Otherwise nothing starts.

| Problem | Text at the field | Focus |
| --- | --- | --- |
| address | Use owner/name or an https://github.com address. | search field |
| no repository | Choose a repository first. | search field |
| no name / bad name | Enter a name. / Use letters, numbers, dot, hyphen or underscore. Do not start with a hyphen. | Name |
| name not valid locally | This name can't be used on this computer. | Name |
| name taken | You already have a repository with this name. | Name |
| visibility forbidden | This organization does not allow public repositories. | Public |
| owner stale or creation denied | You can't create repositories in this organization. Choose another owner. | Owner |
| no folder / not writable | Choose a folder. / Choose a writable folder. | Choose folder |

Errors use `aria-invalid` and `aria-describedby`, and are announced once (alert). Other fields keep their values. The host checks containment, collisions and permissions again.

"Save in" shows "Choose folder" until the user picks one. The current parent, then the last parent, is only where the picker starts. After the pick, the row shows the final child path and a pencil button.

| Repository list | Content |
| --- | --- |
| loading / loading more | three skeleton rows / busy button, list stays, focus on the first new row |
| empty / no match | "No repositories yet. Paste owner/name above." / "No repository matches. You can paste owner/name." |
| failed or offline | "The list did not load. You can still paste owner/name." Try again |
| organizations failed | "Organizations did not load. Your account still works." Retry |

Create: Name, Visibility (Private on each new draft, D4; Public is an explicit radio outside More options), More options (Owner, Description), Save in, one review line, Create. A new draft resets owner and description.

| Work (T5, T6) | Content | Actions |
| --- | --- | --- |
| running | stages Check repository or Create on GitHub, Clone, Open. Each is announced once | Cancel |
| cancelled, nothing written | "Nothing was written to <path>." | Clone again |
| cancelled, files kept | "Some files are still in <path>." | Choose another place, Show folder |
| target exists | "Ptah did not change <path>." | Choose another place, Open that folder |
| no access | "Can't access <repository>. Check the address or sign in again." Never says that a private repository exists | Change repository, Sign in again |
| disk full | "Not enough disk space." and what is left | Choose another place |
| copied, not open | the files are there | Open it or Open again, Leave it for now. Never clone or create again |
| creation not confirmed | "<name> may exist on GitHub." | Check GitHub, Leave it for now |
| check: created | on GitHub, not on this computer. Save in shows the retained validated child path; without one it shows Choose folder | Clone again (clone only, into the shown path; never starts without one), View on GitHub, new folder, Leave it for now |
| check: namesake | "exists, but Ptah can't tell if it made it." | View on GitHub, Clone it instead (opens the clone picker with that repository selected for review, never the create form), Leave it for now |
| check: not there | "You can create it again." | Back to the form |
| check: still unknown | same text; creation stays blocked | Check GitHub, Leave it for now |
| left for later | Project shows the result with Review, Dismiss | |

After an app restart, recovery is through the picker or paste (T6 F1). Ptah never deletes a remote.

**Git access (finding 3, G3).** The clone uses the GitHub sign-in for that one process and changes no setting. If this is not possible, the question comes before the clone. After a listed, pasted or created repository opens, Ptah checks fetch and push without a remote write (N14).

| Result | Text | Focus |
| --- | --- | --- |
| checking | Checking Git access... | result heading |
| verified | Git can fetch and push. | Continue |
| read-only | Git can fetch. You have read-only access. | Continue |
| empty repository | "Empty repository. Git worktrees need a first commit." It is not a failure | |
| needs setup | "Let Git use your GitHub sign-in?" Scope: github.com, other helpers are kept, and any change of the HTTPS preference. Allow, Not now | the question |
| declined | "Git settings were not changed." Command, Copy, Check again | text |
| inconclusive | Ptah could not check push access. Check again | Continue |

Check again only reads. It never allows the change.

The check and the question belong to the opened repository (H2):

- Every way of opening a clone or create result runs the check: the attached finish, Open it, Open again, Retry opening, and the clone-only retry.
- Continue is hidden while the check runs and while the question has no answer. The bar says "Checking Git access." or "Answer the Git access question." Focus moves to the question.
- Skip, Back, the strip and Back to chat stay available. None of them answers the question. Returning to Project with that folder open shows the result again, reads access again and asks again. Project (first view) and Home show "<owner/name> in <path>: Git access is not settled." with Review. The host keeps this for each repository until Allow, Not now or a passing check.
- Not now is an answer. It stays declined after Check again, and Ptah does not ask again on departure or return.

### C. CLI tools

The shared matrix only (D5, G6). Order: header (order, "At once" limit, add, check again), numbered lanes, recovery rows, Add more.

| Case | Shown as |
| --- | --- |
| installed lane | number, mark, name, model and effort, state, Test, Details, switch |
| signed-out lane | "Needs sign-in" with that provider's Sign in |
| Cursor without a key; Codex (API) on a needs-key result | recovery row, "Needs key", Add API key |
| Codex below 0.177.3 | Codex (API) row: "Update Codex", "Codex (API) needs Codex CLI 0.177.3 or newer.", Install guide, Check again. No key action until re-detection returns needs-key (`cli-matrix-rows.ts:385-402`, `cli-orchestration-matrix.component.ts:67-69`) |
| Codex missing | one Codex card, "Also runs Codex (API)". No second install |
| Claude SDK or account problem | "Check Claude account" to Settings. Never an install |
| Codex, Copilot, Antigravity, Kimi missing | Add more card: Install, Guide |
| OpenCode, Pi, Grok; Copilot on Windows without winget; hosts without `cliSetup` | Add more card: Guide only. OpenCode uses its official page until its adapter is verified |
| installing in a card | "Installing...", Cancel, moving bar. When ready, the card becomes a lane and focus goes to its Test button |
| not found after install | the guide stays open, with Retry and Check again |
| partial or stale read | "Some lanes could not be loaded." Retry; readable rows stay |
| failed read | "Could not load lanes." Retry. Never an empty list |
| truly empty | "No CLI agent installed yet. Add one below, or continue." Derived from the refreshed rows, so the first successful install replaces it with a lane and Test |

Kept as they are: row facts, defaults and reset, tiers, instance add, edit, delete and test, permissions, network, reorder with rollback, undo, save guards, page toast, deferred Reload, and the Codex settings output (`agents-routing-settings.component.ts:108-120`). The mock does not replace them.

### D. Home (finding 11)

- Header row: folder switcher (current folder selected), path, Open folder, New folder, Review project. A switch shows "Opening..." and returns to the old folder on failure, with Retry opening.
- Analyze tile keeps Analyze and review skills, Only regenerate guidance, Analyze another project, and the status slot: loading, analyzed, not analyzed yet, "Status unavailable" with its own Retry, hidden when unknown.
- Analyze another project starts only after a different folder is open.
- No folder: Open folder is primary; one line explains it, and every disabled path points to that line.
- Kept: Back to chat and Skip for now (N15), setup runs, knowledge base, banner, Review your connection. New: Back to CLI tools, strip with four items.

## 6. Copy

State texts are in section 5. The rest:

| Where | Text |
| --- | --- |
| Connect | Connect your AI / Pick one main connection for chat and agents. |
| Project | Choose your project / Ptah works inside one folder. |
| Choices | Open a folder: Code already on this computer / Clone from GitHub: Copy a repository here / Create a repository: Start a new one on GitHub |
| Search field | Search, or paste owner/name or a URL |
| Review line | Creates private octo-user/sample-app on GitHub, then clones it. |
| CLI tools | CLI tools / Optional. Ptah can hand work to these agents. |
| Home | Choose a path / Pick what to do next. |
| Bar reasons | Claude Code is not ready yet. / Confirm or cancel your choice. / Open a folder to continue. |
| Banner | the lead and action of `connection-readiness-banner.component.ts:30-110`, for example "Claude Code is not installed." Install Claude Code |

Rules (note 17): the heading names the goal, the button names the action. One "Do it myself" per block. The path is shown once, in Save in.

## 7. Responsive and height

| Width | Behavior |
| --- | --- |
| 721px and above | full strip; Home tiles in two columns |
| 561-720px | compact strip; one column on Home |
| 560px and below | row action and lane controls wrap under the name; the bar shows icons for chat; Back stays left, Skip and Continue right; the reason goes above them |

Names, titles, notices and paths use `min-width: 0` and `overflow-wrap: anywhere`. The folder switcher and the bar truncate with the full value in `title` (finding 13).

Content height at a 1280x800 window, dark, from `prototype/capture.js`:

| View | Revision 0 page (800px is the minimum) | Now | Fits 800px |
| --- | --- | --- | --- |
| Connect, first run | 819px | 570px | yes |
| Project, no folder / folder open | 800px / - | 544px / 588px | yes |
| Clone, list / ready to clone | - / 1069px | 644px / 742px | yes |
| Create | - | 714px | yes |
| CLI tools, default / none | 1288px / - | 687px / 566px | yes |
| Home, folder open | 800px | 612px | yes |

Four states scroll at this size: Create with More options open (834px; 884px when organizations fail), a failed lane install with its log open (811px) and an open lane guide (837px). At 480x800, Connect (806px), Home with a folder (853px) and CLI tools (1045px) scroll; the action bar stays visible.

## 8. Keyboard, focus and announcements

Focus order: shell bar, strip, heading, banner link, content top to bottom (in a card: radio, action, Details, disclosure content; the confirm group follows the chosen row), action bar. Radios use arrow keys. Disclosures are buttons with `aria-expanded`. The dialog is modal and returns focus to its trigger.

Section 5 gives the target for each state. These are the general rules:

| Change | Focus | Announcement |
| --- | --- | --- |
| Install, sign-in or probe ends | Sign in, Retry, Continue if saved and ready, else the radio. On CLI tools: Test | the actual result. "Sign in next" only when sign-in is needed |
| Save | Continue or the next row action | saved, partial or unknown |
| List, more, owners | keep typing; first new row; Owner | count, empty or failure |
| Lane re-detect | the recovered row | result |
| Cancel | the restored action | once |
| Failure | Retry or the first invalid field | once (alert) |

A background change moves focus only from the control that started it, or from the control that replaced it (finding 12). Focus on Continue, a field or another row stays. Each control has a unique, stable focus key, also when two controls lead to the same place ("Guide" and "Do it myself"). Each rendered element ID is unique. Repeated Cancel, Copy, Check again and Details buttons carry the item in their name. Progress bars are `role="progressbar"` without a value, because the host reports none.

Motion: progress bar and spinner only. `prefers-reduced-motion` stops the spinner and transitions.

## 9. Contrast

Criterion: WCAG 2.1 AA, 4.5:1 for text. `prototype/capture.js` renders each preset, hides the text, and compares the text color with every background pixel under each visible line. It includes the real scene image, inputs and placeholders.

| Theme | Lowest at 1280px | Lowest at 480px | Lowest with reduced transparency |
| --- | --- | --- | --- |
| ptah-glass | 5.3:1 (Install failed chip) | 5.05:1 | 6.53:1 |
| ptah-glass-light | 4.84:1 (Needs sign-in chip) | 4.67:1 (link on Home) | 4.57:1 (warning chip) |

96 presets, both themes, both widths. No text was below 4.5:1.

Not measured: disabled controls, option lists, the dialog, tooltips, hover and focus variants, control edges and progress bars. Revision 0 measured token pairs on solid theme colors: focus color on base-100 11.5:1 dark and 7.26:1 light, selected edge on base-200 8.5:1 and 5.44:1. These are not rendered results. Measure all of these in Electron during the visual review.

## 10. Parity decisions

No capability is removed beyond D5. Moves, matching the inventory: assisted install to the collapsed card; "How to install" dialog to "Do it myself"; Continue anyway to Skip; the grid of at most three columns to one column (layout only); Providers management to Settings -> Providers with "Back to setup"; strip to four items.

Not drawn in the prototype but unchanged in product: lane instance editor, tiers, permissions popover, reorder mode, max concurrent undo, run list, knowledge base selector, run badges in the shell.

## 11. Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Connect as one column of rows | grid, rows | progress, code and errors need width; goal of one action per card | yes |
| Continue hidden until ready | disabled, hidden | one primary; Skip is always there (N2); the bar gives the reason (G5) | yes |
| Pane role `bar` | chrome, bar | measured, see Glass roles | yes |
| 12px as the smallest text | 11px caption, 12px | user wants smaller text; 12px is the product's hint and label size | yes |
| Sticky action bar | sticky, end of page | G6 | yes |
| Finished work closes the leave dialog | keep open, close | the question no longer applies; the user stays on the result | yes |
| One search-or-paste field | two fields, one | fewer controls; paste survives list failure | yes |
| Visibility stays outside "More options" | inside, outside | D4 needs a visible explicit public choice | yes |
| Git access question after the repository opens, before any setting changes | before clone, after | G3, N14; the clone itself changes no setting | yes |

## 12. Resolved questions

1. Save in: explicit choice; earlier parents are only picker starting points (G2).
2. Private gh: the verified path is in "Do it myself" and in the Git setup command, not on the main form.
3. Order and limit stay in the lanes header.
4. Home keeps both exits (N15).

No open question remains.

## 13. Handoff

1. Strip and routing (four steps, `ready/project`). Keep edits to `onboarding.routes.ts` and `workspace-header.component.ts` small (PR #1985).
2. Connect: one-column choice, install on the row, manual view without Install, delete the guide modal. Reuse the existing connection, guide and lane logic (G8).
3. CLI tools: remove tabs, add Install to the missing cards.
4. Project: choices and local open first, then GitHub setup, clone, create.
5. Home footer and header link.

Checks: both themes, 1280 and 480 wide, keyboard only, reduced motion; Electron visual run per CLAUDE.md. Asset needs: none; icons are lucide, marks are `ptah-provider-mark`, the scene is `src/backgrounds/pyramid_energy_apex.webp`.
