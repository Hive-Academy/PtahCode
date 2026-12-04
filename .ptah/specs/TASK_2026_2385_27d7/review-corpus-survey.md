# Review corpus survey - TASK_2026_2385_27d7

Method: one Node script mirrored `spec-extractor.ts` (REVIEW_FILE_PATTERN, the 4 fixed REVIEW_FILES, the field regex at L141, the heading regex at L146, JSON rules at L131-132, isDocumentReview) over `C:\projects\PtahCode\.ptah\specs\*` (466 task folders, read-only). Script deleted afterwards. All numbers below are from that run unless marked (inferred).

## Counts

| Measure | Count |
| --- | --- |
| Task folders | 466 |
| Review files selected (non-empty) | 747 |
| Accepted today | 547 |
| Not accepted today (would warn) | 200 |
| Review-like `*review*.md/json` NOT selected | 203 |
| Selected files that are planning-document reviews | 66 |

The 200 is a corpus-wide figure. Today's 60 warnings came from a narrower harvest, so the two numbers differ.

Not-selected shapes (name -> count): `review.md` 18, `*-rereview*.md` (`code-logic-rereview.md` 12, `-rereview-N`, `-rereview-roundN` about 7 more), `review-fix-report.md` 10, `review-round-N.md` 9, `review-codex.md` 9, `review-fixes.md` 6, `review-codex-N.md` 5, `review-N.md` 4, `code-logic-review.bN.md` / `.bNb.md` 8. The filename rule needs `<word>-review[-suffix].md`, so a bare `review.md`, `review-*.md` and `*-rereview*.md` are never read. Several are real reviews, so whole re-review rounds are invisible to `taskVerdict` today.

## Verdict forms among the 200 not accepted (most common first)

| Form | Count | Example path | Exact example line |
| --- | --- | --- | --- |
| No labelled verdict line (fix reports, PR-comment digests, test logs; only prose hits "failed/pass") | 51 | `claude-api-connect-only/lane-d-review-fixes-report.md`, `FOLLOW_UP_QUEUE_NOT_SENT/pr-review-fix-report.md` | (none) |
| Heading `## Verdict`, value on next line, not a bare listed word | 19 | `FOLLOW_UP_QUEUE_NOT_SENT/code-logic-review.md` | `## Verdict` then `**CHANGES_REQUIRED — 4/10.** Resolve the uncertain-outcome race...` |
| Heading `## Score and Verdict` + next line `8/10 — APPROVED.` | 4 | `lane-restore-and-main-exceptions/code-logic-review.md` | `## Score and Verdict` / `8/10 — APPROVED after the fix in finding 1.` |
| Heading `## N. Verdict` + next line `**`APPROVED`** — 0 blocking` | 2 | `TASK_2026_2329_dd5d/code-logic-review-backend-rereview.md` | `## 6. Verdict` |
| Heading `## Final verdict` + prose (`**READY FOR DONE.**`, `**NEEDS_WORK — ...**`) | 2 | `TASK_2026_366/codex-review.md` | `## Final verdict` |
| Bold label without colon | 7 | `TASK_2026_2297_920a/code-logic-review-P1-round2.md` | `**Verdict REVISE**` |
| `Verdict: CHANGES REQUIRED / CHANGES / CHANGES REQUESTED / request changes` (words not in the lists) | about 14 | `TASK_2026_1172_fd37/code-logic-review-v5.md`; `TASK_2026_2276_af6c/code-logic-review.md`; `TASK_2026_2245_49ac/code-review.md` | `**Verdict: CHANGES REQUIRED**`; `Verdict: **CHANGES REQUESTED**`; `**Verdict: request changes** — one blocking finding...` |
| Score + verdict on one line | about 14 | `TASK_2026_1162_56c1/code-logic-review-3.md`; `TASK_2026_1172_fd37/code-logic-review.md`; `rail-reorder-motion/code-logic-review.md` | `Score: 88/100. Verdict: **Pass with notes** (Approve).`; `**Score: 6.5/10 — Verdict: REVISE**`; `Score: 7/10. Verdict: REVISE (1 blocking, 6 minor).` |
| Value-first with score, no label | 5 | `TASK_2026_2318_3dc3/code-logic-review-delta1.md`; `TASK_2026_2198_569c/code-logic-review.md` | `**FAIL · 6/10**`; `CHANGES REQUIRED. Score: 5/10. The repeated 12-second backfill sort...` |
| Bare value line | 3 | `TASK_2026_2285_304a/implementation-plan-review-2.md` | `REVISE` |
| Recommendation with decoration (bullet, bold, backticks, score) | 4 | `TASK_2026_2330_2fc3/code-logic-review-batch18a.md`; `...-ci-run4.md` | `- **Recommendation:** **APPROVED** (**8/10**)`; ``- **Recommendation:** `APPROVED` `` |
| `Verdict: APPROVE_WITH_FIXES` | 2 | `TASK_2026_1173_c17f/batch-10-review.md` | `## Verdict: APPROVE_WITH_FIXES` (the label matches but the captured word is not in the list) |
| Table-cell form | 2 | `FIX_PLUGIN_SESSION_ROOT/code-logic-review-round-2.md` | `\| Assessment          \| APPROVED   \|` |
| Qualified `Parity verdict: ...` | 1 | `TASK_2026_1172_fd37/code-logic-review-round3.md` | `**Parity verdict: supported, but insufficient for the user-authorization require...` |
| Verdict `Blocker` | 2 | `TASK_2026_1162_56c1/code-logic-review.md` | `**Score: 35/100. Verdict: Blocker.** The consent check...` |
| No verdict-bearing line in a `*-review.md` | 2 | `TASK_2026_2285_304a/ui-review-providers.md` | (none) |
| Other one-offs (prose lines that mention fail/pass) | about 30 | `TASK_2026_1010_ab69/pr1-review.md`, `TASK_2026_2193_a7c1/code-logic-review.md` | `fail on `origin/main`. The M1 path has no test.` |

