import { TestBed } from '@angular/core/testing';
import type { SessionStatsEntry } from '@ptah-extension/shared';
import { CommandSessionStatsComponent } from './command-session-stats.component';

const snapshot: SessionStatsEntry = {
  sessionId: 'root', model: null, totalCost: 0.012,
  tokens: { input: 1000, output: 200, cacheRead: 0, cacheCreation: 0 },
  tokenCount: 1200, messageCount: 2, agentSessionCount: 2,
  durationMs: 125000, status: 'ok',
};

describe('CommandSessionStatsComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [CommandSessionStatsComponent] }));

  it('omits unknown values', () => {
    const fixture = TestBed.createComponent(CommandSessionStatsComponent);
    fixture.detectChanges();
    expect((fixture.nativeElement.textContent as string).trim()).toBe('');
  });

  it('formats four known cells and marks live estimates', () => {
    const fixture = TestBed.createComponent(CommandSessionStatsComponent);
    fixture.componentRef.setInput('snapshot', { ...snapshot, provisional: true });
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('~$0.01');
    expect(text).toContain('~1.2k');
    expect(text).toContain('Agents 2');
    expect(text).toContain('2m 5s');
  });

  it('labels a known subtotal and omits other missing values', () => {
    const fixture = TestBed.createComponent(CommandSessionStatsComponent);
    fixture.componentRef.setInput('snapshot', {
      ...snapshot, totalCost: null, knownCost: 0.005,
      pricingCoverage: 'partial', tokenCount: undefined,
      agentSessionCount: 0, durationMs: null,
    });
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('$0.0050 known subtotal');
    expect(text).not.toContain('Tokens');
    expect(text).not.toContain('Agents');
    expect(text).not.toContain('Duration');
  });

  describe('live duration (R-P1-6c)', () => {
    const durationTile = (fixture: { nativeElement: HTMLElement }): string | null => {
      const tile = Array.from(fixture.nativeElement.querySelectorAll('span')).find((s) =>
        s.textContent?.trim().startsWith('Duration'),
      );
      return tile?.querySelector('strong')?.textContent?.trim() ?? null;
    };

    it('shows a ticking tile with no snapshot, including a live value of zero', () => {
      const fixture = TestBed.createComponent(CommandSessionStatsComponent);
      fixture.componentRef.setInput('liveDurationMs', 0);
      fixture.detectChanges();
      expect(fixture.componentInstance.hasDuration()).toBe(true);
      expect(durationTile(fixture)).toBe('0ms');
      fixture.componentRef.setInput('liveDurationMs', 12_500);
      fixture.detectChanges();
      expect(durationTile(fixture)).toBe('12.5s');
    });

    it('shows the live tile when the snapshot has no measured duration', () => {
      const fixture = TestBed.createComponent(CommandSessionStatsComponent);
      fixture.componentRef.setInput('snapshot', { ...snapshot, durationMs: null });
      fixture.componentRef.setInput('liveDurationMs', 3_000);
      fixture.detectChanges();
      expect(durationTile(fixture)).toBe('3.0s');
    });

    it('prefers the live clock over a frozen measured snapshot', () => {
      const fixture = TestBed.createComponent(CommandSessionStatsComponent);
      fixture.componentRef.setInput('snapshot', { ...snapshot, durationMs: 5_000 });
      fixture.componentRef.setInput('liveDurationMs', 65_000);
      fixture.detectChanges();
      expect(durationTile(fixture)).toBe('1m 5s');
    });

    it('settles on the measured duration once the live clock clears', () => {
      const fixture = TestBed.createComponent(CommandSessionStatsComponent);
      fixture.componentRef.setInput('snapshot', snapshot);
      fixture.componentRef.setInput('liveDurationMs', 120_000);
      fixture.detectChanges();
      fixture.componentRef.setInput('liveDurationMs', null);
      fixture.detectChanges();
      expect(durationTile(fixture)).toBe('2m 5s');
    });

    it('keeps cost, tokens and agents tiles beside the live duration', () => {
      const fixture = TestBed.createComponent(CommandSessionStatsComponent);
      fixture.componentRef.setInput('snapshot', { ...snapshot, durationMs: null });
      fixture.componentRef.setInput('liveDurationMs', 1_000);
      fixture.detectChanges();
      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('$0.01');
      expect(text).toContain('1.2k');
      expect(text).toContain('Agents 2');
      expect(text).toContain('Duration');
    });

    it('omits the duration tile with no live value and no measured duration', () => {
      const fixture = TestBed.createComponent(CommandSessionStatsComponent);
      fixture.componentRef.setInput('snapshot', { ...snapshot, durationMs: null });
      fixture.detectChanges();
      expect(fixture.componentInstance.hasDuration()).toBe(false);
      expect(fixture.nativeElement.textContent).not.toContain('Duration');
    });
  });
});
