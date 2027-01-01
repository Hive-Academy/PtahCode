import {
  fitStatusDescription,
  STATUS_DESCRIPTION_MAX,
} from './review-status-description';

describe('fitStatusDescription', () => {
  it('keeps a text that fits', () => {
    expect(
      fitStatusDescription('Review complete; no actionable findings'),
    ).toBe('Review complete; no actionable findings');
    const exact = 'a'.repeat(STATUS_DESCRIPTION_MAX);
    expect(fitStatusDescription(exact)).toBe(exact);
  });

  it('cuts from the end at a word limit and adds an ellipsis', () => {
    const text = `Critical finding; review stopped at lanes: ${'word '.repeat(40)}`;
    const fitted = fitStatusDescription(text);
    expect(fitted.length).toBeLessThanOrEqual(STATUS_DESCRIPTION_MAX);
    expect(fitted.endsWith('word…')).toBe(true);
    expect(fitted.startsWith('Critical finding; review stopped at lanes')).toBe(
      true,
    );
  });

  it('drops the last parts first and keeps the first ones', () => {
    const head = 'Major finding; review stopped at lanes (time limit reached)';
    const text = `${head}: 2 of 9 lenses ran; their findings are posted; 12 withheld; unverified: Critical, Major, Minor, Nitpick; more detail here`;
    const fitted = fitStatusDescription(text);
    expect(fitted.length).toBeLessThanOrEqual(STATUS_DESCRIPTION_MAX);
    expect(fitted.startsWith(head)).toBe(true);
    expect(fitted).toContain('their findings are posted');
    expect(fitted).not.toContain('more detail');
    expect(fitted.endsWith('…')).toBe(true);
  });

  it('never splits a surrogate pair', () => {
    for (let pad = 0; pad < 4; pad += 1) {
      const text = `${'a'.repeat(STATUS_DESCRIPTION_MAX - 4 - pad)}😀😀😀😀`;
      const fitted = fitStatusDescription(text);
      expect(fitted.length).toBeLessThanOrEqual(STATUS_DESCRIPTION_MAX);
      expect(fitted.endsWith('…')).toBe(true);
      // A lone surrogate does not survive a round trip through UTF-8.
      expect(Buffer.from(fitted, 'utf8').toString('utf8')).toBe(fitted);
    }
  });

  it('cuts inside a long word when no word limit is close enough', () => {
    const fitted = fitStatusDescription(`ab ${'x'.repeat(300)}`);
    expect(fitted.length).toBe(STATUS_DESCRIPTION_MAX);
    expect(fitted.endsWith('x…')).toBe(true);
  });
});
