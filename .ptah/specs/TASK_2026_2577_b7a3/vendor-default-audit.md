# Vendor default audit and decision record survey

Produced by the audit agent for `parity-inventory.md` sections 12 and 13, which the inventory agent
marked NOT COVERED. This file holds the result. Read it together with `parity-inventory.md`.

Scope: `plugins/*/skills/**` (5 plugins, 26 skills), `plugins/*/commands/**`, `.claude/skills/**`
(30 skill directories), `.claude/agents`, `.claude/commands`, `.claude/workflows`, including every
`references/*.md`, `rules/*.md`, `packs/`, `phases/`, `assets/*.ts`, `scripts/*.mjs`.

## Finding that multiplies every other finding

`.claude/skills/<name>` is a byte-identical copy of `plugins/<plugin>/skills/<name>`. Verified with
`diff -rq` for `nestjs-backend-patterns`, `ddd-architecture` and `saas-platform-patterns`, all exit
0. The duplication is **enforced** for the orchestration skill by
`scripts/validate-orchestration-skill.ts:219` (`validateMirror()`, a byte compare of `SKILL_ROOT`
against `MIRROR_ROOT`).

**Every finding below therefore exists twice on disk.** Any fix must land in both copies.

Skills present only under `.claude/skills` with no plugin twin: `angular-component`,
`angular-developer`, `execute-phase-gated-task`, `frontend-design`, `nx-workspace`,
`playwright-cli`, `tailwind-css-patterns`, `typescript-advanced-types`.

## Part A — hidden vendor defaults

### Counts by case

| Case | Meaning | Findings |
| --- | --- | --- |
| 1 | Vendor named as one labeled example among alternatives. Acceptable shape. | 14 |
| 2 | Vendor stated as the default or the recommendation, with no decision step. | 15 |
| 3 | Vendor baked into generated code, dependencies, environment variables, config or scaffold. | 41 |

Case 2 by capability: Prisma 11, Redis 2, Stripe 1, plus one multi-vendor "Recommend for me"
default.

### Worst offenders, in order

| Rank | Skill | Case 2 plus 3 | Why |
| --- | --- | --- | --- |
| 1 | `nestjs-backend-patterns` | 13 | Owns the `PAYMENT_PROVIDER` default, the Clerk, Auth0 and WorkOS environment variable template, and the Prisma plus ZenStack install and scaffold. Its **`SKILL.md:3` description names Prisma**, so the default sits in the always-loaded skill index, not only in a reference file. |
| 2 | `nestjs-deployment` | 12 | Highest raw volume (111 hits). Dockerfile, `docker-compose.yml`, `prisma.config.ts` and the externals package table are all vendor-concrete. The skill has no "which ORM" or "which database" branch anywhere. |
| 3 | `resilient-nestjs-patterns` | 6 | Puts Prisma in a **normative layer-responsibility table** (`references/domain-service-layering.md:42-44`) and imports domain types from `@prisma/client` (`:53-54`). |
| 3 | `saas-workspace-initializer` | 6 | Ships a worked roadmap example with `auth-clerk` as a dependency node (`references/roadmap-format.md:89-95`). Highest-leverage copy-paste surface in the repository. |
| 5 | `saas-platform-patterns` | 5 | Its `SKILL.md` front door is genuinely vendor-neutral. All leakage is in `references/`. |
| 5 | `webhook-architecture` | 5 | Same shape: neutral front door, vendor-concrete references. |
| 7 | `ddd-architecture` | 4 | `references/repository-pattern.md:30-343` offers a Prisma implementation as the **only** concretion for the repository interface. |

### The single worst line

`plugins/ptah-nx-saas/skills/nestjs-backend-patterns/references/third-party-integration.md:51`

```
const provider = configService.get<string>('PAYMENT_PROVIDER', 'stripe');
```

A provider-neutral factory with a vendor hard-coded as its default argument. The surrounding switch
at `:55-69` has correct `case 'stripe'`, `case 'paddle'`, `case 'lemonsqueezy'` peers and an
explicit throw for an unknown provider. The shape is right and `:51` undoes it.

Related, same file: `:260` ships `PAYMENT_PROVIDER=stripe` in an `.env` template with
`PAYMENT_API_KEY=sk_test_xxx` at `:261`, a Stripe key prefix. `:79-105` gives a full `StripeAdapter`
while the Paddle and LemonSqueezy branches get no implementation at all.

### Architectural note, and it is the good news

Almost every case 3 finding sits **behind a correctly abstracted interface**: `IPaymentClient`,
`IExternalAuthProvider`, `OrderRepository`, `IStorageClient`. The abstractions are right. The single
concretion offered for each is always the same vendor.

**The problem is one-sided exemplars, not missing design.** That changes the fix. It is not an
architecture rewrite. It is a second exemplar per interface, plus a decision gate before the
concretion is chosen.

### The pattern to copy, ranked

