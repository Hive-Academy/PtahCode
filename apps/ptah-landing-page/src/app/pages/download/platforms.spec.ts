import { formatReleaseDate } from './platforms';

describe('platform metadata', () => {
  it('formats release dates as the release list always has', () => {
    expect(formatReleaseDate('2026-10-01T12:00:00Z')).toBe('Oct 1, 2026');
  });
});
