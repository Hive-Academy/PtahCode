# Brief: revise the delegate-first plan

You did not write the first version. Another lane did. Take it over.

Worktree (work only here): /home/<user>/projects/PtahCode/.claude-worktrees/feat-delegate-first-mode-e3481f1a999e
Read in `.ptah/specs/TASK_2026_2604_e0c2/`: context.md, decisions.md (D5 to D22 are final and win over the
plan and the review), plan-review.md (all findings), implementation-plan.md (the text to revise).
WRITE SET: only implementation-plan.md. Rewrite it in place and shorter. No changelog.

The revised plan must have:
1. Three pull requests (D12) with disjoint batches, complete write sets (review B2, S4, M4) and focused verify
   commands: `node scripts/verify.mjs --exec --task <name> -- npx jest --config <config> --runInBand
   --coverage=false --runTestsByPath <specs>`, and `npx tsc --noEmit --project` for tsconfig.lib.json and
   tsconfig.spec.json.
2. A table of every session entry path (start, continue, resume, recovery, handoff, succession, fork, rewind)
   with the source of the role (S2, S3, D18).
3. The gate as a small state machine: states, events, transitions, and what survives a new prompt, a resume and
   an app restart (B4, S6, D13, D19). Lane outcomes come from the host's lane terminal event and verdict through
   a port (D21), never from parsed tool text.
4. One stored availability snapshot, refreshed in the background, with the exact existing source for lane owners,
   lane health and doubtful readings (S8). A lane near its limit counts as available.
5. The shell rule by target path and command segment (B3, S5, S9, D16), with at least 15 example commands and
   the expected result, including the commands that CLAUDE.md requires.
6. Spawn error causes (D15) with the real error codes and file:line.
7. Failure detection as in D20.
8. The accepted gaps in one short list.
For pull request 1, each batch must be clear enough for a different developer: exact exports, signatures, wiring
points and acceptance tests.

Rules: change no source file. No git commit, push or pull-request command. No nx, npm run verify, build or e2e.
Do not open the Ptah application database. Narrow reads, about 60 tool calls at most.
Finish with: WROTE: <path>, then one line for each review finding that you did not follow, with the reason.
