import { TestBed } from '@angular/core/testing';

import { MemoryStatsStripComponent } from './memory-stats-strip.component';

describe('MemoryStatsStripComponent', () => {
  it('renders four inline segments (Core, Recall, Archival, Last curated) with thousands separators and no Code index segment', () => {
    TestBed.configureTestingModule({ imports: [MemoryStatsStripComponent] });
    const fixture = TestBed.createComponent(MemoryStatsStripComponent);
    fixture.componentRef.setInput('counts', {
      core: 212,
      recall: 2486,
      archival: 100,
    });
    fixture.componentRef.setInput('lastCuratedLabel', '2h ago');
    fixture.detectChanges();

    const dl = fixture.nativeElement.querySelector(
      '[data-testid="memory-stats-strip"]',
    ) as HTMLElement;
    expect(dl.getAttribute('aria-label')).toBe('Memory tier statistics');
    expect(dl.querySelectorAll('dt')).toHaveLength(4);
    expect(
      dl.querySelector('[data-testid="memory-stat-code-index"]'),
    ).toBeNull();

    for (const [id, label, value] of [
      ['memory-stat-core', 'Core', '212'],
      ['memory-stat-recall-tile', 'Recall', '2,486'],
      ['memory-stat-archival', 'Archival', '100'],
      ['memory-stat-last-curated', 'Last curated', '2h ago'],
    ]) {
      const segment = dl.querySelector(`[data-testid="${id}"]`);
      expect(segment?.textContent).toContain(label);
      expect(segment?.textContent).toContain(value);
    }
    expect(
      dl
        .querySelector('[data-testid="memory-stat-recall"]')
        ?.textContent?.trim(),
    ).toBe('2,486');
  });
});
