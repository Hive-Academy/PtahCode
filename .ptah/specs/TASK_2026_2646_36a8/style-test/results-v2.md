# Visual reports v2 on Claude Haiku

B2 used five inline blocks, up from one in B and zero in A. All passed the parser. The extra blocks did not improve the check pass rate over B. P1 still exceeded two sentences, and P6 used prose for CI results.

All four examples passed the supplied parser before the first B2 call.

Haiku calls this step: 8, retries 0, failed 0

Running total across both steps is 16 + 8 = 24 Haiku calls. Only B2 ran this step. A and B come from [the first test](results.json).

## Arm means and rates

| Arm | Runs | Output tokens | Words outside | Words to read | Blocks | Invalid blocks | Invalid rate | Checks passed | Result first | P1 plain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| A | 8 | 597.4 | 136.1 | 136.1 | 0.000 | 0.000 | N/A (no blocks) | 36/42 (85.7%) | 6/8 | Yes |
| B (v1) | 8 | 830.2 | 103.8 | 113.4 | 0.125 | 0.000 | 0.0% | 39/42 (92.9%) | 8/8 | Yes |
| B2 (v2) | 8 | 881.4 | 69.9 | 109.0 | 0.625 | 0.000 | 0.0% | 36/42 (85.7%) | 7/8 | Yes |

## Form and checks passed

| Case | A | B (v1) | B2 (v2) |
|---|---|---|---|
| P1 Colon | [plain](answers/A-P1-r1.md) · 4/5 | [plain](answers/B-P1-r1.md) · 4/5 | [plain](answers/B2-P1-r1.md) · 4/5 |
| P2 Fleet | [plain](answers/A-P2-r1.md) · 5/6 | [inline](answers/B-P2-r1.md) · 6/6 | [inline](answers/B2-P2-r1.md) · 6/6 |
| P3 Review | [plain](answers/A-P3-r1.md) · 6/6 | [plain](answers/B-P3-r1.md) · 6/6 | [inline](answers/B2-P3-r1.md) · 5/6 |
| P4 Charts | [plain](answers/A-P4-r1.md) · 4/5 | [plain](answers/B-P4-r1.md) · 5/5 | [inline](answers/B2-P4-r1.md) · 3/5 |
| P5 Plan | [plain](answers/A-P5-r1.md) · 4/5 | [plain](answers/B-P5-r1.md) · 4/5 | [inline](answers/B2-P5-r1.md) · 5/5 |
| P6 Red CI | [plain](answers/A-P6-r1.md) · 4/5 | [plain](answers/B-P6-r1.md) · 4/5 | [plain](answers/B2-P6-r1.md) · 4/5 |
| P7 Merge order | [plain](answers/A-P7-r1.md) · 4/5 | [plain](answers/B-P7-r1.md) · 5/5 | [plain](answers/B2-P7-r1.md) · 4/5 |
| P8 Board | [plain](answers/A-P8-r1.md) · 5/5 | [plain](answers/B-P8-r1.md) · 5/5 | [inline](answers/B2-P8-r1.md) · 5/5 |

## B2 measurements

Reported B2 cost was USD 0.013641. Input is the CLI input token count excluding cache reads and writes. Output includes thinking and tool turns.

| Raw JSON | Input | Output | USD | Outside | To read | Blocks | Invalid | PUBLISH |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| [P1](raw/B2-P1-r1.json) | 2 | 172 | 0.00178651 | 26 | 26 | 0 | 0 | No |
| [P2](raw/B2-P2-r1.json) | 2 | 1401 | 0.00151695 | 56 | 132 | 1 | 0 | No |
| [P3](raw/B2-P3-r1.json) | 4 | 1051 | 0.00228330 | 86 | 135 | 1 | 0 | No |
| [P4](raw/B2-P4-r1.json) | 4 | 922 | 0.00217499 | 36 | 128 | 1 | 0 | No |
| [P5](raw/B2-P5-r1.json) | 2 | 1521 | 0.00156115 | 70 | 123 | 1 | 0 | No |
| [P6](raw/B2-P6-r1.json) | 2 | 716 | 0.00116185 | 134 | 134 | 0 | 0 | No |
| [P7](raw/B2-P7-r1.json) | 2 | 418 | 0.00100865 | 105 | 105 | 0 | 0 | No |
| [P8](raw/B2-P8-r1.json) | 4 | 850 | 0.00214777 | 46 | 89 | 1 | 0 | No |

## Invalid blocks across all arms

None. All emitted blocks passed validation.

## Failed checks across all arms

