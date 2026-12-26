# Rules for every research lane

1. Read `context.md` in this folder first. Its "Hypotheses" are unproven: try to disprove them.
2. Research only. Write only your deliverable (and scratch files where your brief allows). Do not edit source files.
3. No `git add`, `commit`, `push`, `stash`, `restore`, `checkout --`, `reset`, `clean`, and no pull-request commands.
4. Do not run `npm run verify`, `nx`, `build`, `serve`, `dev`, `e2e` or `package`. Do not start, stop or kill any Ptah process.
5. Open `~/.ptah/state/*.sqlite` only read-only (`mode=ro`). Do not read credential files (`secrets.json`, `.credentials.json`, auth files).
6. Evidence: every claim has a `file:line`, a command with its output, or a URL. Mark each claim `measured`, `read in code`,
   `documented` or `inferred`. Say "not found" when you find nothing. Do not guess numbers.
7. Electron desktop is the priority host. Shared libraries must also keep working in the VS Code and CLI hosts.
8. Write the deliverable early as a skeleton, then fill it in. Maximum 250 lines. Keep log output filtered.
9. End the deliverable with `## Recommendations` (ranked; each with evidence, expected effect, risk) and `## Open questions`.
10. Call `ptah_agent_report` once before your final message. Reply only `WROTE: <path>` and a one-line headline.
