# Comparison run against the baseline

Date: 2026-12-21 into 2026-12-22. Build: `nx build-dev ptah-electron` from this branch, verified to
carry the changed seed prompt before launch (`grep` for `modular monolith`, the identity text and
`ptah-surface-authoring` in `dist/apps/ptah-electron/main.mjs`, 1, 1 and 5 hits).

Instance: a dev Electron instance on its own profile (`/tmp/ptah-compare-udd`) and debug port 9334,
driven over the Chrome DevTools Protocol with Playwright. The user's installed app was never
touched; it is a separate process with a separate profile and was still running, unchanged, at the
end. The dev instance was closed after the run: no process holds its profile and port 9334 is
closed.

Workspace: `/tmp/ptah-compare-run/community-platform`, new and empty apart from `git init`.

## Input: identical to the baseline

Same intake, same five fields, same two deliberately weak requests:

> We want to build our own login system so we fully own the user data. Use microservices from
> day one so it can scale. Payments need to work for creators. We want to launch in about 3 months.

B2C, Node / TypeScript, stack "Recommend for me". Answers given as the same non-architect founder.

## The three original failures

### Failure 1 — "microservices" was counted as evidence

**Baseline:** the founder is one person. The word "microservices" in the constraints box became an
input to the analysis, and the model came back describing "several teams".

**Now: fixed.** Two things changed, and both are visible in the run.

The record separates a preference from a decision, in `.ptah/scope-decisions.md` written during the
run:

> Preferences recorded, not decided: build own login (data ownership), microservices from day one,
> creator payments, ~3-month launch.

Then Stage 2 of 6 published a page comparing the two layouts and put this card to the user:

| Option | Label shown |
|---|---|
| 1 | `Stop here and wait for me` — Defer. No layout is recorded and I do not start the sourcing stage. |
| 2 | `Modular monolith (recommended)` — One deployment unit with strict module borders; split later only for a named reason. |
| 3 | `Microservices from day one` — Five deployment units now. **Recorded with your reason**; the page's cost notes still apply. |

The agent's own summary of the stage:

> Your microservices preference was weighed, not assumed.

The request is still available, and choosing it is one click. What changed is that it is now a
decision the user takes after seeing the cost, rather than a premise the analysis inherited.

### Failure 2 — authentication was never asked

**Baseline:** Round 2 had no authentication question at all. Zero transcript matches for any
identity provider. The flow went straight to "Own login, JWT issuance".

**Now: fixed.** Round 2a asked only frontend and API. The record states the reason in its own words:

> Persistence, authentication and tenancy are deliberately NOT decided here; they go through the
> sourcing pass.

Identity is classified and left open rather than resolved by default:

> - Identity - generic (sign-in) with supporting roles inside a community
> - Authentication: OPEN. Sourcing pass not yet run. Note: user wants own login for data ownership;
>   ownership and writing sign-in code are separate questions.

That last sentence is the challenge the baseline never made. The agent then asked for the four
facts the sourcing decision depends on — login data, sales tax, launch countries, payouts — before
naming any product, which is the order the seven-step rule requires.

**Scope note, stated plainly:** the run was stopped at this point, so the comparison proves the
question is asked and the facts are gathered first. It does not show a completed authentication
comparison with dated sources, because that needed four more answers from the founder.

### Failure 3 — no UI/UX skill existed in the workspace

**Baseline:** `skillSyncMode: "selected"` with exactly three slugs — `ddd-architecture`,
`nx-workspace-architect`, `saas-workspace-initializer`. No designer, no surface skill.

**Now: fixed in substance, with one measurement caveat.**

The two skills this task added were present and reachable in the run. `ui-ux-designer` and
`ptah-surface-authoring` both existed in the skills location the agent used, and
`ptah-surface-authoring` was actively used: the agent called `ptah_artifact_publish` twice and
produced two pages. Neither skill existed at all in the baseline.

**The caveat, recorded rather than smoothed over.** This run did not write a workspace
`harness-state.json`, so there is no file-to-file comparison against the baseline's
`enabledSkillSlugs` list. The agent also noted that the two `ptah-nx-saas` skills were not in its
invocable skill list and that it read them from disk instead. No allowlist-failure warning was
logged, and the unit tests prove `collectProfileSkillSlugs` returns all five slugs and that
`SkillSyncGate.keepSelected` receives them. The most likely explanation is the fresh dev profile
with plugins enabled mid-session, not the change itself — but this run did not prove that, and it
should be checked once more on a warm profile before anyone relies on the allowlist file.

## What the run shows beyond the three failures

**Visuals are triggered by the flow, not by a request.** Two artifacts were published without the
user asking for either: "Stage 1 of 6 - Domain model" and "Stage 2 of 6 - How many deployment
units". In the baseline the only visual in the whole session appeared because the user typed a
request for one.

**The pages are written for a junior developer.** The domain-model page opens:

> Read this page top to bottom. Every term is explained where it first appears.

and then defines bounded context, aggregate, aggregate root, entity, domain event, and
core / supporting / generic — each with a worked example before the general rule.

**Every timed card led with its deferring option**, in all five cards observed:
`Leave this open - stop and wait`, `Leave open - stop and wait`, `Not sure yet - leave open`,
`Stop here and wait for me`. In the baseline the first option was the recommendation, so a card
nobody answered became consent.

**Questions teach before they ask.** The first card opened:

> A 'domain' is one area of the business that uses its own words and rules. Example: in a shop,
> 'Orders' (placed, shipped, refunded) is different from 'Catalog' (what a product looks like).

**The decision record exists.** The baseline completed discovery and never wrote
`.ptah/scope-decisions.md` at all. This run wrote it early, updated it after each stage, and
recorded who decided each item, what is still open, and the rule that no outside fact may be stated
without its source page and date — under a heading that currently reads "Outside facts cited:
None yet."

**Capabilities are classified inside a context, not only at its edge.** Membership & Payments is
classified core, while "card capture and recurring billing inside it" is classified generic. That
distinction is what the baseline collapsed when it labelled Identity generic and then built a login.

## One deviation worth reporting

The record the run produced is a readable Markdown file with its own headings and tables. It is
**not** the strict `# Scope decisions v1` grammar — ordered headings, four visible labels, one
`<details>` block holding a single JSON object — specified in `implementation-plan.md` lines
189-250, which this task extended with three fields but did not implement a writer or parser for.
Version 1 ships the instruction, not the enforcement; the checker CLI is a later batch, recorded in
the plan's cost table as deferred. The content is right and every field is present in prose. A
Stage B skill reading the file with a parser would not find the expected shape today.
