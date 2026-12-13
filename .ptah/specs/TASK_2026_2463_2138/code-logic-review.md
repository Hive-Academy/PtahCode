REVISE

## Defects

1. `apps/ptah-extension-webview/src/app/alert-tone-contrast.spec.ts:31,43-44,50-60` — The regression test passes even if the entire CSS fix is deleted. It hardcodes the mix percentage and foreground and never checks which declarations apply. The finite-lightness assertion also accepts a solid fill. Keep the contrast calculation and add a check against the actual tone rules or their computed styles. Verify that removing a tone override or restoring its original text and fill fails the test.

## Behavioral checks

1. **Base cascade.** At `apps/ptah-extension-webview/src/styles.css:2360-2381` each two-class selector has specificity (0,2,0). Both `.alert` and each standalone tone class at `node_modules/daisyui/dist/full.css:2522-2540,4112-4135` have (0,1,0). At equal cascade precedence the new declarations win in either order. The direct background-color wins even though daisyUI still sets --alert-bg.
2. **Glass.** At `apps/ptah-extension-webview/src/styles.css:3638` the selector has (0,4,0) from :root, the attribute, .alert and one class contributed by :is(). It strictly beats (0,2,0) for foreground, background and border. Source order never breaks a tie here.
3. **Mix direction and hue.** At `apps/ptah-extension-webview/src/app/alert-tone-contrast.spec.ts:44` the first stop is base-100 at t=0 and the second is the tone at t=1. For these opaque inputs t=0.16 yields 84% base and 16% tone. OKLCH inherits shorter-arc hue interpolation from LCH (`node_modules/culori/src/oklch/definition.js:9`, `src/lch/definition.js:42`, `src/fixup/hue.js:29-30` under Culori). I checked both endpoints and the weighted channels independently. All eight computed browser backgrounds matched Culori within serialization precision in an isolated fixture using the actual CSS block and theme colors. Calculated contrast ranged from 12.17 to 14.01 against base-content. This was an isolated check without the full Angular host.
4. **Other alerts.** No unexpected conflict in `apps/ptah-extension-webview/src/styles.css`. The compact rule at 2340 only changes spacing and type size. Glass rules at 3182, 3496-3501 and 3637-3639 remain scoped. The existing glow rule at 4184-4191 intentionally replaces the border with a shadow ring. The background utility override at 4234-4235 restores the tone after 4225-4227.
5. **Border.** `node_modules/daisyui/dist/full.css:2131,2532` supplies solid style through Preflight and 1px width through .alert. The new border-color renders without another width or style declaration.
