**Recommendation: Option A, extend the built-in SVG charts.**

| | A: extend SVG | B: add chart library |
|---|---|---|
| Bundle | +4 KB | +180 KB |
| Effort | 2 days | 1 day |
| Theme tokens | Kept | Not stated; likely needs adapting |
| New dependency | None | Yes |
| Security review | Not needed | Required |
| Chart kinds | Fewer, extended as needed | More out of the box |

A saves about one day of effort in exchange for no new dependency, no security review, a much smaller bundle, and consistent theming. B's advantage is breadth: more chart types without building them. That only matters if you need several chart kinds soon.

**Choose B instead if** the roadmap needs many chart types (heatmaps, treemaps, and the like) or you expect to build them all in the next few months. Then the extra 180 KB and the review may pay for themselves.

**Gap:** nobody measured render time for either option. That doesn't change the recommendation at typical dashboard sizes, but if the charts will plot thousands of points, measure both before committing. SVG can slow down with many elements, and a canvas-based library may then be the better choice.