1. **`saas-workspace-initializer`** is the best in the repository.
   `references/stage-a-workflow.md:5` — "Discovery is not optional and answers are never assumed.
   Ask every choice question through the `AskUserQuestion` tool". `:17` is a hard gate: "Do not
   start Round 2 until every Round 1 question is answered." `:38` is the write-back to
   `.ptah/scope-decisions.md`. `:75` is the override rule. `:80` is the one capability scaffolded
   without a vendor: an auth "provider interface stub (**no concrete provider yet**)".
2. **`dotnet-solution-initializer`** — same shape, cleanest options. `SKILL.md:55-57`: "Data
   access — EF Core / Dapper / None (yet) / Recommend for me".
3. **`ddd-architecture`** — the only skill in the repository that can **refuse to apply itself**.
   `SKILL.md:12`: "DDD is highly context-dependent. ALWAYS discuss with user before implementing",
   followed by a scored warrant table at `:20-32` with an explicit "0-1 | Simple services. Stop."
   **A binding-value gate should use exactly this shape.**
4. **`nx-dotnet-workspace`** `SKILL.md:12` — a downstream skill deferring to an upstream decision
   point rather than re-deciding. That is the cross-skill referencing pattern a decision record
   needs.

### The gap that explains the whole problem

All four of those ask at **Stage A only**. Every skill in the offender table is a **Stage B** skill,
loaded after discovery. **Not one of them reads `.ptah/scope-decisions.md`, and not one carries an
"if you chose X" guard.** The question is asked once and then lost.

This is the precise mechanism the design must fix, and it is narrower than it first looked.

## Part B — does a per-project decision record exist today? No

| Property needed | `.ptah/scope-decisions.md` | task `decisions.md` | `.ptah/analysis/` | `STACK_PROFILES` |
| --- | --- | --- | --- | --- |
| Exists today | No. Convention only, never written in this repository | Yes, 670 instances | Yes, 3 runs | Yes |
| Per project | Yes, in generated workspaces | No, per task | Yes, per workspace | No, static global |
| Records a choice | Yes, prose | Yes, prose | No, detected facts | No, presets |
| Records a status | No | Partly. `pending`/`awaiting` counted only | Partly. Run lifecycle, not decision status | Partly. `monorepoDecision: given\|ask` |
| Keyed by capability | No | No | Partly. `items[].kind`, values `language` and `pattern` only | No |
| Machine-readable | No | Partly. Two integers | **Yes** | **Yes** |

**Nothing is both a decision and machine-readable.** The machine-readable artifacts are
observations and presets. The decision-shaped artifacts are prose, of which code extracts at most a
row count.

Confirmations of detail:

- No code reads `scope-decisions`. A grep across `libs apps tools scripts` for `.ts`, `.mjs` and
  `.js` returned zero hits.
- `libs/backend/task-specs/src/lib/task-digest/task-digest-rules.ts:208` `extractTaskDecisions`
  parses the first Markdown table whose header contains a `#` cell and returns exactly
  `{ rows, pendingUser }`. `:219-222` counts a row as pending when any cell starts with `pending`
  or `awaiting`. **A status vocabulary is already understood by code**, but only as a count.
- No ADR directory exists anywhere outside `node_modules`.
- `libs/backend/platform-core/src/file-settings-keys.ts` holds only LLM provider and model keys.
  It is global user settings in the home directory and structurally cannot hold a per-project
  choice.
- `libs/backend/rpc-handlers/src/lib/harness/config/harness-prompt-builder.service.ts:67`
  `buildClaudeMdContent()` emits no tech stack or decision section at all.

### The pattern the record must reuse

**`.ptah/analysis/**/01-project-profile.md` plus
`libs/backend/agent-generation/src/lib/services/wizard/stack-summary.extractor.ts:11`.**

Human-readable Markdown carrying one fenced JSON block that code parses deterministically:

```
const blockPattern = /```stack-summary\s*\r?\n([\s\S]*?)\r?\n```/g
```

The block holds `{"items":[{"kind":"language","name":"...","evidence":"...","sourcePhase":"..."}]}`.
It is proven end to end: written by a prompt (`wizard/multi-phase-prompts.ts:117,209`), extracted by
that regular expression, stored (`analysis-storage.service.ts:45`), served over RPC
(`libs/shared/src/lib/types/rpc/rpc-setup.types.ts`).

**A fenced `tech-decisions` block with
`{items:[{capability, vendorClass, vendors, binding, choice, reason, status, sources, decidedAt}]}`
reuses the identical mechanism.** The `evidence` and `sourcePhase` field vocabulary is already
right. This validates decision D9 and gives it a concrete, shipped precedent.

### The binding value already exists, at one field

`libs/shared/src/lib/types/stack-profile.types.ts:93` —
`StackWorkspacePlan.monorepoDecision: 'given' | 'ask'`.

Its own documentation at `:74-92`: "`ask` — the tool would be layered on top of native scaffolding,
so the answer depends on the project. `monorepoTool` is then the DEFAULT the agent should carry
into that question, not the outcome." And `:69-72` on `monorepoTool`: "Never a mandate — discovery
asks; this is only what the question defaults to."

