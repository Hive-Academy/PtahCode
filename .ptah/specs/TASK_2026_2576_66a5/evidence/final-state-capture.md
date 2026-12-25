# Final state of the baseline dev instance — captured 2026-12-21 22:28

## Process state

The dev Electron instance this session started was already down before this capture. Nothing was
stopped, because nothing of ours was running.

| Check | Result |
| ----- | ------ |
| Process with `--user-data-dir=/tmp/ptah-baseline-udd` | none |
| Process with `--remote-debugging-port=9333` | none |
| Listener on port 9333 | none |
| `/tmp/ptah-baseline-udd` | directory exists, empty |
| `/opt/Ptah/ptah-desktop` (the user's installed app) | running, PID 11354, uptime 08:12. **Not touched.** |

## What "New Project needs you" was

It was **not** an `AskUserQuestion` card. The agent ended its turn with four questions written as
prose and then waited. The host shows the attention state for any turn that ends without a reply.

Source: the last assistant entry of `evidence/raw/baseline-session.jsonl`, timestamp `2026-12-21T19:20:35.009Z`,
followed by a `stop_hook_summary` system entry and no further turn.

The four questions, verbatim in substance:

1. **How many services should we launch with?** "Six is a lot to run on a three-month timeline. I
   recommend three: Identity, Billing, and one Community service that also holds the feed, courses
   and notifications. **You still get microservices from day one**, and can split out more later."
2. **How should the services share the database?** One PostgreSQL server, one private schema per
   service.
3. **What percentage is your fee, and who covers Stripe's fees, refunds and disputes?** Deferred to
   the Billing build.
4. **How can people sign in at launch?** "I recommend email and password first, with social sign-in
   later."

The closing instruction was: reply `go` to accept 1, 2 and 4, after which the agent would record
the decisions, design the layout, write the roadmap, scaffold the foundation and propose the AI
team.

## Three findings this capture adds

### F1. The authentication question did arrive, but too late and in the wrong shape

Question 4 above is the first time sign-in was raised with the user. By then the domain model had
already recorded "Own login, JWT issuance" as settled (`evidence/raw/transcript-live-01.txt:43`). The question
asks *which login methods to offer*, not *whether to build the login system*. No option to adopt a
maintained library or a managed provider is named anywhere in the question. The build-or-adopt
decision was never put to the user, even at this late point.

### F2. A second set of hidden vendor defaults, chosen by the agent alone

Verbatim from the same turn:

> **Defaults I chose:** you asked for a stack recommendation, so I picked Angular, NestJS, and
> PostgreSQL with **Prisma and ZenStack**. Nothing is built yet, so these are easy to change.

Prisma and ZenStack also appear inside the recommended tenancy option of Round 2
(`baseline-findings.md` §7, question 5). The user was never offered an alternative to either, and
never asked. "Easy to change" is asserted, not supported: the data-access layer and the row-level
isolation rules are written against both.

### F3. The microservices premise survived its own review

Question 1 reduces six services to three, which looks like a challenge. The sentence that follows
protects the original premise: "You still get microservices from day one." A modular monolith is
not offered here either. This is the same pattern recorded in `baseline-findings.md` §3.1.

## Roadmap

**Roadmap not captured.** The run stopped before the roadmap step. The workspace contains no
roadmap file and no scaffold. The complete file list of
`<baseline-runs>/community-platform`, excluding the three skill directories and the
command files, is:

```
.gitignore
.ptah/design/platform-map.html
.ptah/harness/antigravity.manifest.json
.ptah/harness/claude.manifest.json
.ptah/harness/codex.manifest.json
.ptah/harness/state.json
```

No `package.json`, no `nx.json`, no `apps/`, no `libs/`. Steps 4 (roadmap), 5 (foundation scaffold)
and 6 (AI team) of `buildProcedureSteps` were never reached.

## Files saved by this capture

| File | Source |
| ---- | ------ |
| `evidence/raw/baseline-session.jsonl` | the session transcript of the baseline run, 261 entries, 3.2 MB |
| `evidence/workspace/harness-state.json` | the workspace's own `.ptah/harness/state.json` |
| `evidence/workspace/platform-map.html` | the HTML map the agent published, as written in the workspace |

The screenshots in `evidence/shots/` and the two transcript extracts were already saved during the
run.

`evidence/raw/` and `evidence/shots/` are local only. A raw transcript carries the absolute paths
and account identifiers of the machine it ran on, so this repository is public and does not track
it. The findings quote it; the file itself stays out of Git.
