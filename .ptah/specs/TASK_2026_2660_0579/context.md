# Robustness of skill draft storage

Follow-ups from the review of #2187 (TASK_2026_2650_dd2e). Not part of that pull request.

- A symlinked plugins folder (for example a dotfiles setup) makes every accept refuse. Allow a symlinked plugins root, and keep the check that every child path stays inside its real path.
- While accept writes SKILL.md, a scan can briefly read an empty or partial file. Write to a temp name in the same folder and link it into place without overwriting.
- Drafts have no expiry. Drafts of workspaces that are not open count toward the stored limit and cannot be cleared in the UI. Add an expiry and a way to clear them.
- The drafts lock works inside one process only. A second host on the same home folder can interleave. Use a file lock.
