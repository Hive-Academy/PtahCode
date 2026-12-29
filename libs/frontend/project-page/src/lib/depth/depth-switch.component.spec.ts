import { TestBed } from '@angular/core/testing';
import { DepthSwitchComponent } from './depth-switch.component';
import { VIEW_DEPTH_STORAGE_KEY, ViewDepthService } from './view-depth.service';

function render() {
  const fixture = TestBed.createComponent(DepthSwitchComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const radio = (depth: string) =>
    root.querySelector(`[data-depth="${depth}"]`) as HTMLButtonElement;
  return { fixture, root, radio };
}

describe('DepthSwitchComponent', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('is a labelled radio group that starts on Simple', () => {
    const { root, radio } = render();
    expect(
      root.querySelector('[role="radiogroup"]')?.getAttribute('aria-label'),
    ).toBeTruthy();
    expect(radio('simple').getAttribute('aria-checked')).toBe('true');
    expect(radio('technical').getAttribute('aria-checked')).toBe('false');
    expect(radio('simple').tabIndex).toBe(0);
    expect(radio('technical').tabIndex).toBe(-1);
  });

  it('sets and remembers the depth on click', () => {
    const { fixture, radio } = render();
    radio('technical').click();
    fixture.detectChanges();
    expect(TestBed.inject(ViewDepthService).depth()).toBe('technical');
    expect(localStorage.getItem(VIEW_DEPTH_STORAGE_KEY)).toBe('technical');
    expect(radio('technical').getAttribute('aria-checked')).toBe('true');
  });

  it('moves and chooses with the arrow keys, and wraps', () => {
    const { fixture, radio } = render();
    document.body.appendChild(fixture.nativeElement);
    radio('simple').focus();
    radio('simple').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect(document.activeElement).toBe(radio('technical'));
    expect(radio('technical').getAttribute('aria-checked')).toBe('true');
    radio('technical').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect(document.activeElement).toBe(radio('simple'));
    radio('simple').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
    );
    fixture.detectChanges();
    expect(radio('technical').getAttribute('aria-checked')).toBe('true');
    fixture.nativeElement.remove();
  });

  it('leaves other keys alone', () => {
    const { fixture, radio } = render();
    const event = new KeyboardEvent('keydown', {
      key: 'a',
      bubbles: true,
      cancelable: true,
    });
    radio('simple').dispatchEvent(event);
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(false);
    expect(radio('simple').getAttribute('aria-checked')).toBe('true');
  });
});
