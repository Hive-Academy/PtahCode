import { TestBed } from '@angular/core/testing';
import type { ProjectTerm } from '@ptah-extension/shared';
import { TermButtonComponent } from './term-button.component';

const TERM: ProjectTerm = {
  id: 't-database',
  term: 'database',
  plain: 'The place where the product keeps its records.',
};

function render() {
  const fixture = TestBed.createComponent(TermButtonComponent);
  fixture.componentRef.setInput('term', TERM);
  fixture.detectChanges();
  document.body.appendChild(fixture.nativeElement);
  const root = fixture.nativeElement as HTMLElement;
  const trigger = root.querySelector('button') as HTMLButtonElement;
  const panel = () => root.querySelector('[data-testid="term-panel"]');
  return { fixture, root, trigger, panel };
}

describe('TermButtonComponent', () => {
  afterEach(() => document.body.replaceChildren());

  it('is a closed, labelled button first', () => {
    const { trigger, panel } = render();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-label')).toBe('What database means');
    expect(trigger.className).toContain('border-dotted');
    expect(panel()).toBeNull();
  });

  it('opens with the plain meaning', () => {
    const { fixture, trigger, panel } = render();
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(panel()?.textContent).toContain(TERM.plain);
    expect(trigger.getAttribute('aria-controls')).toBe(panel()?.id);
  });

  it('shows the given label for a plural', () => {
    const fixture = TestBed.createComponent(TermButtonComponent);
    fixture.componentRef.setInput('term', TERM);
    fixture.componentRef.setInput('label', 'databases');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('button').textContent.trim(),
    ).toBe('databases');
  });

  it('closes with Escape and gives focus back', () => {
    const { fixture, trigger, root, panel } = render();
    trigger.click();
    fixture.detectChanges();
    (
      root.querySelector(
        '[data-testid="term-panel"] button',
      ) as HTMLButtonElement
    ).focus();
    root
      .querySelector('[data-testid="term-panel"] button')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    fixture.detectChanges();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes with its Close button and returns focus', () => {
    const { fixture, trigger, root, panel } = render();
    trigger.click();
    fixture.detectChanges();
    (
      root.querySelector(
        '[data-testid="term-panel"] button',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes when focus leaves it', () => {
    const { fixture, trigger, panel } = render();
    const other = document.createElement('button');
    document.body.appendChild(other);
    trigger.click();
    trigger.focus();
    fixture.detectChanges();
    other.focus();
    fixture.detectChanges();
    expect(panel()).toBeNull();
  });

  describe('near the edge of the window', () => {
    afterEach(() => jest.restoreAllMocks());

    function rect(
      left: number,
      top: number,
      width = 256,
      height = 80,
    ): DOMRect {
      return {
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    }

    function openWith(panelBox: DOMRect, wordBox: DOMRect) {
      jest
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          return this.dataset['testid'] === 'term-panel' ? panelBox : wordBox;
        });
      const view = render();
      view.trigger.click();
      view.fixture.detectChanges();
      view.fixture.detectChanges();
      return view;
    }

    it('shifts the note left when it would pass the right edge', () => {
      const { panel } = openWith(rect(900, 100), rect(900, 80, 40, 16));
      const shifted = Math.round(window.innerWidth - 8 - (900 + 256));
      expect((panel() as HTMLElement).style.transform).toBe(
        `translateX(${shifted}px)`,
      );
    });

    it('shifts the note right when it would pass the left edge', () => {
      const { panel } = openWith(rect(-40, 100), rect(0, 80, 40, 16));
      expect((panel() as HTMLElement).style.transform).toBe('translateX(48px)');
    });

    it('opens above the word when there is no room below', () => {
      const { panel } = openWith(
        rect(20, window.innerHeight - 20),
        rect(20, window.innerHeight - 40, 40, 16),
      );
      expect((panel() as HTMLElement).className).toContain('bottom-full');
    });

    it('shifts the note inside a clipping pane even when it fits the window', () => {
      const pane = document.createElement('div');
      pane.style.overflowX = 'hidden';
      document.body.appendChild(pane);
      jest
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this === pane) return rect(0, 0, 600, 800);
          if (this.dataset['testid'] === 'term-panel') return rect(548, 100);
          return rect(548, 80, 40, 16);
        });
      const fixture = TestBed.createComponent(TermButtonComponent);
      fixture.componentRef.setInput('term', TERM);
      fixture.detectChanges();
      pane.appendChild(fixture.nativeElement);
      const trigger = fixture.nativeElement.querySelector(
        'button',
      ) as HTMLButtonElement;
      trigger.click();
      fixture.detectChanges();
      fixture.detectChanges();
      const panel = fixture.nativeElement.querySelector(
        '[data-testid="term-panel"]',
      ) as HTMLElement;
      // Pane ends at 600; 256px note at 548 ends at 804, which fits window (1024) but not pane.
      expect(panel.style.transform).toBe('translateX(-212px)');
    });

    it('caps a 256px note before measuring in a 240px pane so it stays inside both margins', () => {
      const pane = document.createElement('div');
      pane.style.overflowX = 'hidden';
      document.body.appendChild(pane);
      const measuredMaxWidths: string[] = [];
      jest
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this === pane) return rect(0, 0, 240, 800);
          if (this.dataset['testid'] === 'term-panel') {
            measuredMaxWidths.push(this.style.maxWidth);
            const cap = parseFloat(this.style.maxWidth);
            const width = Number.isFinite(cap) ? Math.min(256, cap) : 256;
            return rect(8, 100, width, 80);
          }
          return rect(8, 80, 40, 16);
        });
      const fixture = TestBed.createComponent(TermButtonComponent);
      fixture.componentRef.setInput('term', TERM);
      fixture.detectChanges();
      pane.appendChild(fixture.nativeElement);
      const trigger = fixture.nativeElement.querySelector(
        'button',
      ) as HTMLButtonElement;
      trigger.click();
      fixture.detectChanges();
      fixture.detectChanges();
      const panel = fixture.nativeElement.querySelector(
        '[data-testid="term-panel"]',
      ) as HTMLElement;
      expect(measuredMaxWidths).toEqual(['224px']);
      expect(panel.style.maxWidth).toBe('224px');
      expect(panel.style.transform).toBe('');
      const box = panel.getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(8);
      expect(box.right).toBeLessThanOrEqual(240 - 8);
    });

    it('uses the pane usable inner width when borders or scrollbars reduce clientWidth', () => {
      const pane = document.createElement('div');
      pane.style.overflowX = 'auto';
      Object.defineProperty(pane, 'clientLeft', { value: 1 });
      Object.defineProperty(pane, 'clientWidth', { value: 224 });
      document.body.appendChild(pane);
      jest
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this === pane) return rect(0, 0, 240, 800);
          if (this.dataset['testid'] === 'term-panel') {
            const cap = parseFloat(this.style.maxWidth);
            const width = Number.isFinite(cap) ? Math.min(256, cap) : 256;
            return rect(180, 100, width, 80);
          }
          return rect(180, 80, 40, 16);
        });
      const fixture = TestBed.createComponent(TermButtonComponent);
      fixture.componentRef.setInput('term', TERM);
      fixture.detectChanges();
      pane.appendChild(fixture.nativeElement);
      const trigger = fixture.nativeElement.querySelector(
        'button',
      ) as HTMLButtonElement;
      trigger.click();
      fixture.detectChanges();
      fixture.detectChanges();
      const panel = fixture.nativeElement.querySelector(
        '[data-testid="term-panel"]',
      ) as HTMLElement;
      // Usable inner span is [1, 225]; minus 8px margin on both sides gives 208px.
      expect(panel.style.maxWidth).toBe('208px');
      // Left 180 + width 208 = 388; right limit is 225 - 8 = 217 => shift = -171.
      expect(panel.style.transform).toBe('translateX(-171px)');
    });
  });
});