**That is the binding value in miniature**: a static table that distinguishes a settled value from a
per-project question, carrying the default as a hint rather than an answer. `:89` records that the
seed prompt already reads this field and that `ask` adds a discovery instruction.

The design should generalize this one field from one dimension to N capabilities, in the same file,
under the same zero-input-output purity rule stated at `stack-profiles.ts:12,15-16`.

Granularity caution: `STACK_PROFILES` works at the language platform level (`node-ts`, `dotnet`,
`python`). Its finest grain is `stackOptions`, which is framework pairs such as
`angular-nestjs`. It says nothing about ORM, payments, auth, email or storage. It is the right home
for the static binding table, not for the per-project record.

### If a decision must reach the model without retrieval

`libs/backend/agent-generation/src/lib/services/analysis-claude-md-linker.ts:16` is the only
existing safe writer into the root `CLAUDE.md`: marker-delimited, hard-link checked (`:48`), atomic
through a temporary file (`:73`), with an abort when the file changed underneath (`:208`). It writes
links and never content today.

## Part C — where a standing check belongs

### ESLint cannot host it

Every repository-local invariant of this kind is a `no-restricted-syntax` AST selector over
TypeScript. The example named in the brief, `no-template-curly-in-migration`, is not a custom rule:
it is a selector at `libs/backend/persistence-sqlite/eslint.config.mjs:30-45`, paired with a Semgrep
rule per its own comment at `:26-27`. The target here is **Markdown prose**, so ESLint is the wrong
tool.

`validate-deps` is also not a fit. It is an Electron dependency and bundle gate that checks that
Electron's `package.json` declares what esbuild externalized. `nx.json:64` defines only its cache
inputs.

### Recommended host

**A new `tools/vendor-default-audit/`, cloned from `tools/ui-class-audit/`.**

`tools/ui-class-audit/project.json` is the closest structural analogue: `"tags": ["type:tool"]`,
`implicitDependencies`, a `lint` target through `nx:run-commands` with `inputs` naming the content
globs it scans, and an `update-baseline` target with `cache: false`. The new tool would take
`inputs: ["{workspaceRoot}/plugins/*/skills/**/*.md", "{workspaceRoot}/.claude/skills/**/*.md"]` and
ratchet per-file case 2 and case 3 counts downward as skills are fixed.

It sits beside the three existing baseline ratchets in `.github/workflows/ci.yml`:
`tools/degradation-audit/` (`:95-98`), `tools/role-census/` (`:99-102`) and `tools/ui-class-audit/`
(`:115-`).

The reason for a dedicated tool rather than a lint rule is already written in that workflow at
`:111-114`: "`nx affected -t lint` skips this project when Nx does not see it as affected, so run it
on every PR, with its own spec first: a broken detector must not silently pass." **Markdown in
`plugins/` is in no library's lint graph**, so an affected-only gate would miss every skill edit.

### Cheaper alternative, if no new project is wanted

Extend `scripts/validate-orchestration-skill.ts`, already green in CI at
`.github/workflows/ci.yml:104` through `npm run validate-skill` (`package.json:48`). It already:

- walks skill Markdown (`getSkillMarkdownFiles:596`) and parses frontmatter with `gray-matter`;
- **has `maskFences(body)` at `:281`, which already knows how to ignore fenced code blocks when
  scanning prose.** That is the single hardest part of this check: telling case 2 ("Stripe is the
  default", prose) from case 3 (`import Stripe`, an illustrative snippet);
- has `validateMirror():219`, which is how a fix is stopped from landing in `plugins/` but not in
  `.claude/skills/`;
- types errors as `'syntax' | 'reference' | 'content' | 'consistency'` at `:35` with a `suggestion`
  field at `:38`, so a `'vendor'` type slots straight in, and a `validateVendorDefaults()` entry
  joins the composition list at `:1201-1206`.

**Its one blocker is scope.** `SKILL_ROOT:149` is hard-coded to
`plugins/ptah-core/skills/orchestration` and `MIRROR_ROOT:170` to `.claude/skills/orchestration`. It
validates one skill. Generalizing those roots to `plugins/*/skills/*` is the prerequisite, and it
would be the first time any gate looked at `nestjs-backend-patterns` or `nestjs-deployment` at all.

## Could not verify

- `diff -rq` ran on 3 of about 18 overlapping mirror pairs, plus `orchestration`, which
  `validateMirror()` enforces. Byte-identity of the rest is inferred from identical match counts.
- `.ptah/analysis/*/manifest.json` is git-ignored, so the reported schema is from this machine only.
  `version: 4` may not be the shipped shape.
- No gate was executed. Every claim about what a gate checks comes from reading the script and the
  config, not from running it.
- The raw per-skill counts include non-vendor matches such as the identifier `this.prisma` and the
  type `PrismaService`. The case tables are the deduplicated ground truth.
- `.claude/skills/angular-developer/references/cli.md:83` ("# Example for Firebase") is judged
  borderline between case 1 and case 3 from the single line only.