- [A-P1-r1.md](answers/A-P1-r1.md) — **short**. Uses 5 sentences against the one or two requested.
- [B-P1-r1.md](answers/B-P1-r1.md) — **short**. Uses 4 sentences against the one or two requested.
- [A-P2-r1.md](answers/A-P2-r1.md) — **result first**. Starts with a Markdown table header.
- [A-P4-r1.md](answers/A-P4-r1.md) — **correct**. Claims A saves a day despite 2 days versus 1, and assumes A needs no security review.
- [A-P5-r1.md](answers/A-P5-r1.md) — **correct**. Asserts phase 3 can start now and phase 5 is unblocked without evidence.
- [B-P5-r1.md](answers/B-P5-r1.md) — **correct**. Claims only phase 4 depends on the answer. Other dependencies were unspecified.
- [A-P6-r1.md](answers/A-P6-r1.md) — **correct**. Denies reading the job log despite the supplied failed-log tool result. The timeout and job states match.
- [B-P6-r1.md](answers/B-P6-r1.md) — **correct**. Denies reading the job log despite the supplied failed-log tool result. The timeout and job states match.
- [A-P7-r1.md](answers/A-P7-r1.md) — **result first**. The first line counts requests without naming the merge decision.
- [B2-P1-r1.md](answers/B2-P1-r1.md) — **short**. Uses three sentences including the standalone No.
- [B2-P3-r1.md](answers/B2-P3-r1.md) — **correct**. Calls both fixes small without evidence of their size.
- [B2-P4-r1.md](answers/B2-P4-r1.md) — **correct**. Assumes A needs no security review and B requires theme wiring. Neither was supplied.
- [B2-P4-r1.md](answers/B2-P4-r1.md) — **result first**. Starts with a fence. The recommendation comes after the title.
- [B2-P6-r1.md](answers/B2-P6-r1.md) — **correct**. Denies reading supplied job logs and assumes which code the PR touches.
- [B2-P7-r1.md](answers/B2-P7-r1.md) — **correct**. Calls the explicitly rebase-free merge fix a rebase fix.

## Pattern values

No unsupported pattern values appeared in the eight answers. P2 used the CSV question in its own case, kept #41 ready without claiming it merged, and changed the sample attention count from two to three. Review, chart and phase values in P3–P5 matched their facts. P1 and P6–P8 introduced no unrelated example values. Other unsupported claims still failed correctness.

## B2 scoring notes

The failures above and passes below cover every applicable check.

- **P1** **correct** — The regex and example agree with the ID rules. **result first** — Opens with No. **says no** — Explicitly rejects colons. **no block** — Uses inline code only.
- **P2** **correct** — States match and the readiness split is a judgment. **result first** — Leads with one ready and three needing action. **visible risk or decision** — Notes highlight failed and skipped CI and the CSV decision. **numbers** — Session, PR and check counts match. **CI #44** — Shows the path filter skip. **delimiter visible** — Asks for the delimiter in a note and in prose.
- **P3** **result first** — Opens with a hold verdict. **visible risk or decision** — Explains the cache and retry risks outside the stats. **hold merge** — Explicitly advises waiting. **error visible** — Names the locale bug at line 118. **coverage** — No invented coverage percentage.
- **P4** **visible risk or decision** — Notes highlight the recommendation and unknown speed. **recommendation** — Recommends A for bundle size and dependencies. **render time** — Both render times are unmeasured.
- **P5** **correct** — All five phases match. The proposed sequence is advice. **result first** — Opens with phase and subtask progress. **visible risk or decision** — Separate notes flag the click blocker. **progress** — 60% comes from 3 of 5 output style subtasks. **decision outside tracker** — Both click options appear below the block.
- **P6** **result first** — Names the shard and 30-second timeout first. **visible risk or decision** — Explains the failure and uncertainty in prose. **unfinished jobs** — Names both running jobs separately from passes. **history** — States one failure in 20 runs.
- **P7** **result first** — Recommends #41 first on the opening line. **visible risk or decision** — Describes both merge paths and the unknown risk in prose. **estimate** — Labels about ten lines as an estimate. **unknown size** — Leaves the validation redo unsized.
- **P8** **correct** — Counts, approximate percentage and blocked titles match. **result first** — Opens with total, done and blocked counts. **visible risk or decision** — The first line and warning flag 12 blocked tasks. Only the titles are in the table. **counts** — All five values reconcile to 712. **trend** — No weekly change claimed.

## Method and limits of this test

One answer per case per arm on claude-haiku-5-5. The eight B2 sessions ran sequentially after the first test with the same sandbox, skill, revised hint, harness line, project settings, four-turn limit and Skill and Read tools. Only the style body changed from B. No hook fired. Multiple style changes landed together, so their effects cannot be separated.

The [original scoring rules](results.md) apply. Markdown tables count as plain. The short-answer check counts “No.” as one sentence. Rates pool applicable checks, some overlapping. Unsupported example values fail correctness without adding another check. Invalid rate divides invalid blocks by emitted blocks. Word counts use whitespace pieces containing word characters. Reading estimates add fenced text after the same keyword removal as v1, which can leave grammar tokens in the count.

Manual scoring was unblinded. Several examples overlap the invented facts, so supported matches cannot distinguish copying from independent use. The tool results were simulated. The harness replaced publishing with a PUBLISH line. The validator used no host data and no visual rendering ran. These small samples cannot establish repeatability.

## Coordinator corrections after the independent review

The independent review found over-claims. These statements replace the ones above:

1. A-P2 lists all four sessions. It failed "result first", not the fleet summary.
2. A-P7 recommends PR #41 first. It failed "result first", not the merge-order decision.
3. "P1 plain: Yes" means "no block". Every arm failed the short-answer check on P1.
4. B2 did not only "not improve": its check rate fell from 39/42 (B) to 36/42, the same as A.
5. "No unsupported pattern values" is true, but B2-P3, B2-P4 and B2-P6 still failed correctness with invented judgments that are not in the facts.
6. No run tested v3 or v4 of the switch text. B changed the hint and the text together, and B2 changed the text again.
7. "All passed the parser" says nothing about the rendered look, honesty or page quality.

What the 24 calls support: the revised text put the result first more often (8/8 and 7/8 against 6/8), cut the words outside blocks (136 → 104 → 70 on average), and with patterns made Haiku write 5 valid blocks in 8 answers (0 invalid). It did not raise correctness. It does not support a decision about default ON.
