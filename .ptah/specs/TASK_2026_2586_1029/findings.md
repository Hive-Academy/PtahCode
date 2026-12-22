# Review findings a to e, checked against main `0302c87b5d`

| #   | Finding                                                                                                               | Verdict                        | Action                                             |
| --- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------- |
| a   | `publish-electron.yml` release step: a re-run for an already public release uses `--clobber` and replaces live assets | Valid, narrow                  | Fixed in this PR                                   |
| b   | `publish-electron.yml` bump PR check uses `--state all`, so a CLOSED PR counts as a finished bump                     | Valid                          | Fixed in this PR                                   |
| c   | `cli-engine` container does not register `LaneRoutingUserPinRecording`                                                | By design                      | No change; record as known limit                   |
| d   | `CodexChatAdapter` and `ProviderSessionChatAdapter` do not implement `IAgentAdapter.queuedInputCount`                 | Valid, latent (no emitter yet) | Fixed in this PR (release planned without PR 1974) |
| e   | Title tooltip panel is not hoverable (`pointerEvents: 'none'`)                                                        | Not a regression               | No change; follow-up                               |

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
Evidence for the answer on PR 1969: commit `e77c38d3ad` ("honor only lane pins that the user named"), batch C report
of its task: "Other hosts do not register the marker." Accepted by the orchestrator as by design. Known limit of 2.1.5:
the CLI engine host accepts gate pins without proof of a user-named lane. Track as a follow-up.

## d. `queuedInputCount` for Codex and provider-session chats

Confirmed on main. `RoutingAgentAdapter.queuedInputCount` returned `0` for both runtimes because neither adapter
implemented the optional method, so `SessionSpawnerService.onTurnEnded` did not wait for queued follow-up input and the
parent could get an early "turn complete" signal. No data was lost.

**Reach today (important):** `onTurnEnded` runs only for `SdkAdapterEvents.emitTurnEnded`, and the only emitter in the
code is the SDK Stop hook (`stop-hook-handler.ts`). The Codex and provider-session adapters do not emit it. So the
missing method has no visible effect in 2.1.5 today. It is a latent gap in the adapter contract: it matters when one of
those adapters starts to emit turn-ended events. The review label "Major, verified" is too high for 2.1.5; the fix is
small and safe, and it is in this PR because the orchestrator asked for it.

Fix (small; `routing-agent-adapter.ts` needs no change, it already delegates with `?.`):

- `CodexChatPeerQueue.pendingCount(session)`: queued entries, plus one started entry that the runtime has not admitted
  yet. An admitted entry is the running turn and does not count.
- `CodexChatAdapter.queuedInputCount(id)`: `pendingCount` of the session, 0 for an unknown session.
- `ProviderSessionChatAdapter.queuedInputCount(id)`: 0 when nothing is held, else the number of held follow-ups, at
  least 1 (a held peer message is not in the follow-up list; the spawner only tests `> 0`). A precise peer count would
  need a method in `provider-session-follow-up-queue.ts`, which PR 1974 changes, so it is not added.
- Branch `feat/pi-chat-harness` has no implementation for these two adapters. It has only the same optional method on the
  SDK adapter, the lifecycle manager and the routing adapter, as main. There is no shape to copy, and a later merge of
  main into 1974 touches only the new method blocks.
- Tests are in new files (`*.queued-input.spec.ts`) and in `codex-chat-peer-queue.spec.ts`. The two adapter specs that
  1974 and 1979 change are not edited.

## e. Hoverable title tooltip

The code comment says "Like a native tooltip: never takes a click". Native `title` tooltips are not hoverable either,
so no behavior got worse. A hoverable tooltip needs a pointer grace area and new dismiss rules: a design change with
a visual check. Follow-up, not a release defect. No UI file changed, so no visual check is needed for this PR.

## f. Message that advised to delete the state folder

`SqliteConnectionService.classifyMigrationFailure` said: "Update Ptah, or remove ~/.ptah/state to start fresh." For a
database that a newer build migrated this deletes memories and all other data, although the file is intact.
Changed: the text now says that Ptah did not change the data, to update Ptah, to restore a backup made before the
update (`<name>.pre-migration-*.sqlite` beside the database, location shown with `~`), that changes made after the
update are not in that backup, and not to delete the folder. The runner error now ends with "restore a backup made
before the upgrade. Do not delete the database". A search of the code found no other advice to delete the state
folder (the `rm -rf ~/.ptah/worker` line in `libs/backend/worker-host/docs/worker.md` is the worker cache, not the
database). The text of the released 2.1.4 build cannot change: the release notes carry a note for users who go back.
