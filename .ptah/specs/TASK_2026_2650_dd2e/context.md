# TASK_2026_2650_dd2e — Require approval for agent-created skills

## Feature

A skill that an agent creates with `ptah_harness_create_skill` (or `ptah.harness.createSkill`)
becomes a draft. The user reads the draft in the Skills page and accepts or discards it. Only an
accepted draft is installed and loaded by sessions. The agent gets an immediate answer and keeps
working.

## Design

1. `createSkill` validates the name, scope, tools and destination, then saves a draft JSON in
   `~/.ptah/skill-drafts/<draftId>.json` (folder 0700, file 0600, atomic write). It does not write
   `SKILL.md` and does not reconcile. It returns `status: 'pending-review'` and tells the agent not
   to wait, retry or write the file itself.
2. A draft stores the exact `SKILL.md` bytes, the resolved destination, the canonical workspace
   root, the proposing host session and a SHA-256 over all shown fields (name, description, tools,
   scope, workspace, destination, content).
3. RPC: `harness:skill-drafts-list` and `harness:skill-draft-discard` (host-only, like accept),
   `harness:skill-draft-accept` (host-only). Accept (`HarnessRpcHandlers.acceptSkillDraft`) reads
   the draft once, checks the hash the screen sent, checks the open workspace and the destination,
   and writes with exclusive create. It never overwrites an existing skill in either scope.
4. A newer draft for the same skill replaces the older one; the older review can no longer be
   accepted. Push `harness:skill-drafts-changed` refreshes the page.
5. Skills page: "Waiting for your review" shows name, destination in words and as a path, the
   proposer, tools, and the full content as plain text with hidden characters made visible.
   Accept is enabled only after the user opened the full content of that exact draft; nothing is
   preselected; remote clients load no drafts and show no section; Accept is disabled when a skill with that name exists.
6. Limits: 5 pending drafts per session (drafts without a session share one limit), 20 in total,
   64 KB per draft.
7. User-made skills (`harness:create-skill`, onboarding drafts, the skill-creator workflow) are
   unchanged.

## Notes

- A later shared host check for desktop control will wrap `acceptSkillDraft`.
- An agent that writes files directly (shell or editor tools) can still create skill files in any
  folder the user can write. That is outside this feature.

## Verification

Focused Jest, lint and typecheck for the changed projects; renderer template typecheck; Electron
screenshots of the review section in dark and light themes (`skill-drafts.shot.ts`).
