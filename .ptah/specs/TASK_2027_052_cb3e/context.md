# Start child sessions with the workspace provider

## Symptom

On 2027-01-02, three `ptah_session_start` calls in this workspace failed with "Codex chat requires a
host with the native Codex runtime". The workspace provider was Claude. One call passed
`model: "claude-opus-5-5"`. After the user set a Claude subscription as the global provider, child
sessions started.

The failed starts also left worktrees behind. The rollback said
"remove FAILED: Worktree contains unexpected changes or status is unavailable", although the
worktrees were clean.

## Acceptance

- (a) A child session resolves its provider, credentials and model catalog for the workspace root
  of its parent: workspace scope, then app scope, then global. A worktree path never decides it.
- (b) An explicit `model` does not change the provider. It is checked against the catalog of the
  workspace provider. A refusal names the workspace provider and the model. (The report assumed a
  model could pick the provider. The provider comes from the workspace; this is the rule of a tab.)
- (c) A failed start removes a clean checkout it created. If the rollback refuses, the result
  says which file or status output caused it.
- A test covers a workspace on Claude, a global default on Codex, and a child that runs in a
  worktree.

## Related

- TASK_2027_044_a2c7 (PR #2286, merged): `SdkQueryOptionsBuilder.build` read the provider for the
  worktree path. This task checks every other provider read on the child path.

## Findings and change

Detail with file and line: `lane-provider-findings.md` (a, b) and `lane-rollback-findings.md` (c).

### (a) What #2286 fixed, and which reads were still global

#2286 fixed only the launch read in `SdkQueryOptionsBuilder.build` (and the bot, resume and slash
relaunch reads of the SDK adapter): they use `authWorkspaceOf`, the workspace and not the worktree.
That is the throw of "Codex chat requires a host with the native Codex runtime" at launch, so the
three reports match it (the installed app may have predated it).

Still keyed by the wrong path after #2286 (fixed here):

1. The spawner root is the working folder of the parent. A parent that itself runs in a worktree
   gives the worktree path, so the child model list, the explicit-model check, the named-account
   check and the child start read the global provider. Fix: `childAuthRoot` in
   `chat-session.service.ts` maps it to the stored workspace of the parent.
2. The default model of a child came from the focused workspace (`selectedModel.get()`). Fix:
   `ModelSettings.selectedModelForPath`.
3. The same default on resume and slash relaunch.
4. Resume without a runtime profile looked the provider up by worktree path.
5. `codex-legacy-session-settings.ts` read the worktree before the workspace.

### (b) The explicit `model`

The model argument reaches the launch (no step drops it; a spec checks it). It does not pick the
provider: the provider is the one of the workspace, as for a tab. The reported Codex error text was
the launch read of (a). Changes: a Codex workspace no longer refuses every explicit model with the
Claude-only message (models are checked against the saved list of the workspace provider), and every
model refusal names the workspace provider and the model.

### (c) Rollback of a clean worktree

Harness sync writes `.ptah/harness/state.json` and `.ptah/harness/<target>.manifest.json` into the
new root before the provider step. The rollback treated these ignored files as user changes. It now
accepts only those two names and still refuses everything else. The refusal gives counts by kind
(untracked, ignored, changed) and no file names, because the text reaches the agent reply and the
logs (bot finding F2). Remaining risk: a repository that does not commit its `.claude` skills gets copies there
from harness sync, which the rollback still refuses (it reports the counts). Follow-up.

## Bot findings at cbc03ca797 (PtahCode Review, held back locally)

- F1 (Major) confirmed, fixed in part: with no cached catalog, `admitNativeRuntimeModel` refused every
  Claude id for every native runtime. With a catalog, listed ids (a Claude id on Antigravity too)
  were already admitted. Now: Codex refuses a Claude id (`invalid-model`); a provider session with
  no catalog gives a `model-catalog-unavailable` refusal for a Claude id (admitting it would start on
  the provider default, because `providerSessionModel` drops an unlisted Claude id), and admits any
  other id. `chat:start` is unchanged.
- F2 (Minor) confirmed, fixed: the rollback message no longer carries file names (counts only).
- F3, F4 (Major) confirmed, fixed: `prepareChild` now gets the parent session id, and
  `prepareAgentChildSession` resolves provider and model through `childAuthRoot`, as the launch does.

## Limits and follow-ups

- The child record and tab name the worktree as workspace when the parent runs in a worktree.
- The two worktrees that failed starts left behind stay until the user approves their removal.
- `ptah_session_handoff` from a parent in a worktree (`startHandoffSession`) still reads the
  provider for the spawner root. Same fix as `childAuthRoot`.
- A repository that does not commit its `.claude` skills gets copies from harness sync; the
  rollback still refuses them (it names the path). Safe removal needs a hash compare with the
  manifest.
- `chat-carry-over.service.ts` probe still reads `selectedModel.get()` for an explicit folder;
  `selectedModelForPath(folder)` is the one-line fix.
- `childAuthRoot` does not check the stored workspaceId against the open folders before the
  catalog reads (the launch and `prepare` still check it). Optional early refusal.
- Reviews at `0e787d2fc4`: logic and style, 0 Critical, 0 Major. Three minors fixed in the next
  commit (fallback warn and specs, trimmed live root, empty path in the slash router).
- Re-review of `9502264922` (logic and security/privacy, 0 confirmed defects). Low items, all
  already present before this task, left as follow-ups:
  - `resolveAgentChildModel` puts a raw catalog error message into the refusal text; use a fixed
    string and log only the error name.
  - Other rollback step details (`checkedGit` stderr of `git worktree remove`, lock reasons) can
    name files; keep stderr out of the step detail.
  - `childAuthRoot` does not check the stored workspace against the open folders before the
    catalog reads (the launch still does); a closed parent workspace falls through.
  - Windows junctions were not tested for the harness-file exception in the rollback.
