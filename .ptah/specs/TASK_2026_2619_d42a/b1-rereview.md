# B1 re-review — `TASK_2026_2619_d42a` (fix commit 26f2039f40)

Reviewed-Run: 45adc759-060b-43a0-84a7-651a4d969bef

**Verdict: APPROVED** — 0 blocking, 0 serious, 1 moderate (latent, no current users), 3 minor. Score 8/10.

Scope: the fix commit only. HEAD is 26f2039f40 with no source changes on top. I compiled the real Tailwind
config on a sample, and ran nested `@media` through Tailwind + autoprefixer and, separately, esbuild. I did not
run jest, the guard or a build; I rely on the coordinator's results for those.

## Earlier findings

| ID | Status | Evidence |
| --- | --- | --- |
| B1 | Fixed | `theme.extend.screens` removed; variants registered in the plugin (`apps/ptah-extension-webview/tailwind.config.js:168-179`). My compile emits `min-[1200px]:block`, `max-[560px]:hidden`, `md:`, `lg:`. New ordering trap: N1 |
| S1 | Fixed | A missing host fails before the ratchet (`remote-overflow.guard.ts:105-109`). Every tab asserts `aria-selected` and its component (`:153-200,215-231`); settings waits for `ptah-settings-layout` |
| S2 | Fixed | Vertical panels give no exemption (`remote-client.ts:525-549`); rule is in the README. Side effect: N2 |
| M1 | Fixed | `(pointer: coarse)` wrapper and the extra type exclusions (`styles.css:4432-4443`) |
| M2 | Fixed | `medium` is the remainder (`layout-breakpoint.service.ts:55-56`); spec case at `layout-breakpoint.service.spec.ts:134`. See N3 |
| M3 | Fixed | `styles.css` pinned to the compact query (`layout-breakpoints.parity.spec.ts:66-69`) |
| M4 | Fixed | `styles.css:4451-4453`. The only user is `lane-event-row.component.html:32`, which is also revealed by the opacity rule, so no invisible tap target appears |
| M5 | Fixed | `electron-shell.component.ts:227` is `w-full` |
| M7 | Fixed | `remote-client.ts:299-323` |
| M8 | Fixed | `apps/ptah-electron-e2e/tsconfig.spec.json:12,17` |
| m1 | Fixed | Check runs after `getStatus`, before the pairing code (`remote-client.ts:416-425`). Field paths match `rpc-remote-access.types.ts:94,104,116` |
| m2 | Fixed | try/catch removes the repo and `base` (`remote-client.ts:221-283`) |
| m3 | Fixed | `app.close()` on failure, then rethrow (`remote-client.ts:345-353`) |
| m4 | Fixed as briefed | Compile and `styles.css` drift are covered. Real viewport classification (390x844, 932x430) still has no unit test; not required by the fix brief |

M6 is deferred to B2/B9 by decision.

## New risks checked

- **Nested `@media`: OK.** The app's PostCSS plugins are Tailwind and autoprefixer only, with no nesting plugin
  that could flatten the comma list. Both keep the block intact, and so does esbuild minify at `safari14` and
  `chrome100`. This is a nested conditional group rule, not CSS nesting syntax, so iOS 15+ and Chrome Android
  should support it. That part is from knowledge, not a device test.
- **`addVariant` with a comma list: OK.** The output is one `@media A, B and C { … }` block, and the parity spec
  asserts it exactly (`:38-48`). Stacked variants nest correctly (`motion-reduce:compact:flex`).
- **Two media lists: OK.** The state depends only on `expanded` and `compact`, so every transition changes at
  least one list that has a listener. Both listeners are removed on destroy.
- **`PTAH_*` scrubbing: OK.** `resolveElectronEntry` reads `PTAH_E2E_DIST_DIR` from the parent `process.env`
  (`electron-launcher.ts:77-79`), and only the child's copy is scrubbed. The sandbox and headless flags are also
  read in the parent. The green guard run shows the app starts without inherited values.
- **Navigation waits: OK.** All seven tab selectors match real component selectors, and `aria-selected` is bound
  to the current view, so an `attached` wait is enough.

## New findings

### N1 (Moderate, latent) — `sm:`/`md:`/`min-[…]` override `compact:` on landscape phones

- Where: `apps/ptah-extension-webview/tailwind.config.js:168-179`.
- Evidence: in my compile, the `compact`, `medium` and `expanded` blocks come before every `max-[…]`, `md:`,
  `lg:` and `min-[…]` block. Specificity is equal, so the later rule wins.
- Scenario: at 844x390 the viewport is `compact` through its height, but `md:` (768 px) also matches.
  `compact:hidden md:flex` therefore shows the element in landscape, although it is hidden in portrait.
- Impact now: none. No template uses these variants yet. B2 and later batches will start using them.
- Action (not needed for this commit): add a rule to the B2+ briefs and the config comment: never set the same
  property on one element with both `compact:`/`medium:`/`expanded:` and `sm:`/`md:`/`lg:`/`min-[…]`/`max-[…]`.
  Replace the old variant, or use `compact:!…`.

### N2 (Minor) — Plain `overflow-x-auto` strips are not exempt in the guard

- Where: `remote-client.ts:537-545`. With `overflow-x: auto` and no explicit `overflow-y`, the browser computes
  `overflow-y: auto`, so a deliberate horizontal chip or toolbar strip counts as a vertical panel.
- Impact: a false failure, never a false pass. The main tab strip is exempt through `role="tablist"`.
- Action: when a batch removes a surface from `KNOWN_OVERFLOW`, mark such strips with `data-guard-scroll-x` or
  add `overflow-y-hidden`. The README should mention this case.

### N3 (Minor) — CSS still has the sub-pixel gap

- Where: `tailwind.config.js:171-179`. At a width of 639.99 px the service reports `medium`, but neither
  `compact:` nor `medium:` CSS applies. The base style shows, so the effect is small. The brief accepted this.

### N4 (Minor) — The chat-session check does not prove that the transcript rendered

- Where: `remote-overflow.guard.ts:179-199`. It asserts a visible `ptah-chat-view` and the Chat tab, but no seeded
  message. A session that opens but fails to load would be measured as an empty chat, and could hide transcript
  overflow. Fix this before `chat-session` leaves `KNOWN_OVERFLOW`, by waiting for text from the seeded transcript.

## Residual uncertainty

No real iOS or Android device was used. The 16 px rule and the hover rule are verified in source and in the
compiled CSS only.
