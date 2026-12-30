**Recommendation: Option A (extend the built-in SVG charts).** Unless you need chart types the SVG code can't draw, its costs are lower.

| | A: extend SVG | B: chart library |
|---|---|---|
| Bundle | +4 KB | +180 KB |
| Effort | 2 days | 1 day |
| Theme tokens | kept | not stated (unverified) |
| New dependency | none | yes, needs security review |
| Chart kinds | fewer (not stated) | more |
| Render time | not measured | not measured |

Option B saves one day but adds 180 KB, a dependency that needs a security review, and possibly a theme mismatch. Those costs probably outweigh the day saved.

Risks:
- Render time is unmeasured for both options, so neither can be ruled out on performance. Measure it on a realistic dataset before committing.
- If the product needs chart kinds that the SVG code can't draw, Option B becomes the better choice.

Decision needed: which chart kinds does the product need?
1. Only kinds A can build (recommended): choose A.
2. Kinds A can't build: choose B, after the security review and a check that its styling can use the theme tokens.