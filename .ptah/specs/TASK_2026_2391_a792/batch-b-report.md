# Batch B report: findings panel, finding card, runs list

## Files (all under libs/frontend/review-runs-ui/src/lib/)
- CREATED findings/review-finding-style.ts (severity/triage/verification styles)
- CREATED findings/review-finding-style.spec.ts (verification labels, distinct severity accents)
- MODIFIED findings/review-findings-panel.component.ts, findings/review-finding-card.component.ts, components/review-runs-list.component.ts (restyle, by predecessor)
- MODIFIED specs: components/review-runs-list.component.spec.ts (separate status "Failed" and trigger "Poll" assertions), findings/review-findings-panel.component.spec.ts (muted zero tile vs non-zero, bar absent/present, "Showing 1 of 1", full total sentence), findings/review-finding-card.component.spec.ts (both verification labels with raw value in title, "90%" + "confidence", Critical `border-l-state-err`)

## API confirmation
- `LucideIconData` is exported by lucide-angular (tsc passes with the type import).
- `ptah-stat` inputs `tone` (PtahChartTone) and `valueTone` (PtahStatValueTone, includes 'muted' and chart tones), `layout="tile"`, `appearance` exist; `ptahStatIcon` slot exists. `ptah-stacked-bar` takes `segments` (PtahChartSegment: label/value/color) and `label`. `ptah-meter` takes required value/max/label. No mismatches; no source fixes needed.

## Decisions
- Card spec view is flat (`view.verification`), so the test overrides that field.
- ESLint reports only 36 warnings (explicit-member-accessibility, pre-existing style in these files), 0 errors; left as is.

## Commands (worktree root; logs in .ptah/tmp/batch-b-*.log)
- `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <panel, card, runs-list, style specs>`: 4 suites passed, 20/20 tests passed.
- `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json`: exit 0, no errors (including detail files at time of run).
- `npx eslint <Batch B source + specs>`: exit 0, 0 errors, 36 warnings.

## Open items
- Inbox row padding left at the shared directive's py-2.5 (not overridden to py-3, to avoid class conflict).
- `typecheck-templates` and screenshots not run (lane rules).
