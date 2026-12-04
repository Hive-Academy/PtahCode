# Batch C1 report - rule-based task classifier (R30)

Status: done. 30/30 tests pass, tsc exit 0, eslint exit 0.

## Changes
- CREATED `libs/backend/lane-routing/src/lib/scope/rule-classifier.ts`. It holds the pure `classifyByRules(text, counts?)`, which follows the plan signature exactly. It also exports `RuleTaskType`, `RuleDepth`, `RuleMentionCounts`, `RuleClassification`, `TYPE_RULES` (`as const satisfies readonly TypeRule[]`), `FALLBACK_TYPE` and `DEFAULT_DEPTH`. The file has no DI, no I/O, no clock and no randomness. Regexes are compiled once when the module loads. Types come from `@ptah-extension/shared` (`TASK_TYPES`, type-only import) and `../contracts/route-decide-args.schema` (`DEPTHS`, type-only import).
- CREATED `libs/backend/lane-routing/src/lib/scope/rule-classifier.spec.ts`. It holds the 16 plan fixtures as one `it.each`, plus tests for precedence, whole-word matching, empty input, casing and punctuation, counts override, question form and determinism.
- No other file was touched.

## Rule table
Precedence is the order below. The first row with a match wins. Matching is on whole words and ignores case (lookarounds `(?<![\w])…(?![\w])`). A space inside a phrase matches any run of whitespace.

| # | Type | Words |
| - | ---- | ----- |
| 1 | SAAS_INIT | new saas, multi-tenant, multitenant, scaffold workspace |
| 2 | DEVOPS | ci/cd, pipeline(s), docker, kubernetes, k8s, deploy, deploys, deployed, deploying, deployment |
| 3 | CREATIVE | landing page, marketing, brand, branding, visual(s) |
| 4 | FEATURE | implement(s/ing/ation), add(s/ed/ing), create(s/ing), build(s/ing) |
| 5 | BUGFIX | fix(es/ed/ing), bug(s), error(s), issue(s), crash(es) |
| 6 | REFACTORING | refactor(s/ing), improve(s/ing), optimize, optimise, optimizing |
| 7 | DOCUMENTATION | document(s/ed), documentation, readme, guide(s) |
| 8 | RESEARCH | research, investigate, investigating, analyze, analyse, analysis |

- Fallback type when no row matches on an engineering turn: `FEATURE`.
- Depth, first match wins:
  - libraries >= 2 or files >= 5 → Full
  - files 2-4 → Partial
  - files === 1 → Minimal
  - otherwise `DEFAULT_DEPTH`: SAAS_INIT, CREATIVE and FEATURE get Full; DEVOPS, REFACTORING, DOCUMENTATION and RESEARCH get Partial; BUGFIX gets Minimal.
- Counts: a supplied finite, non-negative number wins. Otherwise the classifier counts:
  - files: distinct tokens matching `[\w./-]+\.(ts|tsx|js|mjs|json|md|html|scss|css|py|yml|yaml)`
  - libraries: distinct prefixes `libs/<a>/<b>` or `apps/<a>`
  - Both counts are case-insensitive.
- Engineering is `yes` when any of these holds:
  - a row matched,
  - files > 0 or libraries > 0,
  - the text is non-empty, is not a question, and has a code token or an engineering noun. Code tokens are snake_case, camelCase, a backtick span, or a path with 2 or more slashes. The nouns are the plan's 21-noun list.

  A question is trimmed text that ends in `?` or starts with one of what|why|how|who|when|where|which|is|are|does|do|can|could|should. Otherwise engineering is `no`, and `taskType`, `depth` and `matchedKeyword` are all null.
- `matchedKeyword` is the first word, in row order, of the winning row that appears in the text.

## Tests
- Fixtures 1-16 from the plan, all passing. Fixture 1 (the context request) gives FEATURE / Full. Fixtures 2-4 (non-engineering) give no / null / null.
- Extra tests:
  - precedence, 3 cases: DEVOPS over BUGFIX, FEATURE over BUGFIX/DOCUMENTATION, REFACTORING over DOCUMENTATION
  - whole words: `address`, `prefix`, `rebuilding`
  - empty input ×3
  - casing and punctuation ×6
  - counts override and invalid counts
  - question form with a matched row
  - determinism
- Total 30 tests, 30 passed.

## Verification
1. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/scope/rule-classifier.spec.ts`
   ```
   PASS lane-routing libs/backend/lane-routing/src/lib/scope/rule-classifier.spec.ts
   Test Suites: 1 passed, 1 total
   Tests:       30 passed, 30 total
   Time:        2.432 s
   ```
2. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` gave no output, `TSC EXIT: 0`. It showed no errors in `matrix/*` either.
3. `npx eslint libs/backend/lane-routing/src/lib/scope/rule-classifier.ts libs/backend/lane-routing/src/lib/scope/rule-classifier.spec.ts` gave no output, `ESLINT EXIT: 0`.

## Exports needed
Add to `libs/backend/lane-routing/src/index.ts` next to the scope exports:
```ts
export {
  classifyByRules,
  TYPE_RULES,
  FALLBACK_TYPE,
  DEFAULT_DEPTH,
  type RuleClassification,
  type RuleMentionCounts,
  type RuleTaskType,
  type RuleDepth,
} from './lib/scope/rule-classifier';
```

## Decisions
- **Fixture 1 text.** The plan gives the context request only in short form ("Make host lane routing automatic ... start a local model load."). No file in the task folder holds the full text. I built it from the `task.md` title, the context.md user request, the measured code token `ptah_agent_spawn` and "Do not start a local model load". Options were to invent free text or to build it from these task sources; I chose the task sources. It matches no type row and holds the code token, so it gives FEATURE / Full as the plan's "Why" column says. Reversible: the coordinator can swap in the exact brief.
- **"A path" as a code token.** A file token, a library prefix, or a token with 2 or more slashes. This keeps `and/or` and `ci/cd` from counting as code. Reversible.
- **camelCase detection depends on casing.** This is the only signal that needs the original casing. The casing tests cover inputs whose signals do not depend on it: keywords, nouns, snake_case, files and backticks. Reversible.
- **Invalid supplied counts.** A count that is NaN, Infinity or negative is treated as absent, and the classifier counts from the text instead. Reversible.
- **Questions with a matched row** stay engineering, following the plan's engineering rule ("yes when a type row matched").

## Not done
- `index.ts` export: left to the coordinator, as instructed.
- Batch C2 (wiring the classifier into the reminder): out of scope.
