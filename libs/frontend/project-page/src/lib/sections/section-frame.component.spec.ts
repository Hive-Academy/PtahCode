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
});
