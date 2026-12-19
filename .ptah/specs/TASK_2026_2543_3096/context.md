# TASK_2026_2543_3096 — Browser Track A: persistent real-Chrome profile with controls

Source of truth: research report TASK_2026_2536_70d8 revision 4 (branch
`research/ptah-browser-integration`). A copy for lanes is in
`.ptah/tmp/research-2536/research-report.md` (git-ignored).

Scope: security defects first (saveTo containment, private network block), then
profile mode in the chrome-launcher driver, then main-process controls. Not in
scope: embedded browser (Track B), new packages, CEF, cookie import from Chrome,
Google sign-in test on Electron 44.

## Verification rules (copy into every lane brief)

- Focused checks only: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`.
- Never `npm run verify`, never `nx`, never build, serve, package or e2e.
- Lanes never `git commit`, `git push` or open a pull request.
- Exception, coordinator or visual-review subagent only: one Electron visual check
  after the settings screen is final (`CLAUDE.md`, mandatory visual checks; the parent
  session withdrew "never build" for this check only). Run
  `node scripts/verify.mjs --exec --task <name> -- <command>` for the changed surface
  only. Use a test profile with no real accounts. Capture both themes. Put the images
  in a PR comment and never force-add PNGs. If the check cannot run, mark it NOT RUN
  and do not call the PR ready.
- Report to the parent with SendMessage: only the PR URL with CI state, a blocker or
  a question.

## Open questions from the research — answers

1. **Can `execute_code` write settings?** No direct API. `execute_code` runs in a
   `node:vm` realm with only the `ptah.*` membrane
   (`mcp-core/code-execution.engine.ts:1-34`). No non-test file in
   `libs/backend/vscode-lm-tools/src` calls `setConfiguration` or writes
   `settings.json`. File writers reachable from tools: `json.validate` (rewrites
   the same parsed JSON, cannot change values), screenshot `saveTo` (fixed in this
   task: contained to `.ptah/screenshots`), GIF recording dir, skill files. Any
   other agent file access (Bash, Write, a CLI) is covered by the no-widen rule:
   a widening in `~/.ptah/settings.json` is ignored until the user confirms it in
   the settings screen. A sweep test locks "no PtahAPI method writes settings".
2. **Do subagents in the main chat run under the main chat identity?** Yes. The
   Claude SDK session gets one `ptah` MCP server entry with one bearer token
   (`agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2753-2832`). No
   per-subagent MCP config exists (no `AgentDefinition.mcpServers` in the
   builder). Task-tool subagents share the parent's MCP connection, so their
   browser calls carry the main credential (`kind: 'session'`, same
   `sessionId`) and get `main` rules. Approval cards go to the main tab.

## Design

### Session kind (from the caller credential, `getCallerBinding()` ALS)

- `kind: 'session'` and the session id is a child in `SessionChildRegistry` → `child`.
- `kind: 'session'` otherwise → `main`.
- Anything else (`agent`, `internal-query`, `workspace`, `home`, no binding) → `unattended`.

### Settings (file-based, `libs/backend/platform-core/src/file-settings-keys.ts`)

Global: `browser.realProfile.enabled` (false), `browser.profiles` ([]),
`browser.audit.retentionDays` (30), `browser.chromePath` ('').
Per kind (`main|child|unattended`): `browser.access.<kind>.profile` (''),
`browser.access.<kind>.maxCapability` (main/child `act`, unattended `read`),
`browser.approval.<kind>.clickType` (main/child `always`, unattended `never`),
`browser.approval.<kind>.evaluate` (main/child `always`, unattended `never`).
Per profile (pattern): `browser.profile.<id>.readOrigins|actOrigins|evaluateOrigins` ([]),
`browser.profile.<id>.allowDownloads` (false). Profile id: `/^[a-z0-9][a-z0-9-]{0,31}$/`.

### Policy rules (enforced in main, in the browser namespace, before every call)

- Effective policy = intersection of the file policy and the last confirmed
  policy (stored encrypted in `ISecretStorage`, key `browser.confirmedPolicy`,
  via `storeProtected`). Missing or unreadable confirmed policy = defaults
  (disabled, empty) = fail closed. A file change that only narrows is stored as
  the new confirmed policy at once. A widening is ignored and reported as
  pending until the user confirms in the settings screen (renderer RPC only).
- Empty origin list allows nothing. Matching: exact scheme + host + port; only a
  leading `*.` wildcard. Act and evaluate imply read.
- Capability = min(kind `maxCapability`, profile lists, hard rules).
- Built-in sign-in and account-security URLs: denied for every agent
  capability on a real profile and never accepted in any list.
- `type` refuses password, one-time code and recovery code fields (type,
  autocomplete, name/id/aria-label/placeholder patterns), checked on the
  focused element after focus. Unreadable target = refuse.
- Approval: `browserApproval: true` on `McpCallerBinding` only for credentials
  that have a person (Claude interactive session tabs). Prompt is the existing
  permission card through `PermissionPromptService`, sent by the MCP server, so
  YOLO and SDK allow rules cannot skip it. Approval needed and no
  `browserApproval` → deny at once (never wait).
- Audit log: `<userData>/logs/browser-audit-<date>.jsonl`, one line per
  decision, written BEFORE the action. Write failure → the action is denied
  (fail closed) on a real profile.
- Kill switch: `browser.realProfile.enabled=false` → deny all real-profile
  calls and close the real-profile Chrome gracefully.

### Driver (profile mode)

`userDataDir=<userData>/browser-profiles/<id>`, `ignoreDefaultFlags: true`,
curated flags (report 1.2), `chromePath` from confirmed policy, `SingletonLock`
check → "profile in use" error, dedicated agent tab, document-request Fetch
guard, graceful `Browser.close`, downloads denied unless allowed, longer timers,
popups allowed only for sign-in / read-list origins and never driven by tools.

### Wiring facts (checked in the code)

- Child lookup: `SessionChildRegistry.isChild(id)` (`cli-agent-runtime/src/lib/session-children/session-child.registry.ts:499`).
- Kill switch trigger: `IWorkspaceProvider.onDidChangeConfiguration`.
- RPC origin: `currentRpcSource()` in `rpc-handlers/src/lib/remote-access/rpc-caller-context.ts`.
  Every new RPC that changes or confirms browser policy must be `HOST_ONLY` in
  `remote-access/src/lib/policy/remote-capability-registry.ts` and refuse a
  source that is not `desktop`.
- `settings:set` has a list of refused keys (`settings-rpc.handlers.ts:110`). Add all
  `browser.*` policy keys to it, so that only the dedicated RPC writes them.
- `PermissionPromptService` cards time out after 60 s and then deny. An
  `always_allow` answer stores a rule (`permission-prompt.service.ts:198`). The
  browser approval must treat it as one approval and must not store or read a rule.

### Decisions after batches P and D

- One driver instance per profile, separate from the sandbox driver.
- Hosts with only path rules (github.com and so on) can be in the read and act
  lists, not in the evaluate list. Their sign-in paths are always denied.
- Residual risk for the PR text: any program of the same OS user, also an agent
  with shell access, can read the profile directory, start Chrome on it, or use the
  debugging port of an open profile. DNS rebinding, WebSockets and subresources on a
  public name that resolves to a private address are not blocked.
- A real-Chrome smoke test (`.ptah/tmp/smoke/smoke.ts`, git-ignored, headless,
  temporary profile) found that popups were never guarded. Fixed and proven.
  Remaining gap: a ctrl-click tab has no opener and is not guarded. It needs a
  real user gesture; the agent tools cannot make one.

- Visual check command: `node scripts/verify.mjs --exec --task browser-profiles-shots --
node node_modules/@playwright/test/cli.js test --config
apps/ptah-electron-e2e/design-preview.config.ts settings-browser-profiles.shot`
  (needs the Electron dev build first). Align the fixtures with the final widening text.

## Batches

| Batch | Scope                                                                                                                 | State                                                                                                                |
| ----- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| S     | saveTo containment, private network block                                                                             | done; 157 tests pass, 1 skipped                                                                                      |
| P     | policy engine (pure modules + tests)                                                                                  | done; 314 tests pass                                                                                                 |
| D     | driver profile mode, request and popup guard                                                                          | done; spec counts 104 + 27 + 64; real-Chrome smoke test 41 of 41 (repeated by the coordinator)                       |
| W     | namespace gate, settings keys, credential flag, Electron host, RPC, plain widening sentences, 5 min browser approvals | done; not independently reviewed                                                                                     |
| U     | settings screen (Settings > Advanced > Browser profiles), full text on approval cards                                 | done; 602 frontend tests pass, 1 skipped; template check (`ngc --noEmit`) passes; visual check passes in both themes |
| V     | real-Chrome smoke test, Electron visual check, logic review, security review                                          | done                                                                                                                 |

### Decisions of the parent session (2026-12-19)

- Ship Track A as it is. Attach mode (use of a Chrome that is already open) is a
  separate backlog task: TASK_2026_2551_4edc.
- `accounts.google.com` stays blocked for agents. Only the user signs in.
- Commit finished and tested parts in small commits. Do not push before the
  independent review.

### Commit safety while an agent edits files

- A failed lint-staged task does `git reset --hard`, which destroys open edits of a
  running agent. Before each commit: back up the open files with tar into `.ptah/tmp`,
  run prettier, eslint, `node scripts/check-home-paths.mjs <files>` and the specs, then
  stage whole files by explicit path.

## State

Commits on the branch, none pushed and none independently reviewed:

- `7b25b3330c` settings screen, approval card, shared RPC types.
- `4683e60bdc` screenshot path limit and private host classifier.
- `a4a8760b09` platform-core: policy settings, file watch, `browserApproval` flag.
- `a64401682d` vscode-lm-tools: driver, policy engine, gate, approval card.
- `cb0357612d` Electron host, RPC methods, MCP tool timeout of 330 s.

### Review results (2026-12-19)

Three independent passes: logic review, logic review of the UI files, security review.
The security review found 6 defects, proved most of them in real Chrome, and confirmed
that all 6 are closed:

1. The sandbox browser could control the real profile through its DevTools port when
   `browser.allowLocalhost` was on. The port of a live profile is now always blocked.
2. Linux: a confirmed policy could be forged with the public `v10` key of Chrome.
3. Messaging gateway sessions (`gw-`) counted as `main`. They are `unattended` now.
4. An action checked on page A could run on page B (old limit 5). Scripts, clicks and the
   credential probe are now tied to the checked document (`holdPage`).
5. The audit log held typed text. It holds only the length now.
6. A recording could keep frames of a blocked page.
   Also fixed: a shorter audit retention needs a confirmation (old limit 4).

Decision of the user: a paired remote device can approve browser actions. The card names the
agent, the session and the profile. An agent cannot hide the window of a real profile.

### Known limits (accepted, in the PR text)

1. A child session that resumes after a restart of Ptah, or after 20 newer children, counts
   as `main`.
2. An old encrypted confirmation copied back into `secrets.json` is accepted at the next start.
3. One protocol round trip stays between the credential check and the text insert.
4. A recording can keep one frame around a page change without a document load.
5. If the file watcher misses an external edit, a later settings write restores the old values.
6. `discardPending` can drop a confirmed profile selection. The result is fewer rights.
7. Without a keyring, a narrowing that cannot be stored logs a warning on each refresh.
8. `timeout: 330_000` on the Ptah MCP server replaces the user's `MCP_TOOL_TIMEOUT` for it.
9. An approval card from `execute_code` lives at most 30 s, the limit of a script.
10. A failed DNS lookup blocks a page also in the sandbox browser.
11. When the user closes the agent's tab, the next call restarts that Chrome.
12. Codex and provider chat tabs have no browser approval card, so they can only read.
13. The audit log keeps the full source of `evaluate`.

Type check of the specs: `tsconfig.spec.json` of chat, chat-ui, chat-streaming and
command-center fails with 370, 21, 160 and 13 errors, the same counts as on `main`.
CI does not run it (the `typecheck` target uses `tsconfig.lib.json`).

Open item, not in this task: Google sign-in on Electron 44 was not tested.
