import { TestBed } from '@angular/core/testing';
import { TurnDisclosureRowComponent } from './turn-disclosure-row.component';

describe('TurnDisclosureRowComponent', () => {
  it('keeps the main-chat defaults unchanged', () => {
    TestBed.configureTestingModule({ imports: [TurnDisclosureRowComponent] });
    const fixture = TestBed.createComponent(TurnDisclosureRowComponent);
    fixture.componentRef.setInput('label', 'Worked for 4s');
    fixture.componentRef.setInput('toolCount', 2);
    fixture.componentRef.setInput('filesChanged', 1);
    fixture.componentRef.setInput('controlsId', 'work-log');
    fixture.detectChanges();
    const row: HTMLButtonElement =
      fixture.nativeElement.querySelector('button');
    expect(row.getAttribute('aria-label')).toBe(
      'Worked for 4s, 2 tools, 1 file',
    );
    expect(row.getAttribute('aria-controls')).toBe('work-log');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.classList.contains('border-b')).toBe(false);
    expect(row.classList.contains('border-t')).toBe(false);
    expect(
      fixture.nativeElement.querySelector('[data-test="turn-disclosure-meta"]')
        .textContent,
    ).toBe('2 tools · 1 file');
    expect(fixture.componentInstance.extraMeta()).toEqual([]);
    expect(fixture.componentInstance.metaTone()).toBe('muted');
  });

  it('renders a noninteractive status row when collapsible is false and keeps aria-label stable across ticks', () => {
    TestBed.configureTestingModule({ imports: [TurnDisclosureRowComponent] });
    const fixture = TestBed.createComponent(TurnDisclosureRowComponent);
    fixture.componentRef.setInput('collapsible', false);
    fixture.componentRef.setInput('live', true);
    fixture.componentRef.setInput('label', 'Working · 1s');
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('button')).toBeNull();
    const status = root.querySelector<HTMLElement>('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.getAttribute('aria-controls')).toBeNull();
    expect(status?.getAttribute('aria-expanded')).toBeNull();
    expect(status?.getAttribute('aria-label')).toBe('Working');
    expect(root.querySelector('lucide-angular')).toBeNull();
    expect(
      root.querySelector('[data-test="turn-disclosure-dot"]'),
    ).not.toBeNull();

    fixture.componentRef.setInput('label', 'Working · 2s');
    fixture.detectChanges();
    expect(status?.getAttribute('aria-label')).toBe('Working');
    const hiddenTimer = status?.querySelector(
      '[aria-hidden="true"]:not([data-test])',
    );
    expect(hiddenTimer?.textContent).toContain('2s');

    fixture.componentRef.setInput('label', 'Working in background · 2s');
    fixture.componentRef.setInput('extraMeta', [
      'Waiting for turn to finish · click Stop to end',
    ]);
    fixture.componentRef.setInput('metaTone', 'warning');
    fixture.detectChanges();

    expect(status?.getAttribute('aria-label')).toBe(
      'Working in background, Waiting for turn to finish · click Stop to end',
    );
    const meta = root.querySelector<HTMLElement>(
      '[data-test="turn-disclosure-meta"]',
    );
    expect(meta?.textContent).toBe(
      'Waiting for turn to finish · click Stop to end',
    );
    expect(meta?.classList.contains('!text-warning')).toBe(true);
  });
});
