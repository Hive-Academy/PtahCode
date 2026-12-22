# Review findings a to e, checked against main `0302c87b5d`

| #   | Finding                                                                                                               | Verdict               | Action                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------- |
| a   | `publish-electron.yml` release step: a re-run for an already public release uses `--clobber` and replaces live assets | Valid, narrow         | Fixed in this PR                                            |
| b   | `publish-electron.yml` bump PR check uses `--state all`, so a CLOSED PR counts as a finished bump                     | Valid                 | Fixed in this PR                                            |
| c   | `cli-engine` container does not register `LaneRoutingUserPinRecording`                                                | By design             | No change; record as known limit                            |
| d   | `CodexChatAdapter` and `ProviderSessionChatAdapter` do not implement `IAgentAdapter.queuedInputCount`                 | Valid, not fixed here | Needs files that open PR 1974 changes; waits for a decision |
| e   | Title tooltip panel is not hoverable (`pointerEvents: 'none'`)                                                        | Not a regression      | No change; follow-up                                        |

## a. Re-run of a public release

Before: the step listed releases by tag and, if one existed, "completed" it. Completing means
`gh release upload ... --clobber` for every file. `--clobber` deletes the old asset, then uploads. On a
public release this removes live download assets and the `latest*.yml` update feed for the upload time. If all four
tries fail, the public release stays broken.

Reachability: `release` publishes the release as the last step, so a normal failed run leaves a draft, and a
"re-run failed jobs" run finds a draft (safe). A public release is reached only when someone re-runs the single
`release` job after it succeeded (the UI allows it). A full re-run stops in `prepare` because the tag exists.

After: the step reads `isDraft`. State `published` ends the step with a notice and no upload. State `draft` completes
it. State `none` creates it. Spec: `apps/ptah-electron/src/config/publish-release-rerun.spec.ts`.

## b. Closed bump PR

Before: `gh pr list --state all ... length` counted a PR closed without a merge. A re-run then never opened a
new bump PR, so `package.json` on main would stay at the old version and the next publish would compute the same
version again (the version guard would then fail on the existing tag).

After: only OPEN and MERGED PRs count (`select(.state != "CLOSED")`). The jq filters were checked on sample JSON.

## c. `LaneRoutingUserPinRecording` in the CLI engine host

The marker switches on verification of user-named lane pins. It is registered only in Electron
(`phase-2-libraries.ts`), and the task notes of commit `e77c38d3ad` state: "Other hosts do not register the marker."
Without it the CLI host keeps the behavior it had before the feature: gate pins are accepted without proof. That is a
policy gap for the CLI host, not a regression in Electron, and the CLI host is not a release channel of 2.1.5.
Turning it on in the CLI host also needs the CLI submit path to record pins; that was not part of the feature.
Recommendation: leave it, track as a follow-up.

## d. `queuedInputCount` for Codex and provider-session chats

Confirmed on main. `RoutingAgentAdapter.queuedInputCount` returns `0` for both runtimes because neither adapter
implements the optional method. `SessionSpawnerService.onTurnEnded` then does not wait for queued follow-up input, so the
parent can get a "turn complete" signal early. No data is lost and no user data is changed.
Files that the fix needs: `codex-chat-adapter.ts`, `provider-session-chat-adapter.ts` (and their specs).
Open PR 1974 changes both adapters, `routing-agent-adapter.ts`, `session-spawner.service.ts` and the pump spec.
Not edited. Options: land after 1974, fix inside 1974, or accept for 2.1.5.

## e. Hoverable title tooltip

The code comment says "Like a native tooltip: never takes a click". Native `title` tooltips are not hoverable either,
so no behavior got worse. A hoverable tooltip needs a pointer grace area and new dismiss rules: a design change with
a visual check. Follow-up, not a release defect. No UI file changed, so no visual check is needed for this PR.
