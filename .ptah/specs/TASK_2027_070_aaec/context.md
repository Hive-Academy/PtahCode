# Increase memory index bar contrast in the light theme

## Goal

Raise the contrast of the progress bars in libs/frontend/chat/src/lib/settings/memory-index-progress.component.ts (lines 68-69) to WCAG 1.4.11, which needs 3:1. Measured in the light theme: fill against track about 1.05:1, against background about 1.43:1.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). Found in the visual check of TASK_2027_050_0d07; the defect predates that task.

## Acceptance

- In the light theme the bar reaches at least 3:1 where WCAG 1.4.11 applies.
- At the same progress value, measure fill against track and background in the dark theme before and after the change. Neither ratio decreases.
- Visual check in both themes; pull request CI passes.

## Next step

Choose theme colours for the progress element and measure them.
