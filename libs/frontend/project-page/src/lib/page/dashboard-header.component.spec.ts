import { TestBed } from '@angular/core/testing';
import { makeDecision, makeState, viewOf } from '../sections/section-test-data';
import { DashboardHeaderComponent } from './dashboard-header.component';

function render(over: Parameters<typeof makeState>[0] = {}) {
  const fixture = TestBed.createComponent(DashboardHeaderComponent);
  fixture.componentRef.setInput('view', viewOf(makeState(over)));
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('DashboardHeaderComponent', () => {
  it('counts what needs the user and offers the first decision', () => {
    const { fixture, root } = render({
      questions: [{ id: 'q', label: 'Who?', answer: null, source: 'agent' }],
    });
    expect(
      root
        .querySelector('[data-testid="dh-waiting"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('2 things need you: 1 decision and 1 question.');
    const open = jest.fn();
    fixture.componentInstance.openDecision.subscribe(open);
    (
      Array.from(root.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Open it'),
      ) as HTMLButtonElement
    ).click();
    expect(open).toHaveBeenCalledWith('auth');
  });

  it('reads as a short sentence with the right singular and plural', () => {
    const text = (over: Parameters<typeof makeState>[0]) =>
      render(over)
        .root.querySelector('[data-testid="dh-waiting"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim();
    expect(text({})).toBe('1 decision needs you.');
    expect(
      text({
        questions: [
          { id: 'q1', label: 'Who?', answer: null, source: 'agent' },
          { id: 'q2', label: 'When?', answer: null, source: 'agent' },
        ],
        decisions: [],
      }),
    ).toBe('2 questions need you.');
    expect(
      text({
        questions: [{ id: 'q', label: 'Who?', answer: null, source: 'agent' }],
        decisions: [],
      }),
    ).toBe('1 question needs you.');
    expect(text({})).not.toContain('0 ');
  });

  it('lets the Next line wrap instead of cutting it on one line', () => {
    const { root } = render();
    const next = root.querySelector('p[title]') as HTMLElement;
    expect(next.textContent).toContain('Next:');
    expect(next.classList.contains('clamp-lines')).toBe(true);
    expect(next.classList.contains('clamp-one')).toBe(false);
  });

  it('stays a short strip: no primary action (the first decision row has it), no repeated card, a short deadline note', () => {
    const { root } = render();
    expect(
      root.querySelectorAll('button[data-variant="primary"], .btn-primary'),
    ).toHaveLength(0);
    expect(
      root.querySelector('[data-testid="dh-no-deadline"]')?.textContent?.trim(),
    ).toBe('No deadline set');
    expect(root.querySelector('[data-testid="dh-draft"]')).toBeNull();
  });

  it('says nothing needs the user when every decision is decided', () => {
    const { root } = render({
      decisions: [
        makeDecision({ expensive: false, status: 'decided', answer: 'sso' }),
      ],
    });
    expect(root.textContent).toContain('Nothing needs you now');
  });

  it('shows the stage as text', () => {
    const { root } = render();
    expect(
      root
        .querySelector('[data-testid="dh-stage"]')
        ?.textContent?.replace(/\s+/g, ' '),
    ).toContain('1 of 4');
  });

  it('scales the stage bars when the plan has more than 12 stages', () => {
    const bars = (index: number, total: number) => {
      const { root } = render({
        stage: { index, total, label: 'Build' },
      });
      const all = root.querySelectorAll('.bars .bar');
      return [all.length, root.querySelectorAll('.bars .bar-on').length];
    };
    expect(bars(3, 4)).toEqual([4, 3]);
    expect(bars(11, 30)).toEqual([12, 4]);
    expect(bars(29, 30)).toEqual([12, 11]);
    expect(bars(30, 30)).toEqual([12, 12]);
  });

  it('shows risk levels as words with a count, and a link to the list', () => {
    const { fixture, root } = render({
      risks: [
        { id: 'a', label: 'Tax', kind: 'money', level: 'high', why: 'x' },
        { id: 'b', label: 'Fees', kind: 'money', level: 'low', why: 'x' },
      ],
    });
    const gauges = Array.from(root.querySelectorAll('.gauge')).map((g) =>
      Array.from(g.querySelectorAll(':scope > span:not([aria-hidden])')).map(
        (s) => s.textContent?.trim(),
      ),
    );
    expect(gauges).toEqual([
      ['Money', 'High', '2 risks'],
      ['Time', 'None listed', '0 risks'],
    ]);
    const go = jest.fn();
    fixture.componentInstance.navigate.subscribe(go);
    (
      Array.from(root.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('See all 2 risks'),
      ) as HTMLButtonElement
    ).click();
    expect(go).toHaveBeenCalledWith('risks');
  });

  it('gives two instances distinct heading ids matching each card', () => {
    const first = render();
    const second = render();
    const cards1 = Array.from(first.root.querySelectorAll('article'));
    const cards2 = Array.from(second.root.querySelectorAll('article'));
    expect(cards1).toHaveLength(4);
    expect(cards2).toHaveLength(4);
    const ids1 = cards1.map((c) => c.querySelector('h2')?.id);
    const ids2 = cards2.map((c) => c.querySelector('h2')?.id);
    expect(new Set([...ids1, ...ids2]).size).toBe(8);
    cards1.forEach((c, i) => expect(c.getAttribute('aria-labelledby')).toBe(ids1[i]));
    cards2.forEach((c, i) => expect(c.getAttribute('aria-labelledby')).toBe(ids2[i]));
  });
});

describe('DashboardHeaderComponent summary text', () => {
  const LONG = `${'A paid community platform for creators and their members. '.repeat(4)}`;

  it('shows a short summary whole, without a toggle', () => {
    const { root } = render({ summary: 'A small paid community.' });
    expect(root.querySelector('[data-testid="dh-summary-toggle"]')).toBeNull();
    expect(
      root.querySelector('[data-testid="dh-title"]')?.classList,
    ).not.toContain('clamp');
  });

  it('folds a long summary and opens the whole text with a button', () => {
    const { fixture, root } = render({ summary: LONG });
    const title = () => root.querySelector('[data-testid="dh-title"]');
    const toggle = () =>
      root.querySelector<HTMLButtonElement>(
        '[data-testid="dh-summary-toggle"]',
      );
    expect(title()?.classList).toContain('clamp');
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    toggle()?.click();
    fixture.detectChanges();
    expect(title()?.classList).not.toContain('clamp');
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(title()?.textContent?.trim()).toBe(LONG.trim());
  });
});
