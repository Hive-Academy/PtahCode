# Batch A tests (part 2)

Files: new review-stage-visuals.spec.ts, new review-lens-table.component.spec.ts, extra cases in review-stage-card.component.spec.ts (all under libs/frontend/review-runs-ui/src/lib/components/detail/).

Verification: jest (3 suites) pass, log .ptah/tmp/batch-a-tests.log; eslint on the 3 specs clean (see run).

Bugs vs design-spec R2/R4/R7: none found. Observations:
- stageMeterTone maps 'superseded' to neutral while STAGE_STATUS/node map it to warning/need (pinned in the spec as current behavior).
- Zero-duration lenses (max 0) draw no meter, as specified.
