import { defaultLaneFacts, type LaneCandidate } from './candidate.types';
import { advanceClock, selectChallenger } from './challenger';
import type { CandidateScore } from './score';

function primary(id: string, total = 55, overrides: Partial<LaneCandidate> = {}): CandidateScore {
  return {
    candidate: {
      kind: 'lane', cli: 'ptah-cli', ptahCliId: id, id, family: 'shared', installed: true,
      disabled: false, limitState: 'confirmed-room', facts: defaultLaneFacts(), ...overrides,
    },
    total, score: 50, model: 'model', provenance: 'reported', profileModel: 'model',
    noProfile: true, cell: { kind: 'unknown' },
    parts: { prior: 50, learned: 0, preference: 0, limit: 0 },
  };
}

const empty = { automatic: 0, byLane: new Map<string, number>(), quality: new Map() };

it('saturates across twelve high-risk decisions and an empty pool, then resets once', () => {
  let clock = advanceClock({ version: 1, sinceLastChallenge: { implement: 8 } }, 'implement');
  for (let i = 0; i < 12; i++) clock = advanceClock(clock, 'implement');
  expect(selectChallenger(empty, 'a', [])).toBeUndefined();
  clock = advanceClock(clock, 'implement');
  expect(clock.sinceLastChallenge.implement).toBe(9);
  expect(selectChallenger(empty, 'a', [primary('b')])?.laneId).toBe('b');
  expect(advanceClock(clock, 'implement', 'b').sinceLastChallenge.implement).toBe(0);
});

it('excludes blocked, unhealthy, disabled, recent, untrusted usage and the incumbent', () => {
  const blocked = [
    primary('a'), primary('b', 60, { disabled: true }), primary('grok', 70, { limitState: 'at-limit' }),
    primary('near', 65, { limitState: 'near-limit' }), primary('unknown', 70, { limitState: 'unknown' }),
    primary('recent', 60, { recentLimit: { usageLimitFailures: 1 } }),
    primary('sick', 60, { facts: { ...defaultLaneFacts(), health: { state: 'unhealthy', failures: 3, until: 100 } } }),
  ];
  expect(selectChallenger(empty, 'a', blocked)).toBeUndefined();
  expect(selectChallenger(empty, 'a', [...blocked, primary('grok')])?.laneId).toBe('grok');
});

it('uses a strict share threshold and keeps high-share unreviewed lanes reachable', () => {
  const pick = (runs: number, reviewCount: number) => selectChallenger({
    automatic: 100, byLane: new Map([['b', runs]]),
    quality: new Map([['b', { sampleCount: 15, reviewCount }]]),
  }, 'a', [primary('b')]);
  expect(pick(9, 2)?.reason).toBe('low-share');
  expect(pick(10, 2)).toBeUndefined();
  expect(pick(90, 0)?.reason).toBe('unreviewed');
});

it('breaks equal sample ties by automatic runs, total and stable instance id', () => {
  const rows = [primary('z', 90), primary('b'), primary('a'), primary('c', 51)];
  const history = { ...empty, automatic: 1, byLane: new Map([['z', 1]]) };
  for (const pool of [rows, [...rows].reverse()]) {
    expect(selectChallenger(history, 'incumbent', pool)?.laneId).toBe('a');
  }
});

it.each(['docs', 'research', 'tests'] as const)('does not force warm high-share %s lanes solely for missing reviews', kind => {
  const history = {
    automatic: 100, byLane: new Map([['b', 40]]),
    quality: new Map([['b', { sampleCount: 15, reviewCount: 0 }]]),
  };
  expect(selectChallenger(history, 'a', [primary('b')], kind)).toBeUndefined();
});

it('rotates before new outcomes arrive and keeps a sole eligible lane reachable', () => {
  const clock = advanceClock(advanceClock({ version: 1, sinceLastChallenge: {} }, 'docs', 'b'), 'docs');
  const previous = clock.lastChallenger?.docs;
  expect(selectChallenger(empty, 'a', [primary('b', 80), primary('c')], 'docs', previous)?.laneId).toBe('c');
  expect(selectChallenger(empty, 'a', [primary('b')], 'docs', previous)?.laneId).toBe('b');
});
