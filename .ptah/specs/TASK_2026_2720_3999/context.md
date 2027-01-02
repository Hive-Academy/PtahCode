# TASK_2026_2720_3999: Visual reports page kit and report templates

Relates to TASK_2026_2646_36a8 (design.md section 10, level 1).

## Scope of this PR (PR 2)
- `page-kit.html` plus four report templates (`report-status`, `report-review`,
  `report-comparison`, `report-plan`) in the skill `ptah-surface-authoring`.
- The agent copies a template, edits one `const DATA` object, and publishes it with `path`.
- The CSS, the render script and the theme bridge are byte-identical in all five files; a spec
  checks it, and checks that the render code never parses data as HTML.
- `report-template.html` became `report-status.html`.

## Not in this PR
Live data sources (`$sessions`, `$prs`, `$ci`), `ptah_report_data`, wider `$tests` detection
(PR 3), template publish and in-place update (later PRs).
