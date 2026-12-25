import {
  classifyLaneFailureClass,
  type LaneFailureClassInput,
} from './lane-failure-class';

const base: LaneFailureClassInput = {
  verdict: 'failed',
  status: 'failed',
  failureKind: null,
  authMatched: false,
};

describe('classifyLaneFailureClass', () => {
  it.each([
    [{ verdict: 'delivered', failureKind: 'quota' }, null],
    [{ verdict: 'unverified', status: 'timeout' }, null],
    [
      { failureKind: 'quota', status: 'timeout', authMatched: true },
      'usage-limit',
    ],
    [{ status: 'timeout', authMatched: true }, 'timeout'],
    [{ authMatched: true }, 'auth'],
    [{}, 'crash'],
    [{ status: 'completed', verdict: 'no-deliverable' }, 'bad-output'],
    [{ status: 'stopped' }, null],
    // A caller stop: its own class, ahead of every provider class.
    [{ status: 'stopped', verdict: 'stopped', rateLimited: true }, 'user-stop'],
    [{ rateLimited: true }, 'usage-limit'],
    [
      { status: 'completed', verdict: 'no-deliverable', rateLimited: true },
      'usage-limit',
    ],
    [{ verdict: 'delivered', rateLimited: true }, null],
    [{ verdict: 'unverified', rateLimited: true }, null],
    [
      { failureKind: 'quota', rateLimited: true, status: 'timeout' },
      'usage-limit',
    ],
    [{ rateLimited: true, status: 'timeout' }, 'usage-limit'],
    [{ rateLimited: true, authMatched: true }, 'usage-limit'],
    [{ rateLimited: false }, 'crash'],
    [{ infrastructureMatched: true }, 'infrastructure'],
    [
      { status: 'completed', verdict: 'no-deliverable', infrastructureMatched: true },
      'infrastructure',
    ],
    [{ verdict: 'delivered', infrastructureMatched: true }, null],
    [{ verdict: 'unverified', infrastructureMatched: true }, null],
    [{ verdict: 'stopped', infrastructureMatched: true }, 'user-stop'],
    [{ failureKind: 'quota', infrastructureMatched: true }, 'usage-limit'],
    [{ rateLimited: true, infrastructureMatched: true }, 'usage-limit'],
    [{ status: 'timeout', infrastructureMatched: true }, 'timeout'],
    [{ authMatched: true, infrastructureMatched: true }, 'auth'],
  ] as const)('applies precedence for %p', (override, expected) => {
    expect(classifyLaneFailureClass({ ...base, ...override })).toBe(expected);
  });
});
