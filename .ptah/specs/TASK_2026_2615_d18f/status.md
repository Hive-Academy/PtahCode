# Status: TASK_2026_2615_d18f (issue 1787, review canvas scroll speed)

## Cause

The defect is in the e2e harness, not in the app.
`UiDriver.seedStartupConfig()` replaced the `get-startup-config` responder and
dropped its `gpuCompositing` field. The preload then used `hardware`. On a
runner without a GPU, the software-compositing guard did not turn the glass
backdrop filters off, so the perf spec measured the blur path.

## Fix

- `ui-driver.ts`: the seeded responder keeps the `gpuCompositing` value of the app.
- `startup-config.spec.ts`: a test checks that the seed keeps the value. It
  failed before the fix and passes after it.
- `review-canvas-large.spec.ts`: the log line prints the GPU status and the
  applied mode. The comment documents the CI threshold (50 fps).

## Local measurements

Full 150 s sweep, 200 files, device scale factor 1, three rounds each.

| Configuration | Renderer mode | fps | Median |
| --- | --- | --- | --- |
| No GPU, before the fix | hardware | 39.1, 35.9, 38.1 | 38.1 |
| No GPU, after the fix | software | 56.0, 55.0, 58.5 | 56.0 |
| No GPU, theme without glass | software | 59.8, 59.9, 59.9 | 59.9 |
| GPU | hardware | 59.8, 59.7, 47.5 | 59.7 |

One GPU round measured 47.5 fps with a 1017 ms worst frame. The cause of that
round is not known. The unchanged spec limit is 50 fps.

## Open

- One manual run of `electron-e2e.yml` with `run_perf=true` on the branch.
- Issue 1787 asks for three nightly passes on `main` in sequence.
