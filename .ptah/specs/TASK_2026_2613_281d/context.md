# Four v2.1.5 follow-up defects

Branch `fix/release-2-1-5-followups`. One commit for each defect.

## 1. Replay cursor (worker-runtime, remote-machines)

- Cause: commit `1861d10742` clamped a profile 1 cursor past the log head to
  `baseline - 1` in `Transcript.attach`. The controllers detect a lost log tail
  only by `fromSeq > headSeq` (`machine-connection.ts` `attachLog`,
  `chat-connection.ts` profile 1 branch). With the clamp, `track.applied` kept
  the old, too high cursor (`preserveApplied`), and frames up to it were dropped.
- Fix: clamp only a canonical (profile 2) cursor: `(canonical && after > headSeq)`.
- `chat-connection.ts` needs no change. Its profile 1 branch already restarts
  on `fromSeq > headSeq`, and the fix restores that input.
- Tests: `transcript.spec.ts` (unit), `machine-connection.integration.spec.ts`
  (real `Transcript.attach` joined to `MachineConnection`),
  `session-event-log.spec.ts` (past-head profile 1 expectation updated).
- Can the head go back while the epoch stays the same? Yes, from code reading
  (not run): `legacy-projection.ts` `lines()` truncates a torn last line
  when the log opens, and a deferred append (`deferSync`) is not `datasync`ed
  before the next flush. After an OS crash or power loss the file can end with
  fewer lines, and the epoch in its header line is unchanged. A plain process
  kill does not lose written lines.

## 2. RemoteWorkStore

- `registerConnection` kept `committed`, staged pages and both confirmed maps
  when the same worker reported fewer `authorizedWorkspaces`.
- Fix: filter them, and `sessionCaughtUp`, by the new list (keys are
  `JSON.stringify([machineId, workerId, workspaceId, ...])`).
- Known limit, left as is: leases of a revoked workspace stay in `_leases`
  (`isEnabled` blocks them), and a re-grant on the same generation does not
  fetch the data again until the next refresh. No production code uses the
  store yet.

## 3. Close-out journal

- `curateMemory` added a session to `todo` only just before its own pass.
- Fix: save every session that is not done before the loop, in a new
  `queued=` list. `todo=` keeps its meaning (failed or interrupted), because
  the gated branch reads it back as `earlier`. A first review showed that
  putting unvisited sessions into `todo=` would make a gated, unvisited session
  fail the step after a crash.

## 4. e2e locator

- `reviewFileSection(filePath, side?)`: `side` picks the section by its side
  badge. `hunk-widget-mouse.spec.ts` counts the hunks of the `Working tree`
  section only. Timeout, retry and assertion strength are unchanged.
- The spec was not run: it needs a build of the Electron app and the renderer.
