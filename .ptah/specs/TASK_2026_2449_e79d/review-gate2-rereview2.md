# Gate 2 final re-review · TASK_2026_2449_e79d

## Verdict

**REVISE** · One Serious and one Moderate defect remain in the 2,084-line plan. Escalate to the parent under D33. This was a document review only.

## Notes

- **1 — No · Serious.** The predicate and per-dispatch checks are fixed, but implementation-plan.md:1221–1238, 1913–1917, 1941–1947 and AD21 freeze the opening list and discard changes at confirmation. A child live at confirmation can finish during another tab’s dialog and then be closed despite AC-13.4. Use the opening count only for dialog copy, preserve the originating workspace and parent, then on acceptance freeze the fresh view’s candidates and N (design-spec.md:123,357). For an empty set announce “No finished sessions to close” and dispatch nothing. Keep the per-close checks. Test a child leaving and another entering eligibility before confirmation, then verify that later changes cannot add candidates.
- **2 — Yes.** Lines 1064–1092, 1209–1230 and 1940–1944 provide shared Rail data, candidate checks, trigger focus and cancellation assertions. Minor correction at 1941 and 2019 — assert `clearFinishedView` on open and confirmation, then `clearFinishedCheck` per dispatch as specified at 1237.
- **3 — No · Moderate.** Lines 525–558 remove cross-workspace scans, but 1261 spends all 50 allowed `index.factsFor` reads before 1269 and 1210 call it again for needs and eligible children. The production assertion at 2004 will fail. Pass a lookup over the current computed facts map to both aggregations and the recheck at 1216. Keep the existing spy and limit.
- **4 — Yes.** Lines 198–215 and 1603–1614 implement the D32 two-line exception and stale-successor regression, preserve first and same-id bindings and leave message-sender untouched.
- **5 — Yes.** Lines 1071–1075 and 1871–1902 arm the hold before removal, suppress competing repairs, release on cancellation, rejection or invalidation, wait for rendered membership and visibility, and handle null neighbors and folded survivors.
- **6 — Yes.** Lines 865–873, 1535–1559, 1713, 1755 and 1961 enforce the P1 barrier, sequential canvas work and push gate, with guarded interim callbacks made required in B7b.
- **7b — Yes.** Lines 1177–1188, 1948–1949 and 2019 specify and test the bare partial announcement for closed and already-gone results. Issue 1 governs which denominator reaches the formatter.
