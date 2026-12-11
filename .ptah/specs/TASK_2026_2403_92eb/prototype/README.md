# Prototype — Command Center dock narration controls (TASK_2026_2403_92eb)

Open `index.html` directly in a browser. No server, no network. Spec: `../design-spec.md`.

Deep links: `index.html?state=<n>&theme=light|dark&width=wide|medium|narrow&reduced=1`
(`state` is the index in the State bar, starting at 0).

## States

Idle (work running, Ptah speaking), Typed draft, Narrating (Ptah held), Paused in narration,
Sending, Push to talk held, Hands-free, Voice paused, Voice muted, Stop work confirm, Clip
failed, Mic blocked, Mode menu. Each in dark (`ptah-glass`) and light (`anubis-light`), at wide,
1000px and 400px container widths, plus a reduced-motion toggle.

## Interactive parts

Narrate → simulated clips append to the draft every 1.5 s → Done / Enter / Ctrl(Cmd)+Shift+Space
sends; Cancel / Esc discards with an Undo toast. Mode menu switches Tap to narrate / Push to talk
(hold the mic button, or hold Space with focus on the page) / Hands-free. Pause/Resume, Skip,
Mute, and Stop work with its inline confirmation all work. Ctrl(Cmd)+Shift+. / S / M drive the
voice controls.

## Screenshots (captured with ptah_browser, headless, file:// URL)

- `screenshots/dark-narrating-wide.png` (1440px viewport)
- `screenshots/light-stop-confirm-wide.png` (1440px viewport)
- `screenshots/dark-stop-confirm-narrow.png` (400px viewport, no horizontal overflow measured)
- `screenshots/light-ptt-held-narrow.png` (400px viewport)

## Deviations

- CSS is hand-written inline with the theme values copied from
  `apps/ptah-extension-webview/tailwind.config.js` and `ptah-tokens.css` (oklch converted to
  hex), not generated with Tailwind from the project config: the brief asked for a
  self-contained file and no build commands. Classes mimic `ptahButton` variants
  (`primary` + `tone="warning"`, `ghost`, `ghost` + `tone="danger"`, `danger`) and
  `ptah-inline-confirm`.
- Glass blur and grain are not reproduced; the Electron dock is flat `bg-base-200` anyway
  (`command-dock.component.ts` drops the glass surface in Electron).
- Font: Inter if installed, else the system UI font.

## Lane-introduced constraints

- `[lane-proposed]` Stop work has no keyboard shortcut and always confirms (design-spec DS6).
- `[lane-proposed]` Light themes use `state-ink-need` for orange ink; `warning` is used only as a
  fill (design-spec DS10, measured 2.20:1 for light `warning` on base-200).
- `[lane-proposed]` Polite live-region announcements are suppressed while the mic is open
  (design-spec DS11).

No existing project component is banned. Reused: `ptahButton`, `ptahIconButton`,
`ptah-inline-confirm`, `ptahBadge`, `ptahTooltip`, dropdown/popover overlay, the existing
six-bar meter and caption strip. No `parity-inventory.md` exists in the task folder.
