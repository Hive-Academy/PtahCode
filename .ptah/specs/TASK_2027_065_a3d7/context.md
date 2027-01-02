# Set up the merge queue with required approvals

## Goal

Set up a GitHub merge queue with the agreed required-approval settings.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). The user decided zero required approving reviews on main until they say otherwise on 2 Jan 2027. The main ruleset already has 0 required approvals. This changes repository settings.

## Acceptance

- Required checks and merge_group workflow triggers are in place before the merge queue is enabled; required approvals stay 0.
- The merge queue is enabled on main with 0 required approvals.
- The resulting settings are recorded in the task folder.

## Next step

Add `merge_group` triggers to the required workflows and list the required checks, then enable the queue.
