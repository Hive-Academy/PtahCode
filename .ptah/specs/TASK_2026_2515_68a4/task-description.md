# Task: BUGFIX: Symbols bench probe gets compact text and unsettled index

## Goal

Fix the `ptah_code_search_symbols` benchmark probe to request structured JSON output and wait for the code index to settle before measuring coverage.

## Evidence

- **Source**: PR #1910 — mcp-bench harness observation
- **Problem 1**: The probe does not request JSON format; `protocol-dispatcher` returns compact text by default and has an `includeCoverage` option for JSON output
- **Problem 2**: The probe does not wait for the code index to reach a clean/settled state; index builds happen asynchronously in the background
- **Impact**: The benchmark suites (`symbols-exact`, `symbols-concept`) cannot score because they need structured output and a known index state
- **Source task**: TASK_2026_2511_662c (parent analysis)

## Acceptance Criteria

1. The probe requests JSON output by passing `includeCoverage: true` in the `ptah_code_search_symbols` options
2. The probe waits for a clean/settled code index with a bounded timeout (e.g., 30 seconds)
3. Both benchmark suites (`symbols-exact`, `symbols-concept`) produce scores in the smoke run
4. Existing probe behavior for non-benchmark uses is not disrupted

## Related Issues

**Possible regression — record but do NOT create a separate task:**
- `ptah_memory_search` `hit@5` may be a regression (two commits after 2026-10-07 changed vector search scoping and prefiltered KNN)
- **Action**: Investigate in a future session if memory search scores decline; note the commit range and suspected cause in this task's context for follow-up

## Out of Scope

- Full rewrite of benchmark infrastructure
- Changes to `ptah_code_search_symbols` API defaults
