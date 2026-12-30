# Context: Keep skill grades correct during the harvest (TASK_2026_2681_b2e7)

GitHub issue: #2066, #2067, #2068. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

#2066: a harvest with no attribution still prunes existing grades. #2067: the Task tool event records a subagent source without a run id next to the stop event with a run id, and the duplicate suppresses the grade. #2068: when the newest review file has no recognized verdict, an older round decides.

## Where in the code

- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts:853-868`
- `libs/backend/skill-synthesis/src/lib/triggers/skill-trigger.service.ts:97-102,122-133`
- `libs/backend/skill-synthesis/src/lib/spec-extractor.ts:320-329`

## Acceptance

1. An empty harvest does not remove existing grades.
2. Duplicate subagent events merge into one record that keeps the run id.
3. A newest review file with no recognized verdict blocks older rounds and is reported.
4. Specs cover each case.

## Priority

P3, medium value.
