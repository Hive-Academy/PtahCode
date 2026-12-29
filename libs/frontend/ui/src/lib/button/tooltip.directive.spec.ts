import { FlexibleConnectedPositionStrategy } from '@angular/cdk/overlay';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PtahTooltipDirective } from './tooltip.directive';
@Component({
  standalone: true,
  imports: [PtahTooltipDirective],
  template:
    '<button [ptahTooltip]="text()" aria-describedby="other">Info</button>',
})
class Host {
  readonly text = signal('Helpful hint');
}
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'showPopover', {
    configurable: true,
    value: jest.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
    configurable: true,
    value: jest.fn(),
  });
});
afterEach(() => {
  jest.useRealTimers();
  document
    .querySelectorAll('.cdk-overlay-container')
    .forEach((el) => el.remove());
  Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
  Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
});
it('shows on focus and closes on blur and Escape', () => {
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;
  button.focus();
  fixture.detectChanges();
  const panel = document.querySelector('[role="tooltip"]');
  expect(panel?.textContent).toBe('Helpful hint');
  expect(button.getAttribute('aria-describedby')).toBe(`other ${panel?.id}`);
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBe('other');
  button.blur();
  button.focus();
  button.blur();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  fixture.destroy();
});
it('shows on pointer enter, hides on leave and destroys with host', () => {
  jest.useFakeTimers();
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;
  button.dispatchEvent(new Event('pointerenter'));
  jest.advanceTimersByTime(249);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  jest.advanceTimersByTime(1);
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  expect(
    document.querySelector('.cdk-overlay-popover')?.getAttribute('popover'),
  ).toBe('manual');
  button.dispatchEvent(new Event('pointerleave'));
  jest.advanceTimersByTime(99);
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  document
    .querySelector('.cdk-overlay-pane')
    ?.dispatchEvent(new Event('pointerenter'));
  jest.advanceTimersByTime(1);
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  document
    .querySelector('.cdk-overlay-pane')
    ?.dispatchEvent(new Event('pointerleave'));
  jest.advanceTimersByTime(100);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  button.dispatchEvent(new Event('pointerenter'));
  jest.advanceTimersByTime(250);
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  button.dispatchEvent(new Event('pointerenter'));
  jest.advanceTimersByTime(250);
  fixture.destroy();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});
it('positions the panel inside show(), not only in the deferred render hook', () => {
  // `show` runs from a focus handler or a timer, outside change detection, so in
  // the zoneless renderer the CDK's own `afterNextRender` apply lands a frame
  // after the pane is in the document and the browser paints it at the viewport
  // top-left. This spec runs under zone.js, where both applies happen in the same
  // synchronous burst, so the guard is the count: the directive's own apply
  // during `show()` plus the CDK's deferred one. Without the fix there is one.
  // Each entry is the panel text the pane carried when that apply measured it.
  const applied: string[] = [];
  const real = FlexibleConnectedPositionStrategy.prototype.apply;
  const spy = jest
    .spyOn(FlexibleConnectedPositionStrategy.prototype, 'apply')
    .mockImplementation(function (this: FlexibleConnectedPositionStrategy) {
      applied.push(
        document.querySelector('[role="tooltip"]')?.textContent ?? '',
      );
      real.call(this);
    });
  const fixture = TestBed.createComponent(Host);
  try {
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector(
      'button',
    ) as HTMLButtonElement;
    button.focus();
    expect(applied.length).toBeGreaterThanOrEqual(2);
    // The first apply must already see the rendered panel. A call moved above
    // the panel's own change detection would measure an empty pane and let the
    // CDK size guards clamp the deferred apply to that empty box.
    expect(applied[0]).toBe('Helpful hint');
  } finally {
    spy.mockRestore();
    fixture.destroy();
  }
});
it('updates open text, hides for empty text, and cancels pending hover', () => {
  jest.useFakeTimers();
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;
  button.dispatchEvent(new Event('pointerenter'));
  button.dispatchEvent(new Event('pointerleave'));
  jest.advanceTimersByTime(250);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  button.dispatchEvent(new Event('pointerenter'));
  jest.advanceTimersByTime(250);
  fixture.componentInstance.text.set('Updated hint');
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
    'Updated hint',
  );
  fixture.componentInstance.text.set('');
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  fixture.destroy();
});
it('keeps a focus-opened tooltip on blur while the pointer is over the host or panel', () => {
  jest.useFakeTimers();
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;
  button.focus();
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  button.dispatchEvent(new Event('pointerenter'));
  button.blur();
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  button.dispatchEvent(new Event('pointerleave'));
  jest.advanceTimersByTime(99);
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  jest.advanceTimersByTime(1);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  button.focus();
  fixture.detectChanges();
  document
    .querySelector('.cdk-overlay-pane')
    ?.dispatchEvent(new Event('pointerenter'));
  button.blur();
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  document
    .querySelector('.cdk-overlay-pane')
    ?.dispatchEvent(new Event('pointerleave'));
  jest.advanceTimersByTime(100);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  fixture.destroy();
});

it('resets the panel pointer state when the tooltip is hidden over the panel', () => {
  jest.useFakeTimers();
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;
  button.focus();
  fixture.detectChanges();
  document
    .querySelector('.cdk-overlay-pane')
    ?.dispatchEvent(new Event('pointerenter'));
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  button.blur();
  button.focus();
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  button.blur();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  fixture.destroy();
});
it('dismiss() closes an open tooltip and reports whether one was open', () => {
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;
  const directive = fixture.debugElement
    .query(By.directive(PtahTooltipDirective))
    .injector.get(PtahTooltipDirective);
  expect(directive.dismiss()).toBe(false);
  button.focus();
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  expect(directive.dismiss()).toBe(true);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBe('other');
  expect(directive.dismiss()).toBe(false);
  fixture.destroy();
});

it('cancels a pending hover timer and hides an open tooltip when the host is clicked', () => {
  jest.useFakeTimers();
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector(
    'button',
  ) as HTMLButtonElement;

  button.dispatchEvent(new Event('pointerenter'));
  button.dispatchEvent(new Event('pointerdown'));
  button.click();
  jest.advanceTimersByTime(300);
  fixture.detectChanges();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();

  button.dispatchEvent(new Event('pointerenter'));
  jest.advanceTimersByTime(250);
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  button.click();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  fixture.destroy();
});
