---
description: Initialize a complete SaaS workspace with NestJS, Nx, and Angular/React — discovery-first Stage A bootstrap.
argument-hint: '[project name]'
---

# Initialize SaaS Workspace

Standalone command that runs Stage A of the `saas-workspace-initializer` skill: discovery, domain + workspace design, roadmap, foundation scaffold, handoff.

## Usage

```
/init-saas                  # New SaaS project
```

## Execution

1. Load the `saas-workspace-initializer` skill from the active plugins.
2. Follow its Stage A contract in order:
   - **Step a) Discovery** — mandatory `AskUserQuestion`. Round 1 asks business questions (what is being built, customer type, core jobs-to-be-done/candidate domains, MVP scope, monetization). Round 2a asks only the two delivery-technology questions (frontend, API), each with a "Recommend for me" option. Persistence, authentication and tenancy are **not** asked here: each is a capability of the Step a2 sourcing pass, decided after its subdomain class is known. Write the deferring option first in every card — the host selects the first option when nobody answers. If the `AskUserQuestion` tool is unavailable in this harness, ask the same questions in plain text and wait for the answers before proceeding. Never answer a discovery question for the user; never proceed while a required question is unanswered.
   - **Step a2) Domain + workspace design** — four ordered parts. (a2.1) Invoke the `ddd-architecture` skill (ptah-core plugin) with the Round 1 answers to name bounded contexts and aggregates, and to classify each context and each capability as core, supporting or generic. (a2.2) Settle the topology: recommend one deployment unit with strictly separated modules, and separate units only for a stated reason. A request for microservices is a goal to weigh, not the answer. (a2.3) Run the sourcing pass over every capability the class does not send straight to "build": state the pattern, collect the facts, decide the vendor class, compare real options with dated sources, recommend conditionally, let the user decide, and only then read the chosen vendor's guidance. (a2.4) Invoke the `nx-workspace-architect` skill with the contexts, the topology, the Round 2a answers and the sourcing outcomes to derive the lib layout and tags. All four outputs seed the roadmap.
   - **Step b) Roadmap** — write `.ptah/roadmap.md` following `saas-workspace-initializer/references/roadmap-format.md`. Derive phases and items from the Step a2 output; the reference file's worked example is illustrative only.
   - **Step c) Foundation scaffold** — scaffold the Nx workspace and only the primitives Stage B depends on, per the skill's foundation table.
   - **Step d) Handoff** — emit the "Foundation complete" block listing the next roadmap items to run via `/orchestrate <slug>` in new chat sessions.
   - **Step e) STOP** — do not implement features beyond the foundation in this session.

## Quick Reference

**Files written** (workspace root):

- `.ptah/scope-decisions.md` — Step a discovery answers and every Step a2 sourcing decision, one section each with chosen value and rationale. A sourcing decision also carries `subdomainClass`, `sourcingRule` and `vendorClass`, and every outside fact carries its source URL and check date.
- `.ptah/roadmap.md` — Step b output, phased checklist with charters.

**Stage B**: every unchecked roadmap item is its own task, run later via `/orchestrate <slug>` or the `plan` phase, in a new chat session.

## Skill Path

`saas-workspace-initializer` (from ptah-nx-saas plugin)
