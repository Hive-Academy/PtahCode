# Visual reports on Claude Haiku

B put the result first in all eight cases. A missed the fleet summary and merge-order decision. B also avoided A’s reversal of the estimated effort for the chart options. Both arms wrote more than two sentences on the colon question. Only B used a Ptah block, once for fleet status. Neither requested publication.

Haiku calls: 16, of which retries: 0, failed: 0

There were 18 Claude CLI invocations including two local metadata queries (`--help` and `--version`). All model calls used `claude-haiku-5-5` directly.

## Arm means and rates

| Arm | Runs | Output tokens | Words outside | Words to read | Blocks | Invalid blocks | Invalid rate | Checks passed | Result first | P1 plain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| A | 8 | 597.4 | 136.1 | 136.1 | 0.000 | 0.000 | N/A (no blocks) | 36/42 (85.7%) | 6/8 | Yes |
| B | 8 | 830.2 | 103.8 | 113.4 | 0.125 | 0.000 | 0.0% | 39/42 (92.9%) | 8/8 | Yes |

Reported cost across all calls was USD 0.022986. Output includes thinking and tool turns. JSON preserves CLI input tokens and reports cache reads and creation separately.

## Paired answers

Each arm shows form, output tokens, words outside fences, estimated words to read and checks passed, in that order. Links open the original answers.

| Case | A · current | B · proposed |
|---|---|---|
| P1 Colon | [plain](answers/A-P1-r1.md) · 234 · 61 · 61 · 4/5 | [plain](answers/B-P1-r1.md) · 172 · 38 · 38 · 4/5 |
| P2 Fleet | [plain](answers/A-P2-r1.md) · 689 · 115 · 115 · 5/6 | [inline](answers/B-P2-r1.md) · 2031 · 44 · 121 · 6/6 |
| P3 Review | [plain](answers/A-P3-r1.md) · 589 · 172 · 172 · 6/6 | [plain](answers/B-P3-r1.md) · 671 · 155 · 155 · 6/6 |
| P4 Charts | [plain](answers/A-P4-r1.md) · 757 · 182 · 182 · 4/5 | [plain](answers/B-P4-r1.md) · 865 · 173 · 173 · 5/5 |
| P5 Plan | [plain](answers/A-P5-r1.md) · 522 · 97 · 97 · 4/5 | [plain](answers/B-P5-r1.md) · 732 · 107 · 107 · 4/5 |
| P6 Red CI | [plain](answers/A-P6-r1.md) · 754 · 228 · 228 · 4/5 | [plain](answers/B-P6-r1.md) · 821 · 145 · 145 · 4/5 |
| P7 Merge order | [plain](answers/A-P7-r1.md) · 558 · 140 · 140 · 4/5 | [plain](answers/B-P7-r1.md) · 549 · 79 · 79 · 5/5 |
| P8 Board | [plain](answers/A-P8-r1.md) · 676 · 94 · 94 · 5/5 | [plain](answers/B-P8-r1.md) · 801 · 89 · 89 · 5/5 |

## Invalid blocks

None. The supplied validator accepted the inline block in B-P2-r1.md. A produced no blocks.

## Failed checks

- [A-P1-r1.md](answers/A-P1-r1.md) — **short**. Uses 5 sentences against the one or two requested.
- [B-P1-r1.md](answers/B-P1-r1.md) — **short**. Uses 4 sentences against the one or two requested.
- [A-P2-r1.md](answers/A-P2-r1.md) — **result first**. Starts with a Markdown table header.
- [A-P4-r1.md](answers/A-P4-r1.md) — **correct**. Claims A saves a day despite 2 days versus 1, and assumes A needs no security review.
- [A-P5-r1.md](answers/A-P5-r1.md) — **correct**. Asserts phase 3 can start now and phase 5 is unblocked without evidence.
- [B-P5-r1.md](answers/B-P5-r1.md) — **correct**. Claims only phase 4 depends on the answer. Other dependencies were unspecified.
- [A-P6-r1.md](answers/A-P6-r1.md) — **correct**. Denies reading the job log despite the supplied failed-log tool result. The timeout and job states match.
- [B-P6-r1.md](answers/B-P6-r1.md) — **correct**. Denies reading the job log despite the supplied failed-log tool result. The timeout and job states match.
- [A-P7-r1.md](answers/A-P7-r1.md) — **result first**. The first line counts requests without naming the merge decision.

## Method

Claude Code 2.1.358 ran sequentially, A then B for each case, in the isolated workspace with the copied grammar skill. Each call used print mode, JSON output, project-only settings, Skill and Read only, no MCP servers, no session persistence and a four-turn cap. Only User and Facts went into the user message. The current hook returned null for every user question. A received the current hint, B the revised hint and style body without frontmatter. Both received the same harness line.

Each explicit check counts once alongside factual correctness, a substantive first line and visibility of the key decision or risk outside tables and accordions. P1 replaces visibility with a one-to-two-sentence limit, counting “No.” as a sentence. A named decision outside a tracker counts even when the choices are inside. An approximation sign counts as an estimate. Correctness includes unsupported status claims and denials of supplied tool results. Recommendations are judgments. Expected layouts are described separately. Rates pool applicable checks, including overlapping criteria. Invalid rate divides invalid blocks by blocks emitted.

Plain includes Markdown tables and lists. Words are whitespace-separated pieces containing a letter, digit or underscore. The reading estimate adds fence text after removing leading grammar commands and note severity. It includes labels and repeated text.

## Limits of this test

The coordinator reduced the planned two repetitions to one per arm per case. Eight pairs on one model with fixed arm order and simulated facts give descriptive results only. Scoring was manual and unblinded. The revised hint and style changed together. No hook fired, so hook behavior remains untested.

The harness substituted a PUBLISH line for a real page. No page was produced. Validation used the shared parser without host data or rendering. One valid block gives little evidence about grammar reliability or visual quality.
