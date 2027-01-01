# Follow-ups for superseded lane cards

Comes from PR #2253 (task TASK_2027_008_481d). Not part of that PR.

1. **Origin flag.** After a reload, history derives the peer label of a notice from its envelope,
   because the CLI transcript holds no origin. The sender check (`senderFits`) cannot hold there,
   so a forged envelope in a reloaded session passes. Carry an "origin known" flag from
   `session-replay.service.ts` through agent-sdk, shared and chat, and treat an unknown origin as
   not fitting.
2. **Ptah CLI sessions.** Their live peer label is `unverified peer "name"`, which never equals
   the label an envelope names, so their cards never clear (safe direction). Give them a label
   that the check can compare.
3. **Lane text for a file found outside the task folder.** The generic `unverified` Next line of a
   lane envelope does not mention it; only the deliverable line says "check by hand".
Not in this task: the intermittent Windows real-git spec
(`git-info.service.worktrees.real-git.spec.ts:130`) is owned by session ac4cedff.

Status stays `backlog` until PR #2253 is merged. Do this work in a new session and branch, not on
`fix/lane-report-stale-cards`.
