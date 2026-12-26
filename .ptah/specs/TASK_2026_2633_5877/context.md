# Start a Codex lane after Codex updates itself

## Defect

On 2026-12-26 Codex updated itself from 0.179.0 to 0.180.0 while Ptah was open.
The standalone installer puts each version in its own folder. After that, every
new Codex lane and every Codex review lens failed with
"Codex executable does not match the selected executable".

## Cause

`CliDetectionService` caches the detected path (`releases/0.179.0/...`).
`AgentProcessManager` passes it to the lane as `binaryPath`. The lane selects the
executable again for each launch, found `releases/0.180.0/...`, and refused the
launch because the two paths differ. Nothing cleared the cache after the error.

## Correction

The lane no longer takes a path from detection. `CodexLaneBinaryProbe.resolve()`
has no path parameter. `selectForOpen()` already finds, checks and versions the
executable for each launch, so the old path added no protection. The checks that
one launch uses one executable (`probeAccount`, `open`, `openCatalog`) stay.

The adapter logs the change with the detected and the current version. A test in
`codex-lane-composition.spec.ts` moves Codex between detection and launch. Without
the correction it fails with the reported error.

## Known limit

The provider list shows the old Codex version until the next detection
("Re-detect CLIs", or a restart). This does not affect a launch.
