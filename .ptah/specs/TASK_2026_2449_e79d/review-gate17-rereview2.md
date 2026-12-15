## Verdict

**APPROVED** for Gate 1.7. All six issues are resolved in the design contract. The precedence note in `prototype/README.md:61–77` is acceptable without recapture. It identifies the mock differences and directs implementers to the approved requirements and revised spec. The layout constraints remain unchanged. The previous 352 px measurements cover the earlier copy only, so the revised count prefix still needs visual verification in the Electron renderer.

## Notes

1. **Resolved yes.** `design-spec.md:120,135–147` gives surviving direct matches priority over a successor on close and reload, then applies orphan placement and naming per AC-5.4.
2. **Resolved yes.** Lines 63–90, 346 and 351–352 separate the reserved board count from the deduplicated total, off-board difference and running count per AC-4.2/11/13. Use the complete name and tooltip at 346 and 351 over the shortened examples at 223 and 340, which omit running information.
3. **Resolved yes.** Lines 123, 349–350 and 425–428 preserve Manual boundary access, silent rejected shortcuts, board refusals, sibling position, focus and scrolling per AC-7.1–3/7–8.
4. **Resolved yes.** Lines 166–175 distinguish parent and group focus repair, preserve unaffected focus and mounted nodes, and synchronize pointer actions with the roving row per AC-4.4, AC-8.7 and AC-9.6.
5. **Resolved yes.** Lines 283–286 preserve compact folds, reveal only the final explicit target when necessary and avoid passive resize announcements per AC-4.7–9/12 and NFR-1.8.
6. **Resolved yes.** Lines 401–419 separate linear resolution from sorting, bound 50-tile lookups and tie identity and zero shift to unchanged layout per NFR-3.
