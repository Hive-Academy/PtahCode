# B1 fix round brief (TASK_2026_2619_d42a)

Read first: `.ptah/specs/TASK_2026_2619_d42a/b1-review.md` (findings with file:line) and `b1-brief.md`
(original rules; all hard rules there still apply: no git commit/push/gh, no `npm run verify`, no nx, no
builds, no e2e runs; focused jest/tsc/eslint under `node scripts/verify.mjs --exec --task b1-fix -- ...`;
logs in `.ptah/tmp/b1-fix-*.log`). Tests first where possible. Desktop (>= 1024 px) must not change.
Required Skills: angular-developer, tailwind-css-patterns.

Write set (closed): `apps/ptah-extension-webview/tailwind.config.js`,
`apps/ptah-extension-webview/src/styles.css`, `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`,
`libs/frontend/core/src/lib/layout/layout-breakpoint.service.ts`, `libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`,
`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` (line 227 class only),
`apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts`, `apps/ptah-electron-e2e/src/support/remote-client.ts`,
`apps/ptah-electron-e2e/tsconfig.spec.json`, `apps/ptah-electron-e2e/README.md`.

## Decisions per finding (do exactly these)

- **B1 (Blocking)**: remove `theme.extend.screens` entirely. Register the three breakpoints as variants in the
  existing plugin next to `row-split`: `addVariant('compact', '@media <compact query>')`, same for `medium` and
  `expanded`, with the literal strings of `LAYOUT_BREAKPOINT_QUERIES`. Usage stays `compact:hidden` etc.
- **Parity / compile spec (B1 + M3 + m4)**: rewrite `layout-breakpoints.parity.spec.ts` with
  `/** @jest-environment node */`. It compiles CSS with the REAL config through `postcss` + `tailwindcss`
  (both are already dependencies; use `tailwindcss(configWithContentOverride)` where `content` is replaced by
  `[{ raw: '<div class="compact:hidden medium:flex expanded:block cq-narrow:hidden cq-wide:flex min-[600px]:flex max-[700px]:hidden md:flex lg:grid">' }]`
  and only the `@tailwind utilities` layer is processed; keep plugins). Assert: (1) the output contains
  `@media ${LAYOUT_BREAKPOINT_QUERIES.compact}`, `.medium`, `.expanded` blocks (normalize whitespace);
  (2) `min-[600px]:flex`, `max-[700px]:hidden`, `md:flex`, `lg:grid` are still generated (regression pin for
  B1); (3) `cq-narrow` / `cq-wide` produce `@container` rules; (4) `styles.css` contains
  `LAYOUT_BREAKPOINT_QUERIES.compact` verbatim (M3). If loading daisyui makes the compile too slow or fail in
  jest, filter it out of `plugins` for the test and say so in the report.
- **M1**: wrap the 16 px rule so it applies only on touch devices: `@media (pointer: coarse) { @media <compact query> { ... } }`
  (nested media is valid CSS; keep the compact string verbatim for the parity spec). Exclude
  `[type='hidden']`, `[type='submit']`, `[type='button']`, `[type='reset']`, `[type='file']` in addition to the
  current exclusions.
- **M2**: in the service derive the state as `expanded.matches ? 'expanded' : compact.matches ? 'compact' : 'medium'`
  (medium is the remainder; no gap can fall to `expanded`). Listen only to the `expanded` and `compact` lists.
  Update the spec: add cases for "neither matches -> medium" and keep the no-matchMedia fallback = expanded.
- **M4**: in the `(hover: none)` block also add
  `.pointer-events-none.group-hover\:pointer-events-auto { pointer-events: auto; }`.
- **M5**: `.electron-shell-root` class `w-screen` -> `w-full` (line 227 only).
- **M6**: deferred to B2 (top bar and drawer get insets) and B9 (fixed overlays, toasts, update dialog). Write
  one line under "Deferred" in the report. No change now.
- **M7**: in `launchIsolated`, before launch, delete from the child env every key that starts with `PTAH_`
  except the ones the guard sets itself, plus `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`;
  then set the guard's own values. Comment why.
- **M8**: add `src/mobile-guard/**/*.ts` and `mobile-guard.config.ts` to `apps/ptah-electron-e2e/tsconfig.spec.json`
  `include`. Run `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` and fix any error in the
  guard files.
- **S1**: in the guard, navigation and host failures are never ratcheted. After each navigation, assert that the
  expected surface is active (for example the active tab's `aria-selected="true"` for the clicked tab, or a
  surface-specific selector) and fail hard if not. A "main host not found" result (check c, not found) fails
  hard for every surface, listed or not. Only the overflow results (a, b, c-bounds) go through the ratchet.
- **S2**: the scroll-container exemption applies only to intentional horizontal scrollers: an ancestor that is
  `pre`, `[role=tablist]`, `table`'s scroll wrapper marked `[data-guard-scroll-x]`, or an ancestor whose computed
  `overflow-x` is `auto|scroll` AND computed `overflow-y` is `hidden|clip`, AND which itself lies inside the
  viewport. An ancestor with `overflow-y: auto|scroll` (vertical panels) gives no exemption. Document the rule in
  a comment and in the README section.
- **m1**: move the loopback safety check into `pairRemoteClient`, right after `remoteAccess:getStatus`, before
  `createPairingCode`; throw if not local-only / exposure null / tailnet null.
- **m2, m3**: cleanup on failure in `seedWorkspace` (remove `base`) and `launchIsolated` (close `app`) with
  try/catch and rethrow.

## Report

Append a section `## Fix round 1` to `.ptah/specs/TASK_2026_2619_d42a/batch-1-report.md`: per finding the change
made (file:line), the tests added first and their first failing line, the final check results, and the
deferred items. Reply `WROTE: <path>` and one line.
