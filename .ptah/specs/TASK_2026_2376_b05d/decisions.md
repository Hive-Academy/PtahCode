# Decisions — TASK_2026_2376_b05d

| # | Decision | Ladder step | Evidence |
| --- | --- | --- | --- |
| 1 | Type BUGFIX, depth Partial, plan-free flow (diagnose -> implement -> review -> verify -> completion) | evidence | The symptom and the surface are known; the fix is bounded to the shared overlay layer. |
| 2 | Gate 0.1: CLI lanes `enabled`, approval mode `lane-review` | evidence | `ptah_memory_search` returned no stored preference, so the no-preference default applies; `ptah_agent_list` shows `codex` with confirmed room (weekly 7%). |
| 3 | Root cause: the CDK applies no position inside `OverlayRef.attach()` | evidence | `_overlay-module-chunk.mjs:750-799`, `:1116-1133`, `:1872-1887`; reproduced in Chromium, `evidence.md`. |
| 4 | Fix shape: apply the first position in the same turn as the attach | peer + measurement | Probe mode `fixed-sync` removes the misplacement; mode `fixed-hide` also works but cannot hide a panel that runs an opacity animation, because animation declarations outrank inline styles (`styles.css:961-988`). |
| 5 | No dependency-injection seam; wire the fix at the shared overlay sites in `libs/frontend/ui` | evidence | `CdkConnectedOverlay` (`:2306`) and `Dialog` (`dialog.mjs:476`) call the free function `createOverlayRef(injector, config)`, so an `Overlay` subclass provider would catch the tooltip only. `OverlayContainer` is a seam for container-hosted overlays but misses `withPopoverLocation('inline')` hosts (`:2080-2084`), which the tooltip uses. |
| 6 | Apply it through a directive on `ng-template[cdkConnectedOverlay]`, not a hand-written handler per component | evidence | `CdkConnectedOverlay.attach` emits synchronously inside `OverlayRef.attach()` (`:2307`) and `overlayRef` is public (`:2272`), so one directive serves every present and future connected overlay of the components that import it. |
| 7 | One shared call for both dialog families, inside `openPtahDialog` | evidence | `native-modal.component.ts:74-96` is the factory that both `NativeModalComponent` and `NativeDrawerComponent:159` use, so the drawer file needs no edit. That keeps the overlap with the open pull request of TASK_2026_2375_c649 to a single line. |
| 8 | Position after change detection for component portals | evidence | `DomPortalOutlet.attachTemplatePortal` change-detects the view (`portal.mjs:218`), but a `ComponentPortal` does not. The tooltip therefore calls the helper after its own `detectChanges()`, so the measured pane is the final one and the CDK size guards (`:1489`, `:1507`, `:1522`) cannot clamp it to an empty box. |
| 9 | Keep `@floating-ui/dom` surfaces as they are | evidence | They already hide the panel until positioned (`native-dropdown.component.ts:94`, `native-autocomplete.component.ts:101`, `floating-ui.service.ts:280-287`), so they do not show the defect. Replacing the second positioning system is out of scope for this bugfix. |

| 10 | Accept the four round-1 review findings and fix all of them | peer | `code-logic-review.md`. Finding 1 was a real miss: `selection/autocomplete/autocomplete.component.ts:65` binds a BARE `cdkConnectedOverlay` attribute, which the coordinator's `cdkConnectedOverlay]` search pattern skipped. Verified after the fix: one strategy apply without the directive, two with it. |
| 11 | Do NOT harden the dialog gate against a `GlobalPositionStrategy` subclass (the one open round-2 finding, MINOR) | evidence | `code-logic-review-round-2.md` item 2 asks for a concrete-prototype and `apply`-identity check, so that a caller who subclasses the CDK strategy and overrides `apply()` to require rendered content cannot be called early. No such caller exists: the modal uses the CDK centered default and the drawer passes a stock global strategy (`native-drawer.component.ts:124,156-168`). A prototype-identity check is obscure and would also reject a legitimate stock subclass, so it costs more clarity than it buys safety. Recorded as a known limitation of `openPtahDialog` instead. Per the orchestration severity rules, one fix round is complete and no Blocking or Serious finding is open. |

## Needs the user

- Permission to run the Electron app for a visual check of the fix (glass on and off, light
  and dark). CLAUDE.md forbids `serve`, `dev` and `build` targets without a user request.
  The browser probe in `evidence.md` stands in for it meanwhile.
