# Partial research notes — salvaged from subagent handoff records

`research-report.md` was never written. The research agent fanned out into sub-researchers and
exhausted its budget before it wrote its deliverable. This file preserves what surfaced in the
subagent handoff records, so the evidence trail is not lost. **It is a source list, not a finding
set.** Nothing here is a conclusion.

## Question 2, extraction libraries — sources the sub-researcher fetched

Sub-researcher `a932840915c6ae494` ("Research PDF HTML Markdown extractors") returned its findings
to the research agent, which never wrote them out. Its transcript is at
`<local agent transcript, outside the repository>`.

Candidates it investigated, grouped by what they do:

| Area | Candidates |
| --- | --- |
| PDF, Node | `docling.rs` (npm, `https://registry.npmjs.org/docling.rs`) |
| PDF, Python only | `docling`, `marker-pdf`, `mineru`, `magic-pdf` (metadata from `https://pypi.org/pypi/{package}/json`, download counts from `https://pypistats.org/api/packages/{package}/recent`) |
| HTML article extraction | `@mozilla/readability` (with `isProbablyReaderable`), `defuddle`, `trafilatura` (Python) |
| HTML to Markdown | `turndown`, `turndown-plugin-gfm` (its table and heading-row rule) |
| DOM for Node | `linkedom` (README states explicit non-goals), `happy-dom`, `jsdom` |
| Markdown parsing | `micromark`, `markdown-it`, `marked` (all state CommonMark compliance) |

Two measured numbers it recorded, both from primary sources:

- `readability_js` 0.6.0 scores **F1 0.947** on the Scrapinghub article extraction benchmark —
  `https://github.com/scrapinghub/article-extraction-benchmark/blob/master/README.rst`
- Trafilatura publishes its own evaluation, results dated **2026-10-02** —
  `https://trafilatura.readthedocs.io/en/latest/evaluation.html`
- `happy-dom` against `jsdom` at roughly **1.25 to 1.28 times** faster. The vendor table is at
  `https://cdn.jsdelivr.net/npm/happy-dom@21.0.4/README.md`. One independent write-up agrees but was
  not fetched at origin: `https://www.infoworld.com/article/4251136/`

It also pulled licence (SPDX), star count, last push and latest release for every repository cited
through `https://api.github.com/repos/{owner}/{repo}`.

**What this does not tell us:** which extractor to choose. The comparison that mattered — layout and
table fidelity, install weight, native dependencies, and whether a bundled Electron application can
ship it — was in the sub-researcher's return value, which was lost. A replacement must redo the
judgement, but it can start from this candidate list and these URLs instead of searching again.

### Read-ahead for a replacement

The Python-only tools (`docling`, `marker-pdf`, `mineru`, `magic-pdf`) are almost certainly out of
scope for a bundled desktop application, so a replacement should confirm that quickly and spend its
effort on the Node candidates. `trafilatura` is Python too, so its published evaluation is useful as
a quality bar rather than as a candidate.

## Everything else

No notes survived for questions 1 and 3 to 16. **Section 16 (anchoring bias from named examples,
whether retrieval-level filtering beats prompt-level instruction, capability taxonomies,
machine-readable decision records, payment processor against merchant of record, and verifying an
old example against current vendor documentation) was never reached and is the highest-value gap.**

Section 6 (Arabic-capable ONNX embedding models with dimensions, disk size, context length and
MIRACL scores) is the second gap, and the document pilot's evaluation set of 20 questions, 4 in
Arabic, is now the instrument that would settle it empirically rather than from model cards.
