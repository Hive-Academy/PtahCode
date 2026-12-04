# Phase 4 elevation-plan failure investigation

The native phase can reject a complete Markdown document before saving it if any required heading differs by a single character. The observed failure identifies the turn stage but does not identify the rejected text or prove that the heading validator saw it. If “one attempt” means one provider turn, a plain heading mismatch alone leaves the missing correction turn unexplained.

Citation paths:

- `multi-phase-analysis.service.ts` and `multi-phase-prompts.ts` are in `libs/backend/agent-generation/src/lib/services/wizard/`.
- `background-json.ts` is in `libs/backend/cli-agent-runtime/src/lib/background-run/`.
- The cited specs are adjacent to these files.

## 1. Exact heading contract

These five heading texts are required. The prompt shows them at level 3.

~~~markdown
### Priority Tier 1: Quick Wins (< 1 hour each)
### Priority Tier 2: Small Improvements (1-4 hours each)
### Priority Tier 3: Medium Efforts (1-2 days each)
### Priority Tier 4: Large Initiatives (1+ week each)
### Summary Matrix
~~~

The validator splits CRLF, LF, or CR lines. Outside fences it accepts 0–3 leading ASCII spaces, 1–6 opening hashes, and at least one space or tab after the hashes. It removes optional closing hashes preceded by a space or tab and trims the captured heading text. The remaining text must equal the required string, case and internal whitespace included. Order, duplicate headings, heading depth, and section body content are unchecked. Setext headings, four-space indents, and missing whitespace after the opening hashes do not match. Blank output, standalone `Done` or `Done.` (case-insensitive), and output over 1 MiB UTF-8 fail before heading extraction. (`multi-phase-prompts.ts:50–56`, `multi-phase-analysis.service.ts:126–133,154–175`)

| Variant, with the other headings exact | Result |
| --- | --- |
| `## Summary Matrix ###` or extra whitespace immediately after the opening hashes | Accepted |
| `(<1 hour each)`, `(&lt; 1 hour each)`, or doubled internal spaces | Rejected |
| `(1–4 hours each)` with an en dash, `(1 + week each)`, or changed colon or parentheses | Rejected |
| `## **Priority Tier 1: Quick Wins (< 1 hour each)**`, a `1. ` prefix, or an emoji prefix | Rejected |
| `## Summary Matrix:` or `## Summary matrix` | Rejected |
| A required heading only inside a fenced example, or the whole answer in one well-formed outer fence | Rejected |

Fence markers are runs of at least three backticks or tildes with 0–3 leading spaces, including openers with an info string such as `markdown`. A closer uses the same character and at least the opening run length with only whitespace after it. Fenced content is skipped, so ordinary fenced examples under valid headings work. Phase 4 has the same matching rule as phases 1–3 but more opportunities for formatting drift. Phase 1 has an ampersand, phase 2's required headings have no punctuation, and phase 3 has hyphenated terms. Four phase 4 headings have colons and parentheses, plus a literal less-than sign, numeric ranges with ASCII hyphens, or a plus sign. These are literal comparisons, so regex metacharacter escaping is irrelevant. (`multi-phase-analysis.service.ts:162–175`, `multi-phase-prompts.ts:18–56`)

## 2. Prompt contract

The service explicitly chooses `answer` for native launches and passes it as the third argument to the phase 4 builder. The system prompt says to inspect the workspace, leave files unchanged, and return the complete Markdown document as the final answer without a preamble or outer fence. The user prompt repeats “Markdown only.” The slug directory identifies the three input documents. The output contract interpolates the same five constants that the validator uses, verbatim after `### `. In SDK `write-file` mode, the instructions instead direct the agent to write the full document to `${slugDir}/04-elevation-plan.md` and finish with `Done.` (`multi-phase-analysis.service.ts:118–131,556–570`, `multi-phase-prompts.ts:67–78,393–445,447–484`)

Phases 1–3 use the same native response rules. Phase 4 asks for before/after code examples, a summary matrix, and references to applicable plugin skills when skill context is present. These add formatting and content demands. The phase has no native instruction to emit a summary, write a file, or wrap the answer. Its JSON hygiene guidance is gated to `write-file` and applies to incidental JSON files. (`multi-phase-prompts.ts:84–98,151–163,178–195,248–258,267–285,356–384,421–484`)

## 3. SDK parity, JSON mode, and the write boundary

- **Claude SDK.** After a successful SDK result without timeout or error, the service reads the expected phase file and checks that it was produced this run using stale-file removal, content or mtime. If there is no fresh file, it writes captured assistant/result text when available. Completion requires an SDK session ID and readable bytes, normalizes line endings, hashes the output, and records completion. Neither path checks headings. The max-turns exception for a substantial partial file applies only to quality audit. (`multi-phase-analysis.service.ts:615–651,987–1037,1040–1068,1112–1157,1450–1463`)
- **Native.** Setup passes `validateText` and `maxCorrections: 1`, with neither `outputSchema` nor `decode`. The shared helper selects JSON mode only when one of those two fields is defined. Text mode calls the validator directly. An ordinary invalid return permits one more submission with the original prompt and a generic `TEXT_CORRECTION` asking for a corrected “plain-text answer.” The helper discards validation detail and emits `bad-output/turn` if both responses are invalid. JSON parsing and JSON fence unwrapping are exclusive to JSON mode. The service's separate `JSON.stringify` hashes prompt inputs. (`multi-phase-analysis.service.ts:571–573,880–920`, `background-json.ts:15–36,44–91`)
- **Failure boundary.** The service validates returned native text again before writing. It checks destination safety and the prior hash before saving normalized Markdown, then supplies those bytes to completion. A changed destination is classified as `output-conflict`. The generic `bad-output stage=turn` with no new file fits rejection before the write, either upstream or at service revalidation. The failure string currently has no validation diagnosis. (`multi-phase-analysis.service.ts:182–200,915–952,1129–1156`)

