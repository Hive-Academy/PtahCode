# Context: Fix skill install with a website-published skill and Create skill in a new workspace (TASK_2026_2664_7628)

GitHub issue: #1996. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

(1) The skill name check expects exactly three parts (`owner/repo/skill`), so a skill published from a website (for example `developer.paddle.com/paddle-webhooks`) fails the preview of the whole selection with the generic "Could not preview skills. Try again.". (2) Create skill does not add the new skill to the workspace skill selection, so it fails when that selection is empty. Both hide the real reason from the user.

## Where in the code

- libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts (skill name check)
- libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts registerCreateSkill

## Acceptance

1. A website-published skill can be previewed and installed together with other skills; an unsupported skill is reported by name and does not block the others.
2. Create skill works in a workspace with an empty skill selection and adds the new skill to it.
3. The user sees the real reason when a skill cannot be installed.
4. Specs cover both cases.

## Priority

P2, high value.
