# Atmospheric Command Center nodes · revision 2

Open `index.html` directly via file://. It uses no network or build. The 1280×900 Chromium captures show 13 nodes and the nine-state strip. [Dark](dark.png) uses the default URL. [Light](light.png) uses `?theme=light&select=3`. Also try `?reduced=1&count=25`.

## Try the interactions

- Hover a node, then click to select. Tab to a plate for the focus ring. Click, Enter or Space toggles a pin. A different canvas selection releases the pin. Escape clears it from the plate.
- Resize while a plate has focus. A surviving button keeps focus. If it disappears the work-list stand-in receives focus and displays the ID. Only priority plates may shrink to 44 px.
- Switch themes and reduced motion. Compare listening (solid) with stopped (round dots). The active voice word stays in the root accessible name even when compact.
- Change the selected state, cycle states, or stress all running. Counts distinguish projected, rendered and running. Normal admission caps at 24 including the root. Synthetic snapshot bypasses that cap for stress only. The overflow strip sits below the canvas. Footprints shows resting bounds in red and interaction reach in blue.

## Verification

Scroll below the gallery after the load-time suite finishes. Expect `dropped: 0`, `violations: 0`, zero duplicate labels and zero clipped spans. The suite checks admission and placement, seeded trees, final plate transforms, measured titles, cache invalidation, lens alpha and contrast in both themes. The label table shows individual results. The review map in [revision 2](../design-spec-revision-2.md) records additional browser probes.

The contrast rows use peak additive boost 1.65. “review” samples the halo alone. “ring”, “elapsed” and “silver” sample both sides after the bare body composite. See [spec §3](../design-spec.md) for the exact method. The live meter reports time, draw counts, layout and sprite activity. Use Electron for the production performance gate.

## Scope and deviations

- Ptah anubis and anubis-light tokens are copied from the webview theme. Monograms and P stand in for brand artwork. The prototype models pin state and expanded attributes. The actual card, work-list rows and provider projection require application tests.
- Plain JS and system-ui stand in for the production layout and font. Verify real marks, icons and title widths with AC-T3. The captures cover the populated scene. Embedded and narrow captures and unrelated application loading screens are outside this revision.
- See the specification’s constraint table for request, project and lane attribution. Gate 1.7 requires independent review.
