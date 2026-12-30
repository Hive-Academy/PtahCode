import { laneWindowMs, REVIEW_LANE_WINDOW_MS } from './review-lane-window';

describe('laneWindowMs', () => {
  it('uses the configured minutes of the role, else the 8-minute default', () => {
    expect(REVIEW_LANE_WINDOW_MS).toBe(480_000);
    expect(laneWindowMs({}, 'contracts-callers')).toBe(480_000);
    expect(laneWindowMs({ windows: { 'contracts-callers': 12 } }, 'contracts-callers')).toBe(720_000);
    // A window is per role: another role keeps the default.
    expect(laneWindowMs({ windows: { 'contracts-callers': 12 } }, 'triage')).toBe(480_000);
  });
});
