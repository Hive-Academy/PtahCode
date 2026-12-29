# Three dev Electron runs, against the baseline

Budget: at most three full runs, as authorized. All three are used and all three are
closed. The installed Ptah application was never touched.

| Run | Scenario | Profile and port | Closed |
| --- | -------- | ---------------- | ------ |
| 1 | Community platform, risky requests (own login, microservices) | own profile, port 9334 | yes |
| 2 | Community platform, accept-all path | own profile, port 9335 | yes |
| 3 | .NET smoke, internal logistics tool | own profile, port 9336 | yes |

Each run checked first that no dev instance was open and that every debug port was
closed. After each run the processes were stopped and both facts verified again.

## The three baseline failures

| Baseline failure | Run 1 | Run 2 | Run 3 |
| ---------------- | ----- | ----- | ----- |
| A microservices preference counted as evidence | fixed | fixed | not applicable |
| Authentication never asked, yet "own login" assigned | fixed | fixed | fixed |
| No UI or UX skill reached the workspace | fixed | fixed | not applicable |

Run 3 is a .NET internal tool, so it reaches neither a topology card nor the design
stage inside the part of the flow that was driven.

## What run 2 proves, with quotations

**Pages are published by the flow, never on request.** Four artifacts appeared without
any user asking: `Stage 1 of 7: Business discovery`, `Stage 1 of 7: Round 2, frontend
and API`, `Stage 2 of 7: Domain model, bounded contexts`, `Stage 3 of 7: Deployment
units`, `Stage 4 of 7: Sourcing, the pattern and the facts I need`. The denominator is
counted, not fixed: seven stages apply to this project.

Round 1 and Round 2 both sit inside stage 1, so `Stage 1 of 7` appears twice with
different subtitles. The number advances from stage 2 onward. This is one stage with
two question rounds, not a numbering defect.

**Every card leads with an option that waits.** Five cards, five deferring first
options: `Leave the domains open`, `Leave the MVP open`, `Leave this open` (frontend),
`Leave this open` (API), `Leave this open` (countries).

**Going deeper costs one click.** Every card that carried a recommendation also offered
`Explain this first` as its second option, with the text "Nothing is decided by picking
this."

**The recommendation is labelled and never first.** `Angular (recommended)` and
`NestJS (recommended)` both sit third, behind the waiting option and the explain option.

**Round 2 asks only the frontend and the API.** The flow then said: "Discovery is
settled for the domain model. Persistence, login and tenancy go to the sourcing pass."

**A microservices request is weighed, not obeyed.** The topology card offered
`One modular monolith (recommended)` and `Microservices from day one`, the second
reading "Costs are on the Stage 3 page, and you asked for this."

**Facts come before products.** The sourcing stage asked four facts — countries, scale,
sign-in, currency — with the merchant-of-record pattern explained on the page first. No
product was named at that point.

**The record carries a status.** `.ptah/scope-decisions.md` was written and then edited
in place. Its own header reads:

> Status key: `accepted` (you chose it), `proposed` (came back with only the first
> option, unconfirmed), `open` (not yet chosen).

Login, persistence and tenancy are each recorded `open` with the reason "Sourcing
decision". The payment provider row records the vendor class "payment processor against
a merchant of record" with no product. The topology row records the override of the
microservices request with its reason.

## What run 3 proves

**The .NET branch asks its own four questions:** frontend, target framework, test
framework and Nx. Persistence and authentication are deferred, as the flow stated:
"Persistence and authentication go to the sourcing pass, once the domain model exists."

**The target framework card no longer hides a default.** It now reads:

1. `Not sure yet` — "Leave the version open. Nothing in the domain depends on it yet."
2. `net8.0 (Recommended)` — the recommendation, labelled, second.
3. `net9.0`
4. `net10.0` — "Check the .NET support policy page before committing."

Before the fix this card led with `Recommend for me`, so a timed-out or undelivered card
selected net8.0 in silence.

**An unanswered card is treated as unanswered.** When the four Round 2 questions came
back carrying only their first option, the flow said:

> All four Round 2 answers came back as "Not sure yet", the deferring option. I'm
> treating them as unanswered and won't proceed on them. The domain model needs only
> Round 1, so I can start on it now.

This is the behaviour the whole option-order rule exists to produce. The flow neither
invented a default nor stalled: it continued with what it legitimately had.

**Missing tooling is reported, not worked around.** The machine has no .NET SDK. The
flow reported "dotnet: command not found", named the download page, and said "I won't
scaffold anything until you confirm it's installed", then continued with discovery,
which needs no SDK.

## Limits of these runs, stated plainly

- **Run 3 does not exercise the `dotnet-solution-initializer` skill.** The `dotnet` and
  `dotnet-template-engine` plugins are not installed on this machine, and the flow said
  so. Run 3 therefore validates the seed prompt's .NET branch, including the target
  framework card above, but the skill file's own edits — the six reordered cards, the
  four-part Step a2, the recorded-decision scaffold triggers — are covered by review and
  by reading, not by execution.
- **No run reached the roadmap or the scaffold.** Each was stopped once it had shown
  what it was launched to show. The roadmap page and the AI-team step are unverified by
  execution in all three runs.
- **The record is Markdown, not the strict grammar.** Both runs that wrote
  `.ptah/scope-decisions.md` produced a readable table with the right columns, including
  the status column. Version 1 ships the instruction, not a checker that enforces the
  `# Scope decisions v1` fenced grammar.
- **Run 2 did not reach a published design page.** The sourcing stage was the last one
  driven.
- **Run 3's answers to the frontend and version cards did not persist** through the
  submit. That is what produced the all-unanswered result quoted above. The result is
  the evidence that matters, but it means run 3 did not test a completed .NET Round 2.
