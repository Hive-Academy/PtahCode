import { OverlayModule } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PtahOverlayFirstPaintDirective } from './overlay-first-paint';
import { CONNECTED_OVERLAY_POLICY } from './overlay-positions';

/**
 * The CDK writes `top`, `left`, `bottom`, `right`, `width` and `height` on the
 * bounding box only when a position strategy applies. Empty values mean the pane
 * is in the document unpositioned, which is the state the browser would paint.
 */
function boundingBoxOffsets(): string {
  const box = document.querySelector<HTMLElement>(
    '.cdk-overlay-connected-position-bounding-box',
  );
  if (!box) return 'no bounding box';
  const { top, left, bottom, right } = box.style;
  return [top, left, bottom, right].filter(Boolean).join(' ');
}

@Component({
  standalone: true,
  imports: [OverlayModule, PtahOverlayFirstPaintDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button cdkOverlayOrigin #origin="cdkOverlayOrigin" type="button">trigger</button>
    <ng-template
      [cdkConnectedOverlay]="policy"
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="isOpen()"
      (attach)="onAttach()"
    >
      <div class="panel">panel content</div>
    </ng-template>
  `,
})
class FixedHost {
  readonly policy = CONNECTED_OVERLAY_POLICY;
  readonly isOpen = signal(false);
  offsetsAtAttach?: string;

  /**
   * Runs after the directive's own handler: a directive constructor subscribes
   * before the template's output listener is registered. So the offsets read
   * here are the ones the overlay carries at the end of its attach turn.
   */
  onAttach(): void {
    this.offsetsAtAttach = boundingBoxOffsets();
  }
}

/** The same host without the directive, to document the CDK behaviour it compensates for. */
@Component({
  standalone: true,
  imports: [OverlayModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button cdkOverlayOrigin #origin="cdkOverlayOrigin" type="button">trigger</button>
    <ng-template
      [cdkConnectedOverlay]="policy"
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="isOpen()"
      (attach)="onAttach()"
    >
      <div class="panel">panel content</div>
    </ng-template>
  `,
})
class PlainHost {
  readonly policy = CONNECTED_OVERLAY_POLICY;
  readonly isOpen = signal(false);
  offsetsAtAttach?: string;

  onAttach(): void {
    this.offsetsAtAttach = boundingBoxOffsets();
  }
}

afterEach(() => {
  document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove());
});

describe('PtahOverlayFirstPaintDirective', () => {
  it('positions the overlay in the same turn as its attach', () => {
    const fixture = TestBed.createComponent(FixedHost);
    fixture.detectChanges();

    fixture.componentInstance.isOpen.set(true);
    fixture.detectChanges();

    expect(fixture.componentInstance.offsetsAtAttach).toBeDefined();
    expect(fixture.componentInstance.offsetsAtAttach).not.toBe('no bounding box');
    expect(fixture.componentInstance.offsetsAtAttach).not.toBe('');
    fixture.destroy();
  });

  it('leaves the CDK bounding box unpositioned during attach without the directive', () => {
    const fixture = TestBed.createComponent(PlainHost);
    fixture.detectChanges();

    fixture.componentInstance.isOpen.set(true);
    fixture.detectChanges();

    // Regression guard: this empty value is the defect. The CDK defers its first
    // apply to `afterNextRender`, so an attach outside change detection leaves
    // the pane paintable at the viewport top-left for a frame.
    expect(fixture.componentInstance.offsetsAtAttach).toBe('');
    fixture.destroy();
  });
});
