import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SectionFrameComponent } from './section-frame.component';
import { FakeResizeObserver, resizeObservers } from './section-test-observer';

@Component({
  standalone: true,
  imports: [SectionFrameComponent],
  template: `
    <ptah-section-frame heading="Risks" description="Plain words." [startOpen]="startOpen()">
      <p id="content">Content</p>
    </ptah-section-frame>
  `,
})
class HostComponent {
  public readonly startOpen = signal(true);
}

@Component({
  standalone: true,
  imports: [SectionFrameComponent],
  template: `
    <div data-section="risks" tabindex="-1">
      <ptah-section-frame heading="Risks" [startOpen]="false">
        <p>Content</p>
      </ptah-section-frame>
    </div>
  `,
})
class WrappedHostComponent {}

describe('SectionFrameComponent', () => {
  beforeEach(() => FakeResizeObserver.install());
  afterEach(() => FakeResizeObserver.uninstall());

  function render() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const frame = root.querySelector('ptah-section-frame') as HTMLElement;
    const resize = (width: number) => {
      FakeResizeObserver.fire(frame, width);
      fixture.detectChanges();
    };
    return { fixture, root, resize };
  }

  it('is a plain section with a heading and no toggle when wide', () => {
    const { root, resize } = render();
    resize(1000);
    expect(root.querySelector('h2')?.textContent).toContain('Risks');
    expect(root.querySelector('button')).toBeNull();
    expect((root.querySelector('[data-testid="frame-body"]') as HTMLElement).hidden).toBe(false);
  });

  it('turns into a disclosure below 720px: a button with aria-expanded and aria-controls', () => {
    const { fixture, root, resize } = render();
    resize(500);
    const button = root.querySelector('h2 button') as HTMLButtonElement;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const body = root.querySelector('[data-testid="frame-body"]') as HTMLElement;
    expect(button.getAttribute('aria-controls')).toBe(body.id);
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(body.hidden).toBe(true);
  });

  it('starts closed when startOpen is false, and opens on press', () => {
    const { fixture, root, resize } = render();
    fixture.componentInstance.startOpen.set(false);
    fixture.detectChanges();
    resize(500);
    const button = root.querySelector('h2 button') as HTMLButtonElement;
    const body = root.querySelector('[data-testid="frame-body"]') as HTMLElement;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(body.hidden).toBe(true);
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
  });

  it('shows every section again when it grows wide, even one that was closed', () => {
    const { fixture, root, resize } = render();
    fixture.componentInstance.startOpen.set(false);
    fixture.detectChanges();
    resize(500);
    resize(900);
    expect(root.querySelector('h2 button')).toBeNull();
    expect((root.querySelector('[data-testid="frame-body"]') as HTMLElement).hidden).toBe(false);
  });

  it('releases its observer on destroy', () => {
    const { fixture } = render();
    const observer = resizeObservers()[0];
    expect(observer.disconnected).toBe(false);
    fixture.destroy();
    expect(observer.disconnected).toBe(true);
  });

  describe('opened from outside', () => {
    function renderWrapped() {
      const fixture = TestBed.createComponent(WrappedHostComponent);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      FakeResizeObserver.fire(root.querySelector('ptah-section-frame') as Element, 500);
      fixture.detectChanges();
      const body = root.querySelector('[data-testid="frame-body"]') as HTMLElement;
      return { fixture, root, body };
    }

    it('opens a collapsed section when the page focuses its wrapper (nav, "See all risks", search)', () => {
      const { fixture, root, body } = renderWrapped();
      expect(body.hidden).toBe(true);
      document.body.appendChild(root);
      (root.querySelector('[data-section]') as HTMLElement).focus();
      fixture.detectChanges();
      expect(body.hidden).toBe(false);
      root.remove();
    });

    it('does not open a collapsed section when a mouse press on its wrapper focused it', () => {
      const { fixture, root, body } = renderWrapped();
      document.body.appendChild(root);
      const wrapper = root.querySelector('[data-section]') as HTMLElement;
      const heading = root.querySelector('h2') as HTMLElement;
      // A press on empty space inside the wrapper focuses the wrapper.
      heading.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      wrapper.focus();
      heading.dispatchEvent(new Event('pointerup', { bubbles: true }));
      fixture.detectChanges();
      expect(body.hidden).toBe(true);
      // The next script focus (the nav, "See all risks", search) still opens it.
      wrapper.blur();
      wrapper.focus();
      fixture.detectChanges();
      expect(body.hidden).toBe(false);
      root.remove();
    });

    it('opens on a script focus that follows an earlier finished mouse press', () => {
      const { fixture, root, body } = renderWrapped();
      document.body.appendChild(root);
      const wrapper = root.querySelector('[data-section]') as HTMLElement;
      wrapper.dispatchEvent(new Event('pointerdown'));
      wrapper.dispatchEvent(new Event('pointerup'));
      wrapper.focus();
      fixture.detectChanges();
      expect(body.hidden).toBe(false);
      root.remove();
    });

    it.each(['pointerup', 'pointercancel'])(
      'opens on a script focus after a press that ended outside the wrapper (%s)',
      (ending) => {
        const { fixture, root, body } = renderWrapped();
        document.body.appendChild(root);
        const wrapper = root.querySelector('[data-section]') as HTMLElement;
        // A text-selection drag that starts inside and is released elsewhere.
        wrapper.dispatchEvent(new Event('pointerdown'));
        document.body.dispatchEvent(new Event(ending, { bubbles: true }));
        wrapper.focus();
        fixture.detectChanges();
        expect(body.hidden).toBe(false);
        root.remove();
      },
    );

    it('does not reopen a section because its own toggle took focus', () => {
      const { fixture, root, body } = renderWrapped();
      const button = root.querySelector('h2 button') as HTMLButtonElement;
      button.click();
      fixture.detectChanges();
      expect(body.hidden).toBe(false);
      document.body.appendChild(root);
      button.focus();
      button.click();
      fixture.detectChanges();
      expect(body.hidden).toBe(true);
      root.remove();
    });

    it('releases the wrapper listener on destroy', () => {
      const { fixture, root, body } = renderWrapped();
      fixture.destroy();
      document.body.appendChild(root);
      (root.querySelector('[data-section]') as HTMLElement).focus();
      expect(body.hidden).toBe(true);
      root.remove();
    });
  });
});