Counts marked "about" are sums of near-duplicate normalised shapes (99 distinct shapes in all), not exact. No-verdict files (about 53) are mostly not verdict reviews (fix reports, PR-comment digests, test-run logs), so those should arguably not warn.
Emoji forms: none appeared in any unaccepted class. JSON forms: no JSON review failed to parse or lacked a verdict in the 200. The malformed-JSON and no-terminal-JSON code paths exist but the corpus never hit them.

## Verdict vocabulary seen in the verdict-bearing line (selected files; one count per file per word)

| Word | Count | Terminal today | Note |
| --- | --- | --- | --- |
| REVISE | 241 | yes, fail | |
| APPROVED | 155 | yes, pass | |
| APPROVE | 41 | yes, pass | see false accept below |
| PASS / PASSED | 40 / 9 | yes, pass | |
| FAIL / FAILED | 34 / 13 | yes, fail | many are prose hits, not verdicts |
| NEEDS REVISION | 26 | yes, fail | |
| COMPLETE / SUCCESS | 5 / 5 | yes, pass | |
| APPROVED WITH CHANGES/FIXES/DEFECT(S)/MINORS | 5 | field regex captures `approved` so it passes | conditional; collapses to pass |
| REJECTED | 1 | yes, fail | |
| READY, BLOCKED, CONDITIONAL | 2, 1, 1 | no | |
| CHANGES REQUIRED / REQUESTED / request changes / CHANGES / NEEDS_WORK / Blocker / APPROVE_WITH_FIXES / "Pass with notes" / "ready for done" | about 35 together | no | non-terminal today; semantically fail or conditional |

Terminal lists in code: pass = pass, passed, approve, approved, complete, success; fail = fail, failed, reject, rejected, revise, needs_revision.

False-accept risk (verified from source; frequency not measured): the field regex `([a-z_]+(?:[ -]revision)?)\b` stops at the first word, so `Verdict: APPROVE WITH CHANGES` (`TASK_2026_928_9eda/code-logic-review.md` line 1 `VERDICT: APPROVE WITH CHANGES`, and `batch-b-review.md` line 5) is accepted as `pass`. The 547 accepted therefore includes conditional verdicts counted as pass.

## Chronology and provenance

- Round order by filename suffix: 198 of 747 selected files carry one. Kinds: bare `-N` 71, `-round-N` 29, `-rN` 25, `-roundN` 20, `-final` 17, `-re-review` 9, `-rereview` 9, `-fixes` 9, `-fix` 8, `-vN` 1. The other 549 have no suffix. Suffixes are inconsistent (`-2`, `-round-2`, `-r2`, `round2`, `-delta1`, `-batch11`, `-P1-round2`), so numeric order is recoverable for about 150 files. `-final`, `-fix(es)` and `-re-review` carry no ordinal.
- mtime is the only universal key and is what `taskVerdict` uses. It is fragile if the spec files are re-checked-out or copied (inferred, not tested).
- In-file date in the first 1500 chars: 24 of 747.
- `runId:`, `sessionId:`, `taskId:`, `batch:` : 0 of 747 each. The parser reads them but the corpus never writes them.
- Reviewer-family hint (loose match on reviewer/model/family/agent in the first 1500 chars): 310 of 747. Noisy; no structured field. The filename sometimes carries family (`review-codex`, `codex-review`, `review-antigravity`), mostly in the not-selected group.

