# B4 follow-ups (not in this pull request)

Independent review of 6c70c729e8 (`review-independent.md`) found these. Fixed in this pull request:
the inline canvas rail now lives in the drawer below 1024 px (session list in the drawer); the
overlay is at most 512 px wide so the review shell keeps its stacked tree and cannot write the
desktop rail width; the overlay is refused and its button is hidden while git is detached, and the
overlay closes when git detaches; a pending request that crosses between compact and medium is
rejected; the overlay mounts the dock only while open.

Open:

1. The Detach button inside the overlay (when git is not yet detached) still calls
   `setEditorPanelVisible(false)` and persists layout. Give the overlay a dock context without Detach.
2. A late request of session A can open git over session B when the inspector input changes in
   place (the `isCurrent` check only sees destruction). Pre-existing; add a selection generation.
3. The session card's git cell (`session-git-dock-opener.service.ts`) calls
   `setEditorPanelVisible(true)` below 1024 px, where the docked column no longer shows. Route it
   through the overlay bridge. Same gap exists in compact (B6).
4. Setup and theme actions stay inline in the top bar at `medium` (design section 5 wants a More
   menu); the tab strip fits at 768 px, check the 640 px lower bound.
5. Rendered tests for keyboard Tab and Shift+Tab inside the overlay, overlay-to-overlay resize, and
   removing the last folder with a drawer open.
