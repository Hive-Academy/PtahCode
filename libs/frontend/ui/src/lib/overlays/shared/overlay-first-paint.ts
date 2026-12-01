import { CdkConnectedOverlay, type OverlayRef } from '@angular/cdk/overlay';
import { Directive, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

/**
 * Apply an overlay's first position in the same turn as its attach.
 *
 * WHY: `OverlayRef.attach()` writes no position of its own. It defers the first
 * apply to `afterNextRender` (`@angular/cdk` 22.2.7,
 * `fesm2022/_overlay-module-chunk.mjs:766-773`), and neither
 * `FlexibleConnectedPositionStrategy.attach()` (`:1116-1133`) nor
 * `GlobalPositionStrategy.attach()` (`:1872-1887`) writes offsets or alignment.
 * The overlay host is already in the document at create time (`:2086`), so
 * between the DOM insert and that deferred apply the overlay is visible and
 * unpositioned. Every renderer window runs zoneless change detection, so when
 * the attach is not inside change detection the hook lands one animation frame
 * later and the browser paints that unpositioned state first: a connected
 * overlay at the viewport top-left, a CDK dialog top-left and stretched.
 * Applying the position here makes the first painted frame the settled one; the
 * CDK's own deferred apply then recomputes the same position.
 *
 * PRECONDITION: call this only once the pane content is in the DOM and
 * change-detected. The position depends on the measured pane, and the CDK size
 * guards (`:1489`, `:1507`, `:1522`) would otherwise record an empty box and
 * clamp the later apply to it.
 */
export function positionOverlayBeforeFirstPaint(overlayRef: OverlayRef | null | undefined): void {
  if (!overlayRef?.hasAttached()) return;
  overlayRef.updatePosition();
}

/**
 * Positions every `cdkConnectedOverlay` of the importing component before its
 * first paint. Add it to the component's `imports` beside `CdkConnectedOverlay`
 * (or `OverlayModule`); it takes no bindings and changes no other behaviour.
 */
@Directive({
  selector: 'ng-template[cdkConnectedOverlay]',
  standalone: true,
})
export class PtahOverlayFirstPaintDirective {
  constructor() {
    const overlay = inject(CdkConnectedOverlay);
    // `attach` emits synchronously from `OverlayRef.attach()`
    // (`_overlay-module-chunk.mjs:781` relayed by `:2307`), after
    // `DomPortalOutlet.attachTemplatePortal` has both attached and
    // change-detected the embedded view (`portal.mjs:218`). The pane content is
    // therefore rendered and measurable in this handler.
    overlay.attach.pipe(takeUntilDestroyed()).subscribe(() => {
      positionOverlayBeforeFirstPaint(overlay.overlayRef);
    });
  }
}
