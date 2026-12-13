import {
  workStateForChildOutcome,
  workStateForLiveness,
  workStateForStatus,
  workStateForTurnPhase,
} from './work-state';

describe('workStateForLiveness', () => {
  it.each([
    ['streaming', 'running'],
    ['awaiting-background', 'awaiting input'],
    ['idle', 'idle'],
    ['failed', 'failed'],
  ] as const)('maps %s to %s', (status, expected) => {
    expect(workStateForLiveness(status)).toBe(expected);
  });
});

describe('workStateForStatus', () => {
  it.each([
    ['streaming', 'running'],
    ['resuming', 'running'],
    ['running', 'running'],
    ['background', 'running'],
    ['pending', 'queued'],
    ['draft', 'queued'],
    ['fresh', 'starting'],
    ['switching', 'starting'],
    ['paused', 'awaiting input'],
    ['awaiting-background', 'awaiting input'],
    ['completed', 'completed'],
    ['loaded', 'idle'],
    ['sleeping', 'idle'],
    ['failed', 'failed'],
    ['timeout', 'failed'],
    ['killed', 'cancelled'],
    ['stopped', 'cancelled'],
    ['other', 'unknown'],
  ] as const)('maps %s to %s', (status, expected) => {
    expect(workStateForStatus(status)).toBe(expected);
  });
});

describe('workStateForTurnPhase', () => {
  it.each([
    ['generating', 'running'],
    ['awaiting-background', 'awaiting input'],
    ['sleeping', 'idle'],
    ['idle', 'idle'],
    ['failed', 'failed'],
  ] as const)('maps %s to %s', (phase, expected) => {
    expect(workStateForTurnPhase(phase)).toBe(expected);
  });
});

describe('workStateForChildOutcome', () => {
  it.each([
    ['completed', 'completed'],
    ['handed-off', 'completed'],
    ['stopped', 'cancelled'],
    ['interrupted', 'failed'],
    ['failed', 'failed'],
    ['timed-out', 'failed'],
    ['unknown', undefined],
  ] as const)('maps %s to %s', (kind, expected) => {
    expect(workStateForChildOutcome(kind)).toBe(expected);
  });
});