## Planning-document reviews

66 selected files match isDocumentReview. Names: `implementation-plan-review.md` 23, `task-description-review.md` 10, `design-spec-review.md` 10, `implementation-plan-review-N.md` 4, `plan-review.md` 3, `implementation-plan-review-rN.md` 3, `task-description-review-N.md` 2, `design-spec-vN-review.md` 2, `design-spec-review-N.md` 1, `plan-review-round-N.md` 1, plus a few `architecture-*` and other names. Rule: the subject precedes the first `-review`.

## The 60 warnings

The three named folders are not in the corpus (removed by commit `61a5189282 chore: delete finished tasks`). I read them from git at `61a5189282^` with a grep over verdict lines, so this section is from git, not the script.

- `TASK_2026_928_9eda/c-review.md`, `c-review-2.md`: `## Verdict` heading (line 7 and 8), value on a later line.
- `TASK_2026_928_9eda/code-logic-review.md`: `VERDICT: APPROVE WITH CHANGES` (accepted today as pass; conditional collapsed). `batch-b-review.md`: `**Verdict: APPROVE WITH CHANGES**`, same.
- `TASK_2026_932_26d4/code-logic-review.md`: `## Verdict: CHANGES REQUIRED — score 6/10` (not accepted). `fix-review.md`: `Verdict: APPROVED (no blocking...)` (accepted).
- `TASK_2026_957_fda3/batch1..6-review.md`: no verdict line at all (findings list only). `batch7-review.md`, `batch8-review-summary.md`: `Verdict: approve after fixes.` `batch8-review.md`: `**Verdict: request changes** for the overflow...` `batch8-review-b.md`: `## Verdict` then `**CHANGES REQUESTED.** Fix HIGH-1`.

Dominant causes: no verdict line (batch-N reviews), CHANGES REQUIRED/REQUESTED vocabulary, heading with prose on the next line, "approve after fixes".

## Recommended fixtures

| # | Path | Why |
| --- | --- | --- |
| 1 | `TASK_2026_2330_2fc3/visual-review.md` (`**Verdict:** **FAIL**`) and `visual-review-2.md` (`**Verdict:** **PASS**`) | Accepted bold form; a fail-then-pass round pair |
| 2 | `FOLLOW_UP_QUEUE_NOT_SENT/code-logic-review.md` | `## Verdict` heading then `**CHANGES_REQUIRED — 4/10.**` |
| 3 | `lane-restore-and-main-exceptions/code-logic-review.md` | `## Score and Verdict` heading then `8/10 — APPROVED` |
| 4 | `TASK_2026_1172_fd37/code-logic-review.md` | `**Score: 6.5/10 — Verdict: REVISE**` scored one-liner |
| 5 | `TASK_2026_2318_3dc3/code-logic-review-delta1.md` | Value-first `**FAIL · 6/10**`, no label |
| 6 | `TASK_2026_2297_920a/code-logic-review-P1-round2.md` | `**Verdict REVISE**` without colon; unusual round suffix |
| 7 | `TASK_2026_928_9eda/code-logic-review.md` (from git `61a5189282^`) | `VERDICT: APPROVE WITH CHANGES`: false accept as pass today |
| 8 | `FIX_PLUGIN_SESSION_ROOT/code-logic-review-round-2.md` | Table-cell `\| Assessment \| APPROVED \|` |
| 9 | `TASK_2026_957_fda3/batch1-review.md` (from git) and `claude-api-connect-only/lane-d-review-fixes-report.md` | Missing verdict; the second is a fix report that should not warn |
| 10 | `TASK_2026_1165_2766/review.md` and `review-fixes.md` | Real reviews outside the filename rule |

Malformed case: none exists for JSON in the corpus; build a synthetic invalid `judge-round-1.json`. Emoji and provenance-bearing (runId/sessionId) fixtures must also be synthetic.

## Decisions

- Selected set = the 4 fixed names (when present and non-empty) union REVIEW_FILE_PATTERN, as the extractor does. `test-report*` files are in the 747 and the 200; they were not split out.
- A file's "verdict line" = the last line, in the first or last 40 lines, that matches a label or bare verdict word. Class counts group by the normalised shape of that line.
- Vocabulary counts come from that line, so prose hits inflate FAIL/PASS/FAILED.
- "Accepted" means the re-implemented regexes return a verdict; I did not check that the verdict is correct.

## Limits

- The 3 named task folders are gone; their forms came from a git grep.
- No failing JSON, emoji, runId or sessionId cases exist in the corpus.
- Not measured: false-accept frequency among the 547, mtime stability across clones, and whether the 203 not-selected files belong in harvest scope.