Existing tests cover exact generated headings across four native phases, `Done.`, blank output, missing headings, fenced output, and an oversized mock with one submission. The prompt spec checks verbatim headings and native output instructions. The shared helper spec covers plain-text correction, and an SDK fallback test completes with heading-free text. These tests do not exercise phase 4 punctuation variants. (`multi-phase-analysis.service.spec.ts:125–126,337–354,390–410,469–514,600–617`, `multi-phase-prompts.spec.ts:34–47`, `background-json.spec.ts:67–94`)

## 4. Ranked hypotheses and cheapest offline checks

Likelihoods are qualitative. Synthetic tests would establish each mechanism, and the generic failure line cannot establish the actual returned content.

| Rank and likelihood | Hypothesis | Focused unit test to add |
| --- | --- | --- |
| 1 · High | One or more phase 4 headings drifted from the exact literals or a tier was omitted. The exact-match rule and punctuation make this the strongest validator-side explanation. | At the service request seam, take a valid phase 4 fixture and change one heading per table row in section 1. Assert rejection, no phase file when both mocked replies repeat the defect, and a write when the second reply fixes it. |
| 2 · Medium, higher if one submission is confirmed | A terminal runner rejection before the shared validator, or invalid text rejected only by the service's final recheck, could yield one submission. The existing service mock reproduces that symptom with a 1 MiB byte ceiling. Actual oversize is low-likelihood for the two-file fixture absent byte-count evidence. | Spy on `validateText` and submit count at the runner seam. Compare an injected terminal `bad-output/turn` before validation with a runner that resolves invalid text and one that supplies two invalid replies to the helper. Expect zero, one, and two validator calls respectively. Runner-specific trigger analysis belongs to the parallel lane. |
| 3 · Medium-low | An outer fence hid the headings, or the final response was a recap, empty, or `Done.`. The native prompt explicitly requests the full document, but the code examples make a whole-document wrapper plausible. | Feed a fully wrapped phase 4 fixture, the same fixture with fenced code examples within valid sections, and a recap. Expect only the fixture with valid outer headings to pass. Count helper submissions on failures. |
| 4 · Very low | Accidental JSON mode or a post-write verification failure. The request and failure ordering argue against both. | Assert the actual phase 4 request has undefined schema and decoder. Send valid Markdown through the shared helper and assert no JSON instruction or JSON result. Inject a destination conflict and verify the distinct failure reason. |

Evidence for the attempt distinction comes from `background-json.ts:64–91`, `multi-phase-analysis.service.ts:891–925`, and the service spec's mock and assertions at `multi-phase-analysis.service.spec.ts:337–354,469–534`. A single logged phase/job can include two submissions. A confirmed single submission would move rank 2 ahead of rank 1 until the rejection point is known.

## 5. Minimal proposed fix

1. **Expose safe validation diagnostics first.** Collect missing names from the hardcoded required list. Append those names to the phase failure string for a final `bad-output/turn` when the validator observed missing headings. A per-phase callback can retain only the latest structured validation outcome for the service catch, and clear it on a valid response. Use fixed identifiers for blank, standalone `Done.`, or oversized input. A runner-only failure with no validation evidence has no missing-heading diagnosis. Never include response text, observed headings, or arbitrary exception messages. Risk is low. A terminal runner failure after an earlier invalid response can leave stale evidence, so label the diagnostics as the last validation result or carry them with the specific failed attempt. (`multi-phase-analysis.service.ts:154–175,182–200,882–903,915–944`, `background-json.ts:19–35,75–91`)
2. **Normalize conservatively after extracting a real heading.** Compare canonical forms of the required and observed headings. Fold case and collapse whitespace, unwrap a single matching emphasis wrapper, strip an optional leading numeric list prefix, and normalize `&lt;` and spacing before the following number. If the variant tests warrant it, map en dash to ASCII hyphen only in numeric ranges. Preserve the existing byte cap, heading syntax and fence handling. Risk is low for case and spacing, with some broader acceptance from stripping emphasis or list prefixes. Keep normalization targeted to avoid conflating different headings. If diagnostics show repeated formatting failures, make the correction request explicitly ask for the complete Markdown document with its required headings and no outer fence. Scope that wording to Setup so other text callers keep their existing correction contract. (`multi-phase-analysis.service.ts:154–175,882–903`, `background-json.ts:15–22,80–91`)

Static review only. No tests or live runs were executed.